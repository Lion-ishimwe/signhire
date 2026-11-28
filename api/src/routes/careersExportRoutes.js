// The candidate record: export applicants to Excel with the columns and
// filters the user chose, and let staff complete a candidate's details.
import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { staff } from '../careers/access.js';
import { exportOptions, buildExport, detailFields, saveDetails } from '../careers/export.js';

const router = Router();
const json = (v) => { if (!v) return {}; if (typeof v === 'object') return v; try { return JSON.parse(v) || {}; } catch { return {}; } };

// ---- which columns exist, and whether the application form asks for them
router.get('/applicants/export-options', requireAuth, staff, async (req, res) => {
  res.json(await exportOptions(req.user.company_id));
});

// ---- the spreadsheet. columns: comma-separated keys; filters: scope, job_id, client_id, stage_id, from, to, q
router.get('/applicants/export', requireAuth, staff, async (req, res) => {
  const columns = String(req.query.columns || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
  let out;
  try { out = await buildExport(req.user.company_id, { columns, filters: req.query }); }
  catch (e) { if (!e.status) throw e; return res.status(e.status).json({ error: e.message }); }
  audit(req.user, 'applicants_exported', `Candidates exported to Excel: ${out.rows} row(s), ${out.columns} column(s)`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="candidates-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Export-Rows', String(out.rows));
  res.send(out.buffer);
});

async function loadApplicant(req, res) {
  const [[a]] = await pool.query('SELECT id, name, email, answers, record FROM applicants WHERE id = ? AND company_id = ?', [req.params.id, req.user.company_id]);
  if (!a) res.status(404).json({ error: 'Applicant not found' });
  return a;
}
// ---- a candidate's details: what they answered (staff may complete it) and the staff's own record
router.get('/applicants/:id/details', requireAuth, staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (a) res.json({ fields: detailFields(), answers: json(a.answers), record: json(a.record) });
});
router.put('/applicants/:id/details', requireAuth, staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const saved = await saveDetails(a, req.body);
  audit(req.user, 'applicant_details', `Details of ${a.name} (${a.email}) updated`);
  res.json({ fields: detailFields(), ...saved });
});

export default router;
