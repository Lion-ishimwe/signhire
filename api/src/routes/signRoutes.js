// Signing a document through its private link (/sign/<token>).
//
// The link identifies the signer. Before the document is shown they must prove
// they are that person: either they are signed in to the Signhire account that
// carries the same email address, or they type a one-time code sent to that
// address. Either way they receive a short-lived signing session.
import { Router } from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { uploadPath } from '../uploads.js';
import { advance, logEvent, clientIp, publicSigner, safeName } from '../documents/core.js';
import { notifyUser } from '../notify.js';

const router = Router();
const SECRET = process.env.JWT_SECRET;
// RELAY_MINUTES: a code that the sender passes on by hand needs more time than one read from an inbox
const CODE_MINUTES = 10, RELAY_MINUTES = 30, CODE_TRIES = 5, RESEND_SECONDS = 60, SESSION = '2h';
const MAX_IMAGE = 400_000; // characters of a signature image (data URL)

const limiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: 40,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.params.token || '').slice(0, 48)}`,
  standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

const hashCode = (signerId, code) => crypto.createHash('sha256').update(`${signerId}:${code}:${SECRET}`).digest('hex');
const maskEmail = (e) => String(e).replace(/^(.)(.*)(@.*)$/, (m, a, b, c) => a + '*'.repeat(Math.min(6, Math.max(2, b.length))) + c);

async function load(req, res) {
  const token = String(req.params.token || '');
  if (!/^[a-f0-9]{48}$/.test(token)) { res.status(404).json({ error: 'This signing link is not valid' }); return null; }
  const [[s]] = await pool.query('SELECT * FROM sign_signers WHERE token = ?', [token]);
  if (!s) { res.status(404).json({ error: 'This signing link is not valid' }); return null; }
  const [[doc]] = await pool.query('SELECT * FROM sign_documents WHERE id = ? AND deleted_at IS NULL', [s.document_id]);
  if (!doc || doc.status === 'draft' || doc.is_template) { res.status(404).json({ error: 'This document is no longer available' }); return null; }
  return { s, doc };
}
// where this signer stands
function stateOf(s, doc) {
  if (doc.status === 'cancelled') return 'cancelled';
  if (doc.status === 'declined') return 'declined';
  if (doc.status === 'completed') return 'completed';
  if (s.status === 'signed') return 'signed';
  return doc.current_level === s.level && s.status === 'notified' ? 'ready' : 'waiting';
}
const sessionFor = (s) => jwt.sign({ sid: s.id, v: 'sign' }, SECRET, { expiresIn: SESSION });
function hasSession(req, s) {
  const raw = req.headers['x-sign-session'];
  if (!raw) return false;
  try { const p = jwt.verify(String(raw), SECRET); return p.v === 'sign' && p.sid === s.id; } catch { return false; }
}
const needSession = (req, res, s) => { if (hasSession(req, s)) return true; res.status(401).json({ error: 'Please confirm your identity first', need_code: true }); return false; };

// ---- what the page shows before identity is confirmed: no document content
router.get('/:token', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  const { s, doc } = x;
  const [[org]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [doc.company_id]);
  res.json({
    state: stateOf(s, doc),
    document: { title: doc.title, sent_by: doc.created_by_name, organization: org?.name || 'Signhire', logo: org?.logo || null, sent_at: doc.sent_at, completed_at: doc.completed_at },
    signer: { name: s.name, email: maskEmail(s.email), level: s.level, has_account: !!s.user_id },
    verified: hasSession(req, s),
  });
});

// ---- identity, way 1: signed in to the account with the same email address
router.post('/:token/session', requireAuth, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  const [[u]] = await pool.query('SELECT email FROM users WHERE id = ?', [req.user.id]);
  if (x.s.user_id !== req.user.id && String(u?.email || '').toLowerCase() !== x.s.email) {
    return res.status(403).json({ error: 'This document was sent to a different person' });
  }
  if (!x.s.verified_by) await pool.query("UPDATE sign_signers SET verified_by = 'account' WHERE id = ?", [x.s.id]);
  res.json({ session: sessionFor(x.s) });
});

// ---- identity, way 2: a one-time code sent to the signer's email address
router.post('/:token/code', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  const { s, doc } = x;
  // a signer who has a Signhire account signs in to it instead (the code is for people without an account)
  if (s.user_id) {
    const [[acct]] = await pool.query('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL AND is_active = 1', [s.user_id]);
    if (acct) return res.status(403).json({ error: 'Sign in to your Signhire account to sign this document', need_login: true });
  }
  if (s.code_sent_at && Date.now() - new Date(s.code_sent_at).getTime() < RESEND_SECONDS * 1000) {
    return res.status(429).json({ error: 'A code was just sent. Please wait a minute before asking for another one.' });
  }
  // The code is not sent to the signer. It goes to the person who sent the document, who gives it to
  // the signer themselves (by phone, in person): holding the link alone is not enough to sign.
  // Only when there is no sender to ask (their account is gone, or they are this very signer) does the
  // code go to the signer's own email.
  const [[sender]] = doc.created_by ? await pool.query('SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL AND is_active = 1', [doc.created_by]) : [[]];
  const relay = !!sender?.email && sender.email.toLowerCase() !== String(s.email).toLowerCase();
  const minutes = relay ? RELAY_MINUTES : CODE_MINUTES;
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await pool.query('UPDATE sign_signers SET code_hash = ?, code_expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE), code_sent_at = NOW(), code_attempts = 0 WHERE id = ?',
    [hashCode(s.id, code), minutes, s.id]);
  if (relay) {
    // A document sent in support mode was really sent by a platform owner: they get the code too
    const people = [sender];
    if (doc.sent_by_support) {
      const [[owner]] = await pool.query("SELECT id, name, email FROM users WHERE id = ? AND role = 'superadmin' AND deleted_at IS NULL AND is_active = 1", [doc.sent_by_support]);
      const taken = [sender.email, s.email].map((e) => String(e).toLowerCase());
      if (owner?.email && !taken.includes(owner.email.toLowerCase())) people.push(owner);
    }
    for (const p of people) {
      await sendMail({
        companyId: doc.company_id, to: p.email,
        subject: L(`${code} is the code for ${s.name} to sign "${doc.title}"`, `${code} est le code permettant à ${s.name} de signer « ${doc.title} »`),
        body: L(`Hello ${p.name || ''},\n\n${s.name} (${s.email}) has opened "${doc.title}" and needs this code before they can read and sign it:\n\n${code}\n\nGive it to them yourself, by phone or in person, once you are sure it is really them. It is valid for ${minutes} minutes.\n\nIf you were not expecting ${s.name} to sign now, do not share the code.\n`,
          `Bonjour ${p.name || ''},\n\n${s.name} (${s.email}) a ouvert « ${doc.title} » et a besoin de ce code à usage unique avant de pouvoir le lire et le signer :\n\n${code}\n\nCommuniquez-le-lui vous-même, par téléphone ou en personne, une fois que vous êtes certain(e) qu'il s'agit bien de cette personne. Il est valable ${minutes} minutes.\n\nSi vous ne vous attendiez pas à ce que ${s.name} signe maintenant, ne partagez pas le code.\n`),
      });
    }
    logEvent(doc.id, 'code_sent', { signerId: s.id, detail: `A one-time code for ${s.name} was sent to the sender, ${sender.name || maskEmail(sender.email)}`, ip: clientIp(req) });
    return res.json({ ok: true, via: 'sender', sent_to: sender.name || doc.created_by_name || 'the sender', minutes });
  }
  await sendMail({
    companyId: doc.company_id, to: s.email,
    subject: L(`${code} is the code for ${s.name} to sign "${doc.title}"`, `${code} est le code permettant à ${s.name} de signer « ${doc.title} »`),
    body: L(`Hello ${s.name},\n\nYour code to open "${doc.title}" is:\n\n${code}\n\nIt is valid for ${minutes} minutes. If you did not ask for it, you can ignore this email.\n`,
      `Bonjour ${s.name},\n\nVotre code à usage unique pour ouvrir « ${doc.title} » est :\n\n${code}\n\nIl est valable ${minutes} minutes. Si vous ne l'avez pas demandé, vous pouvez ignorer cet e-mail.\n`),
  });
  logEvent(doc.id, 'code_sent', { signerId: s.id, detail: `A one-time code was sent to ${maskEmail(s.email)}`, ip: clientIp(req) });
  res.json({ ok: true, via: 'email', sent_to: maskEmail(s.email), minutes });
});

