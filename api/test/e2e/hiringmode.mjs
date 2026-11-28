// How an organisation recruits, set by the superadmin: for clients (an HR firm)
// or for itself (a company, an NGO). The second has no clients on screen.
import 'dotenv/config';
import ExcelJS from 'exceljs';
const { pool } = await import('../../src/db.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const stamp = `${Date.now()}`.slice(-7);

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');

// ---- existing organisations recruit for clients
const [[acme]] = await pool.query("SELECT id, hiring_mode FROM companies WHERE name = 'Acme Assessments Ltd'");
ok('an existing organisation recruits for clients', acme.hiring_mode === 'agency' && (await j('/careers/status', {}, A)).d.mode === 'agency' && (await j('/careers/status', {}, A)).d.own_client_id === null);
ok('only the superadmin sets it', (await j(`/super/companies/${acme.id}/hiring-mode`, { method: 'POST', body: { mode: 'own' } }, A)).status === 403);

// ---- creating an organisation
const bad = await j('/super/companies', { method: 'POST', body: { name: `Bad ${stamp}`, admin_email: `bad-${stamp}@test.invalid`, hiring_mode: 'franchise' } }, S);
ok('the way it recruits must be one of the two', bad.status === 400, bad.d);
const adminEmail = `ngo-admin-${stamp}@test.invalid`;
const made = await j('/super/companies', { method: 'POST', body: { name: `Helping Hands ${stamp}`, admin_name: 'Nora NGO', admin_email: adminEmail, hiring_mode: 'own' } }, S);
ok('an organisation is created as hiring for itself', made.status === 201 && made.d.id > 0, made.d);
const cid = made.d.id;
ok('the superadmin sees how it recruits', (await j(`/super/companies/${cid}`, {}, S)).d.company.hiring_mode === 'own');
await j(`/super/companies/${cid}/careers`, { method: 'POST', body: { enabled: true } }, S);
const t0 = await login(adminEmail, made.d.temp_password);
await j('/auth/change-password', { method: 'POST', body: { current_password: made.d.temp_password, new_password: `Ngo-${stamp}-Pass1` } }, t0);
const N = await login(adminEmail, `Ngo-${stamp}-Pass1`);

// ---- hiring for itself
const st = (await j('/careers/status', {}, N)).d;
ok('its Careers knows it hires for itself, under its own silent client', st.enabled === true && st.mode === 'own' && st.own_client_id > 0, st);
const [[own]] = await pool.query('SELECT name, is_default FROM clients WHERE id = ?', [st.own_client_id]);
ok('that client is the organisation itself', own.is_default === 1 && own.name === `Helping Hands ${stamp}`, own);
const noClient = await j('/careers/clients', { method: 'POST', body: { name: 'A client' } }, N);
ok('it cannot create clients', noClient.status === 403 && /hires for itself/.test(noClient.d.error), noClient.d);
const job = (await j('/careers/jobs', { method: 'POST', body: { title: `Programme Officer ${stamp}`, description: 'Runs our programmes in the field.' } }, N)).d;
ok('a position needs no client: it goes under the organisation', job.client_id === st.own_client_id, job);
const page = await j(`/careers/clients/${st.own_client_id}`, {}, N);
ok('reviewers and templates are kept on its own client', page.status === 200 && Array.isArray(page.d.guests) && (await j(`/careers/clients/${st.own_client_id}/templates`, {}, N)).status === 200);
const reviewer = await j(`/careers/clients/${st.own_client_id}/guests`, { method: 'POST', body: { name: 'Hiring Manager', email: `manager-${stamp}@test.invalid`, days: 3, job_ids: [job.id] } }, N);
ok('a reviewer can be added for a position', reviewer.status === 201 && reviewer.d.job_ids.join() === String(job.id), reviewer.d);
const opts = (await j('/careers/applicants/export-options', {}, N)).d;
ok('the export has no client columns', !opts.columns.some((c) => ['placement_client', 'applied_client'].includes(c.key)) && opts.columns.some((c) => c.key === 'placement_job'), opts.columns.map((c) => c.key));
const r = await fetch(`${B}/careers/applicants/export?scope=all`, { headers: { Authorization: `Bearer ${N}` } });
const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
const head = wb.worksheets[0].getRow(1).values.slice(1);
ok('the default export leaves the client column out', r.status === 200 && head.length === 45 && !head.includes('Placement Client') && head.includes('Placement Job'), head);
const forced = await fetch(`${B}/careers/applicants/export?scope=all&columns=full_name,placement_client,applied_client`, { headers: { Authorization: `Bearer ${N}` } });
const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(Buffer.from(await forced.arrayBuffer()));
ok('and a client column cannot be asked for', wb2.worksheets[0].getRow(1).values.slice(1).join() === 'Candidate Full Name');

// ---- switching
const toAgency = await j(`/super/companies/${cid}/hiring-mode`, { method: 'POST', body: { mode: 'agency' } }, S);
ok('the superadmin can switch it to recruiting for clients', toAgency.status === 200 && (await j('/careers/status', {}, N)).d.mode === 'agency' && (await j('/careers/status', {}, N)).d.own_client_id === null, toAgency.d);
ok('nothing moved: its position is still there', (await j('/careers/jobs', {}, N)).d.some((x) => x.id === job.id));
const client = await j('/careers/clients', { method: 'POST', body: { name: `Partner ${stamp}` } }, N);
ok('now it can create clients', client.status === 201 || client.status === 200, client.d);
ok('the export has the client columns again', (await j('/careers/applicants/export-options', {}, N)).d.columns.some((c) => c.key === 'placement_client'));
const emptyBack = await j(`/super/companies/${cid}/hiring-mode`, { method: 'POST', body: { mode: 'own' } }, S);
ok('a client without positions does not stop the switch back', emptyBack.status === 200, emptyBack.d);
await j(`/super/companies/${cid}/hiring-mode`, { method: 'POST', body: { mode: 'agency' } }, S);
const cjob = (await j('/careers/jobs', { method: 'POST', body: { title: `Partner role ${stamp}`, description: 'A role recruited for a partner.', client_id: client.d.id } }, N)).d;
const blocked = await j(`/super/companies/${cid}/hiring-mode`, { method: 'POST', body: { mode: 'own' } }, S);
ok('positions under a client block the switch, and the message names the client', blocked.status === 409 && blocked.d.error.includes(`Partner ${stamp} (1)`) && blocked.d.clients.length === 1 && (await j('/careers/status', {}, N)).d.mode === 'agency', blocked.d);
await j(`/careers/jobs/${cjob.id}`, { method: 'DELETE' }, N);
const after = await j(`/super/companies/${cid}/hiring-mode`, { method: 'POST', body: { mode: 'own' } }, S);
ok('once those positions are gone the switch goes through', after.status === 200 && (await j('/careers/status', {}, N)).d.mode === 'own', after.d);
ok('an unknown organisation or mode is refused', (await j('/super/companies/99999999/hiring-mode', { method: 'POST', body: { mode: 'own' } }, S)).status === 404 && (await j(`/super/companies/${cid}/hiring-mode`, { method: 'POST', body: { mode: 'x' } }, S)).status === 400);
const plain = await j('/super/companies', { method: 'POST', body: { name: `Plain ${stamp}`, admin_email: `plain-${stamp}@test.invalid` } }, S);
ok('without a choice an organisation recruits for clients', plain.status === 201 && (await j(`/super/companies/${plain.d.id}`, {}, S)).d.company.hiring_mode === 'agency');

// tidy up: the two organisations made here
for (const id of [cid, plain.d.id]) await j(`/super/companies/${id}`, { method: 'DELETE' }, S);
console.log(out.join('\n'));
await pool.end();
