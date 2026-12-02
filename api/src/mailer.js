import nodemailer from 'nodemailer';
import { pool } from './db.js';
import { renderEmail, buttonsAsText } from './emailTemplate.js';

// Public URL of the web app — used in every email link. MUST be set in
// production or candidates receive localhost links.
export const APP_URL = (process.env.APP_URL || 'http://localhost:5350').replace(/\/$/, '');

// Every email is stored in mail_outbox. If SMTP_HOST is configured, it is also
// actually sent; otherwise it stays visible in the in-app outbox (dev mode).
let transport = null;
if (process.env.SMTP_HOST) {
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
  });
}

const FROM = () => process.env.SMTP_FROM || 'no-reply@signhire.local';
// What the superadmin sees under Email: is sending set up, and with which account (never the password)
export const mailStatus = () => ({
  configured: !!transport, host: process.env.SMTP_HOST || null, port: Number(process.env.SMTP_PORT || 587), secure: process.env.SMTP_SECURE === 'true',
  user: process.env.SMTP_USER || null, has_password: !!process.env.SMTP_PASS, from: FROM(), app_url: APP_URL,
});
// Sign in to the mail server without sending anything: resolves, or throws with the server's reason
export async function verifyMail() {
  if (!transport) throw new Error('Email sending is not set up on this server (SMTP_HOST is empty)');
  await transport.verify();
}
// A reason a person can act on, from what the mail server answered
export function mailReason(e) {
  const m = String(e?.message || e || '');
  if (/Username and Password not accepted|BadCredentials|535/i.test(m)) return 'The mail server refused the sign-in. For Gmail, use an App password (not the normal password) and check the address.';
  if (/Application-specific password required|534/i.test(m)) return 'This Gmail account needs an App password: turn on 2-Step Verification, then create one.';
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return 'The mail server could not be found. Check SMTP_HOST and the internet connection.';
  if (/ETIMEDOUT|ECONNREFUSED|ECONNRESET|Greeting never received/i.test(m)) return 'The mail server did not answer. Check SMTP_PORT and SMTP_SECURE (465 with true, or 587 with false), and that the network allows it.';
  if (/Daily user sending (quota|limit)|550 5\.4\.5/i.test(m)) return 'The daily sending limit of this mail account was reached. It resets within 24 hours.';
  return m.slice(0, 280) || 'The email could not be sent';
}

// ---- languages
// A text is either a plain string or an object made with L(english, french).
// sendMail picks the recipient's language: the one saved on their account, and for
// people without an account the default language of the organisation. English otherwise.
export const LANGS = ['en', 'fr'];
export const L = (en, fr) => ({ en, fr });
const isL = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && ('en' in v || 'fr' in v);
export const pick = (v, lang = 'en') => (isL(v) ? (v[lang] ?? v.en ?? v.fr ?? '') : v);
// '2026-12-07' as people write it: "7 December 2026" / "7 décembre 2026"
export const niceDate = (d, lang = 'en') => {
  const day = d instanceof Date ? d : new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? `${d}T00:00:00Z` : d);
  return Number.isNaN(day.getTime()) ? String(d ?? '') : day.toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};
// The same date in both languages, as a text for sendMail
export const LDate = (d) => L(niceDate(d, 'en'), niceDate(d, 'fr'));
export async function languageFor(email, companyId = null) {
  const to = String(email || '').trim().toLowerCase();
  if (to) {
    const [users] = await pool.query('SELECT language, company_id FROM users WHERE email = ? AND deleted_at IS NULL ORDER BY is_active DESC, id LIMIT 5', [to]);
    const u = users.find((x) => companyId && x.company_id === companyId) || users[0];
    if (u && LANGS.includes(u.language)) return u.language;
  }
  if (companyId) {
    const [[c]] = await pool.query('SELECT language FROM companies WHERE id = ?', [companyId]);
    if (c && LANGS.includes(c.language)) return c.language;
  }
  return 'en';
}

async function organizationOf(companyId) {
  if (!companyId) return '';
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);
  return c?.name || '';
}
// attachments: nodemailer attachment objects ({ filename, path, contentType }); only sent, never stored.
// buttons: [{ label, url, kind }] shown as buttons in the message (and as "label: address" lines in the plain text).
// What is stored in the outbox is the plain text, buttons included, so an email can be read and sent again.
// lang: give it when the caller already knows the recipient's language; otherwise it is looked up.
export async function sendMail({ companyId = null, to, subject, body, attachments = [], buttons = [], lang = null }) {
  lang = LANGS.includes(lang) ? lang : await languageFor(to, companyId).catch(() => 'en');
  subject = pick(subject, lang); body = pick(body, lang);
  buttons = (buttons || []).map((b) => (b ? { ...b, label: pick(b.label, lang) } : b));
  const links = buttonsAsText(buttons);
  const text = links ? `${body}\n\n${links}` : body;
  const [r] = await pool.query(
    'INSERT INTO mail_outbox (company_id, to_email, subject, body) VALUES (?, ?, ?, ?)',
    [companyId, to, subject, text]
  );
  if (!transport) return { id: r.insertId, delivered: false };
  try {
    await transport.sendMail({
      from: FROM(),
      to, subject, text,
      html: renderEmail({ subject, body, buttons, organization: await organizationOf(companyId), lang }),
      ...(attachments.length ? { attachments } : {}),
    });
    await pool.query("UPDATE mail_outbox SET status = 'sent', error = NULL WHERE id = ?", [r.insertId]);
    return { id: r.insertId, delivered: true };
  } catch (e) {
    await pool.query("UPDATE mail_outbox SET status = 'failed', error = ? WHERE id = ?", [mailReason(e), r.insertId]);
    console.error('Mail send failed:', e.message);
    return { id: r.insertId, delivered: false, error: mailReason(e) };
  }
}

// Send again an email that was only stored (sending was not set up yet) or that failed.
// Attachments are not kept, so a resent email goes without them.
export async function resendMail(id) {
  const [[m]] = await pool.query('SELECT id, company_id, to_email, subject, body, status FROM mail_outbox WHERE id = ?', [id]);
  if (!m) throw Object.assign(new Error('Email not found'), { status: 404 });
  if (m.status === 'sent') throw Object.assign(new Error('This email was already sent'), { status: 409 });
  if (!transport) throw Object.assign(new Error('Email sending is not set up on this server'), { status: 409 });
  try {
    await transport.sendMail({ from: FROM(), to: m.to_email, subject: m.subject, text: m.body, html: renderEmail({ subject: m.subject, body: m.body, organization: await organizationOf(m.company_id), lang: await languageFor(m.to_email, m.company_id).catch(() => 'en') }) });
    await pool.query("UPDATE mail_outbox SET status = 'sent', error = NULL WHERE id = ?", [m.id]);
    return { delivered: true };
  } catch (e) {
    await pool.query("UPDATE mail_outbox SET status = 'failed', error = ? WHERE id = ?", [mailReason(e), m.id]);
    return { delivered: false, error: mailReason(e) };
  }
}