router.post('/:token/verify', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x) return;
  const { s, doc } = x;
  const code = String(req.body?.code || '').replace(/\D/g, '');
  if (!s.code_hash || !s.code_expires_at || new Date(s.code_expires_at) < new Date()) return res.status(400).json({ error: 'This code has expired. Ask for a new one.' });
  if (s.code_attempts >= CODE_TRIES) return res.status(429).json({ error: 'Too many wrong codes. Ask for a new one.' });
  if (code.length !== 6 || !crypto.timingSafeEqual(Buffer.from(hashCode(s.id, code)), Buffer.from(s.code_hash))) {
    await pool.query('UPDATE sign_signers SET code_attempts = code_attempts + 1 WHERE id = ?', [s.id]);
    return res.status(400).json({ error: 'That code is not correct' });
  }
  await pool.query("UPDATE sign_signers SET code_hash = NULL, code_expires_at = NULL, code_attempts = 0, verified_by = COALESCE(verified_by, 'email_code') WHERE id = ?", [s.id]);
  logEvent(doc.id, 'verified', { signerId: s.id, detail: `${s.name} entered the one-time code`, ip: clientIp(req) });
  res.json({ session: sessionFor(s) });
});

// ---- with a signing session: the document itself
router.get('/:token/content', async (req, res) => {
  const x = await load(req, res);
  if (!x || !needSession(req, res, x.s)) return;
  const { s, doc } = x;
  const [signers] = await pool.query('SELECT * FROM sign_signers WHERE document_id = ? ORDER BY level, id', [doc.id]);
  const [fields] = await pool.query('SELECT id, signer_id, type, page, x, y, w, h, required, label, value, fill FROM sign_fields WHERE document_id = ? ORDER BY page, y, x', [doc.id]);
  if (!s.viewed_at) {
    await pool.query('UPDATE sign_signers SET viewed_at = NOW() WHERE id = ?', [s.id]);
    logEvent(doc.id, 'viewed', { signerId: s.id, detail: `${s.name} opened the document`, ip: clientIp(req) });
  }
  res.json({
    state: stateOf(s, doc),
    document: { title: doc.title, message: doc.message, page_count: doc.page_count, status: doc.status, signed_ready: !!doc.signed_path, sent_by: doc.created_by_name },
    me: { id: s.id, name: s.name, level: s.level },
    // the other signers: who and whether they have signed, never their links or signatures
    signers: signers.map((p) => ({ ...publicSigner(p), email: p.id === s.id ? p.email : maskEmail(p.email), me: p.id === s.id })),
    fields: fields.map((f) => ({
      id: f.id, mine: f.signer_id === s.id, signer_id: f.signer_id, type: f.type, page: f.page,
      x: Number(f.x), y: Number(f.y), w: Number(f.w), h: Number(f.h), required: !!f.required, label: f.label,
      // filled in by the sender: shown to every signer as part of the document, nobody types in it
      ...(f.fill && f.value ? { locked: true, value: f.value } : {}),
    })),
  });
});

