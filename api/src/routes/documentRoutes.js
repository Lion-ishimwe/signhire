// Documents to sign, the sender's side: upload a PDF, choose the signers and
// their order, place the fields, send, follow progress, download the result.
// Also "My documents": what the signed-in person has been asked to sign.
import { Router } from 'express';
import fs from 'node:fs';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { sendMail } from '../mailer.js';
import { decodeFile, sniffDoc, uploadPath, deleteUpload } from '../uploads.js';
import { inspectPdf } from '../documents/pdf.js';
import {
  MAX_PDF_BYTES, MAX_SIGNERS, MAX_FIELDS, FIELD_TYPES, moduleEnabled, canSend, newToken, signLink, clientIp,
  logEvent, inviteLevel, publicSigner, createDraft, safeName,
} from '../documents/core.js';

const router = Router();
router.use(requireAuth);

const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
const frac = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null; };

async function myEmail(user) {
  const [[u]] = await pool.query('SELECT email FROM users WHERE id = ?', [user.id]);
  return String(u?.email || '').toLowerCase();
}

// ---- what the menu needs: may I send, and is anything waiting for my signature
router.get('/status', async (req, res) => {
  const email = await myEmail(req.user);
  const [[mine]] = await pool.query(
    `SELECT COUNT(*) AS total, SUM(s.status = 'notified' AND d.status = 'sent' AND d.current_level = s.level) AS waiting
     FROM sign_signers s JOIN sign_documents d ON d.id = s.document_id
     WHERE (s.user_id = ? OR s.email = ?) AND d.deleted_at IS NULL AND d.status IN ('sent','completed','declined')`,
    [req.user.id, email]);
  res.json({ enabled: await moduleEnabled(req.user.company_id), can_send: await canSend(req.user), has_mine: mine.total > 0, waiting: Number(mine.waiting) || 0 });
});

// ---- My documents: everything addressed to me, newest first
router.get('/mine', async (req, res) => {
  const email = await myEmail(req.user);
  const [rows] = await pool.query(
    `SELECT d.id, d.title, d.status, d.created_by_name, d.sent_at, d.completed_at, d.current_level,
            s.token, s.level, s.status AS my_status, s.signed_at
     FROM sign_signers s JOIN sign_documents d ON d.id = s.document_id
     WHERE (s.user_id = ? OR s.email = ?) AND d.deleted_at IS NULL AND d.status IN ('sent','completed','declined')
     ORDER BY (s.status = 'notified' AND d.status = 'sent' AND d.current_level = s.level) DESC, d.sent_at DESC`,
    [req.user.id, email]);
  res.json(rows.map((r) => ({ ...r, my_turn: r.status === 'sent' && r.my_status === 'notified' && r.current_level === r.level })));
});

