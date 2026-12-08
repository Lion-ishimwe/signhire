// Leave: the rules.
//
//   Types      each with an accrual (constant: granted at the start of the year;
//              accrued: earned per month or week worked), a group (everyone,
//              local or expatriate staff) and whether unused days carry over.
//   Balance    entitlement + carried days + adjustments - approved days, per
//              employee, type and year. Nothing is stored as a running total:
//              a balance is always worked out from the dated entries, so it can
//              always be explained.
//   Days       working days only: the organisation's working week, minus its
//              public holidays. A half day counts 0.5.
//   Approval   a chain of steps. A step is the employee's supervisor or a
//              named person, for the whole organisation or for a department,
//              a branch or chosen employees. Nobody approves their own leave.
//              With no step, HR approves.
import { pool, localDay } from '../db.js';
import { json, day } from './core.js';

export const LEAVE_NAMES = ['Annual leave', 'Business leave', 'Circumstantial leave', 'Compassionate leave', 'Long-term sick leave', 'Maternity leave', 'Miscellaneous leave', 'Paternity leave', 'Short-term sick leave'];
// A starting point every organisation edits to match its policy and the law
const STARTER_TYPES = [
  { name: 'Annual leave', accrual: 'constant', days: 18, frequency: 'year', carry_over: 1 },
  { name: 'Short-term sick leave', accrual: 'constant', days: 15, frequency: 'year', carry_over: 0 },
  { name: 'Maternity leave', accrual: 'constant', days: 84, frequency: 'year', carry_over: 0 },
  { name: 'Paternity leave', accrual: 'constant', days: 7, frequency: 'year', carry_over: 0 },
  { name: 'Circumstantial leave', accrual: 'constant', days: 5, frequency: 'year', carry_over: 0 },
];
export const DEFAULT_SETTINGS = { working_days: [1, 2, 3, 4, 5], carry: { type: 'none', frequency: 'yearly', years: 1, month: 3, day: 31, max_days: null } };
// The organisation's own rules (Settings -> Leave settings -> Custom settings)
export const DEFAULT_CUSTOM = {
  past_requests: false,                 // may an employee request leave that already started
  negative: false, borrow_days: 0,      // may a balance go below zero, and how far
  min_service_months: 0,                // months worked before leave can be requested (0 = no rule)
  loyalty: { enabled: false, every_years: 3, extra_days: 1, max_extra: 5 }, // extra annual leave for years of service
  reminders: { enabled: false, days_before: 2 },                            // tell the employee and their backup before leave starts
  signature_on_report: false,           // the approver's signature on the leave report
  skip_away: false,                     // an approver who is on leave: ask their cover, or pass the step over (people/away.js)
  // leave plans (intended leave, no approval): on or off, and who sees the plans of others. HR always does.
  // remind_days: how long before the planned leave the planner is emailed to request it or cancel it (0 = never)
  plans: { enabled: true, everyone: false, supervisors: true, people: [], remind_days: 7 },
  // leave history of an employee: who may read it besides HR and the employee
  history: { supervisors: true, people: [] },
};
export const LEAVE_ICONS = ['calendar', 'briefcase', 'award', 'timer', 'users', 'guest', 'map-pin', 'mail', 'flag', 'hourglass', 'clock', 'lightbulb'];
const int = (v, min, max, dflt) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt; };
function cleanCustom(given, cur) {
  const g = given && typeof given === 'object' ? given : {};
  const bool = (k) => (typeof g[k] === 'boolean' ? g[k] : cur[k]);
  const lo = { ...cur.loyalty, ...(g.loyalty && typeof g.loyalty === 'object' ? g.loyalty : {}) };
  const re = { ...cur.reminders, ...(g.reminders && typeof g.reminders === 'object' ? g.reminders : {}) };
  const hi = { ...DEFAULT_CUSTOM.history, ...(cur.history || {}), ...(g.history && typeof g.history === 'object' ? g.history : {}) };
  const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
  const pl = { ...DEFAULT_CUSTOM.plans, ...(cur.plans || {}), ...(g.plans && typeof g.plans === 'object' ? g.plans : {}) };
  return {
    past_requests: bool('past_requests'), negative: bool('negative'), signature_on_report: bool('signature_on_report'), skip_away: bool('skip_away') === true,
    borrow_days: g.borrow_days === undefined ? cur.borrow_days : int(g.borrow_days, 0, 366, 0),
    min_service_months: g.min_service_months === undefined ? cur.min_service_months : int(g.min_service_months, 0, 60, 0),
    loyalty: { enabled: lo.enabled === true, every_years: int(lo.every_years, 1, 40, 3), extra_days: int(lo.extra_days, 1, 30, 1), max_extra: int(lo.max_extra, 1, 60, 5) },
    reminders: { enabled: re.enabled === true, days_before: int(re.days_before, 1, 30, 2) },
    plans: { enabled: pl.enabled !== false, everyone: pl.everyone === true, supervisors: pl.supervisors !== false, people: [...new Set((Array.isArray(pl.people) ? pl.people : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500), remind_days: int(pl.remind_days, 0, 90, 7) },
    history: { supervisors: hi.supervisors !== false, people: ids(hi.people) },
  };
}

export const fail = (status, message) => Object.assign(new Error(message), { status });
const D = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
export const today = () => localDay();
const round = (n) => Math.round(n * 100) / 100;

export async function getSettings(companyId) {
  const [[c]] = await pool.query('SELECT leave_settings FROM companies WHERE id = ?', [companyId]);
  const s = json(c?.leave_settings);
  const wd = Array.isArray(s.working_days) ? [...new Set(s.working_days.map(Number).filter((n) => n >= 0 && n <= 6))] : [];
  return { working_days: wd.length ? wd.sort() : DEFAULT_SETTINGS.working_days, carry: { ...DEFAULT_SETTINGS.carry, ...(s.carry || {}) }, custom: cleanCustom(s.custom, DEFAULT_CUSTOM) };
}
export async function saveSettings(companyId, body) {
  const cur = await getSettings(companyId);
  if (Array.isArray(body?.working_days)) {
    const wd = [...new Set(body.working_days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
    if (!wd.length) throw fail(400, 'Choose at least one working day');
    cur.working_days = wd;
  }
  if (body?.carry && typeof body.carry === 'object') {
    const c = body.carry;
    const type = ['none', 'expire', 'no_expire'].includes(c.type) ? c.type : cur.carry.type;
    const max = c.max_days === '' || c.max_days == null ? null : Math.max(0, Math.min(366, Number(c.max_days) || 0));
    cur.carry = {
      type, frequency: c.frequency === 'monthly' ? 'monthly' : 'yearly',
      years: Math.max(1, Math.min(10, parseInt(c.years, 10) || 1)),
      month: Math.max(1, Math.min(12, parseInt(c.month, 10) || 3)), day: Math.max(1, Math.min(31, parseInt(c.day, 10) || 31)),
      max_days: max,
    };
  }
  if (body?.custom) cur.custom = cleanCustom(body.custom, cur.custom);
  await pool.query('UPDATE companies SET leave_settings = ? WHERE id = ?', [JSON.stringify(cur), companyId]);
  return cur;
}

export async function listTypes(companyId) {
  let [rows] = await pool.query("SELECT id, name, accrual, employee_group, days, frequency, carry_over, needs_attachment, active, color, icon, DATE_FORMAT(created_at, '%Y-%m-%d') AS created_on FROM leave_types WHERE company_id = ? ORDER BY active DESC, name", [companyId]);
  if (!rows.length) {
    const [[any]] = await pool.query('SELECT COUNT(*) AS n FROM leave_types WHERE company_id = ?', [companyId]);
    if (!any.n) {
      for (const t of STARTER_TYPES) await pool.query('INSERT INTO leave_types (company_id, name, accrual, days, frequency, carry_over) VALUES (?, ?, ?, ?, ?, ?)', [companyId, t.name, t.accrual, t.days, t.frequency, t.carry_over]);
      [rows] = await pool.query("SELECT id, name, accrual, employee_group, days, frequency, carry_over, needs_attachment, active, color, icon, DATE_FORMAT(created_at, '%Y-%m-%d') AS created_on FROM leave_types WHERE company_id = ? ORDER BY active DESC, name", [companyId]);
    }
  }
  return rows.map((t) => ({ ...t, days: Number(t.days), carry_over: !!t.carry_over, needs_attachment: !!t.needs_attachment, active: !!t.active }));
}
export function cleanType(body) {
  const name = String(body?.name ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 80);
  if (name.length < 2) throw fail(400, 'Give the leave type a name');
  const accrual = body?.accrual === 'accrued' ? 'accrued' : 'constant';
  const days = Number(body?.days);
  if (!Number.isFinite(days) || days < 0 || days > 366) throw fail(400, 'Days allowed must be a number between 0 and 366');
  // constant leave is granted per year; accrued leave per month or per week
  const frequency = accrual === 'constant' ? 'year' : body?.frequency === 'week' ? 'week' : 'month';
  return { name, accrual, days: round(days), frequency, employee_group: ['Local', 'Expatriate'].includes(body?.employee_group) ? body.employee_group : 'all',
    carry_over: body?.carry_over ? 1 : 0, needs_attachment: body?.needs_attachment ? 1 : 0, active: body?.active === false ? 0 : 1,
    color: /^#[0-9a-f]{6}$/i.test(body?.color || '') ? body.color.toLowerCase() : null, icon: LEAVE_ICONS.includes(body?.icon) ? body.icon : null };
}

export async function holidaySet(companyId, from, to) {
  const [rows] = await pool.query("SELECT DATE_FORMAT(day, '%Y-%m-%d') AS d FROM leave_holidays WHERE company_id = ? AND day BETWEEN ? AND ?", [companyId, from, to]);
  return new Set(rows.map((r) => r.d));
}
// Working days from start to end, both included
export function countDays(start, end, settings, holidays) {
  let n = 0;
  for (let d = D(start); d <= D(end); d.setUTCDate(d.getUTCDate() + 1)) if (settings.working_days.includes(d.getUTCDay()) && !holidays.has(iso(d))) n++;
  return n;
}

// What the type grants this employee in a year, as of a date
export function entitlement(type, employee, year, asOf) {
  const group = employee.employee_group || null;
  if (type.employee_group !== 'all' && group !== type.employee_group) return null; // not for this employee
  const first = `${year}-01-01`, last = `${year}-12-31`;
  const joined = employee.joining_date || null;
  if (joined && joined > last) return 0;
  if (type.accrual === 'constant') return type.days;
  const from = joined && joined > first ? joined : first, to = asOf < last ? asOf : last;
  if (to < from) return 0;
  if (type.frequency === 'week') return round(type.days * (Math.floor((D(to) - D(from)) / (7 * 86400000)) + 1));
  return round(type.days * (D(to).getUTCMonth() - D(from).getUTCMonth() + 1));
}

// Extra annual leave for years of service: so many days for every N full years, up to a limit
export function loyaltyDays(type, employee, year, custom) {
  const lo = custom?.loyalty;
  if (!lo?.enabled || !/annual/i.test(type.name) || !employee.joining_date) return 0;
  const years = Math.floor((D(`${year}-01-01`) - D(employee.joining_date)) / (365.25 * 86400000));
  return years < lo.every_years ? 0 : Math.min(lo.max_extra, Math.floor(years / lo.every_years) * lo.extra_days);
}

const empRows = async (companyId, ids) => {
  const [rows] = await pool.query(
    `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.status, e.department_id, e.branch_id, e.supervisor_id, e.user_id, DATE_FORMAT(e.joining_date, '%Y-%m-%d') AS joining_date, DATE_FORMAT(e.created_at, '%Y-%m-%d') AS created_on,
            JSON_UNQUOTE(JSON_EXTRACT(e.work, '$.employee_group')) AS employee_group, d.name AS department
     FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.company_id = ? AND e.deleted_at IS NULL${ids ? ' AND e.id IN (?)' : ''} ORDER BY e.first_name, e.last_name`, ids ? [companyId, ids] : [companyId]);
  return rows.map((r) => ({ ...r, name: `${r.first_name} ${r.last_name}` }));
};
export const employeesFor = empRows;

// One employee's position on one policy in a year, as of a date, from the dated entries.
// `mine`: the entries counted (carried days and adjustments); `taken`: the requests counted.
// null when the policy is not for this employee.
function position(t, p, year, custom, mine, taken, asOf) {
  const base = entitlement(t, p, year, asOf);
  if (base == null) return null;
  const cut = asOf < `${year}-12-31` ? asOf : `${year}-12-31`;
  const loyalty = loyaltyDays(t, p, year, custom);
  const ent = round(base + loyalty);
  const used = round(taken.filter((x) => x.status === 'approved').reduce((a, x) => a + Number(x.days), 0));
  const pending = round(taken.filter((x) => x.status === 'pending').reduce((a, x) => a + Number(x.days), 0));
  // an adjustment applies once, or every month from the month it was made
  const adjustments = round(mine.filter((x) => x.kind !== 'carried').reduce((a, x) => {
    const times = x.recurring ? Math.max(1, D(cut).getUTCMonth() - D(x.created_on < `${year}-01-01` ? `${year}-01-01` : x.created_on).getUTCMonth() + 1) : 1;
    return a + (x.kind === 'deduct' ? -1 : 1) * Number(x.days) * times;
  }, 0));
  // carried days that expired only count for what was taken before they expired
  const carried = round(mine.filter((x) => x.kind === 'carried').reduce((a, x) => {
    const n = Number(x.days);
    if (!x.expires_on || x.expires_on >= asOf) return a + n;
    const before = taken.filter((r) => r.status === 'approved' && r.start_date <= x.expires_on).reduce((s, r) => s + Number(r.days), 0);
    return a + Math.min(n, before);
  }, 0));
  return { loyalty, entitlement: ent, carried, adjustments, used, pending, remaining: round(ent + carried + adjustments - used) };
}

// Balances of the given employees for a year: Map(employeeId -> [{ type..., entitlement, carried, adjustments, used, pending, remaining }])
export async function balancesFor(companyId, employeeIds, year, asOf = today()) {
  const out = new Map();
  if (employeeIds && !employeeIds.length) return out;
  const people = await empRows(companyId, employeeIds);
  if (!people.length) return out;
  const ids = people.map((p) => p.id);
  const types = (await listTypes(companyId)).filter((t) => t.active);
  const { custom } = await getSettings(companyId);
  const [entries] = await pool.query(
    "SELECT employee_id, type_id, kind, days, recurring, DATE_FORMAT(expires_on, '%Y-%m-%d') AS expires_on, DATE_FORMAT(created_at, '%Y-%m-%d') AS created_on FROM leave_entries WHERE company_id = ? AND year = ? AND employee_id IN (?)", [companyId, year, ids]);
  const [reqs] = await pool.query(
    "SELECT employee_id, type_id, status, days, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date FROM leave_requests WHERE company_id = ? AND YEAR(start_date) = ? AND employee_id IN (?) AND status IN ('approved','pending')", [companyId, year, ids]);
  for (const p of people) {
    const list = [];
    for (const t of types) {
      const mine = entries.filter((x) => x.employee_id === p.id && x.type_id === t.id);
      const taken = reqs.filter((x) => x.employee_id === p.id && x.type_id === t.id);
      const pos = position(t, p, year, custom, mine, taken, asOf);
      if (!pos) continue;
      list.push({ type_id: t.id, type: t.name, accrual: t.accrual, needs_attachment: t.needs_attachment, color: t.color, icon: t.icon, ...pos });
    }
    out.set(p.id, list);
  }
  return out;
}

// What one employee's year is made of, per policy: what they started the year with, then
// month by month what was added, what they took and what was left at the end of the month.
// A leave counts in the month it starts (as it counts in the year it starts). Months still
// to come show what is already known: days still to be earned and leave already approved.
const ENTRIES = "SELECT employee_id, type_id, kind, days, recurring, DATE_FORMAT(expires_on, '%Y-%m-%d') AS expires_on, DATE_FORMAT(created_at, '%Y-%m-%d') AS created_on FROM leave_entries WHERE company_id = ? AND year = ? AND employee_id = ?";
const TAKEN = "SELECT employee_id, type_id, status, days, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date FROM leave_requests WHERE company_id = ? AND YEAR(start_date) = ? AND employee_id = ? AND status IN ('approved','pending')";
const monthEnd = (year, m) => iso(new Date(Date.UTC(year, m, 0)));
export async function statementFor(companyId, employeeId, year, asOf = today()) {
  const [p] = await empRows(companyId, [employeeId]);
  if (!p) return [];
  const types = (await listTypes(companyId)).filter((t) => t.active);
  const { custom } = await getSettings(companyId);
  const [entries] = await pool.query(ENTRIES, [companyId, year, p.id]);
  const [reqs] = await pool.query(TAKEN, [companyId, year, p.id]);
  const first = `${year}-01-01`, last = `${year}-12-31`;
  const out = [];
  for (const t of types) {
    const mine = entries.filter((x) => x.type_id === t.id);
    const taken = reqs.filter((x) => x.type_id === t.id);
    const now = position(t, p, year, custom, mine, taken, asOf);
    if (!now) continue;
    // an adjustment counts from the month it was made; one written after the year closed counts from January
    const known = (end) => mine.filter((x) => x.kind === 'carried' || x.created_on <= end || x.created_on > last);
    const approved = taken.filter((x) => x.status === 'approved');
    const start = position(t, p, year, custom, known(first), [], first);
    // days earned per month or week are earned as the year goes: none of them is there on 1 January
    const opening = round(start.remaining - (t.accrual === 'accrued' ? entitlement(t, p, year, first) : 0));
    let prev = opening;
    const months = [];
    for (let m = 1; m <= 12; m++) {
      const end = monthEnd(year, m), key = `${year}-${String(m).padStart(2, '0')}`;
      const pos = position(t, p, year, custom, known(end), approved.filter((x) => x.start_date <= end), end);
      const inMonth = (x) => x.start_date.slice(0, 7) === key;
      const took = round(approved.filter(inMonth).reduce((a, x) => a + Number(x.days), 0));
      months.push({ month: m, added: round(pos.remaining - prev + took), taken: took,
        pending: round(taken.filter((x) => x.status === 'pending' && inMonth(x)).reduce((a, x) => a + Number(x.days), 0)),
        requests: taken.filter(inMonth).length, balance: pos.remaining, state: end < asOf ? 'past' : key === asOf.slice(0, 7) ? 'current' : key < asOf.slice(0, 7) ? 'past' : 'expected' });
      prev = pos.remaining;
    }
    out.push({ type_id: t.id, type: t.name, accrual: t.accrual, frequency: t.frequency, days: t.days, color: t.color, icon: t.icon, opening, months,
      taken: now.used, pending: now.pending, remaining: now.remaining, closing: months[11].balance });
  }
  return out;
}

// What the balance would be on a later day, this year or next. This year: what is earned by
// then, less every leave already approved for the year. Next year is an estimate: what this
// year is expected to leave is carried by the organisation's rules, next year's days are added
// as they are earned, and leave already approved for next year is taken off.
export async function forecastFor(companyId, employeeId, date) {
  const [p] = await empRows(companyId, [employeeId]);
  if (!p) return [];
  const settings = await getSettings(companyId);
  const types = (await listTypes(companyId)).filter((t) => t.active);
  const nowYear = Number(today().slice(0, 4)), year = Number(date.slice(0, 4));
  const [entries] = await pool.query(ENTRIES, [companyId, nowYear, p.id]);
  const [reqs] = await pool.query(TAKEN, [companyId, nowYear, p.id]);
  const [nextEntries] = year > nowYear ? await pool.query(ENTRIES, [companyId, year, p.id]) : [[]];
  const [nextReqs] = year > nowYear ? await pool.query(TAKEN, [companyId, year, p.id]) : [[]];
  const c = settings.carry;
  const deadline = c.type === 'no_expire' ? null : c.frequency === 'yearly' ? `${year - 1 + c.years}-12-31` : iso(new Date(Date.UTC(year, c.month - 1, Math.min(c.day, new Date(Date.UTC(year, c.month, 0)).getUTCDate()))));
  const out = [];
  for (const t of types) {
    const mine = entries.filter((x) => x.type_id === t.id), taken = reqs.filter((x) => x.type_id === t.id);
    let pos, carriedIn = null;
    if (year === nowYear) pos = position(t, p, year, settings.custom, mine, taken, date);
    else {
      const close = position(t, p, nowYear, settings.custom, mine, taken, `${nowYear}-12-31`);
      if (!close) continue;
      carriedIn = t.carry_over && c.type !== 'none' ? Math.max(0, close.remaining) : 0;
      if (c.max_days != null) carriedIn = Math.min(carriedIn, c.max_days);
      carriedIn = round(carriedIn);
      const next = nextEntries.filter((x) => x.type_id === t.id && x.kind !== 'carried');
      pos = position(t, p, year, settings.custom, [...next, { kind: 'carried', days: carriedIn, expires_on: deadline }], nextReqs.filter((x) => x.type_id === t.id), date);
    }
    if (!pos) continue;
    out.push({ type_id: t.id, type: t.name, available: pos.remaining, pending: pos.pending, if_pending: round(pos.remaining - pos.pending),
      entitlement: pos.entitlement, carried: pos.carried, adjustments: pos.adjustments, taken: pos.used, carried_in: carriedIn, carry_expires: carriedIn ? deadline : null });
  }
  return out;
}

// At the start of a year, unused days of the policies that roll over become "carried" entries.
//   - Written once per employee, policy and year: a unique key makes a second writer a no-op,
//     so two requests arriving together cannot double them. A zero entry marks "done".
//   - Only from a year that was really tracked here: the employee and the policy must both have
//     existed before this year began. Otherwise there is no history to carry (opening balances
//     are entered as adjustments).
//   - Days are used oldest first. What is left of days that were themselves carried keeps its
//     own deadline; only freshly earned days get a new one. So a deadline is a real deadline.
export async function ensureCarried(companyId, employeeIds, year) {
  const settings = await getSettings(companyId);
  const types = (await listTypes(companyId)).filter((t) => t.active && t.carry_over);
  if (settings.carry.type === 'none' || !types.length || (employeeIds && !employeeIds.length)) return;
  const people = await empRows(companyId, employeeIds);
  if (!people.length) return;
  const ids = people.map((p) => p.id);
  const start = `${year}-01-01`;
  const [done] = await pool.query("SELECT employee_id, type_id FROM leave_entries WHERE company_id = ? AND year = ? AND kind = 'carried' AND employee_id IN (?)", [companyId, year, ids]);
  const todo = people.filter((p) => types.some((t) => !done.some((x) => x.employee_id === p.id && x.type_id === t.id)));
  if (!todo.length) return;
  const todoIds = todo.map((p) => p.id);
  // last year's closing position: days whose deadline has passed by 1 January count only for what was taken in time
  const prev = await balancesFor(companyId, todoIds, year - 1, start);
  const [old] = await pool.query(
    "SELECT employee_id, type_id, days, DATE_FORMAT(expires_on, '%Y-%m-%d') AS expires_on FROM leave_entries WHERE company_id = ? AND year = ? AND kind = 'carried' AND days > 0 AND employee_id IN (?) ORDER BY (expires_on IS NULL), expires_on", [companyId, year - 1, todoIds]);
  const c = settings.carry;
  const fresh = c.type === 'no_expire' ? null : c.frequency === 'yearly' ? `${year - 1 + c.years}-12-31` : iso(new Date(Date.UTC(year, c.month - 1, Math.min(c.day, new Date(Date.UTC(year, c.month, 0)).getUTCDate()))));
  const put = (p, t, n, days, expires) => pool.query(
    "INSERT IGNORE INTO leave_entries (company_id, employee_id, type_id, year, kind, days, expires_on, reason, carry_key) VALUES (?, ?, ?, ?, 'carried', ?, ?, ?, ?)",
    [companyId, p.id, t.id, year, round(days), expires, `Carried over from ${year - 1}`, `${p.id}-${t.id}-${year}-${n}`]);
  for (const p of todo) {
    for (const t of types) {
      if (done.some((x) => x.employee_id === p.id && x.type_id === t.id)) continue;
      const b = prev.get(p.id)?.find((x) => x.type_id === t.id);
      const tracked = b && p.created_on < start && t.created_on < start && !(p.joining_date && p.joining_date >= start);
      let left = tracked ? Math.max(0, b.remaining) : 0;
      if (c.max_days != null) left = Math.min(left, c.max_days);
      // last year's leave is taken from carried days first, oldest deadline first; what remains of those keeps its deadline
      let used = tracked ? b.used : 0, n = 1;
      for (const o of old.filter((x) => x.employee_id === p.id && x.type_id === t.id)) {
        const spent = Math.min(Number(o.days), used); used -= spent;
        const rest = o.expires_on && o.expires_on < start ? 0 : Math.min(Number(o.days) - spent, left);
        if (rest > 0) { await put(p, t, n++, rest, o.expires_on); left -= rest; }
      }
      await put(p, t, 0, left, fresh); // the freshly earned days (or 0: the marker that this was done)
    }
  }
}
// Last year's figures changed after the rollover (leave approved late, history imported, an
// adjustment): the carried days of this year are worked out again on their next use.
export async function resetCarried(companyId, employeeId, changedYear) {
  const now = Number(today().slice(0, 4));
  if (changedYear >= now) return;
  await pool.query("DELETE FROM leave_entries WHERE company_id = ? AND employee_id = ? AND kind = 'carried' AND year > ?", [companyId, employeeId, changedYear]);
}

// ---- approvals
export async function listApprovers(companyId) {
  const [rows] = await pool.query(
    `SELECT a.id, a.kind, a.approver_id, a.scope, a.scope_ids, a.step, CONCAT(e.first_name, ' ', e.last_name) AS approver
     FROM leave_approvers a LEFT JOIN employees e ON e.id = a.approver_id AND e.deleted_at IS NULL WHERE a.company_id = ? ORDER BY a.step, a.id`, [companyId]);
  return rows.map((r) => ({ ...r, scope_ids: Array.isArray(json(r.scope_ids)) ? json(r.scope_ids) : [] }));
}
// The people who must approve this employee's leave, in order
export async function chainFor(companyId, employee) {
  const rules = await listApprovers(companyId);
  const applies = (r) => r.scope === 'company'
    || (r.scope === 'department' && r.scope_ids.includes(employee.department_id))
    || (r.scope === 'branch' && r.scope_ids.includes(employee.branch_id))
    || (r.scope === 'employee' && r.scope_ids.includes(employee.id));
  const chain = [];
  for (const r of rules.filter(applies)) {
    const id = r.kind === 'supervisor' ? employee.supervisor_id : r.approver_id;
    if (!id || id === employee.id || chain.some((c) => c.employee_id === id)) continue; // nobody approves their own leave, nobody approves twice
    chain.push({ employee_id: id, step: r.step, via: r.kind });
  }
  if (!chain.length) return [];
  const people = await empRows(companyId, chain.map((c) => c.employee_id));
  // someone who left is dropped first, so the steps that remain are numbered 1, 2, 3... with no gap;
  // people on the same step may approve in any order (one is enough)
  const alive = chain.map((c) => ({ ...c, p: people.find((x) => x.id === c.employee_id) })).filter((c) => c.p);
  const steps = [...new Set(alive.map((c) => c.step))].sort((a, b) => a - b);
  return alive.map((c) => ({ employee_id: c.p.id, name: c.p.name, user_id: c.p.user_id, order: steps.indexOf(c.step) + 1, via: c.via, status: 'waiting' }));
}
export const parseChain = (v) => { const c = json(v); return Array.isArray(c) ? c : []; };
export const cleanDay = day;
