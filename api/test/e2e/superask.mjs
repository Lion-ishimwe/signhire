// Superadmin Ask AI: tool layer (direct, no model call) + HTTP gate
import 'dotenv/config';
const { runSuperTool, SUPER_TOOLS, ASK_TOOLS } = await import('../../src/routes/aiRoutes.js');
const { pool } = await import('../../src/db.js');

let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };

ok('super tools = platform tools + every org tool with "organization" required',
  SUPER_TOOLS.length === ASK_TOOLS.length + 2 && SUPER_TOOLS.slice(2).every((t) => t.input_schema.required.includes('organization') && t.input_schema.properties.organization));

const orgs = await runSuperTool('list_organizations', {});
ok('list_organizations', Array.isArray(orgs) && orgs.some((o) => o.name.startsWith('Acme')) && 'candidates' in orgs[0], JSON.stringify(orgs).slice(0, 200));
const ov = await runSuperTool('get_platform_overview', {});
ok('platform overview', ov.counts?.organizations >= 1 && Array.isArray(ov.live_exams) && Array.isArray(ov.ai_spend_this_month), JSON.stringify(ov.counts));
const byName = await runSuperTool('list_exams', { organization: 'acme' });
ok('org tool by partial name', byName.organization?.name?.startsWith('Acme') && byName.results?.some((e) => e.code === 'INF-201'), JSON.stringify(byName).slice(0, 160));
const byId = await runSuperTool('list_exam_results', { organization: String(orgs[0].id), code: 'INF-201' });
ok('org tool by id', byId.organization?.id === orgs[0].id && (Array.isArray(byId.results) || byId.results !== undefined || byId.attempts !== undefined), Object.keys(byId).join(','));
const missing = await runSuperTool('list_exams', {});
ok('missing organization -> guidance', typeof missing === 'string' && /which organization/i.test(missing), missing);
const unknown = await runSuperTool('list_exams', { organization: 'Nonexistent Corp' });
ok('unknown organization -> guidance', typeof unknown === 'string' && /no organization matches/i.test(unknown), unknown);
const dash = await runSuperTool('get_organization_dashboard', { organization: 'Acme' });
ok('dashboard tool scoped', dash.organization?.name?.startsWith('Acme') && dash.people !== undefined && dash.exams_by_status !== undefined, Object.keys(dash).join(','));

// HTTP gate
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d.token;
const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const st = (await j('/ai/status', {}, S)).d;
ok('superadmin status enabled by default', st.enabled === true, JSON.stringify(st));
// Without an AI key on the server (CI, a fresh install) the chat list is not offered: skip, do not fail
if (st.configured) ok('superadmin can list chats', (await j('/ai/chats', {}, S)).status === 200);
else out.push('SKIP superadmin chat list (no AI key on this server)');
ok('superadmin cannot draft exams', (await j('/ai/generate-exam', { method: 'POST', body: { job_title: 'x' } }, S)).status === 403);
ok('superadmin cannot mark', (await j('/ai/mark/1', { method: 'POST' }, S)).status === 403);
const ask = await j('/ai/ask', { method: 'POST', body: { prompt: 'How many organizations are on the platform?' } }, S);
ok('superadmin ask passes the gate (fails only on provider credits, missing key, network, or answers)', ask.status === 200 || ([502, 503].includes(ask.status) && /credits|not configured|could not reach/i.test(ask.d?.error)), `${ask.status} ${ask.d?.error || ask.d?.model}`);
ok('admin status unchanged', (await j('/ai/status', {}, A)).d.enabled === true);

console.log(out.join('\n'));
await pool.end();