// ---- everything below is for people who may send documents
const sender = async (req, res, next) => {
  if (!(await canSend(req.user))) return res.status(403).json({ error: 'You do not have access to Documents' });
  next();
};
// Admins see every document of the organisation, others the ones they sent
async function loadDoc(req, res) {
  const [[doc]] = await pool.query('SELECT * FROM sign_documents WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [req.params.id, req.user.company_id]);
  if (!doc || (req.user.role !== 'admin' && doc.created_by !== req.user.id)) { res.status(404).json({ error: 'Document not found' }); return null; }
  return doc;
}

router.get('/', sender, async (req, res) => {
  const own = req.user.role === 'admin' ? '' : ' AND d.created_by = ?';
  const [rows] = await pool.query(
    `SELECT d.id, d.title, d.status, d.created_by_name, d.created_at, d.sent_at, d.completed_at, d.current_level, d.page_count,
            (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id) AS signers,
            (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id AND s.status = 'signed') AS signed
     FROM sign_documents d WHERE d.company_id = ? AND d.deleted_at IS NULL${own} ORDER BY d.created_at DESC LIMIT 300`,
    [req.user.company_id, ...(own ? [req.user.id] : [])]);
  res.json(rows);
});

router.post('/', sender, async (req, res) => {
  const buffer = decodeFile(req.body?.file);
  if (!buffer || !buffer.length) return res.status(400).json({ error: 'Choose a PDF file' });
  if (buffer.length > MAX_PDF_BYTES) return res.status(400).json({ error: 'The file is larger than 5 MB' });
  if (sniffDoc(buffer) !== 'pdf') return res.status(400).json({ error: 'Only PDF files can be sent for signature' });
  let info;
  try { info = await inspectPdf(buffer); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const fileName = str(req.body?.file_name, 190) || 'document.pdf';
  const title = str(req.body?.title, 190) || fileName.replace(/\.pdf$/i, '');
  const id = await createDraft({ user: req.user, title, fileName, buffer, pageCount: info.pages });
  audit(req.user, 'document_created', `Document "${title}" uploaded for signature`);
  res.status(201).json({ id });
});

router.get('/:id', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  const [signers] = await pool.query('SELECT * FROM sign_signers WHERE document_id = ? ORDER BY level, id', [doc.id]);
  const [fields] = await pool.query('SELECT id, signer_id, type, page, x, y, w, h, required, label FROM sign_fields WHERE document_id = ? ORDER BY page, y', [doc.id]);
  const [events] = await pool.query('SELECT kind, detail, actor, created_at FROM sign_events WHERE document_id = ? ORDER BY id DESC LIMIT 100', [doc.id]);
  res.json({
    id: doc.id, title: doc.title, message: doc.message, status: doc.status, current_level: doc.current_level, page_count: doc.page_count,
    file_name: doc.file_name, created_by_name: doc.created_by_name, created_at: doc.created_at, sent_at: doc.sent_at, completed_at: doc.completed_at,
    signers: signers.map(publicSigner),
    fields: fields.map((f) => ({ ...f, x: Number(f.x), y: Number(f.y), w: Number(f.w), h: Number(f.h), required: !!f.required })),
    events,
  });
});

// Save a draft: title, message, the signers with their levels, and the fields.
// Signers and fields are sent whole; a field points at its signer by position in the list.
router.put('/:id', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  if (doc.status !== 'draft') return res.status(409).json({ error: 'This document was already sent and can no longer be changed' });
  const title = str(req.body?.title, 190) || doc.title;
  const message = String(req.body?.message ?? '').trim().slice(0, 2000) || null;
  const rawSigners = Array.isArray(req.body?.signers) ? req.body.signers.slice(0, MAX_SIGNERS) : [];
  const signers = [];
  for (const s of rawSigners) {
    const name = str(s?.name, 120), email = str(s?.email, 190).toLowerCase();
    if (!name || !isEmail(email)) return res.status(400).json({ error: 'Every signer needs a name and a valid email address' });
    if (signers.some((x) => x.email === email)) return res.status(400).json({ error: `${email} is listed twice` });
    signers.push({ name, email, level: Math.min(20, Math.max(1, parseInt(s?.level, 10) || 1)) });
  }
  const rawFields = Array.isArray(req.body?.fields) ? req.body.fields.slice(0, MAX_FIELDS) : [];
  const fields = [];
  for (const f of rawFields) {
    const who = parseInt(f?.signer, 10), page = parseInt(f?.page, 10);
    const x = frac(f?.x), y = frac(f?.y), w = frac(f?.w), h = frac(f?.h);
    if (!FIELD_TYPES.includes(f?.type) || !signers[who] || !(page >= 1 && page <= doc.page_count) || [x, y, w, h].includes(null) || w < 0.01 || h < 0.005) continue;
    fields.push({ signer: who, type: f.type, page, x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y), required: f.required === false ? 0 : 1, label: str(f?.label, 80) || null });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('UPDATE sign_documents SET title = ?, message = ? WHERE id = ?', [title, message, doc.id]);
    await conn.query('DELETE FROM sign_fields WHERE document_id = ?', [doc.id]);
    await conn.query('DELETE FROM sign_signers WHERE document_id = ?', [doc.id]);
    const ids = [];
    for (const s of signers) {
      const [r] = await conn.query('INSERT INTO sign_signers (document_id, level, name, email, token) VALUES (?, ?, ?, ?, ?)', [doc.id, s.level, s.name, s.email, newToken()]);
      ids.push(r.insertId);
    }
    for (const f of fields) {
      await conn.query('INSERT INTO sign_fields (document_id, signer_id, type, page, x, y, w, h, required, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [doc.id, ids[f.signer], f.type, f.page, f.x, f.y, f.w, f.h, f.required, f.label]);
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  res.json({ ok: true, signers: signers.length, fields: fields.length });
});

router.post('/:id/send', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  if (doc.status !== 'draft') return res.status(409).json({ error: 'This document was already sent' });
  const [signers] = await pool.query('SELECT id, name, email, level FROM sign_signers WHERE document_id = ? ORDER BY level, id', [doc.id]);
  if (!signers.length) return res.status(400).json({ error: 'Add at least one signer' });
  const [sigs] = await pool.query("SELECT DISTINCT signer_id FROM sign_fields WHERE document_id = ? AND type = 'signature'", [doc.id]);
  const missing = signers.filter((s) => !sigs.some((f) => f.signer_id === s.id));
  if (missing.length) return res.status(400).json({ error: `Place a signature field for ${missing.map((s) => s.name).join(', ')}` });
  // someone with an account in this organisation finds the document under "My documents"
  await pool.query(
    `UPDATE sign_signers s LEFT JOIN users u ON u.email = s.email AND u.company_id = ? AND u.deleted_at IS NULL AND u.is_active = 1
     SET s.user_id = u.id WHERE s.document_id = ?`, [doc.company_id, doc.id]);
  const first = Math.min(...signers.map((s) => s.level));
  await pool.query("UPDATE sign_documents SET status = 'sent', sent_at = NOW(), current_level = ? WHERE id = ?", [first, doc.id]);
  logEvent(doc.id, 'sent', { detail: `Sent to ${signers.length} signer(s)`, actor: req.user.name || req.user.email, ip: clientIp(req) });
  const [[fresh]] = await pool.query('SELECT * FROM sign_documents WHERE id = ?', [doc.id]);
  await inviteLevel(fresh);
  audit(req.user, 'document_sent', `Document "${doc.title}" sent for signature to ${signers.length} signer(s)`);
  res.json({ ok: true });
});

// Remind whoever has been asked and has not signed yet (at most once an hour each)
router.post('/:id/remind', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  if (doc.status !== 'sent') return res.status(409).json({ error: 'Nobody is waiting to sign this document' });
  const [signers] = await pool.query(
    "SELECT id, name, email, token FROM sign_signers WHERE document_id = ? AND level = ? AND status = 'notified' AND (reminded_at IS NULL OR reminded_at < DATE_SUB(NOW(), INTERVAL 1 HOUR))",
    [doc.id, doc.current_level]);
  for (const s of signers) {
    await pool.query('UPDATE sign_signers SET reminded_at = NOW() WHERE id = ?', [s.id]);
    await sendMail({ companyId: doc.company_id, to: s.email, subject: `Reminder: please sign "${doc.title}"`,
      body: `Hello ${s.name},\n\nThis is a reminder that "${doc.title}" is waiting for your signature.\n\n${signLink(s.token)}\n` });
    logEvent(doc.id, 'reminded', { signerId: s.id, detail: `Reminder sent to ${s.name}`, actor: req.user.name || req.user.email });
  }
  res.json({ ok: true, reminded: signers.length });
});

