// Approvers who are on leave. When an organisation switches this on (separately
// for leave and for requests), a step whose approver is on approved leave today
// is handed to the person covering for them, when their leave names one; with
// nobody covering, the step is passed over. A request is never approved by this:
// when nobody is left on the chain it goes to HR, as a chain with no approver does.
//
// Shared by leave (leaveFlow.js) and requests (requests.js), which keep their
// chain in the same shape: [{ employee_id, name, user_id, order, via, status }].
import { pool, localDay } from '../db.js';
import { employeesFor } from './leave.js';

// Who of these employees is on approved, full-day leave today: Map(employeeId -> { until, backup_id })
export async function awayToday(companyId, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const day = localDay();
  const [rows] = await pool.query(
    `SELECT employee_id, DATE_FORMAT(end_date, '%Y-%m-%d') AS until, backup_id FROM leave_requests
     WHERE company_id = ? AND status = 'approved' AND half_day = 0 AND start_date <= ? AND end_date >= ? AND employee_id IN (?) ORDER BY end_date`, [companyId, day, day, list]);
  // several overlapping leaves: the one that ends last says when they are back; a named cover is kept from any of them
  const out = new Map();
  for (const r of rows) out.set(r.employee_id, { until: r.until, backup_id: r.backup_id || out.get(r.employee_id)?.backup_id || null });
  return out;
}

// Settle the step a request stands on. Changes `chain` in place.
//   an approver who is away and not marked "always required" gets the status 'away';
//   their cover, if their leave names one, is added to the same step (a cover who is away too is passed over, not replaced again);
//   a step left with nobody moves the request to the next step that has someone.
// Returns { step, changed, fresh }: fresh are the people to tell now (the covers added, or everyone on the step the request moved to).
export async function passOver({ companyId, chain, step, requesterId }) {
  const start = step, added = [];
  let changed = false;
  for (let guard = 0; guard < 30; guard++) {
    const waiting = chain.filter((c) => c.order === step && c.status === 'waiting');
    const away = await awayToday(companyId, waiting.filter((c) => !c.required).map((c) => c.employee_id));
    let moved = false;
    for (const c of waiting) {
      const a = c.required ? null : away.get(c.employee_id);
      if (!a) continue;
      c.status = 'away'; c.away_until = a.until; changed = moved = true;
      const coverId = c.via === 'cover' ? null : a.backup_id;
      if (!coverId || coverId === requesterId || chain.some((x) => x.employee_id === coverId && x.order === step)) continue;
      const [p] = await employeesFor(companyId, [coverId]);
      if (!p) continue;
      const cover = { employee_id: p.id, name: `${p.name} (covering for ${c.name})`, user_id: p.user_id, order: step, via: 'cover', status: 'waiting' };
      chain.push(cover); added.push(cover);
    }
    if (chain.some((c) => c.order === step && c.status === 'waiting')) { if (!moved) break; continue; } // a cover just added may be away too: look again
    const later = chain.filter((c) => c.order > step && c.status === 'waiting').map((c) => c.order);
    if (!later.length) break; // nobody left: HR decides
    step = Math.min(...later); changed = true;
  }
  const now = chain.filter((c) => c.order === step && c.status === 'waiting');
  return { step, changed, fresh: step !== start ? now : added.filter((c) => now.includes(c)) };
}
