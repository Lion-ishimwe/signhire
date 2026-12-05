// Notifications: one catalogue of events, each person's choices, and one way to send.
//
// Every event can reach a person in two ways: a notice under the bell in the
// app, and an email. People choose per event in Settings -> Notifications.
//   - Staff (admins, assessors) choose both.
//   - Candidates and guests choose the in-app notices; their emails always go
//     out, because a missed exam, interview or signing email is costly.
//   - Essential emails (new account, password reset, one-time codes, invitations
//     to someone without an account) never pass through here: they are always sent.
import { pool } from './db.js';
import { normalizePerms } from './auth.js';
import { sendMail, APP_URL, L, pick, LANGS } from './mailer.js';

const STAFF = ['admin', 'assessor'];
// key, group, who can receive it, the module it belongs to, and the defaults
export const EVENTS = [
  { key: 'doc_to_sign', group: 'documents', roles: ['admin', 'assessor', 'candidate', 'guest'], app: true, email: true },
  { key: 'doc_signed', group: 'documents', roles: STAFF, module: 'documents', app: true, email: false },
  { key: 'doc_completed', group: 'documents', roles: STAFF, module: 'documents', app: true, email: true },
  { key: 'doc_declined', group: 'documents', roles: STAFF, module: 'documents', app: true, email: true },
  { key: 'submission_ready', group: 'exams', roles: STAFF, app: true, email: false },
  { key: 'exam_ended', group: 'exams', roles: STAFF, app: true, email: false },
  { key: 'appeal_new', group: 'appeals', roles: STAFF, app: true, email: true },
  { key: 'appeal_reply', group: 'appeals', roles: ['candidate'], app: true, email: true },
  { key: 'interview_completed', group: 'interviews', roles: STAFF, module: 'interviews', app: true, email: false },
  { key: 'application_new', group: 'careers', roles: STAFF, module: 'careers', app: true, email: false },
  { key: 'user_changed', group: 'users', roles: ['admin'], app: true, email: false },
  { key: 'leave_to_approve', group: 'leave', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'leave_decided', group: 'leave', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'leave_reminder', group: 'leave', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'request_to_approve', group: 'requests', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'request_decided', group: 'requests', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'asset_assigned', group: 'assets', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'asset_answered', group: 'assets', roles: ['admin', 'assessor', 'candidate'], module: 'people', app: true, email: true },
  { key: 'payroll_to_approve', group: 'payroll', roles: STAFF, module: 'payroll', app: true, email: true },
  { key: 'payroll_decided', group: 'payroll', roles: STAFF, module: 'payroll', app: true, email: true },
  { key: 'payslip_ready', group: 'payroll', roles: ['admin', 'assessor', 'candidate'], module: 'payroll', app: true, email: true },
];
export const GROUPS = ['documents', 'exams', 'appeals', 'interviews', 'careers', 'leave', 'requests', 'assets', 'payroll', 'users'];
const BY_KEY = new Map(EVENTS.map((e) => [e.key, e]));
// roles whose emails cannot be switched off
const EMAIL_LOCKED = new Set(['candidate', 'guest']);

function parsePrefs(raw) {
  let p = raw;
  if (typeof raw === 'string') { try { p = JSON.parse(raw); } catch { p = null; } }
  const o = p && typeof p === 'object' ? p : {};
  return { app_all: o.app_all !== false, email_all: o.email_all !== false, events: o.events && typeof o.events === 'object' ? o.events : {} };
}

// What this person receives for this event, after their own choices
export function wants(user, key) {
  const ev = BY_KEY.get(key);
  if (!ev || !ev.roles.includes(user.role)) return { app: false, email: false };
  const p = parsePrefs(user.notify_prefs);
  const mine = p.events[key] || {};
  const locked = EMAIL_LOCKED.has(user.role);
  return {
    app: p.app_all && (typeof mine.app === 'boolean' ? mine.app : ev.app),
    email: locked ? true : p.email_all && (typeof mine.email === 'boolean' ? mine.email : ev.email),
  };
}

