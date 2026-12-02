// Public endpoints of the start page (no sign-in).
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { pool } from '../db.js';
import { sendMail, L } from '../mailer.js';

const router = Router();

// A person writes once or twice; a script writes hundreds of times
const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many messages from this connection. Please try again later.' },
});

const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const oneLine = (v, n) => clean(v, n).replace(/[\r\n]+/g, ' ');

// Where "Contact us" messages go: CONTACT_EMAIL, or else the platform owner
async function contactAddress() {
  const set = String(process.env.CONTACT_EMAIL || '').trim();
  if (set) return set;
  const [[owner]] = await pool.query("SELECT email FROM users WHERE role = 'superadmin' AND is_active = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1");
  return owner?.email || null;
}

// Contact form of the start page. The message is emailed to the platform's
// contact address and kept in the mail outbox like every other email.
router.post('/contact', contactLimiter, async (req, res) => {
  // "website" is a field people never see: only a script fills it in. Answer as if it worked.
  if (clean(req.body?.website, 200)) return res.status(201).json({ ok: true });

  const name = oneLine(req.body?.name, 120);
  const email = oneLine(req.body?.email, 190).toLowerCase();
  const organization = oneLine(req.body?.organization, 150);
  const message = clean(req.body?.message, 4000);
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address' });
  if (message.length < 10) return res.status(400).json({ error: 'Please write a short message' });

  const to = await contactAddress();
  if (!to) return res.status(503).json({ error: 'Messages cannot be received yet. Please try again later.' });

  await sendMail({
    to,
    subject: L(`Signhire contact: ${name}${organization ? ` (${organization})` : ''}`, `Contact Signhire : ${name}${organization ? ` (${organization})` : ''}`),
    body: L(`A message from the Signhire start page.\n\nName: ${name}\nEmail: ${email}\nOrganisation: ${organization || 'not given'}\n\n${message}\n\nReply directly to ${email}.`,
      `Un message envoyé depuis la page d'accueil de Signhire.\n\nNom : ${name}\nE-mail : ${email}\nOrganisation : ${organization || 'non précisée'}\n\n${message}\n\nRépondez directement à ${email}.`),
  });
  res.status(201).json({ ok: true });
});

export default router;
