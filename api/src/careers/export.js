// The candidate record as a spreadsheet. One catalogue of columns says where
// each value comes from:
//   - the system (name, reference, dates, stage, placement, counts),
//   - the application form (what the candidate answered, when the organisation asked),
//   - the staff record (kept by recruiters: owner, vendor, rating, start and leave dates).
// The export takes the columns the user ticked, in catalogue order, and the
// organisation's own form questions can be added at the end.
import ExcelJS from 'exceljs';
import { pool, wallClock } from '../db.js';
import { ensureStages } from './pipeline.js';
import { FIELD_LIBRARY } from './defaults.js';
import { hiringMode } from './access.js';

// an organisation that hires for itself has no clients to show
const CLIENT_COLUMNS = ['placement_client', 'applied_client'];
const columnsFor = async (companyId) => ((await hiringMode(companyId)) === 'own' ? COLUMNS_ALL().filter((c) => !CLIENT_COLUMNS.includes(c.key)) : COLUMNS_ALL());

// What recruiters keep on a candidate themselves (never asked on the form)
export const RECORD_FIELDS = [
  { key: 'owner', label: 'Candidate owner', type: 'text' },
  { key: 'rating_tags', label: 'Rating and tags', type: 'text' },
  { key: 'vendor_name', label: 'Vendor name', type: 'text' },
  { key: 'start_date', label: 'Start date', type: 'date' },
  { key: 'probation_end_date', label: 'Probation end date', type: 'date' },
  { key: 'left_date', label: 'Left date', type: 'date' },
];

const ans = (key) => ({ from: 'form', field: key, get: (r) => r.answers[key] });
const rec = (key) => ({ from: 'staff', field: key, get: (r) => r.record[key] });
const sys = (get) => ({ from: 'system', get });
const ref = (r) => `APP-${String(r.id).padStart(6, '0')}`;
const hired = (r) => r.stage_kind === 'hired';