function sendPdf(res, rel, name) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  fs.createReadStream(uploadPath(rel)).on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'File not found' }); }).pipe(res);
}
router.get('/:token/file', async (req, res) => {
  const x = await load(req, res);
  if (!x || !needSession(req, res, x.s)) return;
  sendPdf(res, x.doc.file_path, `${safeName(x.doc.title)}.pdf`);
});
router.get('/:token/signed', async (req, res) => {
  const x = await load(req, res);
  if (!x || !needSession(req, res, x.s)) return;
  if (!x.doc.signed_path) return res.status(404).json({ error: 'This document is not fully signed yet' });
  sendPdf(res, x.doc.signed_path, `${safeName(x.doc.title)}-signed.pdf`);
});

const isPng = (v) => typeof v === 'string' && v.startsWith('data:image/png;base64,') && v.length > 200 && v.length <= MAX_IMAGE;

router.post('/:token/sign', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x || !needSession(req, res, x.s)) return;
  const { s, doc } = x;
  const state = stateOf(s, doc);
  if (state !== 'ready') {
    return res.status(409).json({ error: state === 'waiting' ? 'It is not your turn to sign yet' : state === 'signed' ? 'You have already signed this document' : 'This document can no longer be signed' });
  }
  if (req.body?.consent !== true) return res.status(400).json({ error: 'Please confirm that you agree to sign electronically' });
  const [fields] = await pool.query('SELECT id, type, required, fill, value FROM sign_fields WHERE document_id = ? AND signer_id = ?', [doc.id, s.id]);
  const signature = req.body?.signature, initials = req.body?.initials;
  // The signer may move and resize their own signature and initials on the page
  // (never to another page, never someone else's field). Values are fractions of the page.
  const moved = [];
  const boxes = req.body?.boxes && typeof req.body.boxes === 'object' ? req.body.boxes : {};
  for (const f of fields.filter((f) => f.type === 'signature' || f.type === 'initials')) {
    const b = boxes[f.id];
    if (!b) continue;
    const n = ['x', 'y', 'w', 'h'].map((k) => Number(b[k]));
    if (n.some((v) => !Number.isFinite(v))) continue;
    const w = Math.min(0.9, Math.max(0.04, n[2])), h = Math.min(0.4, Math.max(0.015, n[3]));
    moved.push([Math.min(1 - w, Math.max(0, n[0])), Math.min(1 - h, Math.max(0, n[1])), w, h, f.id]);
  }
  if (!isPng(signature)) return res.status(400).json({ error: 'Please add your signature' });
  const needsInitials = fields.some((f) => f.type === 'initials' && f.required);
  if (needsInitials && !isPng(initials)) return res.status(400).json({ error: 'Please add your initials' });
  const values = req.body?.values && typeof req.body.values === 'object' ? req.body.values : {};
  const texts = [];
  for (const f of fields.filter((f) => f.type === 'text' && !(f.fill && f.value))) {
    const v = String(values[f.id] ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 300);
    if (f.required && !v) return res.status(400).json({ error: 'Please fill in every required field' });
    texts.push([f.id, v]);
  }

  // one signature per signer, even if the button is pressed twice
  const [r] = await pool.query(
    "UPDATE sign_signers SET status = 'signed', signed_at = NOW(), signature = ?, initials = ?, ip = ?, user_agent = ? WHERE id = ? AND status = 'notified'",
    [signature, isPng(initials) ? initials : null, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 255), s.id]);
  if (!r.affectedRows) return res.status(409).json({ error: 'You have already signed this document' });
  for (const [id, v] of texts) await pool.query('UPDATE sign_fields SET value = ? WHERE id = ?', [v || null, id]);
  for (const m of moved) await pool.query('UPDATE sign_fields SET x = ?, y = ?, w = ?, h = ? WHERE id = ?', m);
  logEvent(doc.id, 'signed', { signerId: s.id, detail: `${s.name} signed (level ${s.level})`, actor: s.name, ip: clientIp(req) });
  // the sender follows progress (not for their own signature, and the last one is announced as "fully signed")
  if (doc.created_by && doc.created_by !== s.user_id) {
    notifyUser(doc.created_by, 'doc_signed', { subject: L(`${s.name} signed "${doc.title}"`, `${s.name} a signé « ${doc.title} »`), body: L(`${s.name} signed (level ${s.level}).`, `${s.name} a signé (niveau ${s.level}).`), link: `/documents/${doc.id}`, companyId: doc.company_id }).catch(() => {});
  }
  const after = await advance(doc.id);
  res.json({ ok: true, completed: after?.status === 'completed' });
});

