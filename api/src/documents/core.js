// Documents to sign: shared rules for the sender routes (documentRoutes.js) and
// the signing routes (signRoutes.js).
//
// A document is a PDF with signers arranged in levels. Level 1 signs first;
// when everyone on a level has signed, the next level is invited by itself.
// When the last level is done the signed PDF is produced (see pdf.js).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { pool } from '../db.js';
import { permsFor } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { saveUpload, uploadPath } from '../uploads.js';
import { buildSignedPdf } from './pdf.js';
import { notifyUser } from '../notify.js';

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_SIGNERS = 20;
export const MAX_FIELDS = 200;
export const FIELD_TYPES = ['signature', 'initials', 'name', 'date', 'text'];
// A text field may be filled in by the sender instead of the signer. When a
// document is prepared as an offer these are written for the sender (see
// careers/offers.js); the signer sees the text and cannot change it.
export const FILLS = ['candidate_name', 'position', 'salary', 'start_date', 'company_name'];

export async function moduleEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT documents_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.documents_enabled;
}

// 'full', or 'recruitment': only offers and contracts sent to candidates from Careers, and the templates they are made from
export async function documentsScope(companyId) {
  if (!companyId) return 'full';
  const [[c]] = await pool.query('SELECT documents_scope FROM companies WHERE id = ?', [companyId]);
  return c?.documents_scope === 'recruitment' ? 'recruitment' : 'full';
}
export const RECRUITMENT_ONLY = 'Your plan covers documents for recruitment: offers and contracts sent to candidates from Careers. Upgrade to send other documents for signature.';

// Who may send documents: admins always, assessors with the granted permission
export async function canSend(user) {
  if (!user?.company_id || !(await moduleEnabled(user.company_id))) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'assessor') return false;
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  return permsFor({ ...user, permissions: u?.permissions }).manage_documents === true;
}

export const newToken = () => crypto.randomBytes(24).toString('hex');
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export const signLink = (token) => `${APP_URL}/sign/${token}`;
export const clientIp = (req) => String(req.ip || '').slice(0, 64);

export function logEvent(documentId, kind, { signerId = null, detail = '', actor = '', ip = '' } = {}) {
  return pool.query(
    'INSERT INTO sign_events (document_id, signer_id, kind, detail, actor, ip) VALUES (?, ?, ?, ?, ?, ?)',
    [documentId, signerId, kind, String(detail).slice(0, 300) || null, String(actor).slice(0, 190) || null, String(ip).slice(0, 64) || null]
  ).catch((e) => console.error('sign event not saved:', e.message));
}

async function orgName(companyId) {
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);
  return c?.name || 'Signhire';
}

// Invite everyone on the document's current level who has not been invited yet
export async function inviteLevel(doc) {
  const [signers] = await pool.query(
    "SELECT id, name, email, token, user_id FROM sign_signers WHERE document_id = ? AND level = ? AND status = 'pending'", [doc.id, doc.current_level]);
  const org = await orgName(doc.company_id);
  for (const s of signers) {
    await pool.query("UPDATE sign_signers SET status = 'notified', notified_at = NOW() WHERE id = ?", [s.id]);
    const subject = L(`${org}: please sign "${doc.title}"`, `${org} : veuillez signer « ${doc.title} »`);
    const bodyFor = (hasAccount) => L(`Hello ${s.name},\n\n${doc.created_by_name || org} has sent you a document to sign: "${doc.title}".${doc.message ? `\n\n${doc.message}` : ''}\n\n${hasAccount ? 'Use the button below. You will be asked to sign in to your Signhire account first, then the document opens for you to read and sign.' : 'Use the button below to read and sign it. Before the document opens you will be asked for a one-time code. The code is sent to the person who sent you this document: ask them for it.'}\n\nThis link is personal: please do not forward it.`,
      `Bonjour ${s.name},\n\n${doc.created_by_name || org} vous a envoyé un document à signer : « ${doc.title} ».${doc.message ? `\n\n${doc.message}` : ''}\n\n${hasAccount ? "Utilisez le bouton ci-dessous. Vous devrez d'abord vous connecter à votre compte Signhire, puis le document s'ouvrira pour que vous puissiez le lire et le signer." : "Utilisez le bouton ci-dessous pour le lire et le signer. Avant l'ouverture du document, un code à usage unique vous sera demandé. Ce code est envoyé à la personne qui vous a adressé ce document : demandez-le-lui."}\n\nCe lien est personnel : merci de ne pas le transférer.`);
    const signButton = { label: L('Sign document', 'Signer le document'), url: signLink(s.token), kind: 'primary' };
    // someone with an account gets a notice under the bell and follows their own choices;
    // someone without an account is always emailed (it is the only way to reach them)
    if (s.user_id) {
      await notifyUser(s.user_id, 'doc_to_sign', { subject: L(`Please sign "${doc.title}"`, `Veuillez signer « ${doc.title} »`), body: L(`${doc.created_by_name || org} sent you a document to sign.`, `${doc.created_by_name || org} vous a envoyé un document à signer.`), link: `/sign/${s.token}`, emailSubject: subject, emailBody: bodyFor(true), companyId: doc.company_id, buttons: [signButton] });
    } else {
      await sendMail({ companyId: doc.company_id, to: s.email, subject, body: bodyFor(false), buttons: [signButton] });
    }
    logEvent(doc.id, 'invited', { signerId: s.id, detail: `${s.name} <${s.email}> was asked to sign (level ${doc.current_level})` });
  }
  return signers.length;
}

