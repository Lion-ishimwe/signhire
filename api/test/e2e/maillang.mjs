// Emails and notices in the reader's language: the account's language, and for
// people without an account the default language of the organisation.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');
const { sendMail, L, pick, niceDate, languageFor } = await import('../../src/mailer.js');
const { renderEmail } = await import('../../src/emailTemplate.js');
const { notifyUser } = await import('../../src/notify.js');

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
const C = await login('candidate1@exam.local', 'cand1234');
const companyId = JSON.parse(Buffer.from(A.split('.')[1], 'base64url').toString()).company_id;
const candId = JSON.parse(Buffer.from(C.split('.')[1], 'base64url').toString()).id;
const stamp = Date.now().toString().slice(-6);
const last = async (to) => (await pool.query('SELECT subject, body FROM mail_outbox WHERE to_email = ? ORDER BY id DESC LIMIT 1', [to]))[0][0];
const [[was]] = await pool.query('SELECT language FROM companies WHERE id = ?', [companyId]);

// ---- the pieces
ok('a two-language text gives the asked language, and English when one is missing', pick(L('Hello', 'Bonjour'), 'fr') === 'Bonjour' && pick(L('Hello', 'Bonjour'), 'en') === 'Hello' && pick({ en: 'Only' }, 'fr') === 'Only' && pick('plain', 'fr') === 'plain' && pick(L('a', 'b')) === 'a');
ok('dates are written as people write them in each language', niceDate('2026-12-07', 'en') === '7 December 2026' && niceDate('2026-12-07', 'fr') === '7 décembre 2026');
const html = renderEmail({ subject: 's', body: 'b', buttons: [{ label: 'x', url: 'https://example.com/a' }], organization: 'Acme', lang: 'fr' });
ok('the frame of the email follows the language too', /Envoyé par Signhire pour Acme/.test(html) && /Si un bouton ne fonctionne pas/.test(html) && /Sent by Signhire for Acme/.test(renderEmail({ body: 'b', organization: 'Acme' })));

// ---- the language of a person
await pool.query("UPDATE users SET language = 'en' WHERE email IN ('candidate1@exam.local', 'assessor@exam.local')");
ok('an account starts in English', (await languageFor('candidate1@exam.local', companyId)) === 'en');
const saved = await j('/auth/profile', { method: 'PUT', body: { language: 'fr' } }, C);
ok('choosing a language in the app saves it on the account', saved.status === 200 && saved.d.user.language === 'fr' && (await languageFor('CANDIDATE1@exam.local', companyId)) === 'fr');
ok('only English and French exist', (await j('/auth/profile', { method: 'PUT', body: { language: 'de' } }, C)).status >= 400 || (await languageFor('candidate1@exam.local', companyId)) === 'fr');
await sendMail({ companyId, to: 'candidate1@exam.local', subject: L(`Welcome ${stamp}`, `Bienvenue ${stamp}`), body: L('Hello there', 'Bonjour à vous'), buttons: [{ label: L('Open', 'Ouvrir'), url: 'https://example.com/x' }] });
let m = await last('candidate1@exam.local');
ok('their emails are written in French, buttons included', m.subject === `Bienvenue ${stamp}` && m.body.startsWith('Bonjour à vous') && m.body.includes('Ouvrir: https://example.com/x'), m);
await sendMail({ companyId, to: 'assessor@exam.local', subject: L(`Welcome ${stamp}`, `Bienvenue ${stamp}`), body: L('Hello there', 'Bonjour à vous') });
m = await last('assessor@exam.local');
ok('someone who kept English still gets English', m.subject === `Welcome ${stamp}` && m.body.startsWith('Hello there'), m);
await sendMail({ companyId, to: 'assessor@exam.local', subject: `Plain ${stamp}`, body: 'One language only' });
ok('an email written in one language is sent as it is', (await last('assessor@exam.local')).subject === `Plain ${stamp}`);

