// Payroll (People), step 2: a month of pay. Start the month, adjust a line for
// that month only, send it to the approvers, and lock it. An approved month is
// never worked out again: a correction goes into the next month.
//
// Two routers: `runs` is behind the payroll permission; `payslips` is what every
// employee reaches, and it only ever returns their own payslips of approved months.
import { Router } from 'express';
import { ZipArchive } from 'archiver';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { L } from '../mailer.js';
import { notifyUser } from '../notify.js';
import { moduleEnabled, payrollEnabled, day, str, employeeOfUser } from '../people/core.js';
import { canPayroll, cleanPay, components } from '../payroll/store.js';
import { periodOf, firstDay, approvers, payrollUsers, listRuns, loadRun, linesOf, lineOf, createRun, refreshRun, recordedPay, plannedDues, saveLine, missingFor } from '../payroll/runs.js';
import { cleanLineDues, closeSettled, plannedFor } from '../payroll/dues.js';
import { bankWorkbook } from '../payroll/reports.js';
import { payslipBuffer, payslipFile, runWorkbook, monthName, safeName } from '../payroll/payslip.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } };
const who = (req) => req.user.name || req.user.email || null;
const month = (run) => L(monthName(run.period, 'en'), monthName(run.period, 'fr'));
// the language of a file: asked for, or the reader's own
async function langOf(req) {
  if (['en', 'fr'].includes(req.query.lang)) return req.query.lang;
  const [[u]] = await pool.query('SELECT language FROM users WHERE id = ?', [req.user.id]);
  return u?.language === 'fr' ? 'fr' : 'en';
}
async function companyOf(companyId) {
  const [[c]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [companyId]);
  return c || { name: '', logo: null };
}
const sendPdf = (res, name, buffer) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.send(buffer);
};