// Send a draft: every signer named, a signature field for each, then level 1 is invited.
// Throws { status, message } when the document is not ready.
const fail = (status, message) => Object.assign(new Error(message), { status });
export async function sendDocument(doc, user, ip = '') {
  if (doc.is_template) throw fail(409, 'A template is not sent: use it to start a document');
  if (doc.status !== 'draft') throw fail(409, 'This document was already sent');
  const [signers] = await pool.query('SELECT id, name, email, role, level FROM sign_signers WHERE document_id = ? ORDER BY level, id', [doc.id]);
  if (!signers.length) throw fail(400, 'Add at least one signer');
  const unnamed = signers.find((s) => !s.name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.email || ''));
  if (unnamed) throw fail(400, `Every signer needs a name and a valid email address${unnamed.role ? ` (${unnamed.role})` : ''}`);
  const [sigs] = await pool.query("SELECT DISTINCT signer_id FROM sign_fields WHERE document_id = ? AND type = 'signature'", [doc.id]);
  const missing = signers.filter((s) => !sigs.some((f) => f.signer_id === s.id));
  if (missing.length) throw fail(400, `Place a signature field for ${missing.map((s) => s.name || s.role).join(', ')}`);
  // someone with an account in this organisation finds the document under "My documents"
  await pool.query(
    `UPDATE sign_signers s LEFT JOIN users u ON u.email = s.email AND u.company_id = ? AND u.deleted_at IS NULL AND u.is_active = 1
     SET s.user_id = u.id WHERE s.document_id = ?`, [doc.company_id, doc.id]);
  const first = Math.min(...signers.map((s) => s.level));
  // sent in support mode: remember the platform owner behind it, who also gets the signing codes
  await pool.query("UPDATE sign_documents SET status = 'sent', sent_at = NOW(), current_level = ?, sent_by_support = ? WHERE id = ?", [first, Number(user?.impersonated_by) || null, doc.id]);
  logEvent(doc.id, 'sent', { detail: `Sent to ${signers.length} signer(s)`, actor: user?.name || user?.email || '', ip });
  const [[fresh]] = await pool.query('SELECT * FROM sign_documents WHERE id = ?', [doc.id]);
  await inviteLevel(fresh);
  return { doc: fresh, signers: signers.length };
}

// After a signature: move to the next level, or finish the document
export async function advance(documentId) {
  const [[doc]] = await pool.query('SELECT * FROM sign_documents WHERE id = ?', [documentId]);
  if (!doc || doc.status !== 'sent') return doc;
  const [[left]] = await pool.query(
    "SELECT COUNT(*) AS n FROM sign_signers WHERE document_id = ? AND level = ? AND status <> 'signed'", [doc.id, doc.current_level]);
  if (left.n > 0) return doc;
  const [[next]] = await pool.query(
    "SELECT MIN(level) AS level FROM sign_signers WHERE document_id = ? AND status <> 'signed'", [doc.id]);
  if (next.level != null) {
    await pool.query('UPDATE sign_documents SET current_level = ? WHERE id = ?', [next.level, doc.id]);
    doc.current_level = next.level;
    logEvent(doc.id, 'level', { detail: `Level ${next.level} is now signing` });
    await inviteLevel(doc);
    return doc;
  }
  return finish(doc);
}

