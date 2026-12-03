// Careers → pipeline: the company's stages (Settings → Career → Pipeline),
// a position's board (candidates grouped by stage) and stage moves.
// Mounted at /api/careers next to the main careers router.
import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth } from '../auth.js';
import { staff, adminOnly, str } from '../careers/access.js';
import { autoOffer, autoContract } from '../careers/offers.js';
import { assignOptions, assignToApplicant, ASSIGNS } from '../careers/assign.js';
import { ensureStages, listStages, moveApplicant, notifyStageChange, KINDS, KEY_FLAGS, DEFAULT_DROP_REASONS, OTHER_REASON, listDropReasons } from '../careers/pipeline.js';
import { templateOf } from '../careers/emailTemplates.js';

const router = Router();
// Sign-in is checked per route: this router shares /api/careers with the public pages

router.get('/stages', requireAuth, staff, async (req, res) => {
  res.json(await ensureStages(req.user.company_id));
});

// Replace the whole list (order = array order). Rules: 2 to 15 stages, exactly
// one hired and one rejected stage, at least one open stage, unique names.
// A stage that still holds candidates cannot be removed.
router.put('/stages', requireAuth, staff, adminOnly, async (req, res) => {
  const input = Array.isArray(req.body?.stages) ? req.body.stages.slice(0, 15) : [];
  const clean = input.map((s) => ({ id: s.id ? Number(s.id) : null, name: str(s.name, 40), kind: KINDS.includes(s.kind) ? s.kind : 'open', color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color.toLowerCase() : null, creates_account: s.kind === 'open' && s.creates_account ? 1 : 0, key_guests: s.kind !== 'rejected' && s.key_guests ? 1 : 0, key_interview: s.kind !== 'rejected' && s.key_interview ? 1 : 0, key_offer: s.kind !== 'rejected' && s.key_offer ? 1 : 0, notify_drop: s.kind === 'open' && s.notify_drop ? 1 : 0,
    enter_template_id: Number(s.enter_template_id) > 0 ? Number(s.enter_template_id) : null, drop_template_id: s.kind === 'open' && Number(s.drop_template_id) > 0 ? Number(s.drop_template_id) : null })).filter((s) => s.name);
  // a template must be one of the organisation's own; anything else is dropped quietly
  const [mine] = await pool.query('SELECT id FROM email_templates WHERE company_id = ?', [req.user.company_id]);
  const owned = new Set(mine.map((t) => t.id));
  for (const st of clean) { if (!owned.has(st.enter_template_id)) st.enter_template_id = null; if (!owned.has(st.drop_template_id)) st.drop_template_id = null; }
  // each key milestone marks one stage at most: the first one flagged wins
  for (const k of KEY_FLAGS) { let seen = false; for (const st of clean) { if (!st[k]) continue; if (seen) st[k] = 0; seen = true; } }
  if (clean.length < 2) return res.status(400).json({ error: 'At least two stages are needed' });
  if (clean.filter((s) => s.kind === 'hired').length !== 1 || clean.filter((s) => s.kind === 'rejected').length !== 1) return res.status(400).json({ error: 'Exactly one "Hired" stage and one "Rejected" stage are required' });
  if (!clean.some((s) => s.kind === 'open')) return res.status(400).json({ error: 'At least one open stage is required' });
  if (new Set(clean.map((s) => s.name.toLowerCase())).size !== clean.length) return res.status(400).json({ error: 'Stage names must be unique' });
  const current = await ensureStages(req.user.company_id);
  const keep = new Set(clean.map((s) => s.id).filter(Boolean));
  for (const s of current) {
    if (keep.has(s.id)) continue;
    const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM applicants WHERE stage_id = ?', [s.id]);
    if (n.n) return res.status(409).json({ error: `"${s.name}" still holds ${n.n} candidate${n.n === 1 ? '' : 's'}: move them before removing the stage` });
  }
  for (const s of current) if (!keep.has(s.id)) await pool.query('DELETE FROM pipeline_stages WHERE id = ?', [s.id]);
  // the two final stages always close the pipeline: Hired, then Rejected
  const rank = { open: 0, hired: 1, rejected: 2 };
  clean.sort((a, b) => rank[a.kind] - rank[b.kind]); // stable: ordinary stages keep the order they were sent in
  for (const [i, s] of clean.entries()) {
    if (s.id && current.some((c) => c.id === s.id)) await pool.query('UPDATE pipeline_stages SET name = ?, kind = ?, position = ?, color = ?, creates_account = ?, key_guests = ?, key_interview = ?, key_offer = ?, notify_drop = ?, enter_template_id = ?, drop_template_id = ? WHERE id = ? AND company_id = ?', [s.name, s.kind, i, s.color, s.creates_account, s.key_guests, s.key_interview, s.key_offer, s.notify_drop, s.enter_template_id, s.drop_template_id, s.id, req.user.company_id]);
    else await pool.query('INSERT INTO pipeline_stages (company_id, name, kind, position, color, creates_account, key_guests, key_interview, key_offer, notify_drop, enter_template_id, drop_template_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [req.user.company_id, s.name, s.kind, i, s.color, s.creates_account, s.key_guests, s.key_interview, s.key_offer, s.notify_drop, s.enter_template_id, s.drop_template_id]);
  }
  audit(req.user, 'pipeline_updated', `Pipeline stages: ${clean.map((s) => s.name).join(' → ')}`);
  res.json(await listStages(req.user.company_id));
});

// What can be assigned when a candidate enters a stage that asks for an exam or a psychometric assessment
router.get('/assign-options', requireAuth, staff, async (req, res) => {
  if (!ASSIGNS.includes(req.query.kind)) return res.status(400).json({ error: 'Unknown kind' });
  res.json(await assignOptions(req.user.company_id, req.query.kind));
});

// The board of one position: stages with their candidates, plus counters
router.get('/jobs/:id/board', requireAuth, staff, async (req, res) => {
  const [[job]] = await pool.query(
    `SELECT j.id, j.client_id, j.title, j.department, j.location, j.employment_type, j.description, j.closes_at, j.status, j.created_at, j.guest_from_stage_id,
            cl.name AS client_name, cl.is_default AS client_is_default
     FROM jobs j LEFT JOIN clients cl ON cl.id = j.client_id WHERE j.id = ? AND j.company_id = ? AND j.deleted_at IS NULL`, [req.params.id, req.user.company_id]
  );
  if (!job) return res.status(404).json({ error: 'Position not found' });
  const stages = await ensureStages(req.user.company_id);
  const [rows] = await pool.query(
    `SELECT a.id, a.name, a.email, a.phone, a.status, a.stage_id, a.stage_changed_at, a.applied_at, cu.id AS candidate_user_id, a.drop_reason, a.cv_name, a.answers, a.note, a.ai_score, a.ai_status,
            (SELECT MAX(ps.position) FROM applicant_stage_history h JOIN pipeline_stages ps ON ps.id = h.to_stage_id WHERE h.applicant_id = a.id AND ps.kind = 'open') AS reached_position
     FROM applicants a LEFT JOIN users cu ON cu.id = a.candidate_user_id AND cu.deleted_at IS NULL WHERE a.job_id = ? ORDER BY a.stage_changed_at DESC, a.applied_at DESC`, [job.id]
  );
  const cards = rows.map((r) => {
    let ans = {}; try { ans = JSON.parse(r.answers || '{}'); } catch { /* none */ }
    const { answers, ...rest } = r;
    return { ...rest, headline: [ans.current_position, ans.current_company].filter(Boolean).join(' @ ') || null };
  });
  const byStage = Object.fromEntries(stages.map((s) => [s.id, []]));
  for (const c of cards) (byStage[c.stage_id] || (byStage[stages[0].id] = byStage[stages[0].id] || [])).push(c);
  const counters = { hired: 0, dropped: 0, in_pipeline: 0, interviewed: null, offered: null };
  // milestones (Settings → Career → Pipeline → Key stages): a candidate counts once they reached that
  // stage or a later one, now or in the past; hired candidates count for every milestone
  const keyStage = (k) => stages.find((s) => s[k]);
  const reachedBy = (c, st, key) => st?.kind === 'hired' || (key && Math.max(st?.kind === 'open' ? st.position : -1, c.reached_position ?? -1) >= key.position);
  const interview = keyStage('key_interview'), offer = keyStage('key_offer');
  if (interview) counters.interviewed = 0;
  if (offer) counters.offered = 0;
  for (const c of cards) {
    const st = stages.find((s) => s.id === c.stage_id);
    if (st?.kind === 'hired') counters.hired++; else if (st?.kind === 'rejected') counters.dropped++; else counters.in_pipeline++;
    if (interview && reachedBy(c, st, interview)) counters.interviewed++;
    if (offer && reachedBy(c, st, offer)) counters.offered++;
  }
  res.json({ job, stages: stages.map((s) => ({ ...s, candidates: byStage[s.id] || [] })), counters, total: cards.length });
});

router.put('/applicants/:id/stage', requireAuth, staff, async (req, res) => {
  const [[a]] = await pool.query('SELECT a.*, j.title AS job_title FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.id = ? AND a.company_id = ?', [req.params.id, req.user.company_id]);
  if (!a) return res.status(404).json({ error: 'Applicant not found' });
  let r;
  try { r = await moveApplicant({ applicant: a, stageId: req.body?.stage_id, user: req.user, note: req.body?.note, dropReason: req.body?.drop_reason }); }
  catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  // the applicant hears about a real move, when the organisation switched that on
  // entering the Offer stage of a position with an offer letter: it is sent by itself
  const offer = a.stage_id !== r.stage.id ? await autoOffer({ applicant: a, stage: r.stage, user: req.user, ip: String(req.ip || '').slice(0, 64) }).catch((e) => { console.error('automatic offer failed:', e.message); return { warning: 'The offer letter could not be sent. Make the offer from the candidate.' }; }) : null;
  if (offer?.sent) audit(req.user, 'offer_sent', `Offer letter sent to ${a.name} (${a.email}) on entering "${r.stage.name}"`);
  // moved to Hired, and the position's client has a contract template: the contract is sent by itself
  const contract = a.stage_id !== r.stage.id ? await autoContract({ applicant: a, stage: r.stage, user: req.user, ip: String(req.ip || '').slice(0, 64) }).catch((e) => { console.error('automatic contract failed:', e.message); return { warning: 'The contract could not be sent. Send it from the candidate (Make offer).' }; }) : null;
  if (contract?.sent) audit(req.user, 'contract_sent', `Contract sent to ${a.name} (${a.email}) on entering "${r.stage.name}"`);
  // (the offer email already tells them, so no second email about the stage)
  // dropped from a stage set to tell the candidate: the email goes out even when the general switch is off
  const cameFrom = r.stage.kind === 'rejected' && a.stage_id ? (await listStages(req.user.company_id)).find((s) => s.id === a.stage_id) : null;
  // which email: the template of the stage they were dropped from, else the template of the stage they enter, else the standard message
  const template = await templateOf(req.user.company_id, cameFrom?.drop_template_id || r.stage.enter_template_id).catch(() => null);
  const notified = a.stage_id !== r.stage.id && !offer?.sent && !contract?.sent && await notifyStageChange(a, r.stage, { force: !!cameFrom?.notify_drop, template }).catch((e) => { console.error('stage email not sent:', e.message); return false; });
  // the exam or psychometric assessment picked in the window of the board
  let assigned = null, assignWarning = null;
  const pick = r.stage.assigns === 'exam' ? req.body?.exam_id : r.stage.assigns === 'psychometric' ? req.body?.test_id : null;
  if (pick) {
    try {
      assigned = await assignToApplicant({ applicantId: a.id, companyId: req.user.company_id, user: req.user, kind: r.stage.assigns, itemId: Number(pick), normGroupId: req.body?.norm_group_id });
      if (!assigned.already) audit(req.user, r.stage.assigns === 'exam' ? 'exam_assigned' : 'psych_invited', `${assigned.title} assigned to ${a.name} (${a.email}) on entering "${r.stage.name}"`);
    } catch (e) { assignWarning = e.status === 400 ? e.message : 'It could not be assigned. Assign it from the exam or the assessment.'; if (e.status !== 400) console.error('assign on move failed:', e.message); }
  }
  audit(req.user, 'applicant_stage', `${a.name} (${a.email}) → ${r.stage.name}${a.job_title ? ` for ${a.job_title}` : ''}${r.stage.kind === 'rejected' && req.body?.drop_reason ? ` (${String(req.body.drop_reason).slice(0, 80)})` : ''}`);
  res.json({ ok: true, assigned: assigned ? { kind: assigned.kind, title: assigned.title, already: !!assigned.already } : null, assign_warning: assignWarning, stage_id: r.stage.id, stage_name: r.stage.name, stage_kind: r.stage.kind, status: r.status, account_created: !!r.account?.created, account_restored: !!r.account?.restored, account_linked: !!r.account?.linked, account_warning: r.account_warning || null, candidate_notified: !!notified, offer_sent: !!offer?.sent, offer_document_id: offer?.document_id || null, offer_warning: offer?.warning || null,
    contract_sent: !!contract?.sent, contract_document_id: contract?.document_id || null, contract_warning: contract?.warning || null });
});

// ---- drop reasons: the built-in defaults plus the organisation's own
router.get('/drop-reasons', requireAuth, staff, async (req, res) => {
  res.json(await listDropReasons(req.user.company_id));
});

// A new reason must differ from every default and existing custom one (case-insensitive)
async function reasonClash(companyId, label, exceptId = 0) {
  const low = label.toLowerCase();
  if (low === OTHER_REASON.toLowerCase() || DEFAULT_DROP_REASONS.some((d) => d.toLowerCase() === low)) return 'This reason is already one of the defaults';
  const [[dup]] = await pool.query('SELECT id FROM drop_reasons WHERE company_id = ? AND LOWER(label) = ? AND id <> ? LIMIT 1', [companyId, low, exceptId]);
  return dup ? 'This reason already exists' : null;
}

router.post('/drop-reasons', requireAuth, staff, adminOnly, async (req, res) => {
  const label = str(req.body?.label, 120);
  if (!label) return res.status(400).json({ error: 'A reason is needed' });
  const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM drop_reasons WHERE company_id = ?', [req.user.company_id]);
  if (n.n >= 50) return res.status(400).json({ error: 'At most 50 custom reasons' });
  const clash = await reasonClash(req.user.company_id, label);
  if (clash) return res.status(409).json({ error: clash });
  const [r] = await pool.query('INSERT INTO drop_reasons (company_id, label, position, created_by) VALUES (?, ?, ?, ?)', [req.user.company_id, label, n.n, req.user.id]);
  audit(req.user, 'drop_reason_added', `Drop reason added: ${label}`);
  res.status(201).json({ id: r.insertId, label });
});

router.put('/drop-reasons/:id', requireAuth, staff, adminOnly, async (req, res) => {
  const id = Number(req.params.id);
  const [[cur]] = await pool.query('SELECT id, label FROM drop_reasons WHERE id = ? AND company_id = ?', [id, req.user.company_id]);
  if (!cur) return res.status(404).json({ error: 'Reason not found' });
  const label = str(req.body?.label, 120);
  if (!label) return res.status(400).json({ error: 'A reason is needed' });
  const clash = await reasonClash(req.user.company_id, label, id);
  if (clash) return res.status(409).json({ error: clash });
  await pool.query('UPDATE drop_reasons SET label = ? WHERE id = ?', [label, id]);
  if (label !== cur.label) audit(req.user, 'drop_reason_updated', `Drop reason "${cur.label}" renamed to "${label}"`);
  res.json({ id, label });
});

// Removing a reason never touches candidates already dropped with it (the text stays on them)
router.delete('/drop-reasons/:id', requireAuth, staff, adminOnly, async (req, res) => {
  const [[cur]] = await pool.query('SELECT id, label FROM drop_reasons WHERE id = ? AND company_id = ?', [Number(req.params.id), req.user.company_id]);
  if (!cur) return res.status(404).json({ error: 'Reason not found' });
  await pool.query('DELETE FROM drop_reasons WHERE id = ?', [cur.id]);
  audit(req.user, 'drop_reason_removed', `Drop reason removed: ${cur.label}`);
  res.json({ ok: true });
});

export default router;
