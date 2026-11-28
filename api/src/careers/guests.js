// Careers → client guests: people at a client (the employer you recruit for) who
// follow its positions from the guest portal. A guest reuses the ordinary guest
// account (time-bound, role 'guest'); the link to a client carries INDIVIDUAL
// grants: names, stages, CVs, contact details, internal notes. A position is shared
// through its "visible from stage" (jobs.guest_from_stage_id): the guest sees the
// candidates who reached that stage or a later one, never the dropped ones.
import { pool } from '../db.js';

export const GRANTS = ['see_names', 'see_stages', 'see_cvs', 'see_contacts', 'see_notes'];
export const GRANT_DEFAULTS = { see_names: 1, see_stages: 1, see_cvs: 0, see_contacts: 0, see_notes: 0 };
export const grantsOf = (row) => Object.fromEntries(GRANTS.map((k) => [k, !!row?.[k]]));
// body → 0/1 per grant; keys left out keep the current value
export const grantPatch = (body, cur = GRANT_DEFAULTS) => Object.fromEntries(GRANTS.map((k) => [k, body?.[k] === undefined ? (cur[k] ? 1 : 0) : (body[k] ? 1 : 0)]));

// Which positions of the client a guest follows: null = all of them, otherwise the listed ones.
// (A position is still only visible once it is shared: its "visible from stage".)
export function scopeOf(row) {
  let v = row?.job_ids;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
  return Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : null;
}
export const inScope = (row, jobId) => { const s = scopeOf(row); return !s || s.includes(Number(jobId)); };
// body.job_ids: left out = keep; null, 'all' or not a list = all positions; a list = those positions of this client
export async function scopePatch(body, clientId, cur = null) {
  if (body?.job_ids === undefined) return scopeOf(cur);
  if (!Array.isArray(body.job_ids)) return null;
  const ids = [...new Set(body.job_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
  if (!ids.length) throw Object.assign(new Error('Choose at least one position, or give access to all positions'), { status: 400 });
  const [rows] = await pool.query('SELECT id FROM jobs WHERE client_id = ? AND deleted_at IS NULL AND id IN (?)', [clientId, ids]);
  if (rows.length !== ids.length) throw Object.assign(new Error('One of the positions does not belong to this client'), { status: 400 });
  return ids;
}

// Guests of one client, as the staff page shows them
export async function clientGuests(clientId) {
  const [rows] = await pool.query(
    `SELECT g.id, g.user_id, g.see_names, g.see_stages, g.see_cvs, g.see_contacts, g.see_notes, g.job_ids, g.created_at, u.name, u.email, u.guest_expires_at, u.is_active, u.deleted_at
     FROM client_guests g JOIN users u ON u.id = g.user_id WHERE g.client_id = ? ORDER BY u.name`, [clientId]);
  return rows.map((r) => ({
    id: r.id, user_id: r.user_id, name: r.name, email: r.email, expires_at: r.guest_expires_at,
    expired: !!(r.guest_expires_at && new Date(r.guest_expires_at) < new Date()), active: !!r.is_active && !r.deleted_at, deleted: !!r.deleted_at,
    grants: grantsOf(r), job_ids: scopeOf(r), created_at: r.created_at,
  }));
}

// The clients one guest follows, with the grants of each link
export async function guestMemberships(userId) {
  const [rows] = await pool.query(
    `SELECT g.*, c.name AS client_name, c.industry, c.location, c.company_id AS client_company_id
     FROM client_guests g JOIN clients c ON c.id = g.client_id WHERE g.user_id = ? AND c.deleted_at IS NULL ORDER BY c.name`, [userId]);
  return rows.map((r) => ({ client_id: r.client_id, client_name: r.client_name, industry: r.industry, location: r.location, company_id: r.client_company_id, grants: grantsOf(r), job_ids: scopeOf(r) }));
}

// Files shared with the client's guests: applicant id -> Set of file keys ('cv' or the form field key)
export async function sharedFilesOf(applicantIds) {
  const map = new Map();
  if (!applicantIds.length) return map;
  const [rows] = await pool.query('SELECT applicant_id, file_key FROM applicant_file_shares WHERE applicant_id IN (?)', [applicantIds]);
  for (const r of rows) { if (!map.has(r.applicant_id)) map.set(r.applicant_id, new Set()); map.get(r.applicant_id).add(r.file_key); }
  return map;
}
// The files one guest may download for a candidate: the shared ones, plus the CV under the CVs grant
export function guestFiles(row, grants, shared) {
  const out = [];
  if (row.cv_name && (grants.see_cvs || shared?.has('cv'))) out.push({ key: 'cv', label: 'CV', name: row.cv_name, size: row.cv_size, ext: row.cv_ext });
  let files = []; try { files = JSON.parse(row.files || '[]'); } catch { /* none */ }
  for (const f of files) if (shared?.has(f.key)) out.push({ key: f.key, label: f.label || f.key, name: f.name, size: f.size, ext: f.ext });
  return out;
}

// The candidates a guest may see on a shared position, shaped by the grants
export async function visibleCandidates(job, grants, stages) {
  const from = stages.find((s) => s.id === job.guest_from_stage_id);
  if (!from) return [];
  const allowed = new Set(stages.filter((s) => s.position >= from.position && s.kind !== 'rejected').map((s) => s.id));
  const [rows] = await pool.query(
    `SELECT a.id, a.name, a.email, a.phone, a.stage_id, a.stage_changed_at, a.applied_at, a.note, a.cv_name, a.cv_size, a.cv_ext, a.files, a.answers
     FROM applicants a WHERE a.job_id = ? ORDER BY a.applied_at, a.id`, [job.id]);
  const shares = await sharedFilesOf(rows.map((r) => r.id));
  const out = [];
  let n = 0;
  for (const r of rows) {
    n++; // numbered over every applicant of the position, so "Candidate 3" keeps its number as others move
    if (!allowed.has(r.stage_id)) continue;
    const st = stages.find((s) => s.id === r.stage_id);
    let ans = {}; try { ans = JSON.parse(r.answers || '{}'); } catch { /* none */ }
    const c = { id: r.id, label: grants.see_names ? r.name : `Candidate ${n}`, applied_at: r.applied_at, stage_changed_at: r.stage_changed_at, hired: st?.kind === 'hired' };
    if (grants.see_names) c.headline = [ans.current_position, ans.current_company].filter(Boolean).join(' @ ') || null;
    if (grants.see_stages) { c.stage_name = st?.name || null; c.stage_kind = st?.kind || null; }
    if (grants.see_contacts) { c.email = r.email; c.phone = r.phone; }
    if (grants.see_cvs) { c.has_cv = !!r.cv_name; c.cv_name = r.cv_name; c.cv_size = r.cv_size; }
    if (grants.see_notes) c.note = r.note;
    c.files = guestFiles(r, grants, shares.get(r.id));
    out.push(c);
  }
  return out;
}