// =====================================================================
// The runs (payroll permission)
// =====================================================================
export const runs = Router();
runs.use(requireAuth);
runs.use(async (req, res, next) => {
  if (!req.user.company_id || !(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  if (!(await payrollEnabled(req.user.company_id))) return res.status(403).json({ error: 'Payroll is not enabled for your organisation' });
  if (!(await canPayroll(req.user))) return res.status(403).json({ error: 'You do not have access to Payroll' });
  next();
});

async function runOf(req) {
  const run = await loadRun(req.user.company_id, req.params.id);
  if (!run) throw fail(404, 'That payroll was not found');
  return run;
}
const draftOnly = (run) => { if (run.status !== 'draft') throw fail(409, run.status === 'approved' ? 'This payroll is approved and locked. A correction goes into the next month.' : 'This payroll is with its approvers. Take it back first to change it.'); };
// the approver whose turn it is, when the run is waiting
const turnOf = (run) => (run.status === 'pending' ? run.approvers[run.step] || null : null);
async function view(req, run) {
  const turn = turnOf(run);
  return { run: { ...run, rules: undefined, month: monthName(run.period, await langOf(req)) }, lines: await linesOf(run.id),
    missing: run.status === 'draft' ? await missingFor(run) : [], components: run.status === 'draft' ? await components(run.company_id) : [],
    approvers: run.status === 'draft' ? (await approvers(run.company_id)).map((u) => ({ user_id: u.id, name: u.name })) : run.approvers,
    turn: turn ? { user_id: turn.user_id, name: turn.name } : null, mine: !!turn && turn.user_id === req.user.id };
}

runs.get('/', wrap(async (req, res) => res.json({ runs: await listRuns(req.user.company_id), me: req.user.id })));

runs.post('/', wrap(async (req, res) => {
  const period = periodOf(req.body?.period);
  if (!period) throw fail(400, 'Choose the month to pay');
  if (period < '2000-01' || period > '2100-12') throw fail(400, 'The month is not a sensible one');
  const payDate = req.body?.pay_date ? day(req.body.pay_date) : null;
  if (req.body?.pay_date && !payDate) throw fail(400, 'The pay date is not a date');
  const id = await createRun(req.user, period, payDate);
  audit(req.user, 'payroll_run_started', `Payroll of ${period} started`);
  res.status(201).json(await view(req, await loadRun(req.user.company_id, id)));
}));

runs.get('/:id', wrap(async (req, res) => res.json(await view(req, await runOf(req)))));

// the pay date of a draft
runs.put('/:id', wrap(async (req, res) => {
  const run = await runOf(req); draftOnly(run);
  const payDate = req.body?.pay_date ? day(req.body.pay_date) : null;
  if (req.body?.pay_date && !payDate) throw fail(400, 'The pay date is not a date');
  await pool.query('UPDATE payroll_runs SET pay_date = ?, updated_at = NOW() WHERE id = ?', [payDate, run.id]);
  res.json(await view(req, await runOf(req)));
}));

// work the draft out again from today's records
runs.post('/:id/refresh', wrap(async (req, res) => {
  const run = await runOf(req); draftOnly(run);
  await refreshRun(run);
  audit(req.user, 'payroll_run_refreshed', `Payroll of ${run.period} worked out again`);
  res.json(await view(req, await runOf(req)));
}));

runs.delete('/:id', wrap(async (req, res) => {
  const run = await runOf(req); draftOnly(run);
  await pool.query('DELETE FROM payroll_runs WHERE id = ? AND status = ?', [run.id, 'draft']);
  audit(req.user, 'payroll_run_removed', `Draft payroll of ${run.period} removed`);
  res.json({ ok: true });
}));

// One line, for this month only: leave the person out or bring them in, pay different amounts (a part month,
// an advance to take back, a one-off allowance), or go back to the pay on their record.
runs.put('/:id/lines/:lineId', wrap(async (req, res) => {
  const run = await runOf(req); draftOnly(run);
  const line = await lineOf(run.id, req.params.lineId);
  if (!line) throw fail(404, 'That person is not in this payroll');
  const b = req.body || {};
  const included = b.included === undefined ? line.included : b.included === true;
  let pay = null, dues = null, adjusted = line.adjusted, note = b.note === undefined ? line.note : str(b.note, 300) || null;
  if (b.reset === true) {
    pay = await recordedPay(run, line.employee_id);
    if (!pay) throw fail(409, `${line.name} has no pay on record for this month any more`);
    dues = await plannedDues(run, line.employee_id);
    adjusted = false; note = null;
  } else if (b.base_salary !== undefined || b.items !== undefined || b.dues !== undefined) {
    const p = await cleanPay(run.company_id, { effective_from: firstDay(run.period), base_salary: b.base_salary ?? line.base_salary, items: b.items ?? line.items });
    pay = { base_salary: p.base_salary, items: p.items };
    // this month's share of an advance or a refund: less, more (within what is left), or nothing
    if (b.dues !== undefined) dues = cleanLineDues(line.dues, b.dues);
    adjusted = true;
  }
  await saveLine(run, line, { pay, dues, adjusted, included, note });
  // the amounts stay out of the audit log
  audit(req.user, 'payroll_line_changed', `Payroll of ${run.period}: ${line.name} ${b.reset === true ? 'put back to the pay on record' : pay ? 'adjusted for this month' : included ? 'included' : 'left out'}`);
  res.json(await view(req, await runOf(req)));
}));

// ---- approval
async function tellEmployees(run) {
  const [rows] = await pool.query('SELECT e.user_id FROM payroll_run_lines l JOIN employees e ON e.id = l.employee_id WHERE l.run_id = ? AND l.included = 1 AND e.user_id IS NOT NULL AND e.deleted_at IS NULL', [run.id]);
  const m = month(run);
  for (const r of rows) {
    await notifyUser(r.user_id, 'payslip_ready', { subject: L(`Your payslip of ${m.en} is ready`, `Votre bulletin de paie de ${m.fr} est prêt`),
      body: L(`Your payslip of ${m.en} is ready. You can read and download it under My payslips.`, `Votre bulletin de paie de ${m.fr} est prêt. Vous pouvez le consulter et le télécharger dans Mes bulletins de paie.`),
      link: '/my/payslips', companyId: run.company_id }).catch((e) => console.error('payslip notice failed:', e.message));
  }
}
// The last approval (or a submission with nobody to approve it): the month is locked and the payslips go out
async function lock(req, run, chain) {
  const [r] = await pool.query("UPDATE payroll_runs SET status = 'approved', approvers = ?, step = ?, approved_at = NOW(), updated_at = NOW() WHERE id = ? AND status <> 'approved'", [JSON.stringify(chain), chain.length, run.id]);
  if (!r.affectedRows) throw fail(409, 'This payroll was already approved');
  audit(req.user, 'payroll_run_approved', `Payroll of ${run.period} approved and locked`);
  await closeSettled(run.company_id); // advances fully paid back, reimbursements paid
  const m = month(run), by = run.submitted_by || req.user.id;
  if (by !== req.user.id) await notifyUser(by, 'payroll_decided', { subject: L(`Payroll of ${m.en} approved`, `Paie de ${m.fr} approuvée`),
    body: L(`The payroll of ${m.en} is approved and locked. The payslips are available to the employees.`, `La paie de ${m.fr} est approuvée et verrouillée. Les bulletins sont à la disposition des employés.`), link: `/people/payroll/runs/${run.id}`, companyId: run.company_id }).catch(() => {});
  // the payslip notices go out after the answer: a large organisation is many emails
  tellEmployees(run).catch((e) => console.error('payslip notices failed:', e.message));
}
const askApprover = (run, a, from) => { const m = month(run); return notifyUser(a.user_id, 'payroll_to_approve', { subject: L(`Payroll of ${m.en} to approve`, `Paie de ${m.fr} à approuver`),
  body: L(`${from} sent you the payroll of ${m.en} to approve.`, `${from} vous a envoyé la paie de ${m.fr} pour approbation.`), link: `/people/payroll/runs/${run.id}`, companyId: run.company_id }).catch(() => {}); };

runs.post('/:id/submit', wrap(async (req, res) => {
  const run = await runOf(req); draftOnly(run);
  const lines = (await linesOf(run.id)).filter((l) => l.included);
  if (!lines.length) throw fail(400, 'Nobody is included in this payroll');
  const bad = lines.filter((l) => l.calc.negative);
  if (bad.length) throw fail(400, `${bad.map((l) => l.name).slice(0, 5).join(', ')}: the deductions are more than the net salary. Correct ${bad.length === 1 ? 'this line' : 'these lines'} first.`);
  // an advance or a refund that was closed, cancelled or changed since the draft was prepared must not go through as it was
  const plan = await plannedFor(run.company_id, run.id, run.period);
  const stale = lines.some((l) => l.dues.some((d) => { const now = (plan.get(l.employee_id) || []).find((x) => x.due_id === d.due_id); return d.amount > 0 && (!now || d.amount > now.left); }));
  if (stale) throw fail(409, 'An advance or a reimbursement changed since this draft was prepared. Use "Work out again", then send it.');
  const chain = (await approvers(run.company_id)).map((u) => ({ user_id: u.id, name: u.name, decision: null, at: null }));
  await pool.query('UPDATE payroll_runs SET submitted_by = ?, submitted_by_name = ?, submitted_at = NOW(), declined_by_name = NULL, declined_reason = NULL, declined_at = NULL WHERE id = ?', [req.user.id, who(req), run.id]);
  if (!chain.length) await lock(req, { ...run, submitted_by: req.user.id }, chain);
  else {
    const [r] = await pool.query("UPDATE payroll_runs SET status = 'pending', approvers = ?, step = 0, updated_at = NOW() WHERE id = ? AND status = 'draft'", [JSON.stringify(chain), run.id]);
    if (!r.affectedRows) throw fail(409, 'This payroll was already sent');
    audit(req.user, 'payroll_run_submitted', `Payroll of ${run.period} sent for approval`);
    await askApprover(run, chain[0], who(req));
  }
  res.json(await view(req, await runOf(req)));
}));

// only the approver whose turn it is
function myTurn(req, run) {
  if (run.status !== 'pending') throw fail(409, 'This payroll is not waiting for approval');
  const turn = turnOf(run);
  if (!turn || turn.user_id !== req.user.id) throw fail(403, turn ? `This payroll is waiting for ${turn.name}` : 'This payroll is not waiting for you');
  return turn;
}
runs.post('/:id/approve', wrap(async (req, res) => {
  const run = await runOf(req); myTurn(req, run);
  const chain = run.approvers.map((a, i) => (i === run.step ? { ...a, decision: 'approved', at: new Date().toISOString() } : a));
  if (run.step + 1 >= chain.length) await lock(req, run, chain);
  else {
    const [r] = await pool.query("UPDATE payroll_runs SET approvers = ?, step = ?, updated_at = NOW() WHERE id = ? AND status = 'pending' AND step = ?", [JSON.stringify(chain), run.step + 1, run.id, run.step]);
    if (!r.affectedRows) throw fail(409, 'This payroll was already answered');
    audit(req.user, 'payroll_run_step_approved', `Payroll of ${run.period} approved (${run.step + 1} of ${chain.length})`);
    await askApprover(run, chain[run.step + 1], run.submitted_by_name || who(req));
  }
  res.json(await view(req, await runOf(req)));
}));
runs.post('/:id/decline', wrap(async (req, res) => {
  const run = await runOf(req); myTurn(req, run);
  const reason = str(req.body?.reason, 500);
  if (reason.length < 3) throw fail(400, 'Say what has to be corrected');
  const [r] = await pool.query("UPDATE payroll_runs SET status = 'draft', step = 0, declined_by_name = ?, declined_reason = ?, declined_at = NOW(), updated_at = NOW() WHERE id = ? AND status = 'pending' AND step = ?", [who(req), reason, run.id, run.step]);
  if (!r.affectedRows) throw fail(409, 'This payroll was already answered');
  audit(req.user, 'payroll_run_declined', `Payroll of ${run.period} sent back for correction`);
  const m = month(run);
  if (run.submitted_by && run.submitted_by !== req.user.id) await notifyUser(run.submitted_by, 'payroll_decided', { subject: L(`Payroll of ${m.en} sent back`, `Paie de ${m.fr} renvoyée`),
    body: L(`${who(req)} sent the payroll of ${m.en} back for correction: ${reason}`, `${who(req)} a renvoyé la paie de ${m.fr} pour correction : ${reason}`), link: `/people/payroll/runs/${run.id}`, companyId: run.company_id }).catch(() => {});
  res.json(await view(req, await runOf(req)));
}));
// take a payroll back from its approvers to change it
runs.post('/:id/withdraw', wrap(async (req, res) => {
  const run = await runOf(req);
  if (run.status !== 'pending') throw fail(409, run.status === 'approved' ? 'This payroll is approved and locked. A correction goes into the next month.' : 'This payroll is not with its approvers');
  const [r] = await pool.query("UPDATE payroll_runs SET status = 'draft', step = 0, updated_at = NOW() WHERE id = ? AND status = 'pending'", [run.id]);
  if (!r.affectedRows) throw fail(409, 'This payroll was already answered');
  audit(req.user, 'payroll_run_withdrawn', `Payroll of ${run.period} taken back from approval`);
  res.json(await view(req, await runOf(req)));
}));

// ---- files
runs.get('/:id/export', wrap(async (req, res) => {
  const run = await runOf(req);
  const wb = runWorkbook({ company: await companyOf(run.company_id), run, lines: await linesOf(run.id) });
  audit(req.user, 'payroll_run_exported', `Payroll of ${run.period} exported`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="payroll-${run.period}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));
// who is paid how much and where: the list for the bank or the mobile money operator
runs.get('/:id/payments', wrap(async (req, res) => {
  const run = await runOf(req);
  const wb = bankWorkbook(await companyOf(run.company_id), run, await linesOf(run.id));
  audit(req.user, 'payroll_payments_exported', `Payment list of ${run.period} exported`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="payments-${run.period}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));
// a payslip of any line; before approval it is marked as a draft
runs.get('/:id/lines/:lineId/payslip', wrap(async (req, res) => {
  const run = await runOf(req);
  const line = await lineOf(run.id, req.params.lineId);
  if (!line) throw fail(404, 'That person is not in this payroll');
  sendPdf(res, payslipFile(run, line), await payslipBuffer({ company: await companyOf(run.company_id), run, line }, await langOf(req)));
}));
// every payslip of an approved month, in one file
runs.get('/:id/payslips', wrap(async (req, res) => {
  const run = await runOf(req);
  if (run.status !== 'approved') throw fail(409, 'The payslips are ready once the payroll is approved');
  const lines = (await linesOf(run.id)).filter((l) => l.included);
  const company = await companyOf(run.company_id), lang = await langOf(req);
  audit(req.user, 'payroll_payslips_downloaded', `Payslips of ${run.period} downloaded`);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="payslips-${run.period}.zip"`);
  const archive = new ZipArchive({ zlib: { level: 6 } });
  archive.on('error', (e) => { console.error('payslips zip failed:', e.message); res.destroy(e); });
  archive.pipe(res);
  const used = new Set();
  for (const line of lines) {
    let name = payslipFile(run, line);
    if (used.has(name)) name = name.replace(/\.pdf$/, ` ${line.id}.pdf`);
    used.add(name);
    archive.append(await payslipBuffer({ company, run, line }, lang), { name });
  }
  archive.finalize();
}));

// =====================================================================
// My payslips (every employee): only their own, only of approved months
// =====================================================================
export const payslips = Router();
payslips.use(requireAuth);
payslips.use(async (req, res, next) => {
  if (!req.user.company_id || !(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'The People module is not enabled for your organisation' });
  if (!(await payrollEnabled(req.user.company_id))) return res.status(403).json({ error: 'Payroll is not enabled for your organisation' });
  const e = await employeeOfUser(req.user.id);
  if (!e || e.company_id !== req.user.company_id) return res.status(403).json({ error: 'Payslips are for employees' });
  req.employee = e;
  next();
});
const MINE = `SELECT l.id, r.id AS run_id, r.period, DATE_FORMAT(r.pay_date, '%Y-%m-%d') AS pay_date, l.calc FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id
  WHERE l.employee_id = ? AND r.company_id = ? AND r.status = 'approved' AND l.included = 1`;
payslips.get('/', wrap(async (req, res) => {
  const [rows] = await pool.query(`${MINE} ORDER BY r.period DESC LIMIT 240`, [req.employee.id, req.user.company_id]);
  const lang = await langOf(req);
  res.json({ payslips: rows.map((p) => { const c = typeof p.calc === 'string' ? JSON.parse(p.calc) : p.calc; return { id: p.id, period: p.period, month: monthName(p.period, lang), pay_date: p.pay_date, gross: c.gross, withheld: c.total_statutory, net_pay: c.net_pay }; }) });
}));
payslips.get('/:lineId/pdf', wrap(async (req, res) => {
  const [[mine]] = await pool.query(`${MINE} AND l.id = ?`, [req.employee.id, req.user.company_id, req.params.lineId]);
  if (!mine) throw fail(404, 'That payslip was not found');
  const run = await loadRun(req.user.company_id, mine.run_id);
  const line = await lineOf(run.id, mine.id);
  sendPdf(res, `Payslip ${run.period} - ${safeName(line.name)}.pdf`, await payslipBuffer({ company: await companyOf(run.company_id), run, line }, await langOf(req)));
}));

// ---- who approves (Settings, Payroll). Mounted on the payroll router's own gate.
export async function approverSettings(companyId) {
  return { approvers: (await approvers(companyId)).map((u) => u.id), people: await payrollUsers(companyId) };
}
export async function saveApprovers(req) {
  const people = await payrollUsers(req.user.company_id);
  const ids = [];
  for (const v of Array.isArray(req.body?.approvers) ? req.body.approvers.slice(0, 5) : []) {
    const u = people.find((p) => p.id === Number(v));
    if (!u) throw fail(400, 'An approver must be someone who has access to Payroll');
    if (!ids.includes(u.id)) ids.push(u.id);
  }
  await pool.query('UPDATE companies SET payroll_approvers = ? WHERE id = ?', [JSON.stringify(ids), req.user.company_id]);
  audit(req.user, 'payroll_approvers_saved', ids.length ? `Payroll approvers set: ${ids.map((id) => people.find((p) => p.id === id).name).join(', ')}` : 'Payroll approvers removed: a payroll is locked by the person who prepares it');
  return approverSettings(req.user.company_id);
}
