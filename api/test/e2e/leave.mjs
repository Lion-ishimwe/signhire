// Leave (People, phase 2): settings, working days, requests and the approval
// chain, balances, adjustments, carried days, import and export.
import 'dotenv/config';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 420) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const L = '/people/leave';
const stamp = `${Date.now()}`.slice(-7);
const iso = (d) => d.toISOString().slice(0, 10);
const xlsxUrl = async (rows) => { const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('s'); rows.forEach((r) => ws.addRow(r)); return 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + Buffer.from(await wb.xlsx.writeBuffer()).toString('base64'); };
const sheetOf = async (path, token) => { const r = await fetch(B + path, { headers: { Authorization: `Bearer ${token}` } }); const wb = new ExcelJS.Workbook(); if (r.status === 200) await wb.xlsx.load(Buffer.from(await r.arrayBuffer())); return { status: r.status, wb }; };

// Mondays to work with: six consecutive weeks, all in the same year, starting at least a week from now
const base = new Date(); base.setUTCHours(0, 0, 0, 0); base.setUTCDate(base.getUTCDate() + 7 + ((8 - base.getUTCDay()) % 7));
const end6 = new Date(base); end6.setUTCDate(end6.getUTCDate() + 7 * 6 + 4);
if (end6.getUTCFullYear() !== base.getUTCFullYear()) { base.setTime(Date.UTC(end6.getUTCFullYear(), 0, 1)); base.setUTCDate(base.getUTCDate() + ((8 - base.getUTCDay()) % 7)); }
const dayOf = (week, weekday) => { const d = new Date(base); d.setUTCDate(d.getUTCDate() + week * 7 + weekday); return iso(d); }; // weekday 0 = Monday
const Y = base.getUTCFullYear(), NOW_Y = new Date().getUTCFullYear();
// 'who is out' looks 30 days ahead, and the year's figures count the current year: near the year end the test weeks fall outside both
const SOON = (new Date(dayOf(1, 0)) - Date.now()) / 86400000 <= 29, SAME_YEAR = Y === NOW_Y;

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const C = await login('candidate1@exam.local', 'cand1234');
const [[co]] = await pool.query("SELECT id, people_enabled, leave_settings FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: false } }, S);
ok('leave is part of People: off without it', (await j(`${L}/me`, {}, A)).status === 403);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: true } }, S);
await pool.query('UPDATE companies SET leave_settings = NULL WHERE id = ?', [co.id]);

// ---- three employees with accounts: a supervisor, an employee, an HR officer
const dep = (await j('/people/structure/departments', { method: 'POST', body: { name: `Ops ${stamp}` } }, A)).d;
async function employee(first, extra = {}) {
  const email = `${first.toLowerCase()}-${stamp}@test.invalid`;
  const e = (await j('/people/employees', { method: 'POST', body: { first_name: first, last_name: 'Leave', email, joining_date: `${NOW_Y - 2}-03-01`, ...extra } }, A)).d;
  const inv = (await j(`/people/employees/${e.id}/invite`, { method: 'POST' }, A)).d;
  const t0 = await login(email, inv.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: inv.temp_password, new_password: `Leave-${stamp}-Pass1` } }, t0);
  return { id: e.id, email, token: await login(email, `Leave-${stamp}-Pass1`) };
}
const boss = await employee('Boss', { department_id: dep.id });
const emp = await employee('Emma', { department_id: dep.id, supervisor_id: boss.id, work: { employee_group: 'Local' } });
const hana = await employee('Hana');

// ---- settings
let st = (await j(`${L}/settings`, {}, A)).d;
const type = (name) => st.types.find((t) => t.name === name);
ok('an organisation starts with editable leave types, a Monday to Friday week and no carry-over', st.types.length === 5 && type('Annual leave').days === 18 && type('Annual leave').carry_over === true && st.working_days.join() === '1,2,3,4,5' && st.carry.type === 'none', st.types.map((t) => t.name));
ok('settings are for HR', (await j(`${L}/settings`, {}, emp.token)).status === 403 && (await j(`${L}/settings`)).status === 401);
ok('a type needs a name and sensible days', (await j(`${L}/types`, { method: 'POST', body: { name: '', days: 2 } }, A)).status === 400 && (await j(`${L}/types`, { method: 'POST', body: { name: 'Odd', days: -1 } }, A)).status === 400 && (await j(`${L}/types`, { method: 'POST', body: { name: 'Annual leave', days: 20 } }, A)).status === 409);
const study = (await j(`${L}/types`, { method: 'POST', body: { name: 'Study leave', accrual: 'accrued', days: 2, frequency: 'month' } }, A)).d;
const expat = (await j(`${L}/types`, { method: 'POST', body: { name: 'Home leave', days: 10, employee_group: 'Expatriate' } }, A)).d;
const medical = (await j(`${L}/types`, { method: 'POST', body: { name: 'Medical leave', days: 10, needs_attachment: true } }, A)).d;
const scrap = (await j(`${L}/types`, { method: 'POST', body: { name: 'Scrap', days: 1 } }, A)).d;
ok('an unused type is deleted outright', (await j(`${L}/types/${scrap.id}`, { method: 'DELETE' }, A)).d.deactivated === false);
await j(`${L}/holidays`, { method: 'POST', body: { day: dayOf(0, 2), name: 'A public holiday' } }, A);
st = (await j(`${L}/settings`, {}, A)).d;
ok('types and holidays are saved', type('Study leave').frequency === 'month' && type('Home leave').employee_group === 'Expatriate' && st.holidays.some((h) => h.day === dayOf(0, 2)), st.holidays);
const d1 = (await j(`${L}/days?from=${dayOf(0, 0)}&to=${dayOf(1, 0)}`, {}, emp.token)).d.days;
ok('days are working days: weekends and public holidays are left out', d1 === 5 && (await j(`${L}/days?from=${dayOf(0, 5)}&to=${dayOf(0, 6)}`, {}, emp.token)).d.days === 0 && (await j(`${L}/days?from=${dayOf(1, 1)}&to=${dayOf(1, 1)}&half=1`, {}, emp.token)).d.days === 0.5, d1);

// ---- my leave
const mine = async (who = emp, y = Y) => (await j(`${L}/me?year=${y}`, {}, who.token)).d;
let m = await mine();
const bal = (d, name) => d.balances.find((b) => b.type === name);
ok('an employee sees a balance per leave type that applies to them', m.is_employee && bal(m, 'Annual leave').remaining === 18 && bal(m, 'Annual leave').entitlement === 18 && !bal(m, 'Home leave') && !!bal(m, 'Study leave'), m.balances);
const nowM = (await mine(emp, NOW_Y));
ok('accrued leave grows month by month', bal(nowM, 'Study leave').entitlement === 2 * (new Date().getUTCMonth() + 1), bal(nowM, 'Study leave'));
ok('an outside candidate is not shown who is away', (await j(`${L}/me`, {}, C)).d.out.today.length === 0 && (await j(`${L}/me`, {}, C)).d.out.upcoming.length === 0);
ok('someone who is not an employee has no leave', (await j(`${L}/me`, {}, C)).d.is_employee === false && (await j(`${L}/requests`, { method: 'POST', body: { type_id: type('Annual leave').id, start_date: dayOf(1, 0), end_date: dayOf(1, 1) } }, C)).status === 400);
const ask = (who, body) => j(`${L}/requests`, { method: 'POST', body }, who.token);
const annual = type('Annual leave').id;
const yesterday = iso(new Date(Date.now() - 86400000));
ok('leave cannot start in the past, end before it starts, or fall on no working day', (await ask(emp, { type_id: annual, start_date: yesterday, end_date: yesterday })).status === 400
  && (await ask(emp, { type_id: annual, start_date: dayOf(1, 3), end_date: dayOf(1, 1) })).status === 400 && (await ask(emp, { type_id: annual, start_date: dayOf(1, 5), end_date: dayOf(1, 6) })).status === 400
  && (await ask(emp, { type_id: expat.id, start_date: dayOf(1, 0), end_date: dayOf(1, 1) })).status === 400 && (await ask(emp, { start_date: dayOf(1, 0), end_date: dayOf(1, 1) })).status === 400);
