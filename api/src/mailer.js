import nodemailer from 'nodemailer';
import { pool } from './db.js';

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

// attachments: nodemailer attachment objects ({ filename, path, contentType }); only sent, never stored
export async function sendMail({ companyId = null, to, subject, body, attachments = [] }) {
  const [r] = await pool.query(
    'INSERT INTO mail_outbox (company_id, to_email, subject, body) VALUES (?, ?, ?, ?)',
    [companyId, to, subject, body]
  );
  if (!transport) return { id: r.insertId, delivered: false };
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM || 'no-reply@signhire.local',
      to, subject, text: body,
      ...(attachments.length ? { attachments } : {}),
    });
    await pool.query("UPDATE mail_outbox SET status = 'sent' WHERE id = ?", [r.insertId]);
    return { id: r.insertId, delivered: true };
  } catch (e) {
    await pool.query("UPDATE mail_outbox SET status = 'failed' WHERE id = ?", [r.insertId]);
    console.error('Mail send failed:', e.message);
    return { id: r.insertId, delivered: false };
  }
}
