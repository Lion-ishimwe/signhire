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
import { sendMail, APP_URL } from '../mailer.js';
import { saveUpload, uploadPath } from '../uploads.js';
import { buildSignedPdf } from './pdf.js';

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_SIGNERS = 20;
export const MAX_FIELDS = 200;
export const FIELD_TYPES = ['signature', 'initials', 'name', 'date', 'text'];

export async function moduleEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT documents_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.documents_enabled;
}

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
    "SELECT id, name, email, token FROM sign_signers WHERE document_id = ? AND level = ? AND status = 'pending'", [doc.id, doc.current_level]);
  const org = await orgName(doc.company_id);
  for (const s of signers) {
    await pool.query("UPDATE sign_signers SET status = 'notified', notified_at = NOW() WHERE id = ?", [s.id]);
    await sendMail({
      companyId: doc.company_id, to: s.email,
      subject: `${org}: please sign "${doc.title}"`,
      body: `Hello ${s.name},\n\n${doc.created_by_name || org} has sent you a document to sign: "${doc.title}".${doc.message ? `\n\n${doc.message}` : ''}\n\nOpen it here to read and sign it:\n${signLink(s.token)}\n\nThis link is personal: please do not forward it. If you have an account on Signhire you will also find the document under "My documents".\n\n${org}`,
    });
    logEvent(doc.id, 'invited', { signerId: s.id, detail: `${s.name} <${s.email}> was asked to sign (level ${doc.current_level})` });
  }
  return signers.length;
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
    subject: `${org}: "${doc.title}" is fully signed`,
    body: `Hello ${name},\n\nEveryone has signed "${doc.title}".${attachment.length ? ' The signed document is attached to this email.' : ''}\n\nYou can also download it here:\n${link}\n\n${org}`,
    attachments: attachment,
  }).catch(() => {});
  for (const s of signers) await tell(s.email, s.name, signLink(s.token));
  if (doc.created_by) {
    const [[u]] = await pool.query('SELECT name, email FROM users WHERE id = ?', [doc.created_by]);
    if (u?.email && !signers.some((s) => s.email === u.email)) await tell(u.email, u.name || 'there', `${APP_URL}/documents/${doc.id}`);
  }
  return { ...doc, status: 'completed' };
}

export const safeName = (v) => String(v || 'document').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'document';

// What a sender or signer sees about the signers of a document
export const publicSigner = (s) => ({
  id: s.id, level: s.level, name: s.name, email: s.email, status: s.status,
  signed_at: s.signed_at, declined_at: s.declined_at, decline_reason: s.decline_reason, viewed_at: s.viewed_at, has_account: !!s.user_id,
});

export async function createDraft({ user, title, fileName, buffer, pageCount }) {
  const rel = await saveUpload({ companyId: user.company_id, kind: 'documents', buffer, ext: 'pdf' });
  const [r] = await pool.query(
    'INSERT INTO sign_documents (company_id, title, file_path, file_name, file_size, file_hash, page_count, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [user.company_id, title, rel, fileName, buffer.length, sha256(buffer), pageCount, user.id, user.name || user.email]);
  logEvent(r.insertId, 'created', { detail: `Uploaded "${fileName}"`, actor: user.name || user.email });
  return r.insertId;
}