// ---- people without an account follow the organisation
const outside = `outside-${stamp}@example.com`;
const get = await j('/company/candidate-notices', {}, A);
ok('the organisation has a default language, English at first', get.status === 200 && ['en', 'fr'].includes(get.d.language));
await pool.query("UPDATE companies SET language = 'en' WHERE id = ?", [companyId]);
await sendMail({ companyId, to: outside, subject: L(`Sign ${stamp}`, `Signer ${stamp}`), body: L('Please sign', 'Merci de signer') });
ok('someone without an account gets the organisation\'s language: English', (await last(outside)).subject === `Sign ${stamp}`);
const put = await j('/company/candidate-notices', { method: 'PUT', body: { language: 'fr' } }, A);
await sendMail({ companyId, to: outside, subject: L(`Sign ${stamp}`, `Signer ${stamp}`), body: L('Please sign', 'Merci de signer') });
ok('the admin changes it to French, and they get French', put.status === 200 && put.d.language === 'fr' && (await last(outside)).subject === `Signer ${stamp}` && (await last(outside)).body.startsWith('Merci de signer'), put.d);
ok('other settings are untouched by the language, and nonsense is ignored', put.d.stage_change === get.d.stage_change && (await j('/company/candidate-notices', { method: 'PUT', body: { language: 'xx' } }, A)).d.language === 'fr');
ok('only an admin sets it', (await j('/company/candidate-notices', { method: 'PUT', body: { language: 'en' } }, C)).status === 403);
await sendMail({ to: `nobody-${stamp}@example.com`, subject: L('Platform', 'Plateforme'), body: L('x', 'y') });
ok('with no account and no organisation the email is in English', (await last(`nobody-${stamp}@example.com`)).subject === 'Platform');
await sendMail({ companyId, to: outside, lang: 'en', subject: L(`Forced ${stamp}`, `Forcé ${stamp}`), body: L('x', 'y') });
ok('a caller that knows the language can say so', (await last(outside)).subject === `Forced ${stamp}`);

// ---- notices under the bell
await notifyUser(candId, 'appeal_reply', { subject: L(`Notice ${stamp}`, `Avis ${stamp}`), body: L('Something happened', 'Il s\'est passé quelque chose'), link: '/my' });
const [[notice]] = await pool.query('SELECT subject, body FROM notices WHERE user_id = ? ORDER BY id DESC LIMIT 1', [candId]);
m = await last('candidate1@exam.local');
ok('a notice and its email reach a French reader in French, greeting included', notice.subject === `Avis ${stamp}` && notice.body.startsWith('Il s\'est passé') && m.subject === `Avis ${stamp}` && m.body.startsWith('Bonjour ') && m.body.includes('Ouvrir dans Signhire'), { notice, m });

// ---- a real email of the platform, end to end
await j(`/super/companies/${companyId}/psychometric`, { method: 'POST', body: { enabled: true } }, S);
const t = (await j('/psychometric/tests', { method: 'POST', body: { title: `Lang Test ${stamp}`, scale_points: 5 } }, S)).d;
const dim = await j(`/psychometric/tests/${t.id}/dimensions`, { method: 'POST', body: { name: 'Drive' } }, S);
await j(`/psychometric/tests/${t.id}/items`, { method: 'POST', body: { dimension_id: dim.d.id, prompt: 'I finish what I start' } }, S);
await j(`/psychometric/tests/${t.id}`, { method: 'PUT', body: { status: 'published' } }, S);
const inv = await j(`/psychometric/tests/${t.id}/invite`, { method: 'POST', body: { candidate_ids: [candId] } }, A);
m = await last('candidate1@exam.local');
ok('the assessment invitation reaches a French reader in French', inv.d?.invited === 1 && m.subject.includes(`Lang Test ${stamp}`) && !/^Assessment invitation/.test(m.subject) && /^Bonjour /.test(m.body) && !/There are no right or wrong answers/.test(m.body), m);

// tidy up
await j('/auth/profile', { method: 'PUT', body: { language: 'en' } }, C);
await pool.query('UPDATE companies SET language = ? WHERE id = ?', [was.language, companyId]);
await pool.query('DELETE FROM psychometric_tests WHERE id = ?', [t.id]);
console.log(out.join('\n'));
await pool.end();
