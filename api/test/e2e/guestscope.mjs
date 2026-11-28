// A client's guest follows every position of the client, or only the positions
// chosen for them.
import 'dotenv/config';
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
const [[co]] = await pool.query("SELECT id, careers_enabled FROM companies WHERE name = 'Acme Assessments Ltd'");
await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: true } }, S);

// a client with three positions: two shared with guests, one not shared yet
const client = (await j('/careers/clients', { method: 'POST', body: { name: `Scope Client ${stamp}` } }, A)).d;
const elsewhere = (await j('/careers/clients', { method: 'POST', body: { name: `Other Client ${stamp}` } }, A)).d;
const stages = (await j('/careers/stages', {}, A)).d;
const first = stages.find((s) => s.kind === 'open');
const mk = async (title, cid, shared) => (await j('/careers/jobs', { method: 'POST', body: { title, description: 'A position for the guest scope checks.', status: 'published', client_id: cid, guest_from_stage_id: shared ? first.id : null } }, A)).d;
const j1 = await mk(`One ${stamp}`, client.id, true), j2 = await mk(`Two ${stamp}`, client.id, true), j3 = await mk(`Three ${stamp}`, client.id, false);
const foreign = await mk(`Foreign ${stamp}`, elsewhere.id, true);
ok('the client and its positions exist', client.id > 0 && j1.id > 0 && j2.id > 0 && j3.id > 0 && foreign.id > 0, { client, j1 });
for (const jb of [j1, j2]) {
  await pool.query("INSERT INTO applicants (company_id, job_id, source, name, email, status, applied_at, stage_id, stage_changed_at, consent_at) VALUES (?, ?, 'job', ?, ?, 'new', NOW(), ?, NOW(), NOW())",
    [co.id, jb.id, `Person ${jb.id}`, `person-${jb.id}-${stamp}@test.invalid`, first.id]);
}

async function guest(name, body) {
  const email = `${name}-${stamp}@client.example.com`;
  const r = await j(`/careers/clients/${client.id}/guests`, { method: 'POST', body: { name, email, days: 5, ...body } }, A);
  if (r.status !== 201) return { r };
  const t0 = await login(email, r.d.temp_password);
  await j('/auth/change-password', { method: 'POST', body: { current_password: r.d.temp_password, new_password: `Guest-${stamp}-Pass1` } }, t0);
  return { r, id: r.d.user_id, token: await login(email, `Guest-${stamp}-Pass1`) };
}
const titles = async (token) => ((await j('/guest/positions', {}, token)).d.clients.find((c) => c.client_id === client.id)?.positions || []).map((p) => p.title).sort();

// ---- all positions (the default)
const all = await guest('all', {});
ok('by default a guest follows all positions of the client', all.r.status === 201 && all.r.d.job_ids === null, all.r.d);
ok('they see every shared position, never the one not shared yet', (await titles(all.token)).join() === [j1.title, j2.title].sort().join(), await titles(all.token));

// ---- specific positions
ok('a list of positions must not be empty', (await guest('none', { job_ids: [] })).r.status === 400);
ok('a position of another client is refused', (await guest('wrong', { job_ids: [j1.id, foreign.id] })).r.status === 400);
const one = await guest('one', { job_ids: [j2.id, j3.id] });
ok('a guest can be given specific positions', one.r.status === 201 && one.r.d.job_ids.join() === [j2.id, j3.id].join(), one.r.d);
ok('they see only those, and still only once shared', (await titles(one.token)).join() === j2.title, await titles(one.token));
ok('they can open a position chosen for them', (await j(`/guest/positions/${j2.id}`, {}, one.token)).status === 200);
const blocked = await j(`/guest/positions/${j1.id}`, {}, one.token);
ok('another position of the same client is closed to them', blocked.status === 404, blocked.d);
const [[p1]] = await pool.query('SELECT id FROM applicants WHERE job_id = ?', [j1.id]);
ok('and so are its candidates\' files', (await j(`/guest/applicants/${p1.id}/cv`, {}, one.token)).status === 404);
ok('the guest with all positions can still open it', (await j(`/guest/positions/${j1.id}`, {}, all.token)).status === 200);

// ---- the staff page, and changing the choice
const listed = (await j(`/careers/clients/${client.id}`, {}, A)).d.guests;
ok('the client page shows what each guest follows', listed.find((g) => g.user_id === all.id).job_ids === null && listed.find((g) => g.user_id === one.id).job_ids.join() === [j2.id, j3.id].join(), listed);
await j(`/careers/jobs/${j3.id}`, { method: 'PUT', body: { title: j3.title, description: 'A position for the guest scope checks.', status: 'published', client_id: client.id, guest_from_stage_id: first.id } }, A);
ok('a chosen position appears once it is shared', (await titles(one.token)).join() === [j2.title, j3.title].sort().join(), await titles(one.token));
const grantOnly = await j(`/careers/clients/${client.id}/guests/${one.id}`, { method: 'PUT', body: { see_cvs: true } }, A);
ok('changing what a guest sees keeps their positions', grantOnly.d.job_ids.join() === [j2.id, j3.id].join() && grantOnly.d.grants.see_cvs === true, grantOnly.d);
const narrowed = await j(`/careers/clients/${client.id}/guests/${one.id}`, { method: 'PUT', body: { job_ids: [j1.id] } }, A);
ok('the positions can be changed', narrowed.status === 200 && narrowed.d.job_ids.join() === String(j1.id) && (await titles(one.token)).join() === j1.title && (await j(`/guest/positions/${j2.id}`, {}, one.token)).status === 404, narrowed.d);
ok('a wrong position is refused on change too', (await j(`/careers/clients/${client.id}/guests/${one.id}`, { method: 'PUT', body: { job_ids: [foreign.id] } }, A)).status === 400 && (await j(`/careers/clients/${client.id}/guests/${one.id}`, { method: 'PUT', body: { job_ids: [] } }, A)).status === 400);
const widened = await j(`/careers/clients/${client.id}/guests/${one.id}`, { method: 'PUT', body: { job_ids: null } }, A);
ok('and set back to all positions', widened.d.job_ids === null && (await titles(one.token)).length === 3, widened.d);

if (!co.careers_enabled) await j(`/super/companies/${co.id}/careers`, { method: 'POST', body: { enabled: false } }, S);
console.log(out.join('\n'));
await pool.end();