router.post('/:id/cancel', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  if (doc.status !== 'sent') return res.status(409).json({ error: 'Only a document that is out for signature can be cancelled' });
  await pool.query("UPDATE sign_documents SET status = 'cancelled', current_level = NULL WHERE id = ?", [doc.id]);
  logEvent(doc.id, 'cancelled', { detail: 'Cancelled by the sender', actor: req.user.name || req.user.email, ip: clientIp(req) });
  audit(req.user, 'document_cancelled', `Document "${doc.title}" cancelled`);
  res.json({ ok: true });
});

// Drafts and cancelled or declined documents can be removed; a completed one is a record and stays
router.delete('/:id', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  if (doc.status === 'sent') return res.status(409).json({ error: 'Cancel the document before deleting it' });
  if (doc.status === 'completed') return res.status(409).json({ error: 'A fully signed document cannot be deleted' });
  await pool.query('UPDATE sign_documents SET deleted_at = NOW() WHERE id = ?', [doc.id]);
  if (doc.status === 'draft') await deleteUpload(doc.file_path);
  audit(req.user, 'document_deleted', `Document "${doc.title}" deleted`);
  res.json({ ok: true });
});

function sendPdf(res, rel, name) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  fs.createReadStream(uploadPath(rel)).on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'File not found' }); }).pipe(res);
}
router.get('/:id/file', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (doc) sendPdf(res, doc.file_path, `${safeName(doc.title)}.pdf`);
});
router.get('/:id/signed', sender, async (req, res) => {
  const doc = await loadDoc(req, res);
  if (!doc) return;
  if (!doc.signed_path) return res.status(404).json({ error: 'This document is not fully signed yet' });
  sendPdf(res, doc.signed_path, `${safeName(doc.title)}-signed.pdf`);
});

export default router;
