#!/usr/bin/env node
// Send an operational email (backup failure, health report, restore drill)
// using the API's own SMTP settings from its .env. Runs from root's cron.
//
//   node notify-mail.js "Subject" "Body text"
//   node notify-mail.js "Subject" @/path/to/body.txt
//
// Recipient: ALERT_EMAIL in .env, falling back to SMTP_USER.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const apiDir = process.env.SIGNHIRE_API_DIR
  || (fs.existsSync('/opt/signhire/current/api') ? '/opt/signhire/current/api' : '/opt/signhire/api');
const require = createRequire(path.join(apiDir, 'package.json'));
require('dotenv').config({ path: path.join(apiDir, '.env'), quiet: true });
const nodemailer = require('nodemailer');

const [subject, bodyArg] = process.argv.slice(2);
if (!subject) { console.error('usage: notify-mail.js "Subject" "Body" | @file'); process.exit(2); }
const body = bodyArg?.startsWith('@') ? fs.readFileSync(bodyArg.slice(1), 'utf8') : (bodyArg || '');
const to = process.env.ALERT_EMAIL || process.env.SMTP_USER;
if (!process.env.SMTP_HOST || !to) { console.error('SMTP not configured or no ALERT_EMAIL; message was:\n' + subject + '\n' + body); process.exit(1); }

const transport = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_SECURE === 'true',
  auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
});
try {
  await transport.sendMail({ from: process.env.SMTP_FROM || 'no-reply@signhire.local', to, subject: `[Signhire] ${subject}`, text: body });
  console.log(`notified ${to}: ${subject}`);
} catch (e) {
  console.error('notify failed:', e.message);
  process.exit(1);
}
