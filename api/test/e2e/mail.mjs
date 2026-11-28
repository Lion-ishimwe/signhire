// Superadmin -> Email: the sending status, the test email and sending again.
// The test run has no mail server (SMTP_HOST is empty), so this checks what is
// shown and refused when sending is not set up; real delivery needs a real account.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');
const { mailReason } = await import('../../src/mailer.js');

const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');

const st = await j('/super/mail', {}, S);
ok('the superadmin sees whether sending is set up, never the password', st.status === 200 && typeof st.d.configured === 'boolean' && !('pass' in st.d) && !('password' in st.d) && typeof st.d.has_password === 'boolean' && Array.isArray(st.d.recent) && typeof st.d.week === 'object', st.d);
ok('only the superadmin', (await j('/super/mail', {}, A)).status === 403 && (await j('/super/mail')).status === 401 && (await j('/super/mail/test', { method: 'POST', body: { to: 'x@test.invalid' } }, A)).status === 403);
ok('a test needs an address', (await j('/super/mail/test', { method: 'POST', body: { to: 'nope' } }, S)).status === 400);
if (!st.d.configured) {
  const t = await j('/super/mail/test', { method: 'POST', body: { to: 'someone@test.invalid' } }, S);
  ok('without a mail server the test says so instead of pretending', t.status === 200 && t.d.delivered === false && /not set up/.test(t.d.error), t.d);
  const [r] = await pool.query("INSERT INTO mail_outbox (to_email, subject, body) VALUES ('stored@test.invalid', 'Stored only', 'body')");
  const listed = (await j('/super/mail', {}, S)).d.recent.find((m) => m.id === r.insertId);
  ok('an email written while sending is off is kept as stored only', listed?.status === 'queued' && listed.subject === 'Stored only' && !('body' in listed), listed);
  ok('it cannot be sent until sending is set up', (await j(`/super/mail/${r.insertId}/resend`, { method: 'POST' }, S)).status === 409);
  await pool.query('DELETE FROM mail_outbox WHERE id = ?', [r.insertId]);
} else out.push('SKIP checks for a server without email (this one has a mail server configured)');
ok('an unknown email is not found', (await j('/super/mail/99999999/resend', { method: 'POST' }, S)).status === 404);
ok('mail server answers are turned into something a person can act on',
  /App password/.test(mailReason(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'))) && /SMTP_HOST/.test(mailReason(new Error('getaddrinfo ENOTFOUND smtp.gmial.com')))
  && /SMTP_PORT/.test(mailReason(new Error('connect ETIMEDOUT 1.2.3.4:465'))) && /daily sending limit/i.test(mailReason(new Error('550 5.4.5 Daily user sending limit exceeded'))) && mailReason(new Error('something else')) === 'something else');
console.log(out.join('\n'));
await pool.end();
