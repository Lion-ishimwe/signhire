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
import { createDraft, copyLayout, logEvent, sendDocument, moduleEnabled as documentsEnabled } from '../documents/core.js';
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

const SELECT = `SELECT o.id, o.kind, o.applicant_id, o.job_id, o.document_id, o.salary, DATE_FORMAT(o.start_date, '%Y-%m-%d') AS start_date, o.created_at, o.created_by_name,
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
  const [rows] = await pool.query(`${SELECT} WHERE o.job_id = ? AND o.kind = 'offer' ORDER BY o.id`, [jobId]);
  return new Map(rows.map((o) => [o.applicant_id, shape(o)]));
}

// kind: 'offer' or 'contract'. Left out, it follows the template: a client's contract template makes a contract.
export async function createOffer({ user, applicant, templateId, salary, startDate, title, kind }) {
  if (!applicant.job_id) throw fail(400, 'An offer is made for a position: consider this person for a position first');
  const [[tpl]] = await pool.query('SELECT * FROM sign_documents WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND is_template = 1', [templateId, user.company_id]);
  if (!tpl) throw fail(404, 'Choose a document template');
  kind = kind === 'contract' || (!kind && tpl.template_kind === 'contract') ? 'contract' : 'offer';
  const noun = kind === 'contract' ? 'a contract' : 'an offer';
  // one at a time of each kind: a contract does not wait for the offer letter, nor the other way round
  const open = (await offersOfApplicant(applicant.id)).find((o) => o.kind === kind && (o.status === 'draft' || o.status === 'sent'));
  if (open) throw fail(409, `There is already ${noun} ${open.status === 'draft' ? 'being prepared' : 'waiting for an answer'} for this candidate`);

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

  const [[co]] = await pool.query('SELECT name FROM companies WHERE id = ?', [user.company_id]);
  const values = { candidate_name: applicant.name, position: applicant.job_title || '', salary: salary || '', start_date: startDate ? day(startDate) : '', company_name: co?.name || '' };
  for (const [fill, value] of Object.entries(values)) {
    await pool.query('UPDATE sign_fields SET value = ? WHERE document_id = ? AND fill = ?', [value || null, documentId, fill]);
  }
  const [r] = await pool.query(
    'INSERT INTO offers (company_id, applicant_id, job_id, document_id, template_id, kind, salary, start_date, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [user.company_id, applicant.id, applicant.job_id, documentId, tpl.id, kind, salary || null, startDate || null, user.id, user.name || user.email]);
  logEvent(documentId, 'offer', { detail: `${kind === 'contract' ? 'Contract' : 'Offer'} prepared for ${applicant.name}${applicant.job_title ? ` (${applicant.job_title})` : ''} from the template "${tpl.title}"`, actor: user.name || user.email });
  return { id: r.insertId, document_id: documentId, kind };
}

// ---- a position's own offer letter: template, proposed salary, who signs for the company
// The client's offer letter (client page -> Templates): the newest one that can carry an offer
export const clientOfferTemplate = (clientId) => clientTemplate(clientId, 'offer');
export async function clientTemplate(clientId, kind) {
  if (!clientId) return null;
  const [[t]] = await pool.query(
    `SELECT d.id, d.title FROM sign_documents d
     WHERE d.client_id = ? AND d.template_kind = ? AND d.is_template = 1 AND d.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM sign_signers s JOIN sign_fields f ON f.signer_id = s.id AND f.type = 'signature' WHERE s.document_id = d.id AND (s.email IS NULL OR s.email = ''))
     ORDER BY d.created_at DESC, d.id DESC LIMIT 1`, [clientId, kind]);
  return t || null;
}
// The position's own letter wins; without one, the letter of its client is used
export async function getOfferSetup(jobId) {
  const [[j]] = await pool.query('SELECT client_id, offer_template_id, offer_salary, offer_signer_id FROM jobs WHERE id = ?', [jobId]);
  return { template_id: j?.offer_template_id || null, salary: j?.offer_salary || '', signer_id: j?.offer_signer_id || null, client_template: await clientOfferTemplate(j?.client_id), client_contract: await clientTemplate(j?.client_id, 'contract') };
}
export async function saveOfferSetup(job, body) {
  const templateId = parseInt(body?.template_id, 10) || null;
  if (templateId) {
    const [[t]] = await pool.query('SELECT id FROM sign_documents WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND is_template = 1', [templateId, job.company_id]);
    if (!t) throw fail(400, 'Choose one of your document templates');
  }
  const signerId = parseInt(body?.signer_id, 10) || null;
  if (signerId) {
    const [[u]] = await pool.query("SELECT id FROM users WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND is_active = 1 AND role IN ('admin','assessor')", [signerId, job.company_id]);
    if (!u) throw fail(400, 'Choose a member of your team to sign for the company');
  }
  const salary = String(body?.salary ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || null;
  // the salary and the signer are kept without a template too: the client's letter may be the one sent
  await pool.query('UPDATE jobs SET offer_template_id = ?, offer_salary = ?, offer_signer_id = ? WHERE id = ?', [templateId, salary, signerId, job.id]);
  return getOfferSetup(job.id);
}

// A candidate entered the Offer stage of a position that has an offer letter:
// the offer is prepared and sent by itself. Returns null when there is nothing
// to do, { sent, document_id } when it went out, or { warning, document_id? }
// when it could not be sent (the draft, if any, waits in Docs to be completed).
export async function autoOffer({ applicant, stage, user, ip = '' }) {
  if (!applicant.job_id || stage.kind !== 'open' || !(stage.key_offer || /offer/i.test(stage.name))) return null;
  const setup = await getOfferSetup(applicant.job_id);
  const templateId = setup.template_id || setup.client_template?.id;
  if (!templateId) return null;
  return sendByItself({ applicant, stage, user, ip, setup, templateId, kind: 'offer', startDate: null });
}

// A candidate was moved to Hired and the position's client has a contract
// template: the contract is prepared and sent by itself, the same way.
// The start date is the one the team recorded, or the one of the accepted offer.
export async function autoContract({ applicant, stage, user, ip = '' }) {
  if (!applicant.job_id || stage.kind !== 'hired') return null;
  const setup = await getOfferSetup(applicant.job_id);
  const templateId = setup.client_contract?.id;
  if (!templateId) return null;
  let record = applicant.record;
  if (typeof record === 'string') { try { record = JSON.parse(record); } catch { record = null; } }
  const accepted = (await offersOfApplicant(applicant.id)).find((o) => o.kind === 'offer' && o.status === 'accepted');
  const fromOffer = accepted?.start_date || null; // already a calendar day ('YYYY-MM-DD')
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(record?.start_date || '') ? record.start_date : fromOffer;
  return sendByItself({ applicant, stage, user, ip, setup: { ...setup, salary: setup.salary || accepted?.salary || '' }, templateId, kind: 'contract', startDate });
}

// The organisation may switch either one off (Settings -> Notifications -> Sent to candidates)
async function autoSendOn(companyId, kind) {
  const [[c]] = await pool.query('SELECT auto_offer, auto_contract FROM companies WHERE id = ?', [companyId]);
  return !!(kind === 'contract' ? c?.auto_contract : c?.auto_offer);
}

async function sendByItself({ applicant, stage, user, ip, setup, templateId, kind, startDate }) {
  if (!(await autoSendOn(applicant.company_id, kind))) return null;
  const Noun = kind === 'contract' ? 'The contract' : 'The offer letter';
  if (!(await documentsEnabled(applicant.company_id))) return { warning: `${Noun} was not sent: Documents is not enabled for your organisation.` };
  if ((await offersOfApplicant(applicant.id)).some((o) => o.kind === kind && ['draft', 'sent', 'accepted'].includes(o.status))) return null;
  let made;
  try { made = await createOffer({ user, applicant, templateId, salary: setup.salary, startDate, title: '', kind }); }
  catch (e) { if (!e.status) throw e; return { warning: `${Noun} was not sent: ${e.message}` }; }
  // whoever is left open on the template signs for the company
  const [open] = await pool.query("SELECT id FROM sign_signers WHERE document_id = ? AND (email IS NULL OR email = '')", [made.document_id]);
  if (open.length > 1) return { document_id: made.document_id, warning: `${Noun} was prepared but not sent: the template has more than one signer to name. Complete it in Docs.` };
  if (open.length === 1) {
    const [[who]] = await pool.query("SELECT name, email FROM users WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND is_active = 1", [setup.signer_id || user.id, applicant.company_id]);
    const [[me]] = who ? [[who]] : await pool.query('SELECT name, email FROM users WHERE id = ?', [user.id]);
    if (!me?.email || me.email.toLowerCase() === String(applicant.email).toLowerCase()) return { document_id: made.document_id, warning: `${Noun} was prepared but not sent: nobody is set to sign for the company. Complete it in Docs.` };
    await pool.query('UPDATE sign_signers SET name = ?, email = ? WHERE id = ?', [me.name || me.email, me.email.toLowerCase(), open[0].id]);
  }
  const [[doc]] = await pool.query('SELECT * FROM sign_documents WHERE id = ?', [made.document_id]);
  try { await sendDocument(doc, user, ip); }
  catch (e) { if (!e.status) throw e; return { document_id: made.document_id, warning: `${Noun} was prepared but not sent: ${e.message}. Complete it in Docs.` }; }
  logEvent(doc.id, 'offer', { detail: `Sent by itself when ${applicant.name} was moved to "${stage.name}"`, actor: user.name || user.email });
  return { sent: true, document_id: made.document_id };
}

// Which offer a document belongs to, if any (shown in the document editor)
export async function offerOfDocument(documentId) {
  const [[o]] = await pool.query(
    'SELECT o.id, o.kind, o.applicant_id, o.job_id, a.name AS applicant_name, j.title AS job_title FROM offers o JOIN applicants a ON a.id = o.applicant_id LEFT JOIN jobs j ON j.id = o.job_id WHERE o.document_id = ?', [documentId]);
  return o || null;
}

// The offer's document was sent: the applicant moves to the Offer stage
// (never backwards, and never out of Hired or Rejected).
export async function offerSent(doc, user) {
  const [[o]] = await pool.query('SELECT applicant_id, kind FROM offers WHERE document_id = ?', [doc.id]);
  if (!o || o.kind === 'contract') return null;
  const [[applicant]] = await pool.query('SELECT * FROM applicants WHERE id = ?', [o.applicant_id]);
  if (!applicant) return null;
  const stages = await ensureStages(applicant.company_id);
  const target = stages.find((s) => s.key_offer && s.kind === 'open') || stages.find((s) => s.kind === 'open' && /offer/i.test(s.name));
  const now = stages.find((s) => s.id === applicant.stage_id);
  if (!target || (now && (now.kind !== 'open' || now.position >= target.position))) return null;
  return moveApplicant({ applicant, stageId: target.id, user, note: `Offer sent: "${doc.title}"` });
}