const r1 = await ask(emp, { type_id: annual, start_date: dayOf(1, 0), end_date: dayOf(1, 4), backup_id: hana.id, reason: 'Family visit' });
ok('a request counts its working days and waits for approval', r1.status === 201 && r1.d.days === 5 && r1.d.status === 'pending' && r1.d.waiting_on.join() === 'HR' && r1.d.backup === 'Hana Leave' && r1.d.can_decide === false, r1.d);
ok('overlapping dates are refused', (await ask(emp, { type_id: annual, start_date: dayOf(1, 4), end_date: dayOf(2, 0) })).status === 409);
ok('nobody asks for more than they have', (await ask(emp, { type_id: annual, start_date: dayOf(2, 0), end_date: dayOf(4, 4) })).status === 400);
ok('nobody approves their own leave, and others cannot step in', (await j(`${L}/requests/${r1.d.id}/approve`, { method: 'POST' }, emp.token)).status === 403 && (await j(`${L}/requests/${r1.d.id}/approve`, { method: 'POST' }, hana.token)).status === 403);
const ap1 = await j(`${L}/requests/${r1.d.id}/approve`, { method: 'POST' }, A);
m = await mine();
ok('with no approver set, HR approves; the balance follows', ap1.status === 200 && ap1.d.status === 'approved' && bal(m, 'Annual leave').used === 5 && bal(m, 'Annual leave').remaining === 13 && bal(m, 'Annual leave').pending === 0, bal(m, 'Annual leave'));
const [[empUser]] = await pool.query('SELECT id FROM users WHERE email = ?', [emp.email]);
ok('the employee is told', (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = 'Your Annual leave was approved'", [empUser.id]))[0][0].n === 1 && (await j(`${L}/requests/${r1.d.id}/approve`, { method: 'POST' }, A)).status === 409);

// ---- the approval chain: the supervisor first, then a named person
ok('an approver rule needs a real person and a real scope', (await j(`${L}/approvers`, { method: 'POST', body: { kind: 'person', approver_id: 99999999 } }, A)).status === 400 && (await j(`${L}/approvers`, { method: 'POST', body: { kind: 'supervisor', scope: 'department', scope_ids: [] } }, A)).status === 400);
const rule1 = (await j(`${L}/approvers`, { method: 'POST', body: { kind: 'supervisor', scope: 'company', step: 1 } }, A)).d;
const rule2 = (await j(`${L}/approvers`, { method: 'POST', body: { kind: 'person', approver_id: hana.id, scope: 'department', scope_ids: [dep.id], step: 2 } }, A)).d;
ok('approvers are listed in order', (await j(`${L}/settings`, {}, A)).d.approvers.map((a) => `${a.step}:${a.kind}:${a.approver || ''}`).join() === '1:supervisor:,2:person:Hana Leave');
const r2 = await ask(emp, { type_id: annual, start_date: dayOf(2, 0), end_date: dayOf(2, 1) });
ok('a request goes to the supervisor first', r2.d.chain.map((c) => `${c.order}:${c.name}`).join() === '1:Boss Leave,2:Hana Leave' && r2.d.waiting_on.join() === 'Boss Leave', r2.d.chain);
const [[bossUser]] = await pool.query('SELECT id FROM users WHERE email = ?', [boss.email]);
ok('the supervisor is told, and finds it under their approvals', (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = 'Emma Leave asked for Annual leave'", [bossUser.id]))[0][0].n === 1
  && (await mine(boss)).approvals.some((x) => x.id === r2.d.id) && !(await mine(hana)).approvals.some((x) => x.id === r2.d.id));
ok('the second approver waits their turn', (await j(`${L}/requests/${r2.d.id}/approve`, { method: 'POST' }, hana.token)).status === 403);
const step1 = await j(`${L}/requests/${r2.d.id}/approve`, { method: 'POST' }, boss.token);
ok('after the supervisor it goes to the named person', step1.d.status === 'pending' && step1.d.current_step === 2 && step1.d.waiting_on.join() === 'Hana Leave' && (await mine(hana)).approvals.some((x) => x.id === r2.d.id), step1.d);
const step2 = await j(`${L}/requests/${r2.d.id}/approve`, { method: 'POST' }, hana.token);
ok('and is approved when the last one agrees', step2.d.status === 'approved' && step2.d.chain.every((c) => c.status === 'approved') && bal(await mine(), 'Annual leave').remaining === 11, step2.d);
const rb = await ask(boss, { type_id: annual, start_date: dayOf(2, 0), end_date: dayOf(2, 0) });
const rh = await ask(hana, { type_id: annual, start_date: dayOf(2, 0), end_date: dayOf(2, 0) });
ok('someone with no supervisor skips that step; an approver never approves themselves', rb.d.chain.map((c) => c.name).join() === 'Hana Leave' && rh.d.chain.length === 0 && rh.d.waiting_on.join() === 'HR', { boss: rb.d.chain, hana: rh.d.chain });

// ---- decline, cancel, half days, attachments
const r3 = await ask(emp, { type_id: annual, start_date: dayOf(3, 0), end_date: dayOf(3, 2) });
const dec = await j(`${L}/requests/${r3.d.id}/decline`, { method: 'POST', body: { reason: 'Month-end closing' } }, boss.token);
const after = (await mine()).requests.find((x) => x.id === r3.d.id);
ok('a declined request gives its reason and costs no days', dec.status === 200 && after.status === 'declined' && after.decline_reason === 'Month-end closing' && bal(await mine(), 'Annual leave').remaining === 11, after);
const r4 = await ask(emp, { type_id: annual, start_date: dayOf(3, 0), end_date: dayOf(3, 0), half_day: true });
ok('a half day counts half', r4.d.days === 0.5 && r4.d.half_day === true && bal(await mine(), 'Annual leave').pending === 0.5, r4.d);
ok('an employee cancels their own pending request, nobody else\'s', (await j(`${L}/requests/${r4.d.id}/cancel`, { method: 'POST' }, hana.token)).status === 403 && (await j(`${L}/requests/${r4.d.id}/cancel`, { method: 'POST' }, emp.token)).status === 200 && bal(await mine(), 'Annual leave').pending === 0);
ok('approved leave that has not started can be cancelled, giving the days back', (await j(`${L}/requests/${r2.d.id}/cancel`, { method: 'POST' }, emp.token)).status === 200 && bal(await mine(), 'Annual leave').remaining === 13);
const doc = await PDFDocument.create(); doc.addPage([300, 300]);
const pdf = 'data:application/pdf;base64,' + Buffer.from(await doc.save()).toString('base64');
ok('a type can require a supporting document', (await ask(emp, { type_id: medical.id, start_date: dayOf(4, 0), end_date: dayOf(4, 0) })).status === 400);
const r5 = await ask(emp, { type_id: medical.id, start_date: dayOf(4, 0), end_date: dayOf(4, 0), attachment: { data: pdf, name: 'Medical note.pdf' } });
const att = (who) => fetch(`${B}${L}/requests/${r5.d.id}/attachment`, { headers: { Authorization: `Bearer ${who}` } }).then((r) => r.status);
ok('the document travels with the request to its approvers only', r5.status === 201 && r5.d.has_attachment && (await att(boss.token)) === 200 && (await att(A)) === 200 && (await att(C)) === 404);

// ---- HR: on behalf, overview, all requests
const past = `${NOW_Y}-01-0${[6, 7, 1, 2, 3, 4, 5][new Date(Date.UTC(NOW_Y, 0, 1)).getUTCDay()] + 1}`; // a Monday or later in the first days of January
const hrReq = await j(`${L}/requests`, { method: 'POST', body: { employee_id: hana.id, type_id: type('Short-term sick leave').id, start_date: past <= iso(new Date()) ? past : yesterday, end_date: past <= iso(new Date()) ? past : yesterday, approved: true, reason: 'Logged after returning' } }, A);
ok('HR records leave already taken, approved as it stands', [201, 400].includes(hrReq.status) && (hrReq.status === 400 ? /working day/.test(hrReq.d.error) : hrReq.d.status === 'approved' && hrReq.d.source === 'hr'), hrReq.d);
ok('an employee cannot request for someone else', (await ask(emp, { employee_id: hana.id, type_id: annual, start_date: dayOf(5, 0), end_date: dayOf(5, 0) })).status === 403);
const ov = (await j(`${L}/overview`, {}, A)).d;
ok('HR sees everything that is waiting, and who is out', ov.pending.some((x) => x.id === rb.d.id) && ov.pending.every((x) => x.can_decide) && Array.isArray(ov.out.today) && (!SOON || ov.out.upcoming.some((x) => x.id === r1.d.id)) && (!SAME_YEAR || ov.stats.approved >= 1) && typeof ov.stats.days === 'number', ov.stats);
ok('an employee also sees who is out, never the HR pages', (!SOON || (await mine()).out.upcoming.some((x) => x.id === r1.d.id)) && Array.isArray((await mine()).out.upcoming) && (await j(`${L}/overview`, {}, emp.token)).status === 403 && (await j(`${L}/requests`, {}, emp.token)).status === 403);
const all = (await j(`${L}/requests?employee_id=${emp.id}&status=approved`, {}, A)).d;
ok('all requests can be filtered', all.length === 1 && all[0].id === r1.d.id, all.map((x) => [x.id, x.status]));
const exp = await sheetOf(`${L}/requests/export?employee_id=${emp.id}`, A);
ok('and exported to Excel', exp.status === 200 && exp.wb.worksheets[0].getRow(1).getCell(1).value === 'Employee' && exp.wb.worksheets[0].rowCount >= 5);

// ---- import of history
const imp = await j(`${L}/requests/import`, { method: 'POST', body: { file: await xlsxUrl([
  ['Employee email *', 'Leave type *', 'From (YYYY-MM-DD) *', 'To (YYYY-MM-DD) *', 'Reason'],
  [hana.email, 'Annual leave', dayOf(5, 0), dayOf(5, 1), 'Imported'],
  ['nobody@test.invalid', 'Annual leave', dayOf(5, 0), dayOf(5, 1), ''],
  [hana.email, 'Moon leave', dayOf(5, 2), dayOf(5, 2), ''],
  [hana.email, 'Annual leave', dayOf(5, 1), dayOf(5, 3), 'overlaps'],
]) } }, A);
ok('leave history is imported as approved; bad lines say why', imp.d.created === 1 && imp.d.skipped.length === 3 && /No employee/.test(imp.d.skipped[0].reason) && /Unknown leave type/.test(imp.d.skipped[1].reason) && /overlap/.test(imp.d.skipped[2].reason)
  && (await j(`${L}/requests?employee_id=${hana.id}&status=approved`, {}, A)).d.some((x) => x.source === 'import' && x.days === 2), imp.d);
ok('the import templates download', (await sheetOf(`${L}/requests/template`, A)).status === 200 && (await sheetOf(`${L}/adjustments/template`, A)).status === 200);

// ---- balances, add / deduct
const adj = await j(`${L}/adjustments`, { method: 'POST', body: { employee_id: emp.id, type_id: annual, days: 3, direction: 'add', reason: 'Worked a weekend', year: Y } }, A);
await j(`${L}/adjustments`, { method: 'POST', body: { employee_id: emp.id, type_id: annual, days: 1, direction: 'deduct', year: Y } }, A);
m = await mine();
ok('HR adds and deducts days, and the balance explains itself', adj.status === 201 && bal(m, 'Annual leave').adjustments === 2 && bal(m, 'Annual leave').remaining === 15 && bal(m, 'Annual leave').entitlement === 18 && bal(m, 'Annual leave').used === 5, bal(m, 'Annual leave'));
ok('an adjustment needs an employee, a type and days', (await j(`${L}/adjustments`, { method: 'POST', body: { employee_id: emp.id, type_id: annual, days: 0 } }, A)).status === 400 && (await j(`${L}/adjustments`, { method: 'POST', body: { type_id: annual, days: 1 } }, A)).status === 400);
const adjList = (await j(`${L}/adjustments?year=${Y}`, {}, A)).d;
ok('adjustments are listed and can be removed', adjList.length === 2 && adjList.some((x) => x.kind === 'deduct') && (await j(`${L}/adjustments/${adjList.find((x) => x.kind === 'deduct').id}`, { method: 'DELETE' }, A)).status === 200 && bal(await mine(), 'Annual leave').remaining === 16);
const impAdj = await j(`${L}/adjustments/import`, { method: 'POST', body: { year: Y, file: await xlsxUrl([['Employee email *', 'Leave type *', 'Days *', 'Added or deducted *', 'Reason'], [boss.email, 'Annual leave', 4, 'Added', 'Opening balance'], [boss.email, 'Annual leave', 1, 'Deducted', ''], ['nobody@test.invalid', 'Annual leave', 1, 'Added', '']]) } }, A);
ok('adjustments are imported in bulk', impAdj.d.created === 2 && impAdj.d.skipped.length === 1 && bal(await mine(boss), 'Annual leave').adjustments === 3, impAdj.d);
const balances = (await j(`${L}/balances?year=${Y}`, {}, A)).d;
const row = balances.employees.find((e) => e.id === emp.id);
ok('all balances: every employee, every type', balances.employees.length >= 3 && row.balances.find((b) => b.type === 'Annual leave').remaining === 16 && (await j(`${L}/employees/${emp.id}/balances?year=${Y}`, {}, A)).d.balances.length === row.balances.length, row);
const bx = await sheetOf(`${L}/balances/export?year=${Y}`, A);
ok('the balance report has a sheet per leave type', bx.status === 200 && bx.wb.worksheets.some((w) => w.name === 'Annual leave') && bx.wb.worksheets.some((w) => w.name === 'Home leave (Expatriate)') && bx.wb.getWorksheet('Annual leave').rowCount >= 4, bx.wb.worksheets.map((w) => w.name));
ok('a type that was used is switched off, not deleted', (await j(`${L}/types/${medical.id}`, { method: 'DELETE' }, A)).d.deactivated === true && !bal(await mine(), 'Medical leave') && (await j(`${L}/requests?type_id=${medical.id}`, {}, A)).d.length === 1);

// ---- carried days
const noCarry = bal(await mine(emp, NOW_Y), 'Annual leave').carried;
const carrySave = await j(`${L}/settings`, { method: 'PUT', body: { carry: { type: 'expire', frequency: 'yearly', years: 1, max_days: 5 } } }, A);
await pool.query("DELETE FROM leave_entries WHERE company_id = ? AND kind = 'carried'", [co.id]);
ok('nothing is carried from a year that was not tracked here', bal(await mine(emp, NOW_Y), 'Annual leave').carried === 0);
// as if the organisation, the employee and the policy were already here last year
await pool.query('UPDATE employees SET created_at = ? WHERE company_id = ?', [`${NOW_Y - 1}-06-01`, co.id]);
await pool.query('UPDATE leave_types SET created_at = ? WHERE company_id = ?', [`${NOW_Y - 1}-06-01`, co.id]);
await pool.query("DELETE FROM leave_entries WHERE company_id = ? AND kind = 'carried'", [co.id]);
const [w1, w2, w3] = await Promise.all([mine(emp, NOW_Y), mine(emp, NOW_Y), j(`${L}/balances?year=${NOW_Y}`, {}, A)]); // three readers at the same moment
const withCarry = bal(await mine(emp, NOW_Y), 'Annual leave');
const [[rowsCarried]] = await pool.query("SELECT COUNT(*) AS n, COALESCE(SUM(days), 0) AS days FROM leave_entries WHERE employee_id = ? AND type_id = ? AND year = ? AND kind = 'carried'", [emp.id, annual, NOW_Y]);
ok('unused days carry over up to the limit, once, even when asked for at the same moment', noCarry === 0 && carrySave.d.carry.max_days === 5 && withCarry.carried === 5 && rowsCarried.n === 1 && Number(rowsCarried.days) === 5 && !!w1 && !!w2 && w3.status === 200, { withCarry, rowsCarried });
// a deadline is a real deadline: days carried into last year and not used do not come back with a new one
await pool.query("DELETE FROM leave_entries WHERE company_id = ? AND kind = 'carried'", [co.id]);
await pool.query("INSERT INTO leave_entries (company_id, employee_id, type_id, year, kind, days, expires_on, reason, carry_key) VALUES (?, ?, ?, ?, 'carried', 4, ?, 'test', ?)", [co.id, hana.id, annual, NOW_Y - 1, `${NOW_Y - 1}-12-31`, `t-${hana.id}-${stamp}`]);
await j(`${L}/settings`, { method: 'PUT', body: { carry: { type: 'expire', frequency: 'yearly', years: 1, max_days: null } } }, A);
const hanaCarry = (await j(`${L}/employees/${hana.id}/balances?year=${NOW_Y}`, {}, A)).d.balances.find((b) => b.type === 'Annual leave');
ok('carried days that passed their deadline are not carried again', hanaCarry.carried === 18, hanaCarry);
await j(`${L}/settings`, { method: 'PUT', body: { carry: { type: 'expire', frequency: 'yearly', years: 1, max_days: 5 } } }, A);
await pool.query("DELETE FROM leave_entries WHERE company_id = ? AND kind = 'carried'", [co.id]);
const carried = (await j(`${L}/carried`, {}, A)).d;
ok('carried days are listed with where they come from and when they expire', carried.rows.some((r) => r.employee_id === emp.id && r.days === 5 && r.from_year === NOW_Y - 1 && r.expires_on === `${NOW_Y}-12-31` && r.expired === false), carried.rows.slice(0, 3));
const newbie = (await j('/people/employees', { method: 'POST', body: { first_name: 'Nina', last_name: 'New', email: `nina-${stamp}@test.invalid`, joining_date: `${NOW_Y}-01-15` } }, A)).d;
ok('someone who joined this year carries nothing', (await j(`${L}/employees/${newbie.id}/balances?year=${NOW_Y}`, {}, A)).d.balances.find((b) => b.type === 'Annual leave').carried === 0);
ok('working days can be changed, and one is needed', (await j(`${L}/settings`, { method: 'PUT', body: { working_days: [] } }, A)).status === 400 && (await j(`${L}/settings`, { method: 'PUT', body: { working_days: [1, 2, 3, 4, 5, 6] } }, A)).d.working_days.length === 6
  && (await j(`${L}/days?from=${dayOf(1, 5)}&to=${dayOf(1, 5)}`, {}, emp.token)).d.days === 1);

// ---- the buttons of the approval email
const pub = (t, body) => j(`/public/leave/${t}`, body ? { method: 'POST', body } : {});
const lastMail = async (to) => (await pool.query("SELECT body FROM mail_outbox WHERE to_email = ? AND subject = 'Emma Leave asked for Annual leave' ORDER BY id DESC LIMIT 1", [to]))[0][0]?.body || '';
const viaMail = await ask(emp, { type_id: annual, start_date: dayOf(6, 0), end_date: dayOf(6, 0), reason: 'A day for the bank' });
const bossMail = await lastMail(boss.email);
const tok = /leave\/decide\/([a-f0-9]{48})\?do=approve/.exec(bossMail)?.[1];
ok('the approval email carries Approve, Decline and View details', !!tok && /Approve: http\S+do=approve/.test(bossMail) && /Decline: http\S+do=decline/.test(bossMail) && /View details: http\S+do=view/.test(bossMail) && bossMail.includes('A day for the bank'), bossMail);
const seen = await pub(tok);
ok('opening the link shows the request and decides nothing', seen.status === 200 && seen.d.can_decide === true && seen.d.request.employee === 'Emma Leave' && seen.d.approver === 'Boss Leave' && seen.d.request.days === 1
  && (await j(`${L}/requests?employee_id=${emp.id}&status=pending`, {}, A)).d.some((x) => x.id === viaMail.d.id && x.current_step === 1), seen.d);
ok('a made-up link, or an unknown action, is refused', (await pub('0'.repeat(48))).status === 404 && (await pub('nope')).status === 404 && (await pub(tok, { action: 'dance' })).status === 400);
const viaApprove = await pub(tok, { action: 'approve' });
ok('Approve in the email approves that step and passes it on', viaApprove.status === 200 && viaApprove.d.request.status === 'pending' && viaApprove.d.request.waiting_on.join() === 'Hana Leave' && viaApprove.d.can_decide === false, viaApprove.d);
ok('the same link cannot decide twice', (await pub(tok, { action: 'approve' })).status === 403 && (await pub(tok, { action: 'decline' })).status === 403);
const hanaMail = await lastMail(hana.email);
const tok2 = /leave\/decide\/([a-f0-9]{48})\?do=decline/.exec(hanaMail)?.[1];
const viaDecline = await pub(tok2, { action: 'decline', reason: 'Too many people away that day' });
const declinedRow = (await mine()).requests.find((x) => x.id === viaMail.d.id);
ok('Decline in the email declines with the reason, and the employee is told', !!tok2 && tok2 !== tok && /Already approved by Boss Leave/.test(hanaMail) && viaDecline.d.request.status === 'declined' && declinedRow.status === 'declined' && declinedRow.decline_reason === 'Too many people away that day'
  && (await pool.query("SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = 'Your Annual leave was declined'", [empUser.id]))[0][0].n >= 1, { viaDecline: viaDecline.d, declinedRow });
ok('once decided, the link only shows the outcome', (await pub(tok2)).d.can_decide === false && (await pub(tok2)).d.request.status === 'declined');

// ---- the organisation's own rules (Settings -> Leave settings -> Rules)
const rulesNow = async () => (await j(`${L}/settings`, {}, A)).d.custom;
const setRules = (custom) => j(`${L}/settings`, { method: 'PUT', body: { custom } }, A);
const r0 = await rulesNow();
ok('every rule starts switched off', r0.past_requests === false && r0.negative === false && r0.borrow_days === 0 && r0.min_service_months === 0 && r0.loyalty.enabled === false && r0.reminders.enabled === false && r0.signature_on_report === false, r0);
ok('rules are for HR, and odd values are tamed', (await j(`${L}/settings`, { method: 'PUT', body: { custom: { negative: true } } }, emp.token)).status === 403
  && (await setRules({ borrow_days: 9999, min_service_months: -4, loyalty: { every_years: 0 } })).d.custom.borrow_days === 366 && (await rulesNow()).min_service_months === 0 && (await rulesNow()).loyalty.every_years === 1);
await setRules({ borrow_days: 0, loyalty: { enabled: false, every_years: 3 } });
// a policy can carry a colour and an icon
await j(`${L}/types/${annual}`, { method: 'PUT', body: { ...type('Annual leave'), color: '#FF8800', icon: 'award' } }, A);
const coloured = (await j(`${L}/settings`, {}, A)).d.types.find((t) => t.id === annual);
await j(`${L}/types/${study.id}`, { method: 'PUT', body: { name: 'Study leave', accrual: 'accrued', days: 2, frequency: 'month', color: 'red', icon: 'rocket' } }, A);
const plain = (await j(`${L}/settings`, {}, A)).d.types.find((t) => t.id === study.id);
ok('a policy keeps its colour and icon; unknown ones are dropped', coloured.color === '#ff8800' && coloured.icon === 'award' && plain.color === null && plain.icon === null && bal(await mine(), 'Annual leave').color === '#ff8800', { coloured, plain });

// backdated requests
const back = new Date(Date.now() - 86400000); if (back.getUTCDay() === 0) back.setUTCDate(back.getUTCDate() - 1);
const backDay = iso(back);
ok('an employee cannot backdate leave by default', (await ask(emp, { type_id: annual, start_date: backDay, end_date: backDay })).status === 400);
await setRules({ past_requests: true });
const backReq = await ask(emp, { type_id: annual, start_date: backDay, end_date: backDay });
ok('with backdated requests on, they can', backReq.status === 201 && (await mine()).rules.past_requests === true, backReq.d);
await j(`${L}/requests/${backReq.d.id}/cancel`, { method: 'POST' }, A);
await setRules({ past_requests: false });

// an advance on future days
const before = bal(await mine(), 'Annual leave');
const spare = before.remaining - before.pending;
await j(`${L}/adjustments`, { method: 'POST', body: { employee_id: emp.id, type_id: annual, days: spare - 1, direction: 'deduct', reason: 'Leaves one day', year: Y } }, A);
const three = { type_id: annual, start_date: dayOf(5, 0), end_date: dayOf(5, 2) };
ok('without an advance, nobody goes below zero', (await ask(emp, three)).status === 400);
await setRules({ negative: true, borrow_days: 1 });
const tooFar = await ask(emp, three);
ok('an advance has a limit', tooFar.status === 400 && /can be borrowed/.test(tooFar.d.error), tooFar.d);
await setRules({ borrow_days: 2 });
const adv = await ask(emp, three);
ok('within the limit the request goes through', adv.status === 201 && adv.d.days === 3 && (await mine()).rules.borrow_days === 2, adv.d);
await j(`${L}/requests/${adv.d.id}/cancel`, { method: 'POST' }, A);
await setRules({ negative: false, borrow_days: 0 });
const debit = (await j(`${L}/adjustments?year=${Y}`, {}, A)).d.find((x) => x.reason === 'Leaves one day');
await j(`${L}/adjustments/${debit.id}`, { method: 'DELETE' }, A);

// a qualifying period
await setRules({ min_service_months: 48 });
const tooSoon = await ask(emp, { type_id: annual, start_date: dayOf(4, 2), end_date: dayOf(4, 2) });
ok('leave opens only after the qualifying period', tooSoon.status === 400 && /48 months of service/.test(tooSoon.d.error), tooSoon.d);
await setRules({ min_service_months: 0 });

// service bonus days
await setRules({ loyalty: { enabled: true, every_years: 1, extra_days: 2, max_extra: 3 } });
const bonus = bal(await mine(emp, NOW_Y), 'Annual leave');
ok('years of service add bonus days to annual leave only', bonus.loyalty === 2 && bonus.entitlement === 20 && bal(await mine(emp, NOW_Y), 'Short-term sick leave').loyalty === 0, bonus);
ok('the bonus is capped', bal(await mine(emp, NOW_Y + 3), 'Annual leave').loyalty === 3);
await setRules({ loyalty: { enabled: false } });

// a heads-up before leave starts
// tomorrow as the database counts days (the reminder compares with its own date), never a Sunday:
// taken from the clock of this machine, it was today's date for two hours around midnight
const [[{ soonDay }]] = await pool.query("SELECT DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL IF(DAYOFWEEK(DATE_ADD(CURDATE(), INTERVAL 1 DAY)) = 1, 2, 1) DAY), '%Y-%m-%d') AS soonDay");
const upcoming = await j(`${L}/requests`, { method: 'POST', body: { employee_id: boss.id, type_id: type('Short-term sick leave').id, start_date: soonDay, end_date: soonDay, approved: true } }, A);
ok('reminders are off until switched on', upcoming.status === 201 && (await j(`${L}/reminders/run`, { method: 'POST' }, A)).d.sent === 0, upcoming.d);
await setRules({ reminders: { enabled: true, days_before: 5 } });
const ran = await j(`${L}/reminders/run`, { method: 'POST' }, A);
ok('the employee gets a heads-up, once', ran.d.sent >= 1 && (await pool.query('SELECT COUNT(*) AS n FROM notices WHERE user_id = ? AND subject = ?', [bossUser.id, `Your Short-term sick leave starts on ${soonDay}`]))[0][0].n === 1
  && (await j(`${L}/reminders/run`, { method: 'POST' }, A)).d.sent === 0 && (await j(`${L}/reminders/run`, { method: 'POST' }, emp.token)).status === 403, ran.d);
await setRules({ reminders: { enabled: false } });

// signed exports
const unsigned = await sheetOf(`${L}/requests/export?employee_id=${emp.id}`, A);
await setRules({ signature_on_report: true });
const signedX = await sheetOf(`${L}/requests/export?employee_id=${emp.id}`, A);
const lastHead = (x) => x.wb.worksheets[0].getRow(1).values.filter(Boolean).at(-1);
ok('the export carries the approver\'s signature only when asked', lastHead(unsigned) === 'Decline reason' && lastHead(signedX) === 'Approver signature', { unsigned: lastHead(unsigned), signed: lastHead(signedX) });
await setRules({ signature_on_report: false });

// ---- an approver who left leaves no hole in the flow
const gone = (await j('/people/employees', { method: 'POST', body: { first_name: 'Gone', last_name: 'Approver', email: `gone-${stamp}@test.invalid` } }, A)).d;
const ruleGone = (await j(`${L}/approvers`, { method: 'POST', body: { kind: 'person', approver_id: gone.id, scope: 'company', step: 1 } }, A)).d;
await j(`${L}/approvers/${rule1.id}`, { method: 'PUT', body: { kind: 'supervisor', scope: 'company', step: 2 } }, A);
await j(`${L}/approvers/${rule2.id}`, { method: 'PUT', body: { kind: 'person', approver_id: hana.id, scope: 'department', scope_ids: [dep.id], step: 3 } }, A);
await j(`/people/employees/${gone.id}`, { method: 'DELETE' }, A);
const afterGone = await ask(emp, { type_id: annual, start_date: dayOf(4, 3), end_date: dayOf(4, 3) });
const bossTurn = await j(`${L}/requests/${afterGone.d.id}/approve`, { method: 'POST' }, boss.token);
ok('when an approver has left, the next one is asked straight away', afterGone.d.chain.map((c) => `${c.order}:${c.name}`).join() === '1:Boss Leave,2:Hana Leave' && afterGone.d.waiting_on.join() === 'Boss Leave' && bossTurn.status === 200 && bossTurn.d.current_step === 2, { chain: afterGone.d.chain, boss: bossTurn.d });
ok('a request decided meanwhile is not decided twice', (await j(`${L}/requests/${afterGone.d.id}/cancel`, { method: 'POST' }, emp.token)).status === 200 && (await j(`${L}/requests/${afterGone.d.id}/approve`, { method: 'POST' }, hana.token)).status === 409);
await j(`${L}/approvers/${ruleGone.id}`, { method: 'DELETE' }, A);

// ---- the list of all requests: balance left, employee number, department, filters
{
  const [[{ employee_no: empNo }]] = await pool.query('SELECT employee_no FROM employees WHERE id = ?', [emp.id]);
  const all = (await j(`${L}/requests`, {}, A)).d;
  const mineRows = all.filter((r) => r.employee_id === emp.id);
  const bal = (await j(`${L}/employees/${emp.id}/balances`, {}, A)).d.balances;
  const row = mineRows.find((r) => r.type_id === annual && Number(r.start_date.slice(0, 4)) <= NOW_Y);
  ok('each request shows the employee number, the department and what is left of that leave type', mineRows.length > 0 && mineRows.every((r) => /^EMP-/.test(empNo) && r.employee_no === empNo && r.department === dep.name && 'remaining' in r && r.requested_by_name)
    && (!row || row.remaining === bal.find((b) => b.type_id === annual)?.remaining), { row, bal: bal.find((b) => b.type_id === annual) });
  const byDep = (await j(`${L}/requests?department_id=${dep.id}`, {}, A)).d, noDep = (await j(`${L}/requests?department_id=99999999`, {}, A)).d;
  const byType = (await j(`${L}/requests?type_id=${annual}`, {}, A)).d;
  const cancelled = (await j(`${L}/requests?status=cancelled&type_id=${annual}&department_id=${dep.id}`, {}, A)).d;
  ok('the list can be narrowed by department, leave type and status together', byDep.length > 0 && byDep.every((r) => r.department === dep.name) && noDep.length === 0 && byType.length > 0 && byType.every((r) => r.type_id === annual)
    && cancelled.length > 0 && cancelled.every((r) => r.status === 'cancelled' && r.type_id === annual && r.department === dep.name), { byDep: byDep.length, byType: byType.length, cancelled: cancelled.length });
  const one = byType[0];
  const inRange = (await j(`${L}/requests?from=${one.start_date}&to=${one.end_date}`, {}, A)).d, before = (await j(`${L}/requests?to=1999-01-01`, {}, A)).d;
  ok('and by dates', inRange.some((r) => r.id === one.id) && inRange.every((r) => r.end_date >= one.start_date && r.start_date <= one.end_date) && before.length === 0);
  const opts = await j(`${L}/requests/filters`, {}, A);
  ok('the filters offer the leave types and departments of the organisation, to HR only', opts.status === 200 && opts.d.types.some((t) => t.id === annual) && opts.d.departments.some((d) => d.id === dep.id) && (await j(`${L}/requests/filters`, {}, emp.token)).status === 403, opts.d);
}

// ---- leave plans: intended leave, seen by the people the organisation chose
{
  const P = `${L}/plans`;
  const setPlans = (plans) => j(`${L}/settings`, { method: 'PUT', body: { custom: { plans } } }, A);
  const d1 = dayOf(6, 1), d2 = dayOf(6, 3);
  const dflt = (await j(`${L}/settings`, {}, A)).d.custom.plans;
  ok('leave plans are on by default, seen by supervisors and HR', dflt.enabled === true && dflt.supervisors === true && dflt.everyone === false && dflt.people.length === 0, dflt);
  const made = await j(P, { method: 'POST', body: { type_id: annual, start_date: d1, end_date: d2, note: 'Family visit' } }, emp.token);
  ok('an employee writes down leave they intend to take', made.status === 201 && made.d.id > 0, made);
  const before = bal(await mine(), 'Annual leave');
  const own = (await j(P, {}, emp.token)).d;
  ok('they see their own plan, with its working days, and no days are taken', own.enabled && own.mine.length === 1 && own.mine[0].start_date === d1 && own.mine[0].note === 'Family visit' && own.mine[0].days > 0 && own.mine[0].type === 'Annual leave'
    && before.pending === bal(await mine(), 'Annual leave').pending && (await pool.query('SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND start_date = ?', [emp.id, d1]))[0][0].n === 0, own);
  ok('dates must make sense, a plan cannot overlap another, and the leave type must be in use', (await j(P, { method: 'POST', body: { start_date: d2, end_date: d1 } }, emp.token)).status === 400
    && (await j(P, { method: 'POST', body: { start_date: '2001-01-01', end_date: '2001-01-02' } }, emp.token)).status === 400
    && (await j(P, { method: 'POST', body: { start_date: d2, end_date: d2 } }, emp.token)).status === 409
    && (await j(P, { method: 'POST', body: { start_date: dayOf(7, 1), end_date: dayOf(7, 1), type_id: 99999999 } }, emp.token)).status === 400);
  const bossSees = (await j(P, {}, boss.token)).d, hanaSees = (await j(P, {}, hana.token)).d, hrSees = (await j(P, {}, A)).d;
  ok('the supervisor and HR see it, a colleague does not', bossSees.others.some((p) => p.id === made.d.id && p.employee === 'Emma Leave') && bossSees.seen_by === 'supervisors'
    && !hanaSees.others.some((p) => p.id === made.d.id) && [...hrSees.mine, ...hrSees.others].some((p) => p.id === made.d.id), { boss: bossSees.others.length, hana: hanaSees.others.length });
  {
    const cal = (who) => j(`${P}/calendar?month=${d1.slice(0, 7)}`, {}, who);
    const forBoss = (await cal(boss.token)).d, forHana = (await cal(hana.token)).d, forEmp = (await cal(emp.token)).d;
    const row = forBoss.people.find((p) => p.id === emp.id);
    ok('the month calendar shows a line per visible person, with the plan on its days', forBoss.enabled && forBoss.days.length >= 28 && forBoss.days[0].date === `${d1.slice(0, 7)}-01` && forBoss.days.some((x) => x.off) && !!row
      && row.items.some((it) => it.kind === 'plan' && it.id === made.d.id && it.start_date === d1 && it.end_date === d2) && forEmp.people[0]?.id === emp.id && forEmp.people[0].mine === true, { row, days: forBoss.days.length });
    ok('the calendar follows the same visibility: a colleague does not see the plan, and a bad month falls back to this month', !forHana.people.some((p) => p.id === emp.id && p.items.some((it) => it.kind === 'plan'))
      && /^\d{4}-\d{2}$/.test((await j(`${P}/calendar?month=nope`, {}, emp.token)).d.month));
  }
  await setPlans({ people: [hana.id] });
  ok('a chosen person sees everyone\'s plans', (await j(P, {}, hana.token)).d.others.some((p) => p.id === made.d.id) && (await j(P, {}, hana.token)).d.seen_by === 'supervisors_people');
  await setPlans({ people: [], supervisors: false });
  ok('with supervisors switched off only HR sees it', !(await j(P, {}, boss.token)).d.others.some((p) => p.id === made.d.id) && (await j(P, {}, boss.token)).d.seen_by === 'hr' && (await j(P, {}, emp.token)).d.mine.length === 1);
  await setPlans({ everyone: true });
  ok('with "all employees" everybody sees it', (await j(P, {}, hana.token)).d.others.some((p) => p.id === made.d.id) && (await j(P, {}, hana.token)).d.seen_by === 'everyone');
  ok('only the owner changes a plan', (await j(`${P}/${made.d.id}`, { method: 'PUT', body: { start_date: d1, end_date: d1 } }, boss.token)).status === 404
    && (await j(`${P}/${made.d.id}`, { method: 'PUT', body: { start_date: d1, end_date: d1, note: 'One day' } }, emp.token)).status === 200 && (await j(P, {}, emp.token)).d.mine[0].end_date === d1);
  ok('a colleague cannot remove it', (await j(`${P}/${made.d.id}`, { method: 'DELETE' }, hana.token)).status === 404);
  await setPlans({ enabled: false });
  ok('switched off, plans are hidden and none can be added', (await j(P, {}, emp.token)).d.enabled === false && (await j(P, {}, emp.token)).d.mine.length === 0 && (await j(P, { method: 'POST', body: { start_date: dayOf(8, 1), end_date: dayOf(8, 1) } }, emp.token)).status === 403);
  await setPlans({ enabled: true, everyone: false, supervisors: true, people: [] });
  ok('HR can remove a plan, and the owner too', (await j(`${P}/${made.d.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(P, {}, emp.token)).d.mine.length === 0);
  ok('the settings of plans are for HR only', (await j(`${L}/settings`, { method: 'PUT', body: { custom: { plans: { everyone: true } } } }, emp.token)).status === 403);
}

// ---- a plan is not a request: shortly before it starts the planner is asked, by email, to request it or cancel it
{
  const P = `${L}/plans`, PUB = '/public/leave-plan';
  const setPlans = (plans) => j(`${L}/settings`, { method: 'PUT', body: { custom: { plans } } }, A);
  const a1 = dayOf(6, 4), b1 = dayOf(7, 3);
  const linkOf = async (to) => { const [[m]] = await pool.query("SELECT subject, body FROM mail_outbox WHERE to_email = ? AND subject LIKE 'Your planned leave starts on %' ORDER BY id DESC LIMIT 1", [to]); return { m, token: m?.body.match(/leave\/plan\/([a-f0-9]{48})\?do=request/)?.[1] }; };
  const withType = (await j(P, { method: 'POST', body: { type_id: annual, start_date: a1, end_date: a1, note: 'Wedding' } }, emp.token)).d;
  const noType = (await j(P, { method: 'POST', body: { start_date: b1, end_date: b1 } }, emp.token)).d;
  await setPlans({ remind_days: 0 });
  ok('with the reminder set to 0 nobody is emailed', (await j(`${L}/reminders/run`, { method: 'POST' }, A)).d.plans === 0);
  const saved = await setPlans({ remind_days: 90 });
  const run1 = (await j(`${L}/reminders/run`, { method: 'POST' }, A)).d, run2 = (await j(`${L}/reminders/run`, { method: 'POST' }, A)).d;
  const first = await linkOf(emp.email);
  ok('the planner is emailed once, with a button to request and a button to cancel', saved.d.custom.plans.remind_days === 90 && run1.plans === 2 && run2.plans === 0 && !!first.token
    && /Request this leave: http/.test(first.m.body) && /Cancel the plan: http.*do=cancel/.test(first.m.body) && /A plan is not a request/.test(first.m.body), { run1, run2, m: first.m });
  ok('nothing is requested by the email itself', (await pool.query('SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND start_date IN (?, ?)', [emp.id, a1, b1]))[0][0].n === 0 && (await j(P, {}, emp.token)).d.mine.length === 2);
  // which link belongs to which plan
  const [mails] = await pool.query("SELECT body FROM mail_outbox WHERE to_email = ? AND subject LIKE 'Your planned leave starts on %' ORDER BY id DESC LIMIT 2", [emp.email]);
  const tokens = mails.map((m) => m.body.match(/leave\/plan\/([a-f0-9]{48})\?do=request/)[1]);
  const seen = await Promise.all(tokens.map((t) => j(`${PUB}/${t}`)));
  const tWith = tokens[seen.findIndex((x) => x.d.plan.start_date === a1)], tNone = tokens[seen.findIndex((x) => x.d.plan.start_date === b1)];
  const look = seen.find((x) => x.d.plan.start_date === a1);
  ok('the link shows the plan without signing in, and opening it changes nothing', look.status === 200 && look.d.employee === 'Emma Leave' && look.d.plan.type === 'Annual leave' && look.d.plan.days === 1 && look.d.plan.note === 'Wedding' && look.d.types.some((t) => t.id === annual)
    && (await j(P, {}, emp.token)).d.mine.length === 2, look.d);
  ok('a wrong link is refused, and the link needs a choice', (await j(`${PUB}/${'0'.repeat(48)}`)).status === 404 && (await j(`${PUB}/nope`)).status === 404 && (await j(`${PUB}/${tWith}`, { method: 'POST', body: {} })).status === 400);
  const needType = await j(`${PUB}/${tNone}`, { method: 'POST', body: { action: 'request' } });
  ok('a plan with no leave type asks for one before it is requested', needType.status === 400 && needType.d.need_type === true);
  const asked = await j(`${PUB}/${tWith}`, { method: 'POST', body: { action: 'request' } });
  const [[made]] = await pool.query("SELECT id, status, source, reason FROM leave_requests WHERE employee_id = ? AND start_date = ? ORDER BY id DESC LIMIT 1", [emp.id, a1]);
  ok('"Request this leave" sends the real request, through the usual approval, and the plan is gone', asked.status === 200 && asked.d.done === 'requested' && asked.d.request.type === 'Annual leave' && made?.status === 'pending' && made.reason === 'Wedding'
    && !(await j(P, {}, emp.token)).d.mine.some((p) => p.id === withType.id) && (await j(`${PUB}/${tWith}`)).status === 404, { asked: asked.d, made });
  ok('the approvers are asked as for any request', (await mine(boss)).approvals.some((r) => r.id === made.id) || (await j(`${L}/requests?status=pending`, {}, A)).d.some((r) => r.id === made.id));
  const cancelled = await j(`${PUB}/${tNone}`, { method: 'POST', body: { action: 'cancel' } });
  ok('"Cancel the plan" removes it and requests nothing', cancelled.status === 200 && cancelled.d.done === 'cancelled' && (await j(P, {}, emp.token)).d.mine.length === 0
    && (await pool.query('SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND start_date = ?', [emp.id, b1]))[0][0].n === 0 && (await j(`${PUB}/${tNone}`, { method: 'POST', body: { action: 'request', type_id: annual } })).status === 404);
  // a request that the rules refuse says why, and the plan stays
  const again = (await j(P, { method: 'POST', body: { type_id: annual, start_date: a1, end_date: a1 } }, emp.token)).d;
  await j(`${L}/reminders/run`, { method: 'POST' }, A);
  const third = await linkOf(emp.email);
  const refused = await j(`${PUB}/${third.token}`, { method: 'POST', body: { action: 'request' } });
  ok('when the dates are already requested the email button says so and the plan stays', refused.status === 409 && /overlap/.test(refused.d.error) && (await j(P, {}, emp.token)).d.mine.some((p) => p.id === again.id), refused);
  await j(`${P}/${again.id}`, { method: 'DELETE' }, emp.token);
  await j(`${L}/requests/${made.id}/cancel`, { method: 'POST' }, emp.token);
  await setPlans({ remind_days: 7 });
}

// ---- leave history: each employee's own, HR's, and supervisors or chosen people when the settings allow it
{
  const H = `${L}/history`;
  const setHistory = (history) => j(`${L}/settings`, { method: 'PUT', body: { custom: { history } } }, A);
  const dflt = (await j(`${L}/settings`, {}, A)).d.custom.history;
  ok('by default supervisors can read the history of their people, and nobody else is chosen', dflt.supervisors === true && dflt.people.length === 0, dflt);
  const own = await j(`${H}/${emp.id}?year=${Y}`, {}, emp.token);
  const [[count]] = await pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(IF(status = \'approved\', days, 0)), 0) AS taken FROM leave_requests WHERE employee_id = ? AND YEAR(start_date) = ?', [emp.id, Y]);
  ok('an employee reads their own history: every request of the year, whatever became of it, with the days taken', own.status === 200 && own.d.employee.name === 'Emma Leave' && own.d.year === Y && own.d.requests.length === count.n && count.n > 0
    && own.d.requests.some((r) => r.status === 'cancelled') && Number(own.d.totals.taken) === Number(count.taken) && own.d.years.includes(Y) && own.d.balances.some((b) => b.type === 'Annual leave'), { n: own.d.requests?.length, count, totals: own.d.totals });
  ok('the history is read-only and carries no private link', own.d.requests.every((r) => !('can_decide' in r) && !('chain' in r)));
  // the statement: what the year started with, then month by month what was added, taken and left
  {
    const r2 = (x) => Math.round(x * 100) / 100;
    const st = own.d.statement || [];
    const chain = (t) => t.months.reduce((a, m) => ({ ok: a.ok && r2(a.prev + m.added - m.taken) === m.balance, prev: m.balance }), { ok: true, prev: t.opening }).ok;
    ok('the history carries a statement per leave type: twelve months that follow from the opening balance', st.length === own.d.balances.length && st.length > 0 && st.every((t) => t.months.length === 12 && chain(t) && t.closing === t.months[11].balance), st.map((t) => [t.type, t.opening, t.closing]));
    ok('what the months say was taken and is pending is what the year\'s balances say', st.every((t) => { const b = own.d.balances.find((x) => x.type_id === t.type_id);
      return b && r2(t.months.reduce((a, m) => a + m.taken, 0)) === b.used && r2(t.months.reduce((a, m) => a + m.pending, 0)) === b.pending; }), st.map((t) => [t.type, t.taken, t.pending]));
    const ann = st.find((t) => t.type === 'Annual leave'), annB = own.d.balances.find((b) => b.type === 'Annual leave');
    ok('a leave counts in the month it starts', count.taken === 0 || st.some((t) => t.months.some((m) => m.taken > 0 && m.requests > 0)), ann?.months);
    ok('a yearly allowance is there from January; days earned as the year goes are not', st.filter((t) => t.accrual === 'constant').every((t) => t.opening >= t.days) && st.filter((t) => t.accrual === 'accrued').every((t) => r2(t.months[0].added) >= t.days || t.months.every((m) => m.added === 0)) && !!ann && !!annB, st.map((t) => [t.type, t.accrual, t.opening, t.months[0].added]));
    // this year's statement and the calculator agree with the balances
    const cur = (await j(`${H}/${emp.id}?year=${NOW_Y}`, {}, emp.token)).d;
    ok('for this year the statement says what is available now', cur.today.slice(0, 4) === String(NOW_Y) && cur.statement.every((t) => t.remaining === cur.balances.find((b) => b.type_id === t.type_id)?.remaining
      && t.months.filter((m) => m.state === 'current').length === 1 && t.months.every((m) => (m.month < Number(cur.today.slice(5, 7))) === (m.state === 'past'))), cur.statement.map((t) => [t.type, t.remaining]));
    const F = (date, token = emp.token) => j(`${H}/${emp.id}/forecast?date=${date}`, {}, token);
    const now = await F(cur.today), dec = await F(`${NOW_Y}-12-31`), next = await F(`${NOW_Y + 1}-06-30`);
    ok('the calculator for today gives the balances of today', now.status === 200 && now.d.estimate === false && now.d.types.length === cur.balances.length
      && now.d.types.every((x) => { const b = cur.balances.find((y) => y.type_id === x.type_id); return b && x.available === b.remaining && x.pending === b.pending && x.if_pending === r2(b.remaining - b.pending); }), now.d);
    ok('for 31 December it gives what the statement expects the year to leave', dec.status === 200 && dec.d.types.every((x) => x.available === cur.statement.find((t) => t.type_id === x.type_id)?.closing), { dec: dec.d.types?.map((x) => [x.type, x.available]), st: cur.statement.map((t) => [t.type, t.closing]) });
    ok('for next year it is an estimate that says what is carried over', next.status === 200 && next.d.estimate === true && next.d.types.length > 0 && next.d.types.every((x) => typeof x.available === 'number' && x.carried_in >= 0 && x.carried === Math.min(x.carried, x.carried_in)), next.d);
    ok('the calculator takes a day from today to the end of next year, and only from those who may read the history', (await F('2020-01-01')).status === 400 && (await F(`${NOW_Y + 2}-01-01`)).status === 400 && (await F('soon')).status === 400
      && (await F(cur.today, hana.token)).status === 404 && (await F(cur.today, boss.token)).status === 200 && (await F(cur.today, A)).status === 200);
  }
  ok('HR and the supervisor read it, a colleague does not', (await j(`${H}/${emp.id}`, {}, A)).status === 200 && (await j(`${H}/${emp.id}`, {}, boss.token)).status === 200 && (await j(`${H}/${emp.id}`, {}, hana.token)).status === 404
    && (await j(`${H}/${boss.id}`, {}, emp.token)).status === 404);
  const bossList = (await j(`${H}/people`, {}, boss.token)).d.people, hanaList = (await j(`${H}/people`, {}, hana.token)).d.people;
  ok('each person gets the list of people whose history they may read', bossList.some((p) => p.id === emp.id) && !bossList.some((p) => p.id === boss.id) && !hanaList.some((p) => p.id === emp.id), { boss: bossList.length, hana: hanaList.length });
  await setHistory({ people: [hana.id] });
  ok('a chosen person reads everyone\'s history', (await j(`${H}/${emp.id}`, {}, hana.token)).status === 200 && (await j(`${H}/people`, {}, hana.token)).d.people.some((p) => p.id === boss.id));
  await setHistory({ people: [], supervisors: false });
  ok('with supervisors switched off only HR and the employee read it', (await j(`${H}/${emp.id}`, {}, boss.token)).status === 404 && (await j(`${H}/people`, {}, boss.token)).d.people.length === 0
    && (await j(`${H}/${emp.id}`, {}, emp.token)).status === 200 && (await j(`${H}/${emp.id}`, {}, A)).status === 200);
  ok('an unknown employee or year is handled', (await j(`${H}/99999999`, {}, A)).status === 404 && (await j(`${H}/nope`, {}, A)).status === 404 && (await j(`${H}/${emp.id}?year=1800`, {}, A)).d.year === NOW_Y);
  await setHistory({ supervisors: true, people: [] });
}

// ---- notifications catalogue, and tidy up
const prefs = (await j('/company/notification-prefs', {}, emp.token)).d;
ok('leave has its own notification switches', prefs.groups.includes('leave') && prefs.events.some((e) => e.key === 'leave_to_approve') && prefs.events.some((e) => e.key === 'leave_decided'), prefs.groups);
for (const id of [rule1.id, rule2.id]) await j(`${L}/approvers/${id}`, { method: 'DELETE' }, A);
for (const id of [emp.id, boss.id, hana.id, newbie.id]) await j(`/people/employees/${id}`, { method: 'DELETE' }, A);
await pool.query('DELETE FROM leave_types WHERE company_id = ? AND id IN (?)', [co.id, [study.id, expat.id, medical.id]]);
await pool.query('DELETE FROM leave_holidays WHERE company_id = ?', [co.id]);
await pool.query('UPDATE companies SET leave_settings = ? WHERE id = ?', [co.leave_settings ? JSON.stringify(co.leave_settings) : null, co.id]);
await j(`/super/companies/${co.id}/people`, { method: 'POST', body: { enabled: !!co.people_enabled } }, S);
console.log(out.join('\n'));
await pool.end();
