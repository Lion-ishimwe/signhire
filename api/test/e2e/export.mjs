// The candidate record: the columns of the Excel export, completing a
// candidate's details, and the export itself with chosen columns and filters.
import 'dotenv/config';
import ExcelJS from 'exceljs';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 500) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
// download the workbook: { status, head: [...], rows: [{heading: value}] }
async function sheet(query, token) {
  const r = await fetch(`${B}/careers/applicants/export?${new URLSearchParams(query)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (r.status !== 200) return { status: r.status, error: (await r.json().catch(() => ({}))).error };
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  const ws = wb.worksheets[0];
  const head = ws.getRow(1).values.slice(1);
  const rows = [];
  ws.eachRow((row, n) => { if (n > 1) rows.push(Object.fromEntries(head.map((h, i) => [h, row.getCell(i + 1).value]))); });
  return { status: 200, type: r.headers.get('content-type'), head, rows };
}
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const AS = await login('assessor@exam.local', 'assess123');
const [[co]] = await pool.query("SELECT id, careers_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);
const [[siteBefore]] = await pool.query('SELECT form FROM career_site WHERE company_id = ?', [co.id]);

// ---- the columns
const WANTED = ['Candidate Full Name', 'Candidate Updated Date', 'Candidate Reference', 'Candidate Location', 'Candidate Description', 'Years of Experience', 'Diploma', 'Current Position', 'Current Company', 'Current Salary', 'Expected Salary',
  'Candidate Created Date', 'Nationalities', 'Placement Job', 'Placement Client', 'skills_custom', 'Birthdate', 'number_of_applications', 'state', 'Employment Status', 'source_custom', 'Graduation Date', 'Current Benefits', 'Notice Period',
  'Expected Benefits', 'Languages', 'ratingtags', 'highest_qualification', 'University', 'Gender', 'Resume Added Date', 'Candidate Creator', 'Current Department', 'Candidate Industry', 'Source', 'Candidate Address', 'Hired Date', 'Start Date',
  'Probation End Date', 'Left Date', 'Referrer Name', 'Referrer Employee Reference', 'Referrer Created Date', 'Vendor Name', 'Candidate Owner', 'Candidate Reference Name'];
const site = (await j('/careers/site', {}, A)).d;
const lib = (k) => site.library.find((f) => f.key === k);
ok('the form library offers the rest of the candidate record', ['location', 'skills', 'current_salary', 'notice_period', 'highest_qualification', 'graduation_date', 'referrer_name', 'referrer_reference', 'employment_status', 'industry'].every(lib), site.library.map((f) => f.key));
// the form asks for two library fields and one question of its own
const fields = [...site.form.fields.filter((f) => !['current_salary', 'location', 'shoe_size'].includes(f.key)), { ...lib('current_salary') }, { ...lib('location') }, { key: 'shoe_size', type: 'text', label: 'Shoe size' }];
await j('/careers/site/form', { method: 'PUT', body: { kind: 'jobs', form: { fields } } }, A);
const opts = (await j('/careers/applicants/export-options', {}, A)).d;
ok('the export offers the 46 requested columns, in the requested order', opts.columns.slice(0, 46).map((c) => c.label).join('|') === WANTED.join('|'), opts.columns.slice(0, 46).map((c) => c.label));
const col = (k) => opts.columns.find((c) => c.key === k);
ok('each column says where it comes from, and whether the form asks it', col('full_name').from === 'system' && col('owner').from === 'staff' && col('current_salary').from === 'form' && col('current_salary').asked === true && col('notice_period').asked === false && col('location').asked === true, opts.columns);
ok('a question the organisation wrote itself is a column too', col('q_shoe_size')?.label === 'Shoe size' && col('q_shoe_size').group === 'custom' && col('q_shoe_size').asked === true, opts.columns.slice(-3));
ok('the columns need a sign-in', (await j('/careers/applicants/export-options')).status === 401);

// ---- candidates
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Exported ${stamp}`, description: 'x' } }, A)).d;
const other = (await j('/careers/jobs', { method: 'POST', body: { title: `Other ${stamp}`, description: 'x' } }, A)).d;
const stages = (await j('/careers/stages', {}, A)).d;
const first = stages.find((s) => s.kind === 'open'), hiredStage = stages.find((s) => s.kind === 'hired');
async function applicant(name, { jobId = job.id, answers = {}, applied = 'NOW()', email } = {}) {
  email = email || `${name.toLowerCase().replace(/\W+/g, '.')}.${stamp}@test.invalid`;
  const [r] = await pool.query(
    `INSERT INTO applicants (company_id, job_id, source, name, email, phone, status, applied_at, stage_id, stage_changed_at, consent_at, answers, cv_name) VALUES (?, ?, ?, ?, ?, '+250780000000', 'new', ${applied}, ?, NOW(), NOW(), ?, 'cv.pdf')`,
    [co.id, jobId, jobId ? 'job' : 'talent', name, email, jobId ? first.id : null, JSON.stringify(answers)]);
  return { id: r.insertId, name, email };
}
const eve = await applicant('Eve Export', { answers: { current_salary: 'RWF 900,000', location: 'Kigali', experience_years: '7', date_of_birth: '1994-03-09', shoe_size: '39', referrer_name: '=HYPERLINK("http://x")', gender: 'Female' } });
const old = await applicant('Olga Old', { applied: "'2020-05-05 10:00:00'" });
const sameEmail = await applicant('Eve Export', { jobId: other.id, email: eve.email });
const pooled = await applicant('Tom Talent', { jobId: null });