// The settings page: the events that apply to this person, with their current values
export async function prefsFor(userId) {
  const [[u]] = await pool.query('SELECT id, role, company_id, notify_prefs FROM users WHERE id = ?', [userId]);
  if (!u) return null;
  const [[c]] = u.company_id ? await pool.query('SELECT documents_enabled, interviews_enabled, careers_enabled, people_enabled, payroll_enabled FROM companies WHERE id = ?', [u.company_id]) : [[null]];
  const on = { documents: !!c?.documents_enabled, interviews: !!c?.interviews_enabled, careers: !!c?.careers_enabled, people: !!c?.people_enabled, payroll: !!c?.people_enabled && !!c?.payroll_enabled };
  const p = parsePrefs(u.notify_prefs);
  const email_locked = EMAIL_LOCKED.has(u.role);
  const events = EVENTS.filter((e) => e.roles.includes(u.role) && (!e.module || on[e.module])).map((e) => {
    const mine = p.events[e.key] || {};
    return { key: e.key, group: e.group, app: typeof mine.app === 'boolean' ? mine.app : e.app, email: email_locked ? true : (typeof mine.email === 'boolean' ? mine.email : e.email) };
  });
  return { app_all: p.app_all, email_all: email_locked ? true : p.email_all, email_locked, groups: GROUPS.filter((g) => events.some((e) => e.group === g)), events };
}

// Save choices: only known events, only booleans; a locked email choice is ignored
export async function savePrefs(userId, body) {
  const [[u]] = await pool.query('SELECT role FROM users WHERE id = ?', [userId]);
  if (!u) return null;
  const locked = EMAIL_LOCKED.has(u.role);
  const out = { app_all: body?.app_all !== false, email_all: locked ? true : body?.email_all !== false, events: {} };
  const given = body?.events && typeof body.events === 'object' ? body.events : {};
  for (const ev of EVENTS) {
    const g = given[ev.key];
    if (!g || !ev.roles.includes(u.role)) continue;
    const e = {};
    if (typeof g.app === 'boolean' && g.app !== ev.app) e.app = g.app;
    if (!locked && typeof g.email === 'boolean' && g.email !== ev.email) e.email = g.email;
    if (Object.keys(e).length) out.events[ev.key] = e; // only what differs from the default is kept
  }
  await pool.query('UPDATE users SET notify_prefs = ? WHERE id = ?', [JSON.stringify(out), userId]);
  return prefsFor(userId);
}

// Tell one person. subject + body go under the bell; the email uses emailSubject / emailBody when given.
// link is a path inside the app ("/documents/12").
export async function notifyUser(userId, key, { subject, body = '', link = null, emailSubject, emailBody, companyId = null, attachments = [], buttons = [] }) {
  if (!userId) return { app: false, email: false };
  const [[u]] = await pool.query('SELECT id, name, email, role, company_id, notify_prefs, language FROM users WHERE id = ? AND deleted_at IS NULL AND is_active = 1', [userId]);
  if (!u) return { app: false, email: false };
  // every text may be L(english, french): this person reads it in their own language
  const lang = LANGS.includes(u.language) ? u.language : 'en';
  subject = pick(subject, lang); body = pick(body, lang); emailSubject = pick(emailSubject, lang); emailBody = pick(emailBody, lang);
  const w = wants(u, key);
  if (w.app) {
    await pool.query('INSERT INTO notices (user_id, subject, body, link) VALUES (?, ?, ?, ?)', [u.id, String(subject).slice(0, 255), String(body || ''), link ? String(link).slice(0, 255) : null]);
  }
  if (w.email && u.email) {
    // with buttons the address is on the button; without, it is written out
    const text = emailBody || `${lang === 'fr' ? 'Bonjour' : 'Hello'} ${u.name || ''},\n\n${body || subject}${link && !buttons.length ? `\n\n${APP_URL}${link}` : ''}`;
    await sendMail({ companyId: companyId ?? u.company_id, to: u.email, subject: emailSubject || subject, body: text, attachments, lang,
      buttons: buttons.length ? buttons : link ? [{ label: L('Open in Signhire', 'Ouvrir dans Signhire'), url: `${APP_URL}${link}`, kind: 'primary' }] : [] });
  }
  return w;
}

