// Offers on an applicant (Careers + Documents): choose a document template,
// give the salary and the start date, and a draft document is prepared with the
// candidate as its signer. It is reviewed and sent from Docs like any other.
import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { staff } from '../careers/access.js';
import { canSend } from '../documents/core.js';
import { createOffer, offersOfApplicant, offersOfJob, getOfferSetup, saveOfferSetup, clientOfferTemplate } from '../careers/offers.js';
import { assessmentsFor, summarise, documentsFor } from '../careers/profile.js';
import { ensureStages } from '../careers/pipeline.js';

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
    `SELECT d.id, d.title, d.page_count, d.client_id, d.template_kind AS kind, cl.name AS client_name,
            (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id AND (s.email IS NULL OR s.email = '')) AS open_signers,
            (SELECT GROUP_CONCAT(DISTINCT f.fill) FROM sign_fields f WHERE f.document_id = d.id AND f.fill IS NOT NULL) AS fills
     FROM sign_documents d LEFT JOIN clients cl ON cl.id = d.client_id WHERE d.company_id = ? AND d.deleted_at IS NULL AND d.is_template = 1 ORDER BY d.title`, [req.user.company_id]);
  // for one applicant: the templates of their position's client come first, its offer letter chosen
  let clientId = null, preferred = null;
  if (req.query.applicant_id) {
    const [[a]] = await pool.query('SELECT j.client_id FROM applicants a JOIN jobs j ON j.id = a.job_id WHERE a.id = ? AND a.company_id = ?', [req.query.applicant_id, req.user.company_id]);
    clientId = a?.client_id || null;
    preferred = (await clientOfferTemplate(clientId))?.id || null;
  }
  const templates = rows.map((t) => ({ ...t, fills: t.fills ? t.fills.split(',') : [] })).sort((x, y) => (y.client_id === clientId && !!clientId) - (x.client_id === clientId && !!clientId));
  res.json({ can_send: true, templates, client_id: clientId, preferred_template_id: preferred });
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

// ---- a position's offer letter: sent by itself when a candidate enters the Offer stage
async function loadJob(req, res) {
  const [[job]] = await pool.query('SELECT id, company_id, title FROM jobs WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [req.params.id, req.user.company_id]);
  if (!job) res.status(404).json({ error: 'Position not found' });
  return job;
}
router.get('/jobs/:id/offer-setup', requireAuth, staff, async (req, res) => {
  const job = await loadJob(req, res);
  if (job) res.json(await getOfferSetup(job.id));
});
router.put('/jobs/:id/offer-setup', requireAuth, staff, async (req, res) => {
  const job = await loadJob(req, res);
  if (!job) return;
  try {
    const saved = await saveOfferSetup(job, req.body);
    audit(req.user, 'job_offer_setup', `Position "${job.title}": offer letter ${saved.template_id ? 'set to be sent at the Offer stage' : 'removed'}`);
    res.json(saved);
  } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
});
// the team members who can sign for the company
router.get('/offer-signers', requireAuth, staff, async (req, res) => {
  const [rows] = await pool.query("SELECT id, name, email, role FROM users WHERE company_id = ? AND deleted_at IS NULL AND is_active = 1 AND role IN ('admin','assessor') ORDER BY name", [req.user.company_id]);
  res.json(rows);
});

// ---- the candidate profile: everything this person has done since applying
router.get('/applicants/:id/assessments', requireAuth, staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const [[u]] = a.candidate_user_id ? await pool.query('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', [a.candidate_user_id]) : [[]];
  const mine = u ? (await assessmentsFor(req.user.company_id, [u.id])).get(u.id) : { exams: [], interviews: [], insights: [] };
  res.json({ has_account: !!u, ...mine, summary: summarise(mine), offers: await offersOfApplicant(a.id), documents: await documentsFor(req.user.company_id, a.email) });
});

// ---- the candidates of a position side by side
router.get('/jobs/:id/compare', requireAuth, staff, async (req, res) => {
  const [[job]] = await pool.query('SELECT id, title FROM jobs WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [req.params.id, req.user.company_id]);
  if (!job) return res.status(404).json({ error: 'Position not found' });
  const stages = await ensureStages(req.user.company_id);
  const [rows] = await pool.query(
    `SELECT a.id, a.name, a.email, a.stage_id, a.ai_score, a.applied_at, a.drop_reason, cu.id AS user_id
     FROM applicants a LEFT JOIN users cu ON cu.id = a.candidate_user_id AND cu.deleted_at IS NULL WHERE a.job_id = ? AND a.company_id = ? ORDER BY a.name`, [job.id, req.user.company_id]);
  const done = await assessmentsFor(req.user.company_id, rows.filter((r) => r.user_id).map((r) => r.user_id));
  const offers = await offersOfJob(job.id);
  const none = { exams: [], interviews: [], insights: [] };
  res.json({
    job,
    rows: rows.map(({ user_id, ...r }) => {
      const st = stages.find((s) => s.id === r.stage_id);
      return { ...r, has_account: !!user_id, stage_name: st?.name || null, stage_kind: st?.kind || null, stage_position: st?.position ?? null,
        ...summarise(done.get(user_id) || none), offer_status: offers.get(r.id)?.status || null };
    }),
  });
});

export default router;