// key, the heading in the sheet, group (for the dialog), type, and where the value comes from
export const COLUMNS = [
  { key: 'full_name', label: 'Candidate Full Name', group: 'identity', ...sys((r) => r.name) },
  { key: 'updated_date', label: 'Candidate Updated Date', group: 'identity', type: 'datetime', ...sys((r) => r.updated_at || r.applied_at) },
  { key: 'reference', label: 'Candidate Reference', group: 'identity', ...sys(ref) },
  { key: 'location', label: 'Candidate Location', group: 'identity', ...ans('location') },
  { key: 'description', label: 'Candidate Description', group: 'profile', ...ans('description') },
  { key: 'experience_years', label: 'Years of Experience', group: 'profile', type: 'number', ...ans('experience_years') },
  { key: 'diploma', label: 'Diploma', group: 'education', ...ans('diploma') },
  { key: 'current_position', label: 'Current Position', group: 'profile', ...ans('current_position') },
  { key: 'current_company', label: 'Current Company', group: 'profile', ...ans('current_company') },
  { key: 'current_salary', label: 'Current Salary', group: 'pay', ...ans('current_salary') },
  { key: 'expected_salary', label: 'Expected Salary', group: 'pay', ...ans('expected_salary') },
  { key: 'created_date', label: 'Candidate Created Date', group: 'identity', type: 'datetime', ...sys((r) => r.applied_at) },
  { key: 'nationalities', label: 'Nationalities', group: 'identity', ...ans('nationality') },
  { key: 'placement_job', label: 'Placement Job', group: 'pipeline', ...sys((r) => (hired(r) ? r.job_title : null)) },
  { key: 'placement_client', label: 'Placement Client', group: 'pipeline', ...sys((r) => (hired(r) ? r.client_name : null)) },
  { key: 'skills_custom', label: 'skills_custom', group: 'profile', ...ans('skills') },
  { key: 'birthdate', label: 'Birthdate', group: 'identity', type: 'date', ...ans('date_of_birth') },
  { key: 'number_of_applications', label: 'number_of_applications', group: 'pipeline', type: 'number', ...sys((r) => r.applications) },
  { key: 'state', label: 'state', group: 'pipeline', ...sys((r) => (r.job_id ? r.stage_name : `Talent pool: ${r.talent_status || 'new'}`)) },
  { key: 'employment_status', label: 'Employment Status', group: 'profile', ...ans('employment_status') },
  { key: 'source_custom', label: 'source_custom', group: 'referral', ...ans('referral') },
  { key: 'graduation_date', label: 'Graduation Date', group: 'education', type: 'date', ...ans('graduation_date') },
  { key: 'current_benefits', label: 'Current Benefits', group: 'pay', ...ans('current_benefits') },
  { key: 'notice_period', label: 'Notice Period', group: 'pay', ...ans('notice_period') },
  { key: 'expected_benefits', label: 'Expected Benefits', group: 'pay', ...ans('expected_benefits') },
  { key: 'languages', label: 'Languages', group: 'profile', ...ans('languages') },
  { key: 'ratingtags', label: 'ratingtags', group: 'staff', ...rec('rating_tags') },
  { key: 'highest_qualification', label: 'highest_qualification', group: 'education', ...ans('highest_qualification') },
  { key: 'university', label: 'University', group: 'education', ...ans('university') },
  { key: 'gender', label: 'Gender', group: 'identity', ...ans('gender') },
  { key: 'resume_added_date', label: 'Resume Added Date', group: 'identity', type: 'datetime', ...sys((r) => (r.cv_name ? r.applied_at : null)) },
  { key: 'creator', label: 'Candidate Creator', group: 'pipeline', ...sys(() => 'Candidate (applied online)') },
  { key: 'current_department', label: 'Current Department', group: 'profile', ...ans('current_department') },
  { key: 'industry', label: 'Candidate Industry', group: 'profile', ...ans('industry') },
  { key: 'source', label: 'Source', group: 'referral', ...sys((r) => (r.source === 'talent' ? 'Talent pool page' : 'Careers page')) },
  { key: 'address', label: 'Candidate Address', group: 'identity', ...ans('address') },
  { key: 'hired_date', label: 'Hired Date', group: 'pipeline', type: 'datetime', ...sys((r) => (hired(r) ? r.hired_at : null)) },
  { key: 'start_date', label: 'Start Date', group: 'staff', type: 'date', from: 'staff', field: 'start_date', get: (r) => r.record.start_date || r.offer_start_date },
  { key: 'probation_end_date', label: 'Probation End Date', group: 'staff', type: 'date', ...rec('probation_end_date') },
  { key: 'left_date', label: 'Left Date', group: 'staff', type: 'date', ...rec('left_date') },
  { key: 'referrer_name', label: 'Referrer Name', group: 'referral', ...ans('referrer_name') },
  { key: 'referrer_reference', label: 'Referrer Employee Reference', group: 'referral', ...ans('referrer_reference') },
  { key: 'referrer_created_date', label: 'Referrer Created Date', group: 'referral', type: 'datetime', ...sys((r) => (r.answers.referrer_name || r.answers.referrer_reference ? r.applied_at : null)) },
  { key: 'vendor_name', label: 'Vendor Name', group: 'staff', ...rec('vendor_name') },
  { key: 'owner', label: 'Candidate Owner', group: 'staff', ...rec('owner') },
  { key: 'reference_name', label: 'Candidate Reference Name', group: 'identity', ...sys((r) => `${ref(r)} - ${r.name}`) },
  // useful extras that are not in the list above
  { key: 'email', label: 'Email', group: 'contact', ...sys((r) => r.email) },
  { key: 'phone', label: 'Phone', group: 'contact', ...sys((r) => r.phone) },
  { key: 'applied_job', label: 'Applied Position', group: 'pipeline', ...sys((r) => r.job_title) },
  { key: 'applied_client', label: 'Applied Client', group: 'pipeline', ...sys((r) => r.client_name) },
  { key: 'ai_match', label: 'AI Match (%)', group: 'pipeline', type: 'number', ...sys((r) => r.ai_score) },
  { key: 'drop_reason', label: 'Drop Reason', group: 'pipeline', ...sys((r) => r.drop_reason) },
];
function COLUMNS_ALL() { return COLUMNS; }
export const GROUPS = ['identity', 'contact', 'profile', 'education', 'pay', 'pipeline', 'referral', 'staff', 'custom'];
const LIBRARY_KEYS = new Set(FIELD_LIBRARY.map((f) => f.key));