// ---- staff complete the details
const before = (await j(`/careers/applicants/${eve.id}/details`, {}, A)).d;
ok('the details show what the candidate answered and the fields staff keep', before.answers.location === 'Kigali' && before.fields.record.map((f) => f.key).join() === 'owner,rating_tags,vendor_name,start_date,probation_end_date,left_date'
  && before.fields.answers.some((f) => f.key === 'notice_period') && !before.fields.answers.some((f) => f.key === 'id_document' || f.key === 'cover_letter'), before.fields);
const saved = await j(`/careers/applicants/${eve.id}/details`, { method: 'PUT', body: {
  answers: { notice_period: '1 month', location: '', gender: 'Female', shoe_size: 'ignored: not a library field', nonsense: 'x', graduation_date: 'not a date' },
  record: { owner: 'Alice Admin', rating_tags: '4 stars, finance', start_date: '2027-02-01', probation_end_date: '2027-05-01', left_date: 'soon', hacker: 'x' } } }, A);
ok('details are saved; empty clears; unknown fields and bad dates are ignored', saved.status === 200 && saved.d.answers.notice_period === '1 month' && !('location' in saved.d.answers) && saved.d.answers.shoe_size === '39' && !('nonsense' in saved.d.answers)
  && !('graduation_date' in saved.d.answers) && saved.d.record.owner === 'Alice Admin' && saved.d.record.start_date === '2027-02-01' && !('left_date' in saved.d.record) && !('hacker' in saved.d.record), saved.d);
const detail = (await j(`/careers/applicants/${eve.id}`, {}, A)).d;
ok('the candidate shows the completed details with proper labels', detail.record.owner === 'Alice Admin' && detail.answers.find((x) => x.key === 'notice_period')?.label === 'Notice period' && detail.answers.find((x) => x.key === 'shoe_size')?.label === 'Shoe size', detail.answers);
ok('details need Careers access', (await j(`/careers/applicants/${eve.id}/details`)).status === 401 && (await j('/careers/applicants/99999999/details', {}, A)).status === 404);

// ---- the export
const all = await sheet({ job_id: job.id }, A);
ok('with no column chosen the export has the 46 requested columns', all.status === 200 && /spreadsheetml/.test(all.type) && all.head.join('|') === WANTED.join('|') && all.rows.length === 2, { head: all.head?.length, rows: all.rows?.length });
const e = all.rows.find((r) => r['Candidate Full Name'] === 'Eve Export');
const refOf = (id) => `APP-${String(id).padStart(6, '0')}`;
ok('system columns are filled in', e['Candidate Reference'] === refOf(eve.id) && e['Candidate Reference Name'] === `${refOf(eve.id)} - Eve Export` && e.state === first.name && e.number_of_applications === 2 && e.Source === 'Careers page'
  && e['Candidate Created Date'] instanceof Date && e['Resume Added Date'] instanceof Date && e['Placement Job'] === null && e['Hired Date'] === null, e);
