// Requests (People): the day-to-day things staff ask for that are not leave:
// fuel, a purchase, a travel allowance, a salary advance, an item from the store.
// An organisation defines its own request types: the fields to fill in, the
// people who approve, in order, and whether someone confirms at the end that the
// thing was really given ("issued"). It is a request and approval trail, not
// accounting and not stock keeping.
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { notifyUser } from '../notify.js';
import { APP_URL, L } from '../mailer.js';
import { str, day, json } from './core.js';
import { employeesFor } from './leave.js';
import { passOver } from './away.js';
import { PAYROLL_KINDS, onRequestSettled, onRequestCancelled } from '../payroll/dues.js';

export const fail = (status, message) => Object.assign(new Error(message), { status });
export const FIELD_TYPES = ['text', 'longtext', 'number', 'amount', 'date', 'choice'];
const MAX_FIELDS = 12, MAX_STEPS = 8;
const arr = (v) => { const a = json(v); return Array.isArray(a) ? a : []; };

// ---- the starting types every organisation gets once; all of them can be changed or removed
const F = (label, type = 'text', required = true, options = []) => ({ label, type, required, options });
const STARTERS = [
  { name: 'Fuel', description: 'Fuel for a vehicle or a generator.', fulfil: 1, fields: [F('Vehicle or plate number'), F('Litres', 'number'), F('Estimated amount', 'amount', false), F('Purpose', 'longtext')] },
  { name: 'Purchase', description: 'A product or a service to buy.', fulfil: 0, fields: [F('Item'), F('Quantity', 'number'), F('Estimated amount', 'amount'), F('Why it is needed', 'longtext')] },
  { name: 'Travel and per diem', description: 'A work trip: transport, lodging and daily allowance.', fulfil: 0, fields: [F('Destination'), F('From', 'date'), F('To', 'date'), F('Amount', 'amount'), F('Purpose', 'longtext')] },
  { name: 'Salary advance', description: 'An advance on the salary, paid back over the coming months.', fulfil: 1, fields: [F('Amount', 'amount'), F('Months to pay back', 'number'), F('Reason', 'longtext', false)] },
  { name: 'Item from the store', description: 'Stationery, equipment or supplies from the store.', fulfil: 1, fields: [F('Item'), F('Quantity', 'number'), F('Reason', 'longtext', false)] },
];

const keyOf = (label, used) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'field';
  let k = base, n = 2;
  while (used.has(k)) k = `${base}_${n++}`;
  used.add(k);
  return k;
};
function cleanFields(list) {
  if (!Array.isArray(list)) return [];
  const used = new Set(), out = [];
  for (const f of list.slice(0, MAX_FIELDS)) {
    const label = str(f?.label, 80);
    if (!label) continue;
    const type = FIELD_TYPES.includes(f?.type) ? f.type : 'text';
    const options = type === 'choice' ? [...new Set((Array.isArray(f?.options) ? f.options : String(f?.options || '').split(/[\n,]/)).map((o) => str(o, 60)).filter(Boolean))].slice(0, 20) : [];
    if (type === 'choice' && options.length < 2) throw fail(400, `Give "${label}" at least two choices`);
    out.push({ key: keyOf(label, used), label, type, required: f?.required !== false && f?.required !== 0, options });
  }
  return out;
}
// steps: [{ kind: 'supervisor' } | { kind: 'person', employee_id }], in the order they approve
// min_amount: the step is asked only when the request's amount reaches it (amount rules, Settings)
const minOf = (s) => { const n = Number(String(s?.min_amount ?? '').replace(/[\s,]/g, '')); return Number.isFinite(n) && n > 0 && n <= 1e12 ? { min_amount: Math.round(n * 100) / 100 } : {}; };
// required: this approver is waited for even while on leave (approvers on leave, Settings)
const mustOf = (s) => (s?.required === true ? { required: true } : {});
async function cleanSteps(companyId, list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const s of list.slice(0, MAX_STEPS)) {
    if (s?.kind === 'supervisor') { if (!out.some((x) => x.kind === 'supervisor')) out.push({ kind: 'supervisor', ...minOf(s), ...mustOf(s) }); continue; }
    const id = Number(s?.employee_id);
    if (!id || out.some((x) => x.employee_id === id)) continue;
    out.push({ kind: 'person', employee_id: id, ...minOf(s), ...mustOf(s) });
  }
  const ids = out.filter((s) => s.kind === 'person').map((s) => s.employee_id);
  if (ids.length) {
    const found = new Set((await employeesFor(companyId, ids)).map((e) => e.id));
    if (ids.some((id) => !found.has(id))) throw fail(400, 'One of the approvers is not an employee of this organisation');
  }
  return out;
}
async function cleanPeople(companyId, list) {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(Number).filter(Boolean))].slice(0, 10);
  if (!ids.length) return [];
  const found = new Set((await employeesFor(companyId, ids)).map((e) => e.id));
  if (ids.some((id) => !found.has(id))) throw fail(400, 'One of the people who confirm is not an employee of this organisation');
  return ids;
}

