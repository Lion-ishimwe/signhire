// Leave requests in motion: how a request is read and shown, who is told when
// it is their turn, and what happens when someone approves or declines. Shared
// by the signed-in pages (leaveRoutes.js) and by the buttons in the approval
// email (leaveActionRoutes.js), so both decide in exactly the same way.
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { notifyUser } from '../notify.js';
import { APP_URL, L, niceDate } from '../mailer.js';
import { fail, today, parseChain, resetCarried, getSettings } from './leave.js';
import { passOver } from './away.js';

export const REQ = `SELECT r.id, r.company_id, r.employee_id, r.type_id, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date, r.half_day, r.days, r.backup_id, r.reason,
         r.attachment_name, r.status, r.chain, r.current_step, r.requested_by, r.requested_by_name, r.source, r.decided_by_name, r.decided_at, r.decline_reason, r.created_at,
         CONCAT(e.first_name, ' ', e.last_name) AS employee, e.job_title, e.user_id AS employee_user_id, t.name AS type, CONCAT(b.first_name, ' ', b.last_name) AS backup
  FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.type_id LEFT JOIN employees b ON b.id = r.backup_id`;

// viewer: { hr, employeeId }
export function shape(r, viewer = {}) {
  const chain = parseChain(r.chain);
  const waiting = r.status === 'pending' ? chain.filter((c) => c.order === r.current_step && c.status === 'waiting') : [];
  const { chain: _c, employee_user_id, requested_by, company_id, ...rest } = r;
  return {
    ...rest, days: Number(r.days), half_day: !!r.half_day, has_attachment: !!r.attachment_name, chain,
    waiting_on: r.status === 'pending' ? (waiting.length ? waiting.map((c) => c.name) : ['HR']) : [],
    // may the viewer decide it now: their step, or HR (who can always step in); never one's own request
    can_decide: r.status === 'pending' && viewer.employeeId !== r.employee_id && (!!viewer.hr || waiting.some((c) => c.employee_id === viewer.employeeId)),
    can_cancel: ['pending', 'approved'].includes(r.status) && (!!viewer.hr || (viewer.employeeId === r.employee_id && (r.status === 'pending' || r.start_date > today()))),
  };
}
export async function requestById(id, companyId = null) {
  const [[r]] = await pool.query(`${REQ} WHERE r.id = ?${companyId ? ' AND r.company_id = ?' : ''}`, companyId ? [id, companyId] : [id]);
  return r || null;
}

// ---- the buttons in the approval email: a private link per approver and request
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const LINK_DAYS = 14;
// '2026-12-07' as people write it: 7 December 2026
const nice = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
async function actionLink(requestId, employeeId) {
  const token = crypto.randomBytes(24).toString('hex');
  await pool.query('INSERT INTO leave_action_tokens (token_hash, request_id, employee_id, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))', [hash(token), requestId, employeeId, LINK_DAYS]);
  return `${APP_URL}/leave/decide/${token}`;
}
export async function tokenRow(token) {
  if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
  const [[t]] = await pool.query('SELECT id, request_id, employee_id, expires_at FROM leave_action_tokens WHERE token_hash = ?', [hash(token)]);
  return t || null;
}

// Tell the people whose turn it is. Each gets Approve, Decline and View details.
export async function notifyApprovers(r, approvers, already = null) {
  const days = Number(r.days);
  for (const c of approvers) {
    if (!c.user_id) continue; // not invited yet: they have no way in, HR decides
    const link = await actionLink(r.id, c.employee_id);
    await notifyUser(c.user_id, 'leave_to_approve', {
      subject: L(`${r.employee} asked for ${r.type}`, `${r.employee} a demandé un congé : ${r.type}`),
      body: L(`${days} day${days === 1 ? '' : 's'}, from ${r.start_date} to ${r.end_date}.${already ? ` Already approved by ${already}.` : ''} Open My leave to approve or decline.`,
        `${days} jour${days === 1 ? '' : 's'}, du ${r.start_date} au ${r.end_date}.${already ? ` Déjà approuvée par ${already}.` : ''} Ouvrez Mes congés pour approuver ou refuser.`),
      emailBody: L(`Hello ${c.name},\n\n${r.employee} asked for ${r.type}: ${days} day${days === 1 ? '' : 's'}, from ${nice(r.start_date)} to ${nice(r.end_date)}.${r.reason ? `\n\nTheir note: ${r.reason}` : ''}${r.backup ? `\n\nCovered by: ${r.backup}` : ''}${already ? `\n\nAlready approved by ${already}.` : ''}\n\nIt is your turn to decide.`,
        `Bonjour ${c.name},\n\n${r.employee} a demandé un congé (${r.type}) : ${days} jour${days === 1 ? '' : 's'}, du ${niceDate(r.start_date, 'fr')} au ${niceDate(r.end_date, 'fr')}.${r.reason ? `\n\nSa note : ${r.reason}` : ''}${r.backup ? `\n\nRemplacement assuré par : ${r.backup}` : ''}${already ? `\n\nDéjà approuvée par ${already}.` : ''}\n\nC'est à vous de décider.`),
      link: '/my/leave', companyId: r.company_id,
      buttons: [{ label: L('Approve', 'Approuver'), url: `${link}?do=approve`, kind: 'approve' }, { label: L('Decline', 'Refuser'), url: `${link}?do=decline`, kind: 'decline' }, { label: L('View details', 'Voir la demande'), url: `${link}?do=view`, kind: 'plain' }],
    }).catch((e) => console.error('leave notification failed:', e.message));
  }
}
const tellRequester = (r, subject, body) => (r.employee_user_id
  ? notifyUser(r.employee_user_id, 'leave_decided', { subject, body, link: '/my/leave', companyId: r.company_id, buttons: [{ label: L('View my leave', 'Voir mes congés'), url: `${APP_URL}/my/leave`, kind: 'primary' }] }).catch(() => {})
  : null);