// Tell the staff of an organisation. Admins always; assessors when they may see
// the thing: restricted assessors only for their exams, and module events only
// with the matching permission. `emailBody` may be a function of the user.
export async function notifyStaff(companyId, key, payload, { examId = null, perm = null, exceptUserId = null, adminsOnly = false } = {}) {
  const [users] = await pool.query(
    "SELECT id, name, role, permissions, restrict_exams FROM users WHERE company_id = ? AND deleted_at IS NULL AND is_active = 1 AND role IN ('admin','assessor')", [companyId]);
  let allowed = [];
  if (examId) [allowed] = await pool.query('SELECT assessor_id FROM assessor_exams WHERE exam_id = ?', [examId]);
  let sent = 0;
  for (const u of users) {
    if (u.id === exceptUserId) continue;
    if (u.role === 'assessor') {
      if (adminsOnly) continue;
      if (examId && u.restrict_exams && !allowed.some((a) => a.assessor_id === u.id)) continue;
      if (perm) { const p = normalizePerms(u.permissions); if (!perm.some((k) => p[k] === true)) continue; }
    }
    const one = { ...payload, emailBody: typeof payload.emailBody === 'function' ? payload.emailBody(u) : payload.emailBody, companyId };
    await notifyUser(u.id, key, one).then(() => { sent++; }).catch((e) => console.error('notification failed:', e.message));
  }
  return sent;
}

// ---- ready-made notifications for places that only know an id ----

// An exam attempt needs a person: written answers to mark, or it was ended by a rule
export async function notifyAttempt(attemptId, key) {
  const [[a]] = await pool.query(
    `SELECT t.id, e.id AS exam_id, e.code, e.title, e.company_id, u.name AS candidate
     FROM attempts t JOIN exams e ON e.id = t.exam_id JOIN users u ON u.id = t.candidate_id WHERE t.id = ?`, [attemptId]);
  if (!a) return;
  const subject = key === 'exam_ended'
    ? L(`Exam ended by a rule: ${a.candidate}, ${a.code}`, `Examen interrompu par une règle : ${a.candidate}, ${a.code}`)
    : L(`Submission to mark: ${a.candidate}, ${a.code}`, `Copie à corriger : ${a.candidate}, ${a.code}`);
  const body = key === 'exam_ended'
    ? L(`The exam of ${a.candidate} for ${a.code} (${a.title}) was ended by an integrity rule.`, `L'examen de ${a.candidate} pour ${a.code} (${a.title}) a été interrompu par une règle d'intégrité.`)
    : L(`${a.candidate} submitted ${a.code} (${a.title}). It has written answers to mark.`, `${a.candidate} a soumis ${a.code} (${a.title}). Il contient des réponses rédigées à corriger.`);
  await notifyStaff(a.company_id, key, { subject, body, link: `/monitor/marking/${a.id}` }, { examId: a.exam_id });
}

// A candidate finished a self-recorded interview
export async function notifyInterviewDone(inviteId) {
  const [[v]] = await pool.query(
    `SELECT v.id, i.id AS interview_id, i.title, i.company_id, u.name AS candidate
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id JOIN users u ON u.id = v.user_id WHERE v.id = ?`, [inviteId]);
  if (!v || !v.company_id) return;
  await notifyStaff(v.company_id, 'interview_completed',
    { subject: L(`Interview completed: ${v.candidate}`, `Entretien terminé : ${v.candidate}`), body: L(`${v.candidate} completed the interview "${v.title}". It is ready to review.`, `${v.candidate} a terminé l'entretien « ${v.title} ». Il est prêt à être examiné.`), link: `/interviews/${v.interview_id}` },
    { perm: ['view_interviews', 'manage_interviews'] });
}