const json = (v, fallback) => { if (v == null || v === '') return fallback; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return fallback; } };

// The questions of the organisation's application forms: which library fields
// are asked, and the questions the organisation wrote itself.
async function formFields(companyId) {
  const [[row]] = await pool.query('SELECT form, talent_form FROM career_site WHERE company_id = ?', [companyId]);
  const all = [...(json(row?.form, {})?.fields || []), ...(json(row?.talent_form, {})?.fields || [])].filter((f) => f && f.key && f.type !== 'file');
  const asked = new Set(all.map((f) => f.key));
  const custom = [];
  for (const f of all) {
    if (LIBRARY_KEYS.has(f.key) || ['name', 'email', 'phone', 'cv', 'cover_letter'].includes(f.key) || custom.some((c) => c.field === f.key)) continue;
    custom.push({ key: `q_${f.key}`, label: String(f.label || f.key).slice(0, 80), group: 'custom', from: 'form', field: f.key, type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : undefined, get: (r) => r.answers[f.key] });
  }
  return { asked, custom };
}

// What the export dialog shows: every column, where it comes from, and whether the form asks for it
export async function exportOptions(companyId) {
  const { asked, custom } = await formFields(companyId);
  const out = [...(await columnsFor(companyId)), ...custom].map((c) => ({ key: c.key, label: c.label, group: c.group, from: c.from, asked: c.from === 'form' ? asked.has(c.field) : undefined }));
  return { columns: out, groups: GROUPS.filter((g) => out.some((c) => c.group === g)) };
}

const day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;

// The applicants matching the filters, with everything a column may need
export async function exportRows(companyId, q = {}) {
  await ensureStages(companyId);
  const where = ['a.company_id = ?'], params = [companyId];
  if (q.scope === 'talent') where.push('a.job_id IS NULL');
  else if (q.scope !== 'all') where.push('a.job_id IS NOT NULL');
  if (Number(q.job_id) > 0) { where.push('a.job_id = ?'); params.push(Number(q.job_id)); }
  if (Number(q.client_id) > 0) { where.push('j.client_id = ?'); params.push(Number(q.client_id)); }
  if (Number(q.stage_id) > 0) { where.push('a.stage_id = ?'); params.push(Number(q.stage_id)); }
  if (day(q.from)) { where.push('a.applied_at >= ?'); params.push(`${q.from} 00:00:00`); }
  if (day(q.to)) { where.push('a.applied_at <= ?'); params.push(`${q.to} 23:59:59`); }
  const text = String(q.q || '').trim().slice(0, 100);
  if (text) { where.push('(a.name LIKE ? OR a.email LIKE ? OR a.answers LIKE ?)'); params.push(`%${text}%`, `%${text}%`, `%${text}%`); }
  const [rows] = await pool.query(
    `SELECT a.id, a.name, a.email, a.phone, a.job_id, a.source, a.answers, a.record, a.applied_at, a.updated_at, a.cv_name, a.cover_note, a.ai_score, a.drop_reason, a.talent_status,
            j.title AS job_title, cl.name AS client_name, ps.name AS stage_name, ps.kind AS stage_kind,
            (SELECT COUNT(*) FROM applicants x WHERE x.company_id = a.company_id AND x.email = a.email) AS applications,
            (SELECT MAX(h.created_at) FROM applicant_stage_history h JOIN pipeline_stages hs ON hs.id = h.to_stage_id WHERE h.applicant_id = a.id AND hs.kind = 'hired') AS hired_at,
            (SELECT DATE_FORMAT(MAX(o.start_date), '%Y-%m-%d') FROM offers o JOIN sign_documents d ON d.id = o.document_id AND d.deleted_at IS NULL AND d.status IN ('sent','completed') WHERE o.applicant_id = a.id) AS offer_start_date
     FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN clients cl ON cl.id = j.client_id LEFT JOIN pipeline_stages ps ON ps.id = a.stage_id
     WHERE ${where.join(' AND ')} ORDER BY a.applied_at DESC, a.id DESC LIMIT 5000`, params);
  return rows.map((r) => ({ ...r, answers: json(r.answers, {}) || {}, record: json(r.record, {}) || {} }));
}