export async function cleanType(companyId, body) {
  const name = str(body?.name, 80);
  if (!name) throw fail(400, 'Give the request type a name');
  const fulfil = body?.fulfil ? 1 : 0;
  return {
    name, description: str(body?.description, 300) || null, fields: cleanFields(body?.fields), steps: await cleanSteps(companyId, body?.steps),
    fulfil, fulfil_ids: fulfil ? await cleanPeople(companyId, body?.fulfil_ids) : [], active: body?.active === false || body?.active === 0 ? 0 : 1,
    needs_attachment: body?.needs_attachment ? 1 : 0,
    // none, advance (taken back from the salary) or reimbursement (paid with the salary)
    payroll_kind: PAYROLL_KINDS.includes(body?.payroll_kind) ? body.payroll_kind : 'none',
  };
}

async function seed(companyId) {
  const [took] = await pool.query('UPDATE companies SET request_types_seeded = 1 WHERE id = ? AND request_types_seeded = 0', [companyId]);
  if (!took.affectedRows) return;
  for (const t of STARTERS) {
    await pool.query('INSERT IGNORE INTO request_types (company_id, name, description, fields, steps, fulfil, fulfil_ids) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [companyId, t.name, t.description, JSON.stringify(cleanFields(t.fields)), JSON.stringify([{ kind: 'supervisor' }]), t.fulfil, '[]']);
  }
}
// What the organisation chose under Settings, Requests
export async function getSettings(companyId) {
  const [[c]] = await pool.query('SELECT request_attachments, request_amount_rules, request_skip_away FROM companies WHERE id = ?', [companyId]);
  return { attachments: !!c?.request_attachments, amount_rules: !!c?.request_amount_rules, skip_away: !!c?.request_skip_away };
}
export async function listTypes(companyId, { all = false } = {}) {
  await seed(companyId);
  const [rows] = await pool.query(
    `SELECT t.id, t.name, t.description, t.fields, t.steps, t.fulfil, t.fulfil_ids, t.active, t.needs_attachment, t.payroll_kind, (SELECT COUNT(*) FROM staff_requests r WHERE r.type_id = t.id) AS used
     FROM request_types t WHERE t.company_id = ?${all ? '' : ' AND t.active = 1'} ORDER BY t.name`, [companyId]);
  const ids = [...new Set(rows.flatMap((r) => [...arr(r.steps).map((s) => s.employee_id), ...arr(r.fulfil_ids)]).filter(Boolean))];
  const names = new Map((ids.length ? await employeesFor(companyId, ids) : []).map((e) => [e.id, e.name]));
  return rows.map((r) => ({
    ...r, fulfil: !!r.fulfil, active: !!r.active, needs_attachment: !!r.needs_attachment, fields: arr(r.fields),
    steps: arr(r.steps).filter((s) => s.kind === 'supervisor' || names.has(s.employee_id)).map((s) => (s.kind === 'supervisor' ? s : { ...s, name: names.get(s.employee_id) })),
    fulfil_ids: arr(r.fulfil_ids).filter((id) => names.has(id)), fulfil_names: arr(r.fulfil_ids).filter((id) => names.has(id)).map((id) => names.get(id)),
  }));
}

// ---- what the person filled in, checked against the fields of the type
export function cleanValues(type, given) {
  const src = given && typeof given === 'object' ? given : {};
  const values = []; let amount = null;
  for (const f of type.fields) {
    const raw = src[f.key];
    let v = '';
    if (f.type === 'number' || f.type === 'amount') {
      const s = String(raw ?? '').replace(/[\s,]/g, '');
      if (s !== '') {
        const n = Number(s);
        if (!Number.isFinite(n) || n < 0 || n > 1e12) throw fail(400, `"${f.label}" must be a number of zero or more`);
        v = String(Math.round(n * 100) / 100);
        if (f.type === 'amount') amount = (amount || 0) + Number(v);
      }
    } else if (f.type === 'date') {
      if (String(raw ?? '') !== '') { v = day(raw); if (!v) throw fail(400, `"${f.label}" is not a valid date`); }
    } else if (f.type === 'choice') {
      v = str(raw, 60);
      if (v && !f.options.includes(v)) throw fail(400, `Choose one of the choices for "${f.label}"`);
    } else v = String(raw ?? '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f]+/g, ' ').trim().slice(0, f.type === 'longtext' ? 2000 : 190);
    if (f.required && v === '') throw fail(400, `Fill in "${f.label}"`);
    if (v !== '') values.push({ label: f.label, type: f.type, value: v });
  }
  return { values, amount };
}

// The people who must approve this employee's request, in order. A step whose person is missing,
// has left, is the requester or was already asked is passed over. An empty chain means HR decides.
// With amount rules on, a step that starts at an amount is asked only when the request reaches it.
export async function chainFor(companyId, type, employee, { amount = null, amountRules = false } = {}) {
  const wanted = [];
  for (const s of type.steps) {
    if (amountRules && s.min_amount && Number(amount || 0) < Number(s.min_amount)) continue;
    const id = s.kind === 'supervisor' ? employee.supervisor_id : s.employee_id;
    if (!id || id === employee.id || wanted.some((c) => c.id === id)) continue;
    wanted.push({ id, via: s.kind, required: s.required === true });
  }
  if (!wanted.length) return [];
  const people = await employeesFor(companyId, wanted.map((c) => c.id));
  return wanted.map((c) => ({ ...c, p: people.find((x) => x.id === c.id) })).filter((c) => c.p)
    .map((c, i) => ({ employee_id: c.p.id, name: c.p.name, user_id: c.p.user_id, order: i + 1, via: c.via, status: 'waiting', ...(c.required ? { required: true } : {}) }));
}

export const REQ = `SELECT r.id, r.company_id, r.type_id, r.type_name AS type, r.employee_id, r.title, r.field_values, r.amount, r.status, r.chain, r.current_step, r.needs_fulfil, r.fulfil_ids,
         r.decided_by_name, r.decided_at, r.decline_reason, r.fulfilled_by_name, r.fulfilled_at, r.fulfil_note, r.created_at, r.attachment_name,
         CONCAT(e.first_name, ' ', e.last_name) AS employee, e.employee_no, e.job_title, e.user_id AS employee_user_id, d.name AS department
  FROM staff_requests r JOIN employees e ON e.id = r.employee_id LEFT JOIN departments d ON d.id = e.department_id`;

// viewer: { hr, employeeId }
export function shape(r, viewer = {}) {
  const chain = arr(r.chain);
  const waiting = r.status === 'pending' ? chain.filter((c) => c.order === r.current_step && c.status === 'waiting') : [];
  const fulfilIds = arr(r.fulfil_ids);
  const { chain: _c, employee_user_id, company_id, field_values, fulfil_ids, ...rest } = r;
  return {
    ...rest, amount: r.amount == null ? null : Number(r.amount), needs_fulfil: !!r.needs_fulfil, values: arr(field_values), has_attachment: !!r.attachment_name,
    chain: chain.map(({ user_id, ...c }) => c),
    waiting_on: r.status === 'pending' ? (waiting.length ? waiting.map((c) => c.name) : ['HR']) : [],
    mine: viewer.employeeId === r.employee_id,
    // their step, or HR (who can always step in); never one's own request
    can_decide: r.status === 'pending' && viewer.employeeId !== r.employee_id && (!!viewer.hr || waiting.some((c) => c.employee_id === viewer.employeeId)),
    can_cancel: (r.status === 'pending' && (!!viewer.hr || viewer.employeeId === r.employee_id)) || (r.status === 'approved' && !!viewer.hr),
    can_fulfil: r.status === 'approved' && !!r.needs_fulfil && (!!viewer.hr || fulfilIds.includes(viewer.employeeId)),
  };
}
export async function requestById(id, companyId = null) {
  const [[r]] = await pool.query(`${REQ} WHERE r.id = ?${companyId ? ' AND r.company_id = ?' : ''}`, companyId ? [id, companyId] : [id]);
  return r || null;
}

// ---- the buttons in the approval email: a private link per approver and request
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const LINK_DAYS = 14;
async function actionLink(requestId, employeeId) {
  const token = crypto.randomBytes(24).toString('hex');
  await pool.query('INSERT INTO staff_request_tokens (token_hash, request_id, employee_id, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))', [hash(token), requestId, employeeId, LINK_DAYS]);
  return `${APP_URL}/approve/request/${token}`;
}
export async function tokenRow(token) {
  if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
  const [[t]] = await pool.query('SELECT id, request_id, employee_id, expires_at FROM staff_request_tokens WHERE token_hash = ?', [hash(token)]);
  return t || null;
}
const money = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const lines = (r) => arr(r.field_values).map((v) => `${v.label}: ${v.type === 'amount' ? money(v.value) : v.value}`).join('\n');

export async function notifyApprovers(r, approvers, already = null) {
  for (const c of approvers) {
    if (!c.user_id) continue; // not invited yet: they have no way in, HR decides
    const link = await actionLink(r.id, c.employee_id);
    await notifyUser(c.user_id, 'request_to_approve', {
      subject: L(`${r.employee} sent a request: ${r.type}`, `${r.employee} a envoyé une demande : ${r.type}`),
      body: L(`${r.title}.${already ? ` Already approved by ${already}.` : ''} Open Requests to approve or decline.`, `${r.title}.${already ? ` Déjà approuvée par ${already}.` : ''} Ouvrez Demandes pour approuver ou refuser.`),
      emailBody: L(`Hello ${c.name},\n\n${r.employee} sent a request (${r.type}): ${r.title}\n\n${lines(r)}${r.attachment_name ? `\n\nAttached: ${r.attachment_name}` : ''}${already ? `\n\nAlready approved by ${already}.` : ''}\n\nIt is your turn to decide. Use the buttons below, or open Requests in Signhire.`,
        `Bonjour ${c.name},\n\n${r.employee} a envoyé une demande (${r.type}) : ${r.title}\n\n${lines(r)}${r.attachment_name ? `\n\nPièce jointe : ${r.attachment_name}` : ''}${already ? `\n\nDéjà approuvée par ${already}.` : ''}\n\nC’est à vous de décider. Utilisez les boutons ci-dessous, ou ouvrez Demandes dans Signhire.`),
      link: '/my/requests', companyId: r.company_id,
      buttons: [{ label: L('Approve', 'Approuver'), url: `${link}?do=approve`, kind: 'approve' }, { label: L('Decline', 'Refuser'), url: `${link}?do=decline`, kind: 'decline' }, { label: L('View details', 'Voir la demande'), url: `${link}?do=view`, kind: 'plain' }],
    }).catch((e) => console.error('request notification failed:', e.message));
  }
}
const tell = (userId, r, subject, body) => (userId
  ? notifyUser(userId, 'request_decided', { subject, body, link: '/my/requests', companyId: r.company_id, buttons: [{ label: L('Open Requests', 'Ouvrir Demandes'), url: `${APP_URL}/my/requests`, kind: 'primary' }] }).catch(() => {})
  : null);
// the people who hand the thing over are told once the request is approved
async function tellFulfillers(r, who) {
  const ids = arr(r.fulfil_ids);
  if (!r.needs_fulfil || !ids.length) return;
  for (const p of await employeesFor(r.company_id, ids)) {
    await tell(p.user_id, r, L(`Approved request to issue: ${r.type}`, `Demande approuvée à remettre : ${r.type}`),
      L(`${r.employee}: ${r.title}. Approved by ${who}. Mark it as issued once it is given.`, `${r.employee} : ${r.title}. Approuvée par ${who}. Marquez-la comme remise une fois la remise faite.`));
  }
}

export async function createRequest({ companyId, employee, type, title, values, user, attachment = null }) {
  const t = str(title, 190);
  if (!t) throw fail(400, 'Say in a few words what you are asking for');
  const { values: clean, amount } = cleanValues(type, values);
  const settings = await getSettings(companyId);
  const chain = await chainFor(companyId, type, employee, { amount, amountRules: settings.amount_rules });
  // an approver who is on leave today: their cover is asked, or the step is passed over
  const step = settings.skip_away && chain.length ? (await passOver({ companyId, chain, step: 1, requesterId: employee.id })).step : 1;
  const [ins] = await pool.query(
    'INSERT INTO staff_requests (company_id, type_id, type_name, employee_id, title, field_values, amount, chain, current_step, needs_fulfil, fulfil_ids, attachment_path, attachment_name, attachment_ext) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [companyId, type.id, type.name, employee.id, t, JSON.stringify(clean), amount, JSON.stringify(chain), step, type.fulfil ? 1 : 0, JSON.stringify(type.fulfil_ids || []), attachment?.path || null, attachment?.name || null, attachment?.ext || null]);
  const r = await requestById(ins.insertId);
  await notifyApprovers(r, chain.filter((c) => c.order === step && c.status === 'waiting'));
  if (user) audit(user, 'request_created', `${type.name} request of ${r.employee}: ${t}`);
  return r;
}

// Approve or decline. viewer: { hr, employeeId }; who: the name written on the decision.
export async function decide({ r, action, reason = '', viewer, who, user }) {
  const view = shape(r, viewer);
  if (!view.can_decide) throw fail(r.status === 'pending' ? 403 : 409, r.status !== 'pending' ? 'This request was already decided' : r.employee_id === viewer.employeeId ? 'You cannot approve your own request' : 'It is not your turn to decide this request');
  const chain = arr(r.chain);
  const mine = chain.find((c) => c.order === r.current_step && c.employee_id === viewer.employeeId && c.status === 'waiting');
  const stamp = new Date().toISOString();
  const GONE = 'This request was decided or withdrawn a moment ago. Refresh to see where it stands.';
  if (action === 'decline') {
    const why = str(reason, 500);
    if (!why) throw fail(400, 'Say why you decline, so the person knows');
    if (mine) { mine.status = 'declined'; mine.decided_at = stamp; mine.comment = why; } else chain.push({ employee_id: viewer.employeeId || null, name: `${who} (HR)`, order: r.current_step, via: 'hr', status: 'declined', decided_at: stamp, comment: why });
    for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
    const [saved] = await pool.query("UPDATE staff_requests SET chain = ?, status = 'declined', decided_by_name = ?, decided_at = NOW(), decline_reason = ? WHERE id = ? AND status = 'pending'", [JSON.stringify(chain), who, why, r.id]);
    if (!saved.affectedRows) throw fail(409, GONE);
    await tell(r.employee_user_id, r, L(`Your request was declined: ${r.type}`, `Votre demande a été refusée : ${r.type}`), L(`${r.title}. Declined by ${who}. Reason: ${why}`, `${r.title}. Refusée par ${who}. Motif : ${why}`));
    if (user) audit(user, 'request_declined', `${r.type} request of ${r.employee} declined: ${r.title}`);
    return requestById(r.id);
  }
  const note = str(reason, 500) || undefined;
  let done = true, next = r.current_step;
  if (mine) {
    mine.status = 'approved'; mine.decided_at = stamp; if (note) mine.comment = note;
    const later = chain.filter((c) => c.order > r.current_step && c.status === 'waiting').map((c) => c.order);
    if (later.length) { done = false; next = Math.min(...later); }
  } else {
    // HR stepping in settles the request whatever the chain says
    for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
    chain.push({ employee_id: viewer.employeeId || null, name: `${who} (HR)`, order: r.current_step, via: 'hr', status: 'approved', decided_at: stamp, comment: note });
  }
  if (!done && (await getSettings(r.company_id)).skip_away) next = (await passOver({ companyId: r.company_id, chain, step: next, requesterId: r.employee_id })).step;
  const [saved] = await pool.query("UPDATE staff_requests SET chain = ?, current_step = ?, status = ?, decided_by_name = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND current_step = ?",
    [JSON.stringify(chain), next, done ? 'approved' : 'pending', done ? who : null, done ? new Date() : null, r.id, r.current_step]);
  if (!saved.affectedRows) throw fail(409, GONE);
  if (done) {
    await tell(r.employee_user_id, r, L(`Your request was approved: ${r.type}`, `Votre demande a été approuvée : ${r.type}`), L(`${r.title}. Approved by ${who}.`, `${r.title}. Approuvée par ${who}.`));
    await tellFulfillers(r, who);
  } else await notifyApprovers(r, chain.filter((x) => x.order === next && x.status === 'waiting'), who);
  if (user) audit(user, 'request_approved', `${r.type} request of ${r.employee} ${done ? 'approved' : `approved at step ${r.current_step}`}: ${r.title}`);
  const after = await requestById(r.id);
  if (done) await onRequestSettled(after); // a type marked for payroll: the advance or the refund reaches payroll
  return after;
}

export async function cancel({ r, viewer, who, user }) {
  if (!shape(r, viewer).can_cancel) throw fail(['pending', 'approved'].includes(r.status) ? 403 : 409, ['pending', 'approved'].includes(r.status) ? 'You cannot cancel this request' : 'This request can no longer be cancelled');
  const chain = arr(r.chain);
  for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
  const [saved] = await pool.query("UPDATE staff_requests SET chain = ?, status = 'cancelled', decided_by_name = ?, decided_at = NOW() WHERE id = ? AND status = ?", [JSON.stringify(chain), who, r.id, r.status]);
  if (!saved.affectedRows) throw fail(409, 'This request changed a moment ago. Refresh to see where it stands.');
  if (viewer.employeeId !== r.employee_id) await tell(r.employee_user_id, r, L(`Your request was cancelled: ${r.type}`, `Votre demande a été annulée : ${r.type}`), L(`${r.title}. Cancelled by ${who}.`, `${r.title}. Annulée par ${who}.`));
  if (user) audit(user, 'request_cancelled', `${r.type} request of ${r.employee} cancelled: ${r.title}`);
  const after = await requestById(r.id);
  if (r.status === 'approved') await onRequestCancelled(after);
  return after;
}

// The last step of some types: the storekeeper, the cashier or HR confirms the thing was given
export async function fulfil({ r, note = '', viewer, who, user }) {
  if (!shape(r, viewer).can_fulfil) throw fail(r.status === 'approved' ? 403 : 409, r.status === 'approved' ? 'You are not one of the people who confirm this type of request' : r.status === 'issued' ? 'This request was already marked as issued' : 'Only an approved request can be marked as issued');
  const [saved] = await pool.query("UPDATE staff_requests SET status = 'issued', fulfilled_by_name = ?, fulfilled_at = NOW(), fulfil_note = ? WHERE id = ? AND status = 'approved'", [who, str(note, 500) || null, r.id]);
  if (!saved.affectedRows) throw fail(409, 'This request changed a moment ago. Refresh to see where it stands.');
  if (viewer.employeeId !== r.employee_id) await tell(r.employee_user_id, r, L(`Your request was issued: ${r.type}`, `Votre demande a été remise : ${r.type}`), L(`${r.title}. Confirmed by ${who}.`, `${r.title}. Confirmée par ${who}.`));
  if (user) audit(user, 'request_issued', `${r.type} request of ${r.employee} marked as issued: ${r.title}`);
  const after = await requestById(r.id);
  await onRequestSettled(after);
  return after;
}

// Requests already waiting on someone whose leave has started: run every hour (index.js), and from Settings by HR.
export async function passOverRequests(companyId = null) {
  const [rows] = await pool.query(`${REQ} JOIN companies co ON co.id = r.company_id WHERE r.status = 'pending' AND co.request_skip_away = 1 AND co.people_enabled = 1${companyId ? ' AND r.company_id = ?' : ''}`, companyId ? [companyId] : []);
  let moved = 0;
  for (const r of rows) {
    const chain = arr(r.chain);
    if (!chain.length) continue;
    const po = await passOver({ companyId: r.company_id, chain, step: r.current_step, requesterId: r.employee_id });
    if (!po.changed) continue;
    const [saved] = await pool.query("UPDATE staff_requests SET chain = ?, current_step = ? WHERE id = ? AND status = 'pending' AND current_step = ?", [JSON.stringify(chain), po.step, r.id, r.current_step]);
    if (!saved.affectedRows) continue;
    moved++;
    await notifyApprovers(r, po.fresh);
  }
  return moved;
}