// Everyone has signed: produce the signed PDF and tell everybody
async function finish(doc) {
  const original = await fs.readFile(uploadPath(doc.file_path));
  const [signers] = await pool.query('SELECT * FROM sign_signers WHERE document_id = ? ORDER BY level, id', [doc.id]);
  const [fields] = await pool.query('SELECT * FROM sign_fields WHERE document_id = ?', [doc.id]);
  const org = await orgName(doc.company_id);
  const completedAt = new Date();
  const signed = await buildSignedPdf({ doc, original, signers, fields, organization: org, completedAt });
  const rel = await saveUpload({ companyId: doc.company_id, kind: 'documents-signed', buffer: signed, ext: 'pdf' });
  await pool.query(
    "UPDATE sign_documents SET status = 'completed', completed_at = ?, signed_path = ?, signed_hash = ?, current_level = NULL WHERE id = ?",
    [completedAt, rel, sha256(signed), doc.id]);
  logEvent(doc.id, 'completed', { detail: 'Everyone has signed. The signed document was produced.' });

  const attachment = signed.length <= 4 * 1024 * 1024
    ? [{ filename: `${safeName(doc.title)}-signed.pdf`, content: signed, contentType: 'application/pdf' }] : [];
  const tell = (to, name, link) => sendMail({
    companyId: doc.company_id, to,
    subject: L(`${org}: "${doc.title}" is fully signed`, `${org} : « ${doc.title} » est entièrement signé`),
    body: L(`Hello ${name},\n\nEveryone has signed "${doc.title}".${attachment.length ? ' The signed document is attached to this email.' : ''}\n\nYou can also download it here:\n${link}\n\n${org}`,
      `Bonjour ${name},\n\nTous les signataires ont signé « ${doc.title} ».${attachment.length ? " L'exemplaire signé est joint à cet e-mail." : ''}\n\nVous pouvez aussi le télécharger ici :\n${link}\n\n${org}`),
    attachments: attachment,
  }).catch(() => {});
  for (const s of signers) await tell(s.email, s.name, signLink(s.token));
  if (doc.created_by) {
    const [[u]] = await pool.query('SELECT name, email FROM users WHERE id = ?', [doc.created_by]);
    if (u?.email && !signers.some((s) => s.email === u.email)) {
      await notifyUser(doc.created_by, 'doc_completed', {
        subject: L(`"${doc.title}" is fully signed`, `« ${doc.title} » est entièrement signé`),
        body: L('Everyone has signed. The signed document is ready to download.', "Tous les signataires ont signé. L'exemplaire signé est prêt à être téléchargé."), link: `/documents/${doc.id}`,
        emailSubject: L(`${org}: "${doc.title}" is fully signed`, `${org} : « ${doc.title} » est entièrement signé`),
        emailBody: L(`Hello ${u.name || 'there'},\n\nEveryone has signed "${doc.title}".${attachment.length ? ' The signed document is attached to this email.' : ''}\n\nYou can also download it here:\n${APP_URL}/documents/${doc.id}\n\n${org}`,
          `Bonjour${u.name ? ` ${u.name}` : ''},\n\nTous les signataires ont signé « ${doc.title} ».${attachment.length ? " L'exemplaire signé est joint à cet e-mail." : ''}\n\nVous pouvez aussi le télécharger ici :\n${APP_URL}/documents/${doc.id}\n\n${org}`),
        companyId: doc.company_id, attachments: attachment,
      }).catch((e) => console.error('notification failed:', e.message));
    }
  }
  return { ...doc, status: 'completed' };
}

export const safeName = (v) => String(v || 'document').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'document';

// What a sender or signer sees about the signers of a document
export const publicSigner = (s) => ({
  id: s.id, level: s.level, name: s.name, email: s.email, role: s.role || null, status: s.status,
  signed_at: s.signed_at, declined_at: s.declined_at, decline_reason: s.decline_reason, viewed_at: s.viewed_at, has_account: !!s.user_id,
});

export async function createDraft({ user, title, fileName, buffer, pageCount, template = false, fromTemplate = null, message = null }) {
  const rel = await saveUpload({ companyId: user.company_id, kind: 'documents', buffer, ext: 'pdf' });
  const [r] = await pool.query(
    'INSERT INTO sign_documents (company_id, title, message, file_path, file_name, file_size, file_hash, page_count, created_by, created_by_name, is_template, from_template_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [user.company_id, title, message, rel, fileName, buffer.length, sha256(buffer), pageCount, user.id, user.name || user.email, template ? 1 : 0, fromTemplate]);
  logEvent(r.insertId, 'created', { detail: template ? `Template created from "${fileName}"` : `Uploaded "${fileName}"`, actor: user.name || user.email });
  return r.insertId;
}

// Copy the signers (as roles) and fields of one document onto another.
// The target may be a different PDF of the same kind: a field keeps its page,
// except that fields of the source's last page go to the target's last page
// (signature blocks usually sit at the end, however long the document is).
export async function copyLayout(sourceId, target, { keepPeople = true } = {}) {
  const [[src]] = await pool.query('SELECT page_count FROM sign_documents WHERE id = ?', [sourceId]);
  const [signers] = await pool.query('SELECT * FROM sign_signers WHERE document_id = ? ORDER BY level, id', [sourceId]);
  const [fields] = await pool.query('SELECT * FROM sign_fields WHERE document_id = ?', [sourceId]);
  const map = new Map();
  for (const p of signers) {
    const [r] = await pool.query('INSERT INTO sign_signers (document_id, level, name, email, role, token) VALUES (?, ?, ?, ?, ?, ?)',
      [target.id, p.level, keepPeople ? p.name : '', keepPeople ? p.email : '', p.role || (keepPeople ? null : p.name) || null, newToken()]);
    map.set(p.id, r.insertId);
  }
  for (const f of fields) {
    const page = f.page === src.page_count ? target.page_count : Math.min(f.page, target.page_count);
    await pool.query('INSERT INTO sign_fields (document_id, signer_id, type, page, x, y, w, h, required, label, fill) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [target.id, map.get(f.signer_id), f.type, page, f.x, f.y, f.w, f.h, f.required, f.label, f.fill || null]);
  }
  return { signers: signers.length, fields: fields.length };
}
