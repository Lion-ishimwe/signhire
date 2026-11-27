// Offers on an applicant (Careers + Documents): choose a document template,
// give the salary and the start date, and a draft document is prepared with the
// candidate as its signer. It is reviewed and sent from Docs like any other.
import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { staff } from '../careers/access.js';
import { canSend } from '../documents/core.js';
import { createOffer, offersOfApplicant } from '../careers/offers.js';

const router = Router();
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);

async function loadApplicant(req, res) {
  const [[a]] = await pool.query(
    'SELECT a.*, j.title AS job_title FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.id = ? AND a.company_id = ?', [req.params.id, req.user.company_id]);
  if (!a) res.status(404).json({ error: 'Applicant not found' });
  return a;
}

// What the "Make offer" dialog needs: may I send documents, and the templates to choose from.
// A template can carry an offer when it has a signer left open for the candidate.
router.get('/offer-options', requireAuth, staff, async (req, res) => {
  const can = await canSend(req.user);
  if (!can) return res.json({ can_send: false, templates: [] });
  const [rows] = await pool.query(
    `SELECT d.id, d.title, d.page_count,
            (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id AND (s.email IS NULL OR s.email = '')) AS open_signers,
            (SELECT GROUP_CONCAT(DISTINCT f.fill) FROM sign_fields f WHERE f.document_id = d.id AND f.fill IS NOT NULL) AS fills
     FROM sign_documents d WHERE d.company_id = ? AND d.deleted_at IS NULL AND d.is_template = 1 ORDER BY d.title`, [req.user.company_id]);
  res.json({ can_send: true, templates: rows.map((t) => ({ ...t, fills: t.fills ? t.fills.split(',') : [] })) });
});

router.get('/applicants/:id/offers', requireAuth, staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (a) res.json(await offersOfApplicant(a.id));
});

router.post('/applicants/:id/offers', requireAuth, staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  if (!(await canSend(req.user))) return res.status(403).json({ error: 'You do not have access to Documents, which offers are sent with' });
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.start_date || '') && !Number.isNaN(Date.parse(req.body.start_date)) ? req.body.start_date : null;
  try {
    const made = await createOffer({
      user: req.user, applicant: a, templateId: parseInt(req.body?.template_id, 10) || 0,
      salary: str(req.body?.salary, 120), startDate, title: str(req.body?.title, 190),
    });
    audit(req.user, 'offer_created', `Offer prepared for ${a.name} (${a.email})${a.job_title ? ` for "${a.job_title}"` : ''}`);
    res.status(201).json(made);
  } catch (e) {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  }
});

export default router;