router.post('/:token/decline', limiter, async (req, res) => {
  const x = await load(req, res);
  if (!x || !needSession(req, res, x.s)) return;
  const { s, doc } = x;
  if (stateOf(s, doc) !== 'ready') return res.status(409).json({ error: 'This document cannot be declined now' });
  const reason = String(req.body?.reason || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 500);
  if (reason.length < 3) return res.status(400).json({ error: 'Please say briefly why you are declining' });
  await pool.query("UPDATE sign_signers SET status = 'declined', declined_at = NOW(), decline_reason = ?, ip = ? WHERE id = ?", [reason, clientIp(req), s.id]);
  await pool.query("UPDATE sign_documents SET status = 'declined', current_level = NULL WHERE id = ?", [doc.id]);
  logEvent(doc.id, 'declined', { signerId: s.id, detail: `${s.name} declined to sign: ${reason}`, actor: s.name, ip: clientIp(req) });
  if (doc.created_by) {
    notifyUser(doc.created_by, 'doc_declined', {
      subject: L(`"${doc.title}" was declined`, `« ${doc.title} » a été refusé`), body: L(`${s.name} declined to sign. Reason given: ${reason}`, `${s.name} a refusé de signer. Motif indiqué : ${reason}`), link: `/documents/${doc.id}`, companyId: doc.company_id,
      emailBody: L(`Hello,\n\n${s.name} declined to sign "${doc.title}".\n\nReason given: ${reason}\n\nNobody else can sign it now. You can review it here:\n${APP_URL}/documents/${doc.id}\n`,
        `Bonjour,\n\n${s.name} a refusé de signer « ${doc.title} ».\n\nMotif indiqué : ${reason}\n\nPlus personne ne peut le signer désormais. Vous pouvez le consulter ici :\n${APP_URL}/documents/${doc.id}\n`),
    }).catch(() => {});
  }
  res.json({ ok: true });
});

export default router;