// Approve or decline. viewer: { hr, employeeId }; who: the name written on the decision; user: for the audit log.
export async function decide({ r, action, reason = '', viewer, who, user }) {
  const view = shape(r, viewer);
  if (!view.can_decide) {
    throw fail(r.status === 'pending' ? 403 : 409, r.status !== 'pending' ? 'This request was already decided' : r.employee_id === viewer.employeeId ? 'You cannot approve your own leave' : 'It is not your turn to decide this request');
  }
  const chain = view.chain;
  const mine = chain.find((c) => c.order === r.current_step && c.employee_id === viewer.employeeId && c.status === 'waiting');
  const stamp = new Date().toISOString();
  if (action === 'decline') {
    const why = String(reason || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 500);
    if (mine) { mine.status = 'declined'; mine.decided_at = stamp; } else chain.push({ employee_id: viewer.employeeId || null, name: `${who} (HR)`, order: r.current_step, via: 'hr', status: 'declined', decided_at: stamp });
    for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
    const [saved] = await pool.query("UPDATE leave_requests SET chain = ?, status = 'declined', decided_by_name = ?, decided_at = NOW(), decline_reason = ? WHERE id = ? AND status = 'pending'", [JSON.stringify(chain), who, why || null, r.id]);
    if (!saved.affectedRows) throw fail(409, 'This request was decided or withdrawn a moment ago. Refresh to see where it stands.');
    await tellRequester(r, L(`Your ${r.type} was declined`, `Votre demande de congé (${r.type}) a été refusée`),
      L(`${r.start_date} to ${r.end_date}. Declined by ${who}.${why ? ` Reason: ${why}` : ''}`, `Du ${r.start_date} au ${r.end_date}. Refusée par ${who}.${why ? ` Motif : ${why}` : ''}`));
    if (user) audit(user, 'leave_declined', `${r.type} of ${r.employee} (${r.start_date} to ${r.end_date}) declined`);
    return shape(await requestById(r.id), viewer);
  }
  let done = true, next = r.current_step;
  if (mine) {
    mine.status = 'approved'; mine.decided_at = stamp;
    // one approval is enough for a step; the others on it are no longer asked
    for (const c of chain) if (c.order === r.current_step && c.status === 'waiting') c.status = 'skipped';
    const later = chain.filter((c) => c.order > r.current_step).map((c) => c.order);
    if (later.length) { done = false; next = Math.min(...later); }
  } else {
    // HR stepping in settles the request whatever the chain says
    for (const c of chain) if (c.status === 'waiting') c.status = 'skipped';
    chain.push({ employee_id: viewer.employeeId || null, name: `${who} (HR)`, order: r.current_step, via: 'hr', status: 'approved', decided_at: stamp });
  }
  if (!done && (await getSettings(r.company_id)).custom.skip_away) next = (await passOver({ companyId: r.company_id, chain, step: next, requesterId: r.employee_id })).step;
  const [saved] = await pool.query("UPDATE leave_requests SET chain = ?, current_step = ?, status = ?, decided_by_name = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND current_step = ?",
    [JSON.stringify(chain), next, done ? 'approved' : 'pending', done ? who : null, done ? new Date() : null, r.id, r.current_step]);
  if (!saved.affectedRows) throw fail(409, 'This request was decided or withdrawn a moment ago. Refresh to see where it stands.');
  if (done) {
    await resetCarried(r.company_id, r.employee_id, Number(r.start_date.slice(0, 4)));
    await tellRequester(r, L(`Your ${r.type} was approved`, `Votre demande de congé (${r.type}) a été approuvée`),
      L(`${Number(r.days)} day(s), from ${r.start_date} to ${r.end_date}. Approved by ${who}.`, `${Number(r.days)} jour(s), du ${r.start_date} au ${r.end_date}. Approuvée par ${who}.`));
  } else {
    await notifyApprovers(r, chain.filter((x) => x.order === next && x.status === 'waiting'), who);
  }
  if (user) audit(user, 'leave_approved', `${r.type} of ${r.employee} (${r.start_date} to ${r.end_date}) ${done ? 'approved' : `approved at step ${r.current_step}`}`);
  return shape(await requestById(r.id), viewer);
}

// Leave requests already waiting on someone whose own leave has started: run every hour (index.js), and from Settings by HR.
export async function passOverLeave(companyId = null) {
  const [cos] = await pool.query(`SELECT id FROM companies WHERE people_enabled = 1${companyId ? ' AND id = ?' : ''}`, companyId ? [companyId] : []);
  let moved = 0;
  for (const co of cos) {
    if (!(await getSettings(co.id)).custom.skip_away) continue;
    const [rows] = await pool.query(`${REQ} WHERE r.company_id = ? AND r.status = 'pending'`, [co.id]);
    for (const r of rows) {
      const chain = parseChain(r.chain);
      if (!chain.length) continue;
      const po = await passOver({ companyId: co.id, chain, step: r.current_step, requesterId: r.employee_id });
      if (!po.changed) continue;
      const [saved] = await pool.query("UPDATE leave_requests SET chain = ?, current_step = ? WHERE id = ? AND status = 'pending' AND current_step = ?", [JSON.stringify(chain), po.step, r.id, r.current_step]);
      if (!saved.affectedRows) continue;
      moved++;
      await notifyApprovers(r, po.fresh);
    }
  }
  return moved;
}