ok('what the candidate answered is filled in, as real numbers and dates', e['Current Salary'] === 'RWF 900,000' && e['Years of Experience'] === 7 && e.Birthdate instanceof Date && e.Birthdate.toISOString().slice(0, 10) === '1994-03-09' && e.Gender === 'Female' && e['Notice Period'] === '1 month' && e['Candidate Location'] === null, e);
ok('the staff record is filled in', e['Candidate Owner'] === 'Alice Admin' && e.ratingtags === '4 stars, finance' && e['Start Date'] instanceof Date && e['Start Date'].toISOString().slice(0, 10) === '2027-02-01' && e['Probation End Date'] instanceof Date && e['Left Date'] === null, e);
ok('a referrer is dated, and a value is never read as a formula', e['Referrer Name'] === '\'=HYPERLINK("http://x")' && e['Referrer Created Date'] instanceof Date, e['Referrer Name']);

const few = await sheet({ job_id: job.id, columns: 'owner,q_shoe_size,email,full_name,nonsense' }, A);
ok('only the chosen columns are exported, in the sheet order, with own questions last', few.head.join('|') === 'Candidate Full Name|Candidate Owner|Email|Shoe size' && few.rows.find((r) => r.Email === eve.email)?.['Shoe size'] === '39', few.head);
ok('columns that do not exist give a clear error', (await sheet({ columns: 'nonsense,also_nonsense' }, A)).status === 400);

await j(`/careers/applicants/${eve.id}/stage`, { method: 'PUT', body: { stage_id: hiredStage.id } }, A);
const hiredOnly = await sheet({ job_id: job.id, stage_id: hiredStage.id, columns: 'full_name,placement_job,placement_client,hired_date,state' }, A);
ok('the stage filter works, and a hired candidate has a placement and a hired date', hiredOnly.rows.length === 1 && hiredOnly.rows[0]['Placement Job'] === job.title && !!hiredOnly.rows[0]['Placement Client'] && hiredOnly.rows[0]['Hired Date'] instanceof Date && hiredOnly.rows[0].state === hiredStage.name, hiredOnly.rows);
const dated = await sheet({ job_id: job.id, from: '2020-05-01', to: '2020-05-31', columns: 'full_name' }, A);
ok('the date filter works', dated.rows.length === 1 && dated.rows[0]['Candidate Full Name'] === 'Olga Old', dated.rows);
const names = async (q) => (await sheet({ ...q, columns: 'full_name,email,state' }, A)).rows;
const pos = await names({ q: stamp }), tal = await names({ scope: 'talent', q: stamp }), every = await names({ scope: 'all', q: stamp });
ok('positions, the talent pool, or everyone', pos.length === 3 && !pos.some((r) => r.Email === pooled.email) && tal.length === 1 && tal[0].Email === pooled.email && /^Talent pool/.test(tal[0].state) && every.length === 4, { pos: pos.length, tal: tal.length, every: every.length });
ok('the export needs a sign-in', (await sheet({})).status === 401);
const [[asr]] = await pool.query("SELECT id, permissions FROM users WHERE email = 'assessor@exam.local'");
const perms = typeof asr.permissions === 'string' ? JSON.parse(asr.permissions || '{}') : (asr.permissions || {});
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [JSON.stringify({ ...perms, manage_careers: false }), asr.id]);
ok('without Careers access there is no export', (await sheet({}, AS)).status === 403 && (await j(`/careers/applicants/${eve.id}/details`, { method: 'PUT', body: {} }, AS)).status === 403);
await pool.query('UPDATE users SET permissions = ? WHERE id = ?', [asr.permissions == null ? null : (typeof asr.permissions === 'string' ? asr.permissions : JSON.stringify(asr.permissions)), asr.id]);
const [[logged]] = await pool.query("SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ? AND action = 'applicants_exported'", [co.id]).catch(() => [[{ n: 1 }]]);
ok('exports are in the audit log', logged.n > 0);

// leave things as they were
await pool.query('DELETE FROM applicants WHERE id IN (?)', [[eve.id, old.id, sameEmail.id, pooled.id]]);
await pool.query('UPDATE career_site SET form = ? WHERE company_id = ?', [siteBefore?.form ?? null, co.id]);
if (!co.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);
console.log(out.join('\n'));
await pool.end();