// A value as Excel should hold it: real dates and numbers where the column says so
function cell(col, r) {
  let v = col.get(r);
  if (v == null || v === '') return null;
  if (col.type === 'date' || col.type === 'datetime') {
    // a calendar day stays that day; a moment is written as the organisation's clock shows it (Excel has no time zone)
    const isDay = /^\d{4}-\d{2}-\d{2}$/.test(String(v));
    const d = isDay ? new Date(`${v}T00:00:00Z`) : wallClock(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return col.type === 'date' && !isDay ? new Date(`${d.toISOString().slice(0, 10)}T00:00:00Z`) : d;
  }
  if (col.type === 'number') { const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : String(v); }
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) v = v.join(', ');
  v = String(v);
  // never let a cell be read as a formula
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v.slice(0, 8000);
}

export async function buildExport(companyId, { columns, filters }) {
  const { custom } = await formFields(companyId);
  const base = await columnsFor(companyId);
  const all = [...base, ...custom];
  const wanted = Array.isArray(columns) && columns.length ? all.filter((c) => columns.includes(c.key)) : base.filter((c) => COLUMNS.indexOf(c) < 46);
  if (!wanted.length) throw Object.assign(new Error('Choose at least one column'), { status: 400 });
  const rows = await exportRows(companyId, filters);
  const [[co]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);

  const wb = new ExcelJS.Workbook();
  wb.creator = co?.name || 'Signhire';
  wb.created = new Date();
  const ws = wb.addWorksheet('Candidates', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = wanted.map((c) => ({
    header: c.label, key: c.key,
    width: Math.min(46, Math.max(14, c.label.length + 4, c.type === 'datetime' ? 20 : 0)),
    style: c.type === 'date' ? { numFmt: 'dd mmm yyyy' } : c.type === 'datetime' ? { numFmt: 'dd mmm yyyy hh:mm' } : {},
  }));
  for (const r of rows) ws.addRow(wanted.map((c) => cell(c, r)));
  const head = ws.getRow(1);
  head.height = 22;
  head.eachCell((x) => {
    x.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0055FF' } };
    x.alignment = { vertical: 'middle' };
  });
  if (wanted.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: wanted.length } };
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), rows: rows.length, columns: wanted.length };
}

// ---- the details staff may complete on a candidate: the form answers and their own record
const EDITABLE = FIELD_LIBRARY.filter((f) => f.type !== 'file' && f.key !== 'cover_letter');
export const detailFields = () => ({ answers: EDITABLE.map(({ key, type, label, options }) => ({ key, type, label, options })), record: RECORD_FIELDS });
const clean = (v, type) => {
  const s = String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f]+/g, ' ').trim().slice(0, type === 'textarea' ? 4000 : 300);
  if (!s) return null;
  if (type === 'date') return day(s);
  return s;
};
export async function saveDetails(applicant, body) {
  const answers = { ...(json(applicant.answers, {}) || {}) }, record = { ...(json(applicant.record, {}) || {}) };
  const given = body?.answers && typeof body.answers === 'object' ? body.answers : {};
  for (const f of EDITABLE) {
    if (!(f.key in given)) continue;
    const v = clean(given[f.key], f.type);
    if (v == null) delete answers[f.key]; else answers[f.key] = v;
  }
  const rgiven = body?.record && typeof body.record === 'object' ? body.record : {};
  for (const f of RECORD_FIELDS) {
    if (!(f.key in rgiven)) continue;
    const v = clean(rgiven[f.key], f.type);
    if (v == null) delete record[f.key]; else record[f.key] = v;
  }
  await pool.query('UPDATE applicants SET answers = ?, record = ? WHERE id = ?', [JSON.stringify(answers), JSON.stringify(record), applicant.id]);
  return { answers, record };
}
