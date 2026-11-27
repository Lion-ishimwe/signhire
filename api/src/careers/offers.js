// Offers: an offer is a document to sign (see ../documents) made for one
// applicant of a position, started from a document template. The candidate's
// name, the position, the salary and the start date are written into the
// template's "filled in by us" text fields, and the candidate becomes the
// template's open signer.
//
// The state of an offer is never stored: it is read from its document, so the
// two can not disagree. Sending the document moves the applicant to the Offer
// stage; moving them on to Hired stays a decision of the recruiter.
import fsp from 'node:fs/promises';
import { pool } from '../db.js';
import { uploadPath } from '../uploads.js';
import { createDraft, copyLayout, logEvent } from '../documents/core.js';
import { ensureStages, moveApplicant } from './pipeline.js';

const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const fail = (status, message) => Object.assign(new Error(message), { status });

// draft -> sent -> accepted | declined, or withdrawn when the document is cancelled.
// "Accepted" is the candidate's own signature: others may still have to countersign.
export function offerStatus(o) {
  if (o.doc_status === 'draft') return 'draft';
  if (o.doc_status === 'cancelled') return 'withdrawn';
  if (o.doc_status === 'declined') return 'declined';
  if (o.doc_status === 'completed' || o.signer_status === 'signed') return 'accepted';
  return 'sent';
}

const SELECT = `SELECT o.id, o.applicant_id, o.job_id, o.document_id, o.salary, o.start_date, o.created_at, o.created_by_name,
         a.name AS applicant_name, d.title, d.status AS doc_status, d.sent_at, d.completed_at,
         s.status AS signer_status, s.signed_at, s.declined_at, s.decline_reason, s.viewed_at, t.title AS template_title
  FROM offers o
  JOIN applicants a ON a.id = o.applicant_id
  JOIN sign_documents d ON d.id = o.document_id AND d.deleted_at IS NULL
  LEFT JOIN sign_signers s ON s.document_id = d.id AND s.email = a.email
  LEFT JOIN sign_documents t ON t.id = o.template_id`;
const shape = (o) => {
  const { doc_status, signer_status, ...rest } = o;
  return { ...rest, status: offerStatus(o), fully_signed: doc_status === 'completed' };
};

export async function offersOfApplicant(applicantId) {
  const [rows] = await pool.query(`${SELECT} WHERE o.applicant_id = ? ORDER BY o.id DESC`, [applicantId]);
  return rows.map(shape);
}
// The latest offer of every applicant of a position (for the compare view)
export async function offersOfJob(jobId) {
  const [rows] = await pool.query(`${SELECT} WHERE o.job_id = ? ORDER BY o.id`, [jobId]);
  return new Map(rows.map((o) => [o.applicant_id, shape(o)]));
}

export async function createOffer({ user, applicant, templateId, salary, startDate, title }) {
  if (!applicant.job_id) throw fail(400, 'An offer is made for a position: consider this person for a position first');
  const [[tpl]] = await pool.query('SELECT * FROM sign_documents WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND is_template = 1', [templateId, user.company_id]);
  if (!tpl) throw fail(404, 'Choose a document template');
  const open = (await offersOfApplicant(applicant.id)).find((o) => o.status === 'draft' || o.status === 'sent');
  if (open) throw fail(409, `There is already an offer ${open.status === 'draft' ? 'being prepared' : 'waiting for an answer'} for this candidate`);

  // the candidate takes the template's open signer: the one called candidate / employee if there is one
  const [roles] = await pool.query('SELECT id, name, email, role FROM sign_signers WHERE document_id = ? ORDER BY level, id', [tpl.id]);
  const free = roles.filter((r) => !r.email);
  const slot = free.find((r) => /candidat|employ|applicant|hire|recipient/i.test(r.role || '')) || free[0];
  if (!slot) throw fail(400, 'This template has no open signer for the candidate. Open the template and add a signer without a name.');
  const [[sig]] = await pool.query("SELECT COUNT(*) AS n FROM sign_fields WHERE signer_id = ? AND type = 'signature'", [slot.id]);
  if (!sig.n) throw fail(400, `This template has no signature field for ${slot.role || 'the candidate'}`);

  const buffer = await fsp.readFile(uploadPath(tpl.file_path));
  const docTitle = title || `${tpl.title} - ${applicant.name}`.slice(0, 190);
  const documentId = await createDraft({ user, title: docTitle, fileName: tpl.file_name, buffer, pageCount: tpl.page_count, fromTemplate: tpl.id, message: tpl.message });
  await copyLayout(tpl.id, { id: documentId, page_count: tpl.page_count });
  // copyLayout keeps the order of the signers, so the candidate's slot is found by position
  const [made] = await pool.query('SELECT id FROM sign_signers WHERE document_id = ? ORDER BY level, id', [documentId]);
  const mine = made[roles.findIndex((r) => r.id === slot.id)];
  await pool.query('UPDATE sign_signers SET name = ?, email = ? WHERE id = ?', [applicant.name, String(applicant.email).toLowerCase(), mine.id]);

  const values = { candidate_name: applicant.name, position: applicant.job_title || '', salary: salary || '', start_date: startDate ? day(startDate) : '' };
  for (const [fill, value] of Object.entries(values)) {
    await pool.query('UPDATE sign_fields SET value = ? WHERE document_id = ? AND fill = ?', [value || null, documentId, fill]);
  }
  const [r] = await pool.query(
    'INSERT INTO offers (company_id, applicant_id, job_id, document_id, template_id, salary, start_date, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [user.company_id, applicant.id, applicant.job_id, documentId, tpl.id, salary || null, startDate || null, user.id, user.name || user.email]);
  logEvent(documentId, 'offer', { detail: `Offer prepared for ${applicant.name}${applicant.job_title ? ` (${applicant.job_title})` : ''} from the template "${tpl.title}"`, actor: user.name || user.email });
  return { id: r.insertId, document_id: documentId };
}

// Which offer a document belongs to, if any (shown in the document editor)
export async function offerOfDocument(documentId) {
  const [[o]] = await pool.query(
    'SELECT o.id, o.applicant_id, o.job_id, a.name AS applicant_name, j.title AS job_title FROM offers o JOIN applicants a ON a.id = o.applicant_id LEFT JOIN jobs j ON j.id = o.job_id WHERE o.document_id = ?', [documentId]);
  return o || null;
}

// The offer's document was sent: the applicant moves to the Offer stage
// (never backwards, and never out of Hired or Rejected).
export async function offerSent(doc, user) {
  const [[o]] = await pool.query('SELECT applicant_id FROM offers WHERE document_id = ?', [doc.id]);
  if (!o) return null;
  const [[applicant]] = await pool.query('SELECT * FROM applicants WHERE id = ?', [o.applicant_id]);
  if (!applicant) return null;
  const stages = await ensureStages(applicant.company_id);
  const target = stages.find((s) => s.key_offer && s.kind === 'open') || stages.find((s) => s.kind === 'open' && /offer/i.test(s.name));
  const now = stages.find((s) => s.id === applicant.stage_id);
  if (!target || (now && (now.kind !== 'open' || now.position >= target.position))) return null;
  return moveApplicant({ applicant, stageId: target.id, user, note: `Offer sent: "${doc.title}"` });
}
