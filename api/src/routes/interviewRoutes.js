import express, { Router } from 'express';
import { pool } from '../db.js';
import { notifyInterviewDone } from '../notify.js';
import { audit } from '../audit.js';
import { requireAuth, normalizePerms } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { companyAiEnabled, noDash, NO_DASH_RULE } from './aiRoutes.js';
import { complete, configured, AIError, budgetExceeded, BUDGET_MESSAGE, canTranscribe } from '../ai.js';
import { userContent, docxToText, xlsxToText } from '../assistant/attachments.js';
import { DEFAULT_EMAIL_SUBJECT, DEFAULT_EMAIL_BODY, DEFAULT_EMAIL_SUBJECT_FR, DEFAULT_EMAIL_BODY_FR, DEFAULT_THANKS } from '../interviews/templates.js';
import { runAiReview, RECS, DEFAULT_SCALE, scaleOf, weightedScore, parseJson } from '../interviews/scoring.js';
import { putFrames, getFrames, requestWatch, takeOffers, putAnswer, takeAnswer, stopWatch, endSession } from '../liveProctor.js';
import { joinRoom, pollRoom, signal as roomSignal, leaveRoom, endRoom, roomState, participantOf, startedAtOf, endedAtOf, setQuestion, currentQuestionOf } from '../interviewRoom.js';
import { assistStatus, ASSIST_REASON, addSpeech, uploadAllowed, nudge, liveState, runLiveReport, isReporting, reportOf, transcriptOf } from '../interviews/assist.js';
import { turnsOf, ASSIST_LANGS } from '../interviews/assistText.js';
import { interviewReportPdf } from '../interviews/reportPdf.js';
import { iceServers } from './rtcRoutes.js';
const viewerIdOf = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
import { sendMessage, takePending, acknowledge, historyFor, lastMessageMap, sentIn, cleanBody } from '../liveMessages.js';

// Interviews: structured, job-description-driven interviews for a company's
// candidates.
//   'ai'   the candidate answers each question on their own time by typing or
//          recording a short audio clip; AI proposes a score per competency
//          (grounded in the job description) and a human confirms it.
//   'live' an interviewer meets the candidate and fills a scorecard; a panel is
//          simply several reviewers scoring the same person.
// Admins build an interview in four steps: job description (AI extracts a job
// profile), questions (written, AI-generated from the JD, or imported),
// competencies with percentage weights and a 1..5 rating scale, then review
// and publish. Off until the superadmin enables it per company; admins manage,
// assessors need a permission. Questions freeze once anyone has answered.
const router = Router();
router.use(requireAuth);

const MODES = ['ai', 'live'];
// How candidates attend: within a window, all together at one time, or in a slot they booked
const ATTENDANCE = ['anytime', 'session', 'slots'];
const attendanceOf = (i) => (ATTENDANCE.includes(i.attendance) ? i.attendance : 'anytime');
const cleanUrl = (u) => { const s = String(u || '').trim().slice(0, 500); return /^https?:\/\//i.test(s) ? s : null; };
const ANSWER_TYPES = ['text', 'audio', 'either'];
const AUDIO_MAX = 7_000_000; // base64 length cap (~5 MB of audio) to stay under the 8 MB body limit

async function moduleEnabled(companyId) {
  if (!companyId) return false;
  const [[c]] = await pool.query('SELECT interviews_enabled FROM companies WHERE id = ?', [companyId]);
  return !!c?.interviews_enabled;
}

// Besides the general permissions, an assessor may sit on the panel of
// particular interviews: those they see (and run) even without the permission.
// Guests (client-side observers) can sit on a panel as well, while their account lasts.
async function staffRights(user) {
  const none = { view: false, manage: false, second_chance: false, panel: [], panel_only: false };
  if (user.role === 'admin' || user.role === 'superadmin') return { view: true, manage: true, second_chance: true, panel: [], panel_only: false };
  if (user.role !== 'assessor' && user.role !== 'guest') return none;
  const [[u]] = await pool.query('SELECT permissions, guest_expires_at FROM users WHERE id = ?', [user.id]);
  if (!u || (user.role === 'guest' && u.guest_expires_at && new Date(u.guest_expires_at) < new Date())) return none;
  const [panel] = await pool.query('SELECT p.interview_id FROM interview_panel p JOIN interviews i ON i.id = p.interview_id WHERE p.user_id = ? AND i.deleted_at IS NULL', [user.id]);
  const ids = panel.map((r) => r.interview_id);
  if (user.role === 'guest') return { ...none, panel: ids, panel_only: ids.length > 0 };
  const p = normalizePerms(u.permissions);
  const view = p.view_interviews === true || p.manage_interviews === true;
  return { view, manage: p.manage_interviews === true, second_chance: p.second_chance_interviews === true, panel: ids, panel_only: !view && ids.length > 0 };
}
// May this user run (join the room of, score) this interview? Managers always, panel members for theirs.
const canRun = (req, interviewId) => !!req.rights?.manage || (req.rights?.panel || []).includes(Number(interviewId));
const runnerOnly = (req, res, interviewId) => { if (canRun(req, interviewId)) return true; res.status(403).json({ error: 'You do not have permission to manage interviews' }); return false; };

router.use(async (req, res, next) => {
  if (req.path === '/status' || req.path === '/my' || req.path.startsWith('/my/')) return next();
  if (req.user.role === 'superadmin') return next();
  if (!(await moduleEnabled(req.user.company_id))) return res.status(403).json({ error: 'Interviews are not enabled for your organization' });
  next();
});

const my = Router();
const inv = Router();
router.use('/my', my);
router.use('/invites', inv);

const viewer = async (req, res, next) => {
  req.rights = await staffRights(req.user);
  if (!req.rights.view && !req.rights.panel_only) return res.status(403).json({ error: 'You do not have access to interviews' });
  next();
};
const manager = async (req, res, next) => {
  req.rights = req.rights || (await staffRights(req.user));
  if (!req.rights.manage) return res.status(403).json({ error: 'You do not have permission to manage interviews' });
  next();
};

const ownerWhere = (req) => {
  const [w, p] = req.user.role === 'superadmin'
    ? ['i.company_id IS NULL AND i.deleted_at IS NULL', []]
    : ['i.company_id = ? AND i.deleted_at IS NULL', [req.user.company_id]];
  if (!req.rights?.panel_only) return [w, p];
  return [`${w} AND i.id IN (${req.rights.panel.map(() => '?').join(',')})`, [...p, ...req.rights.panel]];
};

// ---------------- Scheduling window + timing ----------------
const isClosedByDate = (i) => !!i.closes_at && new Date(i.closes_at).getTime() < Date.now();
const notYetOpen = (i) => !!i.opens_at && new Date(i.opens_at).getTime() > Date.now();
const isOpen = (i) => i.status === 'open' && !i.unbooked && !isClosedByDate(i) && !notYetOpen(i);
const windowOf = (i) => (i.unbooked ? 'unbooked' : notYetOpen(i) ? 'upcoming' : isClosedByDate(i) ? 'closed' : 'open');
// Booked slots: the slot is the candidate's own window; without one the interview cannot start
const SLOT_COLS = 's.starts_at AS slot_starts_at, s.ends_at AS slot_ends_at, s.meeting_url AS slot_meeting_url, s.label AS slot_label';
function applySlot(r) {
  if (attendanceOf(r) !== 'slots') return r;
  if (!r.slot_id) return { ...r, opens_at: null, closes_at: null, unbooked: true };
  return { ...r, opens_at: r.slot_starts_at, closes_at: r.slot_ends_at };
}
const cutoffMs = (r) => Math.max(0, Number(r.booking_cutoff_hours ?? 24)) * 3600e3;
// A candidate may pick or change their slot while invited (not started), the
// interview is open, and their current slot is still further away than the cut-off
const canChangeSlot = (v) => attendanceOf(v) === 'slots' && v.status === 'sent' && v.interview_status === 'open'
  && (!v.slot_id || Date.now() < new Date(v.slot_starts_at).getTime() - cutoffMs(v));
const bookingOf = (v) => ({
  attendance: attendanceOf(v), unbooked: attendanceOf(v) === 'slots' && !v.slot_id, can_change: canChangeSlot(v), cutoff_hours: Number(v.booking_cutoff_hours ?? 24),
  slot: v.slot_id ? { id: v.slot_id, starts_at: v.slot_starts_at, ends_at: v.slot_ends_at, label: v.slot_label } : null,
});
// Live interviews: a fixed session shares the interview's time and link; a booked slot set them on the invite
const liveWhen = (v) => v.scheduled_at || (attendanceOf(v) === 'session' ? v.opens_at : null);
// With booked slots the link is only known once a slot is booked (its own link or the default)
const liveUrl = (v) => (attendanceOf(v) === 'slots' && !v.slot_id ? null : v.meeting_url || v.slot_meeting_url || v.interview_meeting_url || null);
const openFor = (v) => isOpen({ status: v.interview_status, closes_at: v.closes_at, opens_at: v.opens_at, unbooked: v.unbooked });
const notOpenMsg = (v) => (v.unbooked ? 'Choose your interview time first' : notYetOpen(v) ? 'This interview is not open yet' : 'This interview is closed');
// The answer format is an interview-level setting; questions never override it.
const resolveType = (_q, iv) => iv.answer_type || 'either';

// Live-proctoring session key (kept apart from exam attempt ids in liveProctor)
const ivKey = (inviteId) => `iv:${inviteId}`;
const EVENT_TYPES = ['camera_denied', 'camera_off', 'face_missing', 'multiple_faces', 'tab_switch', 'focus_lost', 'fullscreen_exit', 'other'];

// ---- Integrity rules (set per interview by the admin). The client only
// reports what it saw; the server counts strikes and disqualifies.
const rulesOf = (v) => ({ tab_switch: !!v.dq_tab_switch, multiple_faces: !!v.dq_multiple_faces, face_missing_limit: v.dq_face_missing_limit || null });
const DQ_REASON = { tab_switch: 'Left the interview tab', multiple_faces: 'Another person was in view', face_missing: 'Face not identified too many times' };
const DQ_MESSAGE = 'You have been disqualified from this interview';
const DQ_CARD_DAYS = 7; // how long a disqualified interview stays on the candidate's dashboard
const dqPayload = (v) => ({ reason: v.disqualify_reason, label: DQ_REASON[v.disqualify_reason] || v.disqualify_reason, at: v.disqualified_at, second_chances: v.second_chances || 0 });
async function disqualifyInvite(v, reason, detail) {
  const [r] = await pool.query("UPDATE interview_invites SET status = 'disqualified', disqualified_at = NOW(), disqualify_reason = ? WHERE id = ? AND status = 'in_progress'", [reason, v.id]);
  if (!r.affectedRows) return false;
  await pool.query('INSERT INTO interview_events (invite_id, type, detail) VALUES (?, ?, ?)', [v.id, 'disqualified', String(detail || DQ_REASON[reason]).slice(0, 255)]);
  endSession(ivKey(v.id));
  return true;
}
const imageOrNull = (v) => (typeof v === 'string' && v.startsWith('data:image/') && v.length <= 400_000 ? v : null);

const DEFAULT_LIMIT = 120;
const DEADLINE_GRACE_MS = 3000;
const limitOf = (q) => (Number(q.time_limit_sec) > 0 ? Number(q.time_limit_sec) : DEFAULT_LIMIT);
function deadlinesFor(questions, startedAt) {
  const t0 = new Date(startedAt).getTime();
  let acc = 0;
  return questions.map((q) => { acc += limitOf(q) * 1000; return t0 + acc; });
}
// Timed + scheduled: closing time is derived (opening + total question time).
async function syncClosesAt(interviewId) {
  const [[i]] = await pool.query('SELECT timed, opens_at FROM interviews WHERE id = ?', [interviewId]);
  if (!i || !i.timed || !i.opens_at) return;
  const total = (await loadQuestions(interviewId)).reduce((s, q) => s + limitOf(q), 0);
  await pool.query('UPDATE interviews SET closes_at = DATE_ADD(opens_at, INTERVAL ? SECOND) WHERE id = ?', [total, interviewId]);
}

// ---------------- Loading ----------------
async function loadCompetencies(interviewId) {
  const [rows] = await pool.query('SELECT id, name, description, weight, position FROM interview_competencies WHERE interview_id = ? ORDER BY position, id', [interviewId]);
  return rows.map((c) => ({ ...c, weight: c.weight == null ? null : Number(c.weight) }));
}
// Current questions (retired ones excluded unless asked for: reviewers need them)
async function loadQuestions(interviewId, { includeRetired = false } = {}) {
  const [rows] = await pool.query(
    `SELECT id, competency_id, prompt, help, answer_type, time_limit_sec, max_takes, required, position, retired_at
     FROM interview_questions WHERE interview_id = ?${includeRetired ? '' : ' AND retired_at IS NULL'} ORDER BY position, id`,
    [interviewId]
  );
  return rows.map((q) => ({ ...q, required: !!q.required }));
}
// Removing a question: if anyone has answered it, it is retired (kept for their
// reviewers, hidden from new candidates); otherwise it is deleted outright.
async function removeQuestion(interviewId, qid) {
  const [[q]] = await pool.query('SELECT id FROM interview_questions WHERE id = ? AND interview_id = ?', [qid, interviewId]);
  if (!q) return false;
  const [[a]] = await pool.query('SELECT COUNT(*) AS n FROM interview_answers WHERE question_id = ?', [qid]);
  if (a.n > 0) { await pool.query('UPDATE interview_questions SET retired_at = COALESCE(retired_at, NOW()) WHERE id = ?', [qid]); return 'retired'; }
  await pool.query('DELETE FROM interview_questions WHERE id = ?', [qid]);
  return 'deleted';
}

// What still stands between this interview and Publish. Unmapped competencies
// are a warning (they cannot be evidenced), not a blocker.
async function publishChecks(i) {
  const comps = await loadCompetencies(i.id);
  const qs = await loadQuestions(i.id);
  const total = comps.reduce((s, c) => s + (Number(c.weight) || 0), 0);
  const problems = [];
  if (i.mode === 'ai' && !qs.length) problems.push('Add at least one question');
  if (!comps.length) problems.push('Add at least one competency');
  if (comps.length && total !== 100) problems.push(`Competency weights must total 100% (currently ${total}%)`);
  const unmapped = comps.filter((c) => !qs.some((q) => q.competency_id === c.id)).map((c) => c.name);
  return { question_count: qs.length, competency_count: comps.length, weights_total: total, unmapped, problems, ok: problems.length === 0 };
}

// ---------------- Status (any role) ----------------
async function myInvites(userId) {
  const [rows] = await pool.query(
    `SELECT v.id, v.status, v.invited_at, v.submitted_at, v.scheduled_at, v.meeting_url, v.disqualified_at, v.slot_id,
            i.id AS interview_id, i.title, i.intro, i.mode, i.answer_type, i.opens_at, i.closes_at, i.timed, i.status AS interview_status,
            i.attendance, i.booking_cutoff_hours, i.meeting_url AS interview_meeting_url, ${SLOT_COLS},
            (SELECT COUNT(*) FROM interview_questions q WHERE q.interview_id = i.id AND q.retired_at IS NULL) AS question_count
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id LEFT JOIN interview_slots s ON s.id = v.slot_id
     WHERE v.user_id = ? AND i.status <> 'archived' AND i.deleted_at IS NULL
     ORDER BY v.status = 'submitted', v.id DESC`, [userId]
  );
  return rows
    .map(applySlot)
    .map((r) => (r.mode === 'live' ? { ...r, scheduled_at: liveWhen(r), meeting_url: liveUrl(r) } : { ...r, meeting_url: null }))
    .filter((r) => r.status !== 'submitted' && r.status !== 'reviewed')
    // a disqualified interview stays on the dashboard (with its badge) for a week, then disappears by itself
    .filter((r) => !(r.status === 'disqualified' && r.disqualified_at && Date.now() - new Date(r.disqualified_at).getTime() > DQ_CARD_DAYS * 86400e3))
    .filter((r) => (r.mode === 'live' ? true : r.interview_status === 'open' && !isClosedByDate(r)))
    .map((r) => ({ ...r, timed: !!r.timed, window: windowOf(r), question_count: Number(r.question_count), booking: bookingOf(r) }));
}

router.get('/status', async (req, res) => {
  const enabled = req.user.role === 'superadmin' ? true : await moduleEnabled(req.user.company_id);
  const rights = ['admin', 'assessor', 'superadmin', 'guest'].includes(req.user.role) ? await staffRights(req.user) : { view: false, manage: false };
  const mine = await myInvites(req.user.id);
  const pending = mine.filter((m) => m.status !== 'submitted' && m.status !== 'reviewed' && m.status !== 'disqualified' && m.mode === 'ai').length;
  res.json({ enabled, can_view: enabled && (rights.view || !!rights.panel_only), can_manage: enabled && rights.manage, panel_only: !!rights.panel_only, pending, show_my: mine.length > 0 });
});

// ---------------- Live wall: candidates currently in a self-recorded interview ----------------
// Registered before "/:id" so the literal path wins. Presence = a heartbeat
// in the last 45 s; the latest camera frame comes from memory (never stored),
// stills and integrity events from the evidence tables.
router.get('/live', viewer, async (req, res) => {
  if (req.rights.panel_only) return res.json([]);
  const [rows] = await pool.query(
    `SELECT v.id, v.started_at, v.last_seen_at, v.current_question_id, v.camera_ok,
            u.name AS candidate_name, u.candidate_no, i.id AS interview_id, i.title AS interview_title, i.require_camera,
            (SELECT COUNT(*) FROM interview_questions q WHERE q.interview_id = i.id AND q.retired_at IS NULL) AS question_count,
            (SELECT COUNT(*) FROM interview_questions q WHERE q.interview_id = i.id AND q.retired_at IS NULL
               AND q.position <= COALESCE((SELECT q2.position FROM interview_questions q2 WHERE q2.id = v.current_question_id), 0)) AS question_index,
            (SELECT COUNT(*) FROM interview_events e WHERE e.invite_id = v.id) AS event_count,
            (SELECT e.type FROM interview_events e WHERE e.invite_id = v.id ORDER BY e.id DESC LIMIT 1) AS last_event,
            (SELECT MAX(e.created_at) FROM interview_events e WHERE e.invite_id = v.id) AS last_event_at
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id JOIN users u ON u.id = v.user_id
     WHERE v.status = 'in_progress' AND i.mode = 'ai' AND i.company_id = ? AND i.deleted_at IS NULL
       AND v.last_seen_at IS NOT NULL AND v.last_seen_at > DATE_SUB(NOW(), INTERVAL 45 SECOND)
     ORDER BY v.started_at DESC`, [req.user.company_id]
  );
  const lastMsg = await lastMessageMap('interview', rows.map((r) => r.id));
  res.json(rows.map((r) => {
    const fr = getFrames(ivKey(r.id));
    return { ...r, camera_ok: !!r.camera_ok, require_camera: !!r.require_camera, camera: fr?.camera || null, frames_at: fr?.updatedAt || null, last_message: lastMsg[r.id] || null };
  }));
});

// ---- Live messages to candidates answering right now ----
const msgSender = (req) => ({ id: req.user.id, name: req.user.name });
// Sent messages for one interview with receipt counts
router.get('/live/messages', viewer, async (req, res) => {
  const interviewId = Number(req.query.interview_id);
  if (!interviewId) return res.status(400).json({ error: 'interview_id is required' });
  res.json(await sentIn('interview', interviewId, req.user.company_id));
});
// Everyone answering this interview right now (optionally also later starters)
router.post('/:id/message', viewer, async (req, res) => {
  const body = cleanBody(req.body?.body);
  if (!body) return res.status(400).json({ error: 'body is required' });
  const [[iv]] = await pool.query('SELECT id FROM interviews WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [req.params.id, req.user.company_id]);
  if (!iv) return res.status(404).json({ error: 'Interview not found' });
  const [sitting] = await pool.query(
    `SELECT id FROM interview_invites WHERE interview_id = ? AND status = 'in_progress' AND last_seen_at > DATE_SUB(NOW(), INTERVAL 45 SECOND)`, [iv.id]
  );
  const r = await sendMessage({ companyId: req.user.company_id, kind: 'interview', contextId: iv.id, includeLate: !!req.body?.include_late, body, sender: msgSender(req), recipients: sitting.map((v) => v.id) });
  audit(req, 'live_message', { interview_id: iv.id, recipients: r.recipients, to_all: true });
  res.status(201).json(r);
});

// ---------------- Interviews (staff) ----------------
const COUNTS =`(SELECT COUNT(*) FROM interview_questions q WHERE q.interview_id = i.id AND q.retired_at IS NULL) AS question_count,
            (SELECT COUNT(*) FROM interview_competencies c WHERE c.interview_id = i.id) AS competency_count,
            (SELECT COUNT(*) FROM interview_invites v WHERE v.interview_id = i.id) AS invite_count,
            (SELECT COUNT(*) FROM interview_invites v WHERE v.interview_id = i.id AND v.status IN ('submitted','reviewed')) AS submitted_count`;

router.get('/', viewer, async (req, res) => {
  const [where, params] = ownerWhere(req);
  const [rows] = await pool.query(
    `SELECT i.id, i.title, i.job_title, i.department, i.mode, i.status, i.answer_type, i.timed, i.attendance, i.opens_at, i.closes_at, i.created_at, i.sent_at, ${COUNTS}
     FROM interviews i WHERE ${where} ORDER BY i.status = 'archived', i.id DESC`, params
  );
  res.json(rows.map((r) => ({ ...r, timed: !!r.timed, attendance: attendanceOf(r), closed_by_date: isClosedByDate(r) })));
});

router.post('/', viewer, manager, async (req, res) => {
  const { title = '', job_title = '', department = '', intro = '', mode = 'ai', answer_type = 'either', opens_at = null, timed = false, thanks_message = '', attendance, meeting_url = null } = req.body || {};
  if (!String(title).trim()) return res.status(400).json({ error: 'Title is required' });
  if (req.user.role === 'superadmin') return res.status(400).json({ error: 'Interviews belong to an organization. Enter a company workspace to create one.' });
  const useMode = MODES.includes(mode) ? mode : 'ai';
  const useType = ANSWER_TYPES.includes(answer_type) ? answer_type : 'either';
  // "timed" is the legacy name of a fixed session; the session is timed only for AI interviews
  const useAtt = ATTENDANCE.includes(attendance) ? attendance : timed ? 'session' : 'anytime';
  const useTimed = useAtt === 'session' && useMode === 'ai';
  const [[org]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  const [r] = await pool.query(
    `INSERT INTO interviews (company_id, mode, title, job_title, department, intro, thanks_message, answer_type, opens_at, timed, attendance, meeting_url, email_subject, email_body, created_by, dq_tab_switch)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [req.user.company_id, useMode, String(title).trim().slice(0, 190), String(job_title || '').trim().slice(0, 190) || null, String(department || '').trim().slice(0, 120) || null,
      intro || null, thanks_message || DEFAULT_THANKS, useType, opens_at ? new Date(opens_at) : null, useTimed ? 1 : 0, useAtt, cleanUrl(meeting_url),
      DEFAULT_EMAIL_SUBJECT, DEFAULT_EMAIL_BODY.replace(/\{organization\}/g, org?.name || 'Signhire'), req.user.id]
  );
  await syncClosesAt(r.insertId);
  audit(req.user, 'interview_created', `Created interview "${String(title).trim()}"`);
  res.status(201).json({ id: r.insertId });
});

async function loadInterview(req, res) {
  const [where, params] = ownerWhere(req);
  const [[i]] = await pool.query(`SELECT i.* FROM interviews i WHERE i.id = ? AND ${where}`, [req.params.id, ...params]);
  if (!i) { res.status(404).json({ error: 'Interview not found' }); return null; }
  return i;
}

async function hasAnswers(interviewId) {
  const [[r]] = await pool.query("SELECT COUNT(*) AS n FROM interview_invites WHERE interview_id = ? AND status <> 'sent'", [interviewId]);
  return r.n > 0;
}

const shape = (i) => ({
  ...i, timed: !!i.timed, attendance: attendanceOf(i), booking_cutoff_hours: Number(i.booking_cutoff_hours ?? 24), require_camera: i.require_camera !== 0 && i.require_camera !== false, require_competency_feedback: !!i.require_competency_feedback, show_weights: !!i.show_weights, dq_tab_switch: !!i.dq_tab_switch, dq_multiple_faces: !!i.dq_multiple_faces,
  ai_assist: i.ai_assist !== 0 && i.ai_assist !== false, assist_language: i.assist_language || '',
  jd_analysis: parseJson(i.jd_analysis), scale_labels: scaleOf(i),
  closed_by_date: isClosedByDate(i), upcoming: notYetOpen(i), open_now: isOpen(i),
});

router.get('/:id', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[c]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM interview_invites WHERE interview_id = ?) AS invite_count,
            (SELECT COUNT(*) FROM interview_invites WHERE interview_id = ? AND status IN ('submitted','reviewed')) AS submitted_count,
            (SELECT COUNT(*) FROM interview_invites WHERE interview_id = ? AND status = 'in_progress') AS in_progress_count,
            (SELECT COUNT(*) FROM interview_slots WHERE interview_id = ?) AS slot_count,
            (SELECT COUNT(*) FROM interview_invites WHERE interview_id = ? AND slot_id IS NOT NULL) AS booked_count`, [i.id, i.id, i.id, i.id, i.id]
  );
  res.json({ ...shape(i), ...c, locked: await hasAnswers(i.id), has_answers: await hasAnswers(i.id), competencies: await loadCompetencies(i.id), questions: await loadQuestions(i.id), checks: await publishChecks(i), can_manage: req.rights.manage, can_run: canRun(req, i.id), ai_available: configured() });
});

function cleanScale(raw) {
  if (!Array.isArray(raw)) return null;
  return [5, 4, 3, 2, 1].map((v) => {
    const row = raw.find((x) => Number(x?.value) === v) || {};
    const d = DEFAULT_SCALE.find((x) => x.value === v);
    return { value: v, label: noDash(String(row.label || d.label).trim().slice(0, 60)) || d.label, description: noDash(String(row.description || d.description).trim().slice(0, 160)) || d.description };
  });
}

router.put('/:id', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const b = req.body || {};
  const updates = [], params = [];
  const set = (col, val) => { updates.push(`${col} = ?`); params.push(val); };
  if (b.title !== undefined) { if (!String(b.title).trim()) return res.status(400).json({ error: 'Title is required' }); set('title', String(b.title).trim().slice(0, 190)); }
  if (b.job_title !== undefined) set('job_title', String(b.job_title || '').trim().slice(0, 190) || null);
  if (b.department !== undefined) set('department', String(b.department || '').trim().slice(0, 120) || null);
  if (b.job_description !== undefined) set('job_description', String(b.job_description || '').slice(0, 60000) || null);
  if (b.intro !== undefined) set('intro', b.intro || null);
  if (b.thanks_message !== undefined) set('thanks_message', String(b.thanks_message || '').slice(0, 4000) || null);
  if (b.email_subject !== undefined) set('email_subject', String(b.email_subject || '').slice(0, 255) || DEFAULT_EMAIL_SUBJECT);
  if (b.email_body !== undefined) set('email_body', String(b.email_body || '').slice(0, 8000) || DEFAULT_EMAIL_BODY);
  if (b.scale_labels !== undefined) { const s = cleanScale(b.scale_labels); set('scale_labels', s ? JSON.stringify(s) : null); }
  if (b.require_competency_feedback !== undefined) set('require_competency_feedback', b.require_competency_feedback ? 1 : 0);
  if (b.show_weights !== undefined) set('show_weights', b.show_weights ? 1 : 0);
  if (b.require_camera !== undefined) set('require_camera', b.require_camera ? 1 : 0);
  // Live interviews: the AI assistant in the room, and the language spoken (empty = detect it)
  if (b.ai_assist !== undefined) set('ai_assist', b.ai_assist ? 1 : 0);
  if (b.assist_language !== undefined) set('assist_language', ASSIST_LANGS.includes(b.assist_language) ? b.assist_language : null);
  if (b.dq_tab_switch !== undefined) set('dq_tab_switch', b.dq_tab_switch ? 1 : 0);
  if (b.dq_multiple_faces !== undefined) set('dq_multiple_faces', b.dq_multiple_faces ? 1 : 0);
  if (b.dq_face_missing_limit !== undefined) { const n = Number(b.dq_face_missing_limit); set('dq_face_missing_limit', Number.isInteger(n) && n >= 1 && n <= 20 ? n : null); }
  if (b.meeting_url !== undefined) set('meeting_url', cleanUrl(b.meeting_url));
  if (b.booking_cutoff_hours !== undefined) { const n = Number(b.booking_cutoff_hours); set('booking_cutoff_hours', Number.isInteger(n) && n >= 0 && n <= 240 ? n : 24); }
  // Attendance. "timed" is the legacy switch for a fixed session: a session is
  // timed (per-question clocks, derived closing) only for AI interviews.
  const curAtt = attendanceOf(i);
  let newAtt = curAtt;
  if (b.attendance !== undefined && ATTENDANCE.includes(b.attendance)) newAtt = b.attendance;
  else if (b.timed !== undefined) newAtt = b.timed ? 'session' : curAtt === 'session' ? 'anytime' : curAtt;
  const newMode = b.mode !== undefined && MODES.includes(b.mode) ? b.mode : i.mode;
  const willBeTimed = newAtt === 'session' && newMode === 'ai';
  if (b.closes_at !== undefined && !willBeTimed) set('closes_at', b.closes_at ? new Date(b.closes_at) : null);
  if (b.opens_at !== undefined) set('opens_at', b.opens_at ? new Date(b.opens_at) : null);
  if (newAtt !== curAtt || willBeTimed !== !!i.timed) {
    // Only candidates answering right now are affected by a timing change; once
    // they have finished (or the interview is unpublished) it is safe to change.
    const [[ip]] = await pool.query("SELECT COUNT(*) AS n FROM interview_invites WHERE interview_id = ? AND status = 'in_progress'", [i.id]);
    if (ip.n > 0) return res.status(409).json({ error: `${ip.n} candidate${ip.n === 1 ? ' is' : 's are'} answering right now. Unpublish the interview or wait until they finish before changing the timing.` });
    if (newAtt !== curAtt) set('attendance', newAtt);
    if (willBeTimed !== !!i.timed) set('timed', willBeTimed ? 1 : 0);
  }
  if (b.answer_type !== undefined && ANSWER_TYPES.includes(b.answer_type)) {
    if (i.sent_at && b.answer_type !== i.answer_type) return res.status(409).json({ error: 'The answer format is locked once the interview has been sent' });
    set('answer_type', b.answer_type);
  }
  if (b.mode !== undefined && MODES.includes(b.mode) && b.mode !== i.mode) {
    if (i.sent_at) return res.status(409).json({ error: 'The interview type is locked once it has been sent' });
    set('mode', b.mode);
  }
  if (b.status !== undefined) {
    if (!['draft', 'open', 'closed', 'archived'].includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
    if (b.status === 'open' && i.status !== 'open') {
      const chk = await publishChecks(i);
      if (!chk.ok) return res.status(400).json({ error: chk.problems.join('. '), checks: chk });
    }
    // Unpublishing (back to draft) is allowed at any time: candidates cannot
    // open or continue it while it is a draft, invites stay valid, and it can be
    // edited and republished. Questions and timing stay locked while answers exist.
    set('status', b.status);
  }
  if (!updates.length) return res.json({ ok: true });
  params.push(i.id);
  await pool.query(`UPDATE interviews SET ${updates.join(', ')} WHERE id = ?`, params);
  await syncClosesAt(i.id);
  audit(req.user, 'interview_updated', `Updated interview #${i.id}${b.status ? ` (${b.status})` : ''}`);
  res.json({ ok: true });
});

router.delete('/:id', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  await pool.query('UPDATE interviews SET deleted_at = NOW(), deleted_by = ?, deleted_by_name = ?, deleted_by_role = ? WHERE id = ?', [req.user.id, req.user.name || req.user.email, req.user.role, i.id]);
  audit(req.user, 'interview_deleted', `Deleted interview "${i.title}"`);
  res.json({ ok: true });
});

router.post('/:id/duplicate', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const competencies = await loadCompetencies(i.id);
  const questions = await loadQuestions(i.id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      `INSERT INTO interviews (company_id, mode, title, job_title, department, job_description, jd_analysis, jd_analyzed_at, jd_model, scale_labels, require_competency_feedback, show_weights, intro, thanks_message, answer_type, timed, attendance, meeting_url, booking_cutoff_hours, email_subject, email_body, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [i.company_id, i.mode, `${i.title} (copy)`.slice(0, 190), i.job_title, i.department, i.job_description, i.jd_analysis ? JSON.stringify(parseJson(i.jd_analysis)) : null, i.jd_analyzed_at, i.jd_model,
        i.scale_labels ? JSON.stringify(parseJson(i.scale_labels)) : null, i.require_competency_feedback, i.show_weights, i.intro, i.thanks_message, i.answer_type, i.timed, attendanceOf(i), i.meeting_url, i.booking_cutoff_hours ?? 24, i.email_subject, i.email_body, req.user.id]
    );
    await conn.query('UPDATE interviews SET ai_assist = ?, assist_language = ? WHERE id = ?', [i.ai_assist ?? 1, i.assist_language || null, r.insertId]);
    const idMap = new Map();
    for (const c of competencies) { const [cr] = await conn.query('INSERT INTO interview_competencies (interview_id, name, description, weight, position) VALUES (?, ?, ?, ?, ?)', [r.insertId, c.name, c.description, c.weight, c.position]); idMap.set(c.id, cr.insertId); }
    for (const q of questions) await conn.query('INSERT INTO interview_questions (interview_id, competency_id, prompt, help, answer_type, time_limit_sec, max_takes, required, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [r.insertId, idMap.get(q.competency_id) || null, q.prompt, q.help, q.answer_type, q.time_limit_sec, q.max_takes, q.required ? 1 : 0, q.position]);
    await conn.commit();
    audit(req.user, 'interview_created', `Duplicated interview "${i.title}"`);
    res.status(201).json({ id: r.insertId });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
});

// ---------------- Competencies (with percentage weights) ----------------
const cleanWeight = (w) => (w === '' || w == null ? null : Math.max(0, Math.min(100, Math.round(Number(w) || 0))));

router.post('/:id/competencies', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const list = Array.isArray(req.body?.competencies) ? req.body.competencies : [req.body];
  const [[pos]] = await pool.query('SELECT COALESCE(MAX(position),0) AS p FROM interview_competencies WHERE interview_id = ?', [i.id]);
  let p = pos.p, added = [];
  for (const c of list) {
    const name = String(c?.name || '').trim().slice(0, 190);
    if (!name) continue;
    const [r] = await pool.query('INSERT INTO interview_competencies (interview_id, name, description, weight, position) VALUES (?, ?, ?, ?, ?)', [i.id, name, c.description ? String(c.description).slice(0, 1000) : null, cleanWeight(c.weight), ++p]);
    added.push(r.insertId);
  }
  if (!added.length) return res.status(400).json({ error: 'Competency name is required' });
  res.status(201).json({ id: added[0], ids: added, added: added.length });
});

router.put('/:id/competencies/order', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  for (let k = 0; k < ids.length; k++) await pool.query('UPDATE interview_competencies SET position = ? WHERE id = ? AND interview_id = ?', [k + 1, ids[k], i.id]);
  res.json({ ok: true });
});

// Bulk weights: {weights: {id: percent}}; "distribute evenly" is done here too.
router.put('/:id/competencies/weights', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const comps = await loadCompetencies(i.id);
  let weights = req.body?.weights;
  if (req.body?.even) {
    const n = comps.length; if (!n) return res.status(400).json({ error: 'No competency yet' });
    const base = Math.floor(100 / n), extra = 100 - base * n;
    weights = Object.fromEntries(comps.map((c, k) => [c.id, base + (k < extra ? 1 : 0)]));
  }
  if (!weights || typeof weights !== 'object') return res.status(400).json({ error: 'weights required' });
  for (const c of comps) if (weights[c.id] !== undefined || weights[String(c.id)] !== undefined) {
    await pool.query('UPDATE interview_competencies SET weight = ? WHERE id = ?', [cleanWeight(weights[c.id] ?? weights[String(c.id)]), c.id]);
  }
  const after = await loadCompetencies(i.id);
  res.json({ ok: true, competencies: after, total: after.reduce((s, c) => s + (c.weight || 0), 0) });
});

router.put('/:id/competencies/:cid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[c]] = await pool.query('SELECT * FROM interview_competencies WHERE id = ? AND interview_id = ?', [req.params.cid, i.id]);
  if (!c) return res.status(404).json({ error: 'Competency not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 190) : c.name;
  if (!name) return res.status(400).json({ error: 'Competency name is required' });
  await pool.query('UPDATE interview_competencies SET name = ?, description = ?, weight = ? WHERE id = ?',
    [name, b.description !== undefined ? (b.description ? String(b.description).slice(0, 1000) : null) : c.description, b.weight !== undefined ? cleanWeight(b.weight) : c.weight, c.id]);
  res.json({ ok: true });
});

router.delete('/:id/competencies/:cid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  // A competency that reviewers have already scored cannot vanish (the scores would lose their meaning)
  const [[sc]] = await pool.query(
    `SELECT COUNT(*) AS n FROM interview_scorecards s JOIN interview_invites v ON v.id = s.invite_id
     WHERE v.interview_id = ? AND JSON_EXTRACT(s.scores, ?) IS NOT NULL`, [i.id, `$."${Number(req.params.cid)}"`]
  );
  if (sc.n > 0) return res.status(409).json({ error: 'This competency has already been scored for some candidates. Rename or re-weight it instead of removing it.' });
  await pool.query('DELETE FROM interview_competencies WHERE id = ? AND interview_id = ?', [req.params.cid, i.id]);
  res.json({ ok: true });
});

// ---------------- Questions ----------------
function cleanQuestion(q, competencyIds) {
  const prompt = String(q.prompt || '').trim().slice(0, 2000);
  if (!prompt) return null;
  return {
    prompt,
    help: q.help ? String(q.help).slice(0, 1000) : null,
    competency_id: competencyIds.has(Number(q.competency_id)) ? Number(q.competency_id) : null,
    answer_type: null,
    time_limit_sec: Number.isInteger(Number(q.time_limit_sec)) && Number(q.time_limit_sec) > 0 ? Math.min(1800, Number(q.time_limit_sec)) : null,
    max_takes: Number.isInteger(Number(q.max_takes)) && Number(q.max_takes) >= 1 ? Math.min(5, Number(q.max_takes)) : 1,
    required: q.required === false ? 0 : 1,
  };
}

router.post('/:id/questions', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const list = Array.isArray(req.body?.questions) ? req.body.questions : [req.body];
  const compIds = new Set((await loadCompetencies(i.id)).map((c) => c.id));
  const clean = list.map((q) => cleanQuestion(q, compIds)).filter(Boolean);
  if (!clean.length) return res.status(400).json({ error: 'Question text is required' });
  const [[pos]] = await pool.query('SELECT COALESCE(MAX(position), 0) AS p FROM interview_questions WHERE interview_id = ?', [i.id]);
  let p = pos.p, n = 0;
  for (const q of clean) {
    await pool.query('INSERT INTO interview_questions (interview_id, competency_id, prompt, help, answer_type, time_limit_sec, max_takes, required, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [i.id, q.competency_id, q.prompt, q.help, q.answer_type, q.time_limit_sec, q.max_takes, q.required, ++p]);
    n++;
  }
  await syncClosesAt(i.id);
  res.status(201).json({ added: n });
});

// Replace several prompts at once (used by "Use refined questions"); ids not
// listed are untouched, entries with drop:true are removed.
router.put('/:id/questions/bulk', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const items = Array.isArray(req.body?.questions) ? req.body.questions : [];
  let changed = 0, dropped = 0;
  for (const it of items) {
    const id = Number(it?.id); if (!Number.isInteger(id)) continue;
    if (it.drop) { if (await removeQuestion(i.id, id)) dropped++; continue; }
    const prompt = String(it.prompt || '').trim().slice(0, 2000); if (!prompt) continue;
    const [r] = await pool.query('UPDATE interview_questions SET prompt = ? WHERE id = ? AND interview_id = ?', [prompt, id, i.id]);
    changed += r.affectedRows;
  }
  await syncClosesAt(i.id);
  res.json({ ok: true, changed, dropped });
});

router.put('/:id/questions/:qid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[q]] = await pool.query('SELECT * FROM interview_questions WHERE id = ? AND interview_id = ?', [req.params.qid, i.id]);
  if (!q) return res.status(404).json({ error: 'Question not found' });
  const b = req.body || {};
  const compIds = new Set((await loadCompetencies(i.id)).map((c) => c.id));
  const prompt = b.prompt !== undefined ? String(b.prompt).trim().slice(0, 2000) : q.prompt;
  if (!prompt) return res.status(400).json({ error: 'Question text is required' });
  await pool.query(
    'UPDATE interview_questions SET prompt = ?, help = ?, competency_id = ?, answer_type = ?, time_limit_sec = ?, max_takes = ?, required = ? WHERE id = ?',
    [prompt,
      b.help !== undefined ? (b.help ? String(b.help).slice(0, 1000) : null) : q.help,
      b.competency_id !== undefined ? (compIds.has(Number(b.competency_id)) ? Number(b.competency_id) : null) : q.competency_id,
      null,
      b.time_limit_sec !== undefined ? (Number(b.time_limit_sec) > 0 ? Math.min(1800, Number(b.time_limit_sec)) : null) : q.time_limit_sec,
      b.max_takes !== undefined ? (Number(b.max_takes) >= 1 ? Math.min(5, Number(b.max_takes)) : 1) : q.max_takes,
      b.required !== undefined ? (b.required ? 1 : 0) : q.required, q.id]
  );
  await syncClosesAt(i.id);
  res.json({ ok: true });
});

router.delete('/:id/questions/:qid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const removed = await removeQuestion(i.id, Number(req.params.qid));
  if (!removed) return res.status(404).json({ error: 'Question not found' });
  await syncClosesAt(i.id);
  res.json({ ok: true, retired: removed === 'retired' });
});

router.put('/:id/order', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  for (let k = 0; k < ids.length; k++) await pool.query('UPDATE interview_questions SET position = ? WHERE id = ? AND interview_id = ?', [k + 1, ids[k], i.id]);
  res.json({ ok: true });
});

// ---------------- AI: job description -> profile -> questions -> competencies ----------------
async function aiGate(req, companyId, res) {
  if (!configured() || !(req.user.role === 'superadmin' || (await companyAiEnabled(companyId)))) { res.status(403).json({ error: 'AI is not enabled for your organization' }); return false; }
  if (await budgetExceeded()) { res.status(503).json({ error: BUDGET_MESSAGE }); return false; }
  return true;
}
async function aiCall(res, params) {
  try { return await complete(params); }
  catch (e) { if (e instanceof AIError) { res.status(e.status).json({ error: e.message }); return null; } throw e; }
}
const parseAiJson = (text) => { try { return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { return null; } };
const strList = (v, n, len) => (Array.isArray(v) ? v : []).map((x) => noDash(String(x || '').trim().slice(0, len))).filter(Boolean).slice(0, n);
function jobBrief(i) {
  const a = parseJson(i.jd_analysis);
  const parts = [];
  if (i.job_title) parts.push(`Job title: ${i.job_title}${i.department ? ` (${i.department})` : ''}`);
  if (a?.summary) parts.push(`Role summary: ${a.summary}`);
  if (a?.responsibilities?.length) parts.push(`Key responsibilities:\n- ${a.responsibilities.join('\n- ')}`);
  if (a?.skills?.length) parts.push(`Required skills: ${a.skills.join(', ')}`);
  if (a?.evaluation_criteria?.length) parts.push(`Evaluation criteria:\n- ${a.evaluation_criteria.join('\n- ')}`);
  if (!a && i.job_description) parts.push(`Job description:\n${String(i.job_description).slice(0, 12000)}`);
  return parts.join('\n\n') || `Interview: ${i.title}`;
}

// Analyze the job description (typed, or an uploaded PDF / Word / Excel / text
// file) into a stored job profile that grounds everything that follows.
// Uploaded job-description file: its text is extracted right away and stored
// as the job description (no AI needed), so nothing is lost if the recruiter
// leaves the step or never runs the analysis.
async function attachmentToText(att) {
  const name = String(att?.name || 'file').slice(0, 190);
  if (typeof att?.text === 'string') return { name, text: att.text };
  const data = String(att?.data || '');
  if (!data) throw Object.assign(new Error('The file is empty'), { status: 400 });
  if (data.length > 8_000_000) throw Object.assign(new Error('The file is too large (maximum 5 MB)'), { status: 400 });
  if (att.media_type === 'application/pdf' || /\.pdf$/i.test(name)) {
    let parse;
    try { parse = (await import('pdf-parse/lib/pdf-parse.js')).default; }
    catch { throw Object.assign(new Error('PDF reading is not available on this server. Paste the text or upload a Word file.'), { status: 501 }); }
    const out = await parse(Buffer.from(data, 'base64'));
    return { name, text: String(out?.text || '') };
  }
  if (/\.docx$/i.test(name) || /wordprocessingml/.test(att.media_type || '')) return { name, text: docxToText(data) };
  if (/\.xlsx$/i.test(name) || /spreadsheetml/.test(att.media_type || '')) return { name, text: xlsxToText(data) };
  if (/^text\//.test(att.media_type || '') || /\.(txt|md|csv)$/i.test(name)) return { name, text: Buffer.from(data, 'base64').toString('utf8') };
  throw Object.assign(new Error('Unsupported file type. Use PDF, Word (.docx), Excel (.xlsx) or a text file.'), { status: 400 });
}
router.post('/:id/jd-file', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  let got;
  try { got = await attachmentToText(req.body?.attachment); }
  catch (e) { return res.status(e.status || 400).json({ error: e.message || 'Could not read that file' }); }
  const text = got.text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 60000);
  if (text.length < 20) return res.status(400).json({ error: 'No readable text was found in that file (a scanned PDF has none). Paste the description instead, or run Analyze with AI on the file.' });
  await pool.query('UPDATE interviews SET job_description = ?, jd_file_name = ? WHERE id = ?', [text, got.name, i.id]);
  audit(req.user, 'interview_updated', `Job description file "${got.name}" stored for interview #${i.id}`);
  res.json({ ok: true, job_description: text, jd_file_name: got.name, characters: text.length });
});

router.post('/:id/analyze-jd', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!(await aiGate(req, i.company_id, res))) return;
  const att = req.body?.attachment || null;
  const typed = String(req.body?.job_description ?? i.job_description ?? '').trim();
  if (!att && !typed) return res.status(400).json({ error: 'Paste the job description or upload a file first' });
  const system = `You are an experienced HR analyst. Read the job description and extract a structured job profile for building a structured interview. Write ORIGINAL, plain wording. ${NO_DASH_RULE}
Respond ONLY with JSON:
{"job_title": "<title if stated>", "summary": "<2 to 3 sentences on the role>", "responsibilities": ["..."], "skills": ["..."], "competencies": [{"name": "...", "description": "<what good looks like, one sentence>", "weight": <integer percent>}], "question_themes": ["..."], "evaluation_criteria": ["..."], "jd_text": "<the full job description text, cleaned, ONLY when it came from an attached file; otherwise empty string>"}
Give 3 to 6 competencies whose weights are whole percentages that add up to exactly 100.`;
  const prompt = `${i.job_title ? `Job title given by the recruiter: ${i.job_title}\n` : ''}${i.department ? `Department: ${i.department}\n` : ''}${typed ? `\nJob description:\n${typed.slice(0, 40000)}` : '\nThe job description is in the attached file.'}`;
  let content;
  try { content = att ? userContent(prompt, att) : prompt; } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const msg = await aiCall(res, { purpose: 'draft', system, messages: [{ role: 'user', content }], maxTokens: 4000, meta: { feature: 'interview_jd', company_id: i.company_id, user_id: req.user.id } });
  if (!msg) return;
  const p = parseAiJson(msg.text);
  if (!p) return res.status(502).json({ error: 'AI returned an unreadable analysis, try again' });
  const comps = (Array.isArray(p.competencies) ? p.competencies : []).slice(0, 8).map((c) => ({ name: noDash(String(c?.name || '').trim().slice(0, 120)), description: noDash(String(c?.description || '').trim().slice(0, 400)), weight: cleanWeight(c?.weight) })).filter((c) => c.name);
  const analysis = {
    summary: noDash(String(p.summary || '').trim().slice(0, 1500)),
    responsibilities: strList(p.responsibilities, 12, 300), skills: strList(p.skills, 15, 120),
    competencies: comps, question_themes: strList(p.question_themes, 10, 200), evaluation_criteria: strList(p.evaluation_criteria, 10, 300),
  };
  const jdText = typed || noDash(String(p.jd_text || '').trim().slice(0, 60000));
  const aiTitle = noDash(String(p.job_title || '').trim().slice(0, 190));
  await pool.query('UPDATE interviews SET job_description = ?, jd_analysis = ?, jd_analyzed_at = NOW(), jd_model = ?, job_title = COALESCE(NULLIF(job_title, \'\'), ?) WHERE id = ?', [jdText || null, JSON.stringify(analysis), msg.model, aiTitle || null, i.id]);
  audit(req.user, 'ai_generate', `AI analyzed the job description for interview "${i.title}"`);
  res.json({ analysis, job_description: jdText, model: msg.model, usage: msg.usage });
});

// Generate questions grounded in the job profile, mapped to the competencies.
router.post('/:id/ai-draft', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!(await aiGate(req, i.company_id, res))) return;
  const { count = 6, language = 'English', focus = '' } = req.body || {};
  const n = Math.min(15, Math.max(3, Number(count) || 6));
  const comps = await loadCompetencies(i.id);
  const compNames = comps.map((c) => c.name);
  const system = `You design fair, structured interviews for a recruitment platform. Write ORIGINAL content in ${language}.
Write ${n} open behavioural or situational questions grounded in the job profile below. Each question must invite a specific example, be answerable in a short spoken or written answer, avoid leading wording, and never touch protected characteristics. ${NO_DASH_RULE}
${compNames.length ? `Map every question to exactly one of these competencies, using the exact name: ${compNames.join(' | ')}.` : 'Also propose the competency each question measures (short name).'}
Respond ONLY with JSON: {"questions": [{"prompt": "...", "competency": "<competency name>", "help": "<optional short hint for the candidate>"}]}`;
  const user = `${jobBrief(i)}${focus ? `\n\nFocus: ${String(focus).slice(0, 500)}` : ''}\nNumber of questions: ${n}`;
  const msg = await aiCall(res, { purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 3000, meta: { feature: 'interview_draft', company_id: i.company_id, user_id: req.user.id } });
  if (!msg) return;
  const p = parseAiJson(msg.text);
  const questions = (Array.isArray(p?.questions) ? p.questions : []).slice(0, n + 2).map((q) => ({
    prompt: noDash(String(q?.prompt || '').trim().slice(0, 500)), competency: noDash(String(q?.competency || '').trim().slice(0, 120)), help: q?.help ? noDash(String(q.help).trim().slice(0, 300)) : '',
  })).filter((q) => q.prompt);
  if (!questions.length) return res.status(502).json({ error: 'AI draft was empty, try again' });
  audit(req.user, 'ai_generate', `AI drafted ${questions.length} question(s) for interview "${i.title}"`);
  res.json({ questions, model: msg.model, usage: msg.usage });
});

// Refine the existing questions (proposals only; apply with PUT questions/bulk).
router.post('/:id/ai-refine', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!(await aiGate(req, i.company_id, res))) return;
  const qs = await loadQuestions(i.id);
  if (!qs.length) return res.status(400).json({ error: 'Add questions first' });
  const o = req.body?.options || {};
  const goals = [
    o.clarity !== false && 'improve clarity and professionalism',
    o.align !== false && 'align each question with the job requirements and its competency',
    o.dedupe !== false && 'remove duplicates and overlapping questions (mark them drop:true)',
    o.structure !== false && 'suggest better structure and wording (one idea per question, invite a specific example)',
  ].filter(Boolean).join('; ');
  const comps = await loadCompetencies(i.id);
  const system = `You refine interview questions for a recruitment platform. Goals: ${goals}. Keep the candidate's language (${req.body?.language || 'English'}), keep each question's intent and its id. Never touch protected characteristics. ${NO_DASH_RULE}
Respond ONLY with JSON: {"questions": [{"id": <same id>, "prompt": "<refined question>", "drop": false, "note": "<what changed, short>"}]}. Include every id exactly once.`;
  const user = `${jobBrief(i)}\n\nCompetencies: ${comps.map((c) => c.name).join(', ') || 'none'}\n\nQuestions:\n${qs.map((q) => `id ${q.id}${q.competency_id ? ` [${comps.find((c) => c.id === q.competency_id)?.name || ''}]` : ''}: ${q.prompt}`).join('\n')}`;
  const msg = await aiCall(res, { purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 3000, meta: { feature: 'interview_refine', company_id: i.company_id, user_id: req.user.id } });
  if (!msg) return;
  const p = parseAiJson(msg.text);
  const byId = new Map((Array.isArray(p?.questions) ? p.questions : []).map((x) => [Number(x?.id), x]));
  const items = qs.map((q) => {
    const r = byId.get(q.id);
    return { id: q.id, original: q.prompt, refined: r ? noDash(String(r.prompt || q.prompt).trim().slice(0, 2000)) : q.prompt, drop: !!r?.drop, note: r?.note ? noDash(String(r.note).slice(0, 200)) : '' };
  });
  audit(req.user, 'ai_generate', `AI refined ${items.length} question(s) for interview "${i.title}"`);
  res.json({ items, model: msg.model, usage: msg.usage });
});

// Suggest a weighted competency set from the job profile and the questions.
router.post('/:id/ai-competencies', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!(await aiGate(req, i.company_id, res))) return;
  const qs = await loadQuestions(i.id);
  const existing = await loadCompetencies(i.id);
  const system = `You are an HR expert designing a scoring rubric for a structured interview. From the job profile and the questions, propose 3 to 6 competencies to score, each with a one-sentence definition of what good looks like and a whole-number percentage weight; the weights must add up to exactly 100. ${NO_DASH_RULE}
Respond ONLY with JSON: {"competencies": [{"name": "...", "description": "...", "weight": <int>}]}`;
  const user = `${jobBrief(i)}\n\nQuestions:\n${qs.map((q, k) => `${k + 1}. ${q.prompt}`).join('\n') || '(none yet)'}${existing.length ? `\n\nAlready defined (you may keep, merge or replace): ${existing.map((c) => `${c.name}${c.weight != null ? ` ${c.weight}%` : ''}`).join(', ')}` : ''}`;
  const msg = await aiCall(res, { purpose: 'draft', system, messages: [{ role: 'user', content: user }], maxTokens: 2000, meta: { feature: 'interview_comps', company_id: i.company_id, user_id: req.user.id } });
  if (!msg) return;
  const p = parseAiJson(msg.text);
  let comps = (Array.isArray(p?.competencies) ? p.competencies : []).slice(0, 8).map((c) => ({ name: noDash(String(c?.name || '').trim().slice(0, 120)), description: noDash(String(c?.description || '').trim().slice(0, 400)), weight: cleanWeight(c?.weight) })).filter((c) => c.name);
  // Normalise weights to 100 so the suggestion is directly usable
  const total = comps.reduce((s, c) => s + (c.weight || 0), 0);
  if (comps.length && total !== 100) {
    const base = Math.floor(100 / comps.length), extra = 100 - base * comps.length;
    comps = comps.map((c, k) => ({ ...c, weight: base + (k < extra ? 1 : 0) }));
  }
  if (!comps.length) return res.status(502).json({ error: 'AI suggestion was empty, try again' });
  audit(req.user, 'ai_generate', `AI suggested ${comps.length} competencies for interview "${i.title}"`);
  res.json({ competencies: comps, model: msg.model, usage: msg.usage });
});

// Import questions from a file. Text, Word and Excel are parsed locally (one
// question per line / cell); PDF is read by the AI. Nothing is saved: the
// client reviews the list and adds it with POST questions.
router.post('/:id/import-questions', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const att = req.body?.attachment;
  if (!att) return res.status(400).json({ error: 'Attach a file' });
  const name = String(att.name || '');
  const cleanLines = (text) => [...new Set(String(text).split(/\r?\n/).map((l) => l.replace(/^\s*(?:[\d]+[.)]|[-*•–]|Q\d+[:.)]?)\s*/i, '').replace(/[,;]+$/, '').trim()).filter((l) => l.length >= 8 && l.length <= 500))].slice(0, 60);
  try {
    if (typeof att.text === 'string') return res.json({ questions: cleanLines(att.text).map((prompt) => ({ prompt })) });
    if (/\.docx$/i.test(name) || att.media_type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return res.json({ questions: cleanLines(docxToText(String(att.data || ''))).map((prompt) => ({ prompt })) });
    if (/\.xlsx$/i.test(name) || att.media_type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return res.json({ questions: cleanLines(xlsxToText(String(att.data || '')).replace(/,/g, '\n')).map((prompt) => ({ prompt })) });
  } catch (e) { return res.status(400).json({ error: e.message }); }
  if (att.media_type === 'application/pdf') {
    if (!(await aiGate(req, i.company_id, res))) return;
    const system = `Extract the interview questions from the attached document. Return ONLY JSON: {"questions": ["..."]}. Keep the original wording; ignore headings and numbering. ${NO_DASH_RULE}`;
    let content;
    try { content = userContent('List the interview questions in this document.', att); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
    const msg = await aiCall(res, { purpose: 'draft', system, messages: [{ role: 'user', content }], maxTokens: 3000, meta: { feature: 'interview_import', company_id: i.company_id, user_id: req.user.id } });
    if (!msg) return;
    const p = parseAiJson(msg.text);
    return res.json({ questions: strList(p?.questions, 60, 500).map((prompt) => ({ prompt })) });
  }
  res.status(400).json({ error: 'Use a text, CSV, Word (.docx), Excel (.xlsx) or PDF file' });
});

// ---------------- Recipients ----------------
async function audienceOf(companyId, examId = null) {
  if (examId) {
    const [rows] = await pool.query(
      `SELECT u.id, u.name, u.email, u.candidate_no FROM users u JOIN attempts a ON a.candidate_id = u.id JOIN exams e ON e.id = a.exam_id
       WHERE u.company_id = ? AND u.role = 'candidate' AND u.is_active = 1 AND u.deleted_at IS NULL
         AND a.exam_id = ? AND a.status IN ('submitted','marked','grace') AND e.company_id = ?
       GROUP BY u.id, u.name, u.email, u.candidate_no ORDER BY u.name, u.email`, [companyId, examId, companyId]
    );
    return rows;
  }
  const [rows] = await pool.query("SELECT id, name, email, candidate_no FROM users WHERE company_id = ? AND role = 'candidate' AND is_active = 1 AND deleted_at IS NULL ORDER BY name, email", [companyId]);
  return rows;
}

router.get('/:id/exams', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!i.company_id) return res.json([]);
  const assessorScope = req.user.role === 'assessor' ? 'AND e.id IN (SELECT exam_id FROM assessor_exams WHERE assessor_id = ?)' : '';
  const [rows] = await pool.query(
    `SELECT e.id, e.code, e.title, (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.status IN ('submitted','marked','grace')) AS finished
     FROM exams e WHERE e.company_id = ? AND e.deleted_at IS NULL ${assessorScope} ORDER BY e.id DESC`,
    req.user.role === 'assessor' ? [i.company_id, req.user.id] : [i.company_id]
  );
  res.json(rows.filter((r) => r.finished > 0));
});

async function examAllowed(req, i, examId) {
  if (!examId || !i.company_id) return null;
  const [[e]] = await pool.query('SELECT id FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [examId, i.company_id]);
  if (!e) return 'notfound';
  if (req.user.role === 'assessor') {
    const [[a]] = await pool.query('SELECT 1 AS ok FROM assessor_exams WHERE exam_id = ? AND assessor_id = ?', [examId, req.user.id]);
    if (!a) return 'forbidden';
  }
  return null;
}

router.get('/:id/audience', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!i.company_id) return res.json([]);
  const examId = Number(req.query.exam_id) || null;
  if (examId) {
    const err = await examAllowed(req, i, examId);
    if (err === 'notfound') return res.status(404).json({ error: 'Exam not found' });
    if (err === 'forbidden') return res.status(403).json({ error: 'You are not assigned to that exam' });
  }
  const [invited] = await pool.query('SELECT user_id FROM interview_invites WHERE interview_id = ?', [i.id]);
  const done = new Set(invited.map((r) => r.user_id));
  res.json((await audienceOf(i.company_id, examId)).map((u) => ({ ...u, invited: done.has(u.id) })));
});

function fillTemplate(text, vars) {
  return String(text || '').replace(/\{(name|interview|organization|closing_date|closing_line|how_line|link)\}/g, (_, k) => vars[k] ?? '');
}
const fmtWhen = (d, lang = 'en') => new Date(d).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtTime = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
// One sentence on how the candidate attends, by interview type and attendance
function howLine(i) {
  const att = attendanceOf(i);
  if (att === 'slots') return 'Please sign in and choose the date and time that suit you from the available schedule.';
  if (att === 'session') {
    const when = i.opens_at ? ` on ${fmtWhen(i.opens_at)}` : '';
    return i.mode === 'live' ? `It takes place${when}. You join the interview room from your dashboard; it opens 30 minutes before.` : `It takes place${when} and everyone starts together, so please be signed in a few minutes early.`;
  }
  return i.mode === 'live' ? 'Your interviewer will share the date and time with you.' : 'You can answer in your own time, one question at a time, by typing or recording a short audio answer.';
}
// The same sentence in French
function howLineFr(i) {
  const att = attendanceOf(i);
  if (att === 'slots') return "Veuillez vous connecter et choisir la date et l'heure qui vous conviennent dans le planning proposé.";
  if (att === 'session') {
    const when = i.opens_at ? ` le ${fmtWhen(i.opens_at, 'fr')}` : '';
    return i.mode === 'live' ? `Il aura lieu${when}. Vous rejoignez la salle d'entretien depuis votre tableau de bord ; elle ouvre 30 minutes avant.` : `Il aura lieu${when} et tout le monde commence en même temps ; veuillez donc vous connecter quelques minutes à l'avance.`;
  }
  return i.mode === 'live' ? "Votre intervieweur vous communiquera la date et l'heure." : 'Vous pouvez répondre à votre rythme, une question à la fois, par écrit ou en enregistrant une courte réponse audio.';
}
async function mailVars(i, user) {
  const [[org]] = i.company_id ? await pool.query('SELECT name FROM companies WHERE id = ?', [i.company_id]) : [[{ name: 'Signhire' }]];
  const closing = i.closes_at && attendanceOf(i) !== 'slots' ? new Date(i.closes_at).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  return { name: (user.name || '').trim() || 'there', interview: i.title, organization: org?.name || 'Signhire', closing_date: closing, closing_line: closing ? ` Please complete it by ${closing}.` : '', how_line: howLine(i), link: `${APP_URL}/login` };
}
// The same values for a French email. Names, titles and the link are data and stay as they are.
function frVars(i, user, vars) {
  const name = (user.name || '').trim();
  const closing = i.closes_at && attendanceOf(i) !== 'slots' ? new Date(i.closes_at).toLocaleString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  return { ...vars, name, hello: name ? `Bonjour ${name},` : 'Bonjour,', closing_date: closing, closing_line: closing ? ` Veuillez le terminer avant le ${closing}.` : '', how_line: howLineFr(i) };
}
// The invitation as it is sent. An organisation's own wording goes out as written;
// the standard wording also has a French version, for people who read French.
const sameText = (a, b) => String(a || '').replace(/\r\n/g, '\n').trim() === String(b || '').replace(/\r\n/g, '\n').trim();
function inviteMail(i, user, vars) {
  const subject = fillTemplate(i.email_subject || DEFAULT_EMAIL_SUBJECT, vars);
  const body = fillTemplate(i.email_body || DEFAULT_EMAIL_BODY, vars);
  if (!sameText(subject, fillTemplate(DEFAULT_EMAIL_SUBJECT, vars)) || !sameText(body, fillTemplate(DEFAULT_EMAIL_BODY, vars))) return { subject, body };
  const fr = frVars(i, user, vars);
  return { subject: L(subject, fillTemplate(DEFAULT_EMAIL_SUBJECT_FR, fr)), body: L(body, fillTemplate(DEFAULT_EMAIL_BODY_FR, fr).replace(/^Bonjour ,/, 'Bonjour,')) };
}
// Booking emails: confirmed / changed (by the candidate or staff) / cancelled (slot removed or booking released)
async function sendBookingMail(i, user, slot, kind) {
  if (!user?.email) return;
  const vars = await mailVars(i, user);
  const fr = frVars(i, user, vars);
  const when = `${fmtWhen(slot.starts_at)} to ${fmtTime(slot.ends_at)}`;
  const whenFr = `${fmtWhen(slot.starts_at, 'fr')} jusqu'à ${fmtTime(slot.ends_at)}`;
  let body;
  let bodyFr;
  if (kind === 'cancelled') {
    body = `Hello ${vars.name},

Your interview time on ${when} for "${i.title}" (${vars.organization}) has been released. Please sign in and choose another time: ${vars.link}

${vars.organization}`;
    bodyFr = `${fr.hello}

Votre créneau d'entretien du ${whenFr} pour « ${i.title} » (${vars.organization}) a été libéré. Veuillez vous connecter et choisir un autre créneau : ${vars.link}

${vars.organization}`;
  } else {
    const how = i.mode === 'live'
      ? 'Join the interview room from your dashboard; it opens 30 minutes before your time.'
      : 'Sign in a few minutes early: the Start button unlocks at that time, and the interview must be finished by the end of your time.';
    const cutoff = cutoffMs(i);
    const change = new Date(slot.starts_at).getTime() - cutoff > Date.now() ? `You can change this time from your dashboard until ${fmtWhen(new Date(slot.starts_at).getTime() - cutoff)}.` : 'This time can no longer be changed from your dashboard; contact the organisation if you cannot attend.';
    body = `Hello ${vars.name},

Your time for the interview "${i.title}" from ${vars.organization} is ${kind === 'changed' ? 'now' : 'confirmed'}:

${when}${slot.label ? ` (${slot.label})` : ''}

${how}
${change}

Dashboard: ${vars.link}

${vars.organization}`;
    const howFr = i.mode === 'live'
      ? "Rejoignez la salle d'entretien depuis votre tableau de bord ; elle ouvre 30 minutes avant votre créneau."
      : "Connectez-vous quelques minutes à l'avance : le bouton Commencer se débloque à cette heure-là, et l'entretien doit être terminé avant la fin de votre créneau.";
    const changeFr = new Date(slot.starts_at).getTime() - cutoff > Date.now() ? `Vous pouvez modifier ce créneau depuis votre tableau de bord jusqu'au ${fmtWhen(new Date(slot.starts_at).getTime() - cutoff, 'fr')}.` : "Ce créneau ne peut plus être modifié depuis votre tableau de bord ; contactez l'organisation si vous ne pouvez pas y assister.";
    bodyFr = `${fr.hello}

Votre créneau pour l'entretien « ${i.title} » de ${vars.organization} est ${kind === 'changed' ? 'désormais le suivant' : 'confirmé'} :

${whenFr}${slot.label ? ` (${slot.label})` : ''}

${howFr}
${changeFr}

Tableau de bord : ${vars.link}

${vars.organization}`;
  }
  try {
    await sendMail({ companyId: i.company_id, to: user.email,
      subject: L(`${kind === 'cancelled' ? 'Interview time released' : kind === 'changed' ? 'Your interview time has changed' : 'Your interview time is confirmed'}: ${i.title}`,
        `${kind === 'cancelled' ? "Créneau d'entretien libéré" : kind === 'changed' ? "Votre créneau d'entretien a changé" : "Votre créneau d'entretien est confirmé"} : ${i.title}`),
      body: L(body, bodyFr) });
  }
  catch (e) { console.error('booking mail failed:', e.message); }
}

router.get('/:id/email-preview', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const vars = await mailVars(i, { name: req.user.name || 'Aline' });
  res.json({ subject: fillTemplate(i.email_subject || DEFAULT_EMAIL_SUBJECT, vars), body: fillTemplate(i.email_body || DEFAULT_EMAIL_BODY, vars) });
});

router.post('/:id/send', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  if (!i.company_id) return res.status(400).json({ error: 'Platform interviews cannot be sent' });
  if (i.status === 'archived' || i.status === 'closed') return res.status(400).json({ error: 'Reopen the interview before sending it' });
  if (i.status === 'draft') {
    const chk = await publishChecks(i);
    if (!chk.ok) return res.status(400).json({ error: `Publish first: ${chk.problems.join('. ')}`, checks: chk });
  }
  if (isClosedByDate(i)) return res.status(400).json({ error: 'The closing time has passed. Move the opening time before sending.' });
  const examId = Number(req.body?.exam_id) || null;
  if (examId) {
    const err = await examAllowed(req, i, examId);
    if (err === 'notfound') return res.status(404).json({ error: 'Exam not found' });
    if (err === 'forbidden') return res.status(403).json({ error: 'You are not assigned to that exam' });
  }
  const audience = await audienceOf(i.company_id, examId);
  let targets = audience;
  if (!req.body?.all) {
    const ids = new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(Number));
    targets = audience.filter((u) => ids.has(u.id));
    if (!targets.length) return res.status(400).json({ error: 'Pick at least one recipient' });
  }
  if (examId && req.body?.all && !targets.length) return res.status(400).json({ error: 'Nobody has finished that exam yet' });
  if (i.status === 'draft') await pool.query("UPDATE interviews SET status = 'open' WHERE id = ?", [i.id]);
  let sent = 0;
  for (const u of targets) {
    try { await pool.query('INSERT INTO interview_invites (interview_id, user_id, invited_by) VALUES (?, ?, ?)', [i.id, u.id, req.user.id]); }
    catch (e) { if (e.code === 'ER_DUP_ENTRY') continue; throw e; }
    sent++;
    const vars = await mailVars(i, u);
    await sendMail({ companyId: i.company_id, to: u.email, ...inviteMail(i, u, vars) });
  }
  await pool.query('UPDATE interviews SET sent_at = COALESCE(sent_at, NOW()) WHERE id = ?', [i.id]);
  audit(req.user, 'interview_sent', `Sent interview "${i.title}" to ${sent} candidate(s)${examId ? ` (took exam #${examId})` : ''}`);
  res.status(201).json({ sent, skipped: targets.length - sent });
});

router.get('/:id/invites', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [rows] = await pool.query(
    `SELECT v.id, v.user_id, v.status, v.ai_status, v.invited_at, v.started_at, v.submitted_at, v.reminded_at, v.scheduled_at, v.meeting_url, v.slot_id, v.booked_at,
            u.name, u.email, u.candidate_no, s.starts_at AS slot_starts_at, s.ends_at AS slot_ends_at, s.label AS slot_label,
            (SELECT COUNT(*) FROM interview_answers a WHERE a.invite_id = v.id) AS answered,
            (SELECT COUNT(*) FROM interview_scorecards sc WHERE sc.invite_id = v.id AND sc.source = 'human') AS reviews
     FROM interview_invites v JOIN users u ON u.id = v.user_id LEFT JOIN interview_slots s ON s.id = v.slot_id
     WHERE v.interview_id = ? ORDER BY v.status = 'submitted' DESC, v.submitted_at DESC, v.id DESC`, [i.id]
  );
  res.json(rows.map((r) => (i.mode === 'live' ? { ...r, scheduled_at: r.scheduled_at || (attendanceOf(i) === 'session' ? i.opens_at : null), meeting_url: r.meeting_url || i.meeting_url } : r)));
});

// ---------------- The panel: extra interviewers on one interview ----------------
// The creator (any manager) invites colleagues; they are emailed a link and may
// open the interview, join the live room and fill their own scorecard.
const PANEL_SQL = `SELECT p.id, p.user_id, p.invited_by_name, p.created_at, u.name, u.email, u.role, u.is_active
  FROM interview_panel p JOIN users u ON u.id = p.user_id WHERE p.interview_id = ? ORDER BY p.id`;
const shapePanelist = (p) => ({ ...p, is_active: !!p.is_active });
// Who may be invited: staff, and guests whose account has not expired. Never candidates.
const PANELABLE = "role IN ('admin','assessor','guest') AND (role <> 'guest' OR guest_expires_at IS NULL OR guest_expires_at > NOW())";
router.get('/:id/panel', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [rows] = await pool.query(PANEL_SQL, [i.id]);
  // staff of the organization who could still be invited (managers only need this)
  const [staff] = req.rights.manage
    ? await pool.query(`SELECT id, name, email, role FROM users WHERE company_id <=> ? AND deleted_at IS NULL AND is_active = 1 AND ${PANELABLE} AND id <> ? AND id NOT IN (SELECT user_id FROM interview_panel WHERE interview_id = ?) ORDER BY role = 'guest', name, email`, [i.company_id, req.user.id, i.id])
    : [[]];
  res.json({ panel: rows.map(shapePanelist), staff, can_manage: req.rights.manage });
});
router.post('/:id/panel', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[u]] = await pool.query(`SELECT id, name, email, role FROM users WHERE id = ? AND company_id <=> ? AND deleted_at IS NULL AND is_active = 1 AND ${PANELABLE}`, [Number(req.body?.user_id) || 0, i.company_id]);
  if (!u) return res.status(404).json({ error: 'That account was not found. Admins, assessors and current guests of your organization can sit on a panel; candidates cannot.' });
  const [[dup]] = await pool.query('SELECT id FROM interview_panel WHERE interview_id = ? AND user_id = ?', [i.id, u.id]);
  if (dup) return res.status(409).json({ error: `${u.name || u.email} is already on the panel` });
  const by = req.user.name || req.user.email;
  const [r] = await pool.query('INSERT INTO interview_panel (interview_id, user_id, invited_by, invited_by_name) VALUES (?, ?, ?, ?)', [i.id, u.id, req.user.id, by]);
  const note = String(req.body?.message || '').trim().slice(0, 1000);
  const [[org]] = await pool.query('SELECT name FROM companies WHERE id = ?', [i.company_id]);
  const orgName = org?.name || 'Signhire';
  const body = `Hello ${u.name || 'there'},

${by} invited you to the interview panel of "${i.title}"${i.job_title ? ` (${i.job_title})` : ''} at ${orgName}.${note ? `

${note}` : ''}

As a panel member you can open the interview, join the live interview room with the candidate and fill in your own scorecard.

Open the interview: ${APP_URL}/interviews/${i.id}?tab=candidates

${orgName}`;
  const bodyFr = `Bonjour${u.name ? ` ${u.name}` : ''},

${by} vous invite à rejoindre le jury de l'entretien « ${i.title} »${i.job_title ? ` (${i.job_title})` : ''} chez ${orgName}.${note ? `

${note}` : ''}

En tant que membre du jury, vous pouvez ouvrir l'entretien, rejoindre la salle d'entretien en direct avec le candidat et remplir votre propre grille d'évaluation.

Ouvrir l'entretien : ${APP_URL}/interviews/${i.id}?tab=candidates

${orgName}`;
  try { await sendMail({ companyId: i.company_id, to: u.email, subject: L(`You are on the interview panel: ${i.title}`, `Vous faites partie du jury de l'entretien : ${i.title}`), body: L(body, bodyFr) }); } catch (e) { console.error('Panel mail failed:', e.message); }
  audit(req.user, 'interview_panel_added', `Added ${u.name || u.email} to the panel of "${i.title}"`);
  res.status(201).json({ id: r.insertId, user_id: u.id, name: u.name, email: u.email, role: u.role, is_active: true, invited_by_name: by, created_at: new Date().toISOString() });
});
router.delete('/:id/panel/:pid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[p]] = await pool.query('SELECT p.id, u.name, u.email FROM interview_panel p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.interview_id = ?', [req.params.pid, i.id]);
  if (!p) return res.status(404).json({ error: 'Panel member not found' });
  await pool.query('DELETE FROM interview_panel WHERE id = ?', [p.id]);
  audit(req.user, 'interview_panel_removed', `Removed ${p.name || p.email} from the panel of "${i.title}"`);
  res.json({ ok: true });
});

async function remindInvite(i, v) {
  const vars = await mailVars(i, v);
  const when = attendanceOf(i) === 'slots'
    ? (v.slot_starts_at ? ` Your time: ${fmtWhen(v.slot_starts_at)} to ${fmtTime(v.slot_ends_at)}.` : ' Please choose your time from the available schedule.')
    : attendanceOf(i) === 'session' && i.opens_at ? ` It takes place on ${fmtWhen(i.opens_at)}.` : '';
  const body = `Hello ${vars.name},

This is a friendly reminder that the interview "${i.title}" from ${vars.organization} is still waiting for you.${when}${vars.closing_line}

Sign in and it will open on your dashboard: ${vars.link}

Thank you for your time.

${vars.organization}`;
  const fr = frVars(i, v, vars);
  const whenFr = attendanceOf(i) === 'slots'
    ? (v.slot_starts_at ? ` Votre créneau : ${fmtWhen(v.slot_starts_at, 'fr')} jusqu'à ${fmtTime(v.slot_ends_at)}.` : ' Veuillez choisir votre créneau dans le planning proposé.')
    : attendanceOf(i) === 'session' && i.opens_at ? ` Il aura lieu le ${fmtWhen(i.opens_at, 'fr')}.` : '';
  const bodyFr = `${fr.hello}

Nous vous rappelons que l'entretien « ${i.title} » de ${vars.organization} vous attend toujours.${whenFr}${fr.closing_line}

Connectez-vous et il s'ouvrira sur votre tableau de bord : ${vars.link}

Merci pour votre temps.

${vars.organization}`;
  await sendMail({ companyId: i.company_id, to: v.email, subject: L(`Reminder: ${i.title}`, `Rappel : ${i.title}`), body: L(body, bodyFr) });
  await pool.query('UPDATE interview_invites SET reminded_at = NOW() WHERE id = ?', [v.id]);
}

router.post('/:id/remind', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [rows] = await pool.query("SELECT v.id, u.name, u.email, s.starts_at AS slot_starts_at, s.ends_at AS slot_ends_at FROM interview_invites v JOIN users u ON u.id = v.user_id LEFT JOIN interview_slots s ON s.id = v.slot_id WHERE v.interview_id = ? AND v.status IN ('sent','in_progress') AND u.is_active = 1 AND u.deleted_at IS NULL", [i.id]);
  for (const v of rows) await remindInvite(i, v);
  audit(req.user, 'interview_reminder', `Reminders sent to ${rows.length} candidate(s) of "${i.title}"`);
  res.json({ reminded: rows.length });
});

// ---------------- Staff view of one candidate + review ----------------
async function loadInviteForStaff(req, res) {
  const [where, params] = ownerWhere(req);
  const [[v]] = await pool.query(
    `SELECT v.*, u.name, u.email, u.candidate_no, i.title, i.mode, i.company_id, i.answer_type, i.closes_at, i.thanks_message,
            i.job_title, i.department, i.job_description, i.jd_analysis, i.scale_labels, i.require_competency_feedback, i.show_weights,
            i.timed, i.dq_tab_switch, i.dq_multiple_faces, i.dq_face_missing_limit, i.attendance, i.booking_cutoff_hours, i.opens_at, i.meeting_url AS interview_meeting_url, i.ai_assist, i.assist_language, ${SLOT_COLS}
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id JOIN users u ON u.id = v.user_id LEFT JOIN interview_slots s ON s.id = v.slot_id
     WHERE v.id = ? AND ${where}`, [req.params.inviteId, ...params]
  );
  if (!v) { res.status(404).json({ error: 'Candidate not found' }); return null; }
  return v;
}

// Average each competency across the human reviewers first, then weight.
function panelSummary(comps, cards) {
  const human = cards.filter((s) => s.source === 'human');
  const avg = {};
  for (const c of comps) {
    const vals = human.map((s) => Number(s.scores?.[c.id] ?? s.scores?.[String(c.id)])).filter((x) => Number.isFinite(x) && x > 0);
    if (vals.length) avg[c.id] = vals.reduce((a, b) => a + b, 0) / vals.length;
  }
  const ai = cards.find((s) => s.source === 'ai');
  return { human: weightedScore(comps, avg), ai: ai ? weightedScore(comps, ai.scores) : null, reviewers: human.length, per_competency: avg };
}

// The AI assistant as a screen needs it: on or off, and why when it is off
async function assistView(v) {
  const g = await assistStatus(v.id, v);
  return { enabled: g.enabled, reason: g.reason, message: g.reason ? ASSIST_REASON[g.reason] : null };
}
// A report still "pending" with nothing writing it (the API restarted meanwhile) has failed.
// wasReporting is taken BEFORE the invite is read: a report that finished in between is
// still shown as pending, and the next poll reads its real outcome.
const aiStatusOf = (v, wasReporting) => (v.mode === 'live' && v.ai_status === 'pending' && !wasReporting && !isReporting(v.id) ? 'failed' : v.ai_status);

// Everything the report of one live interview shows (the page and the PDF)
async function reportBundle(v, { transcript = true } = {}) {
  const competencies = await loadCompetencies(v.interview_id);
  const [rows] = await pool.query('SELECT id, source, reviewer_id, reviewer_name, scores, competency_notes, strengths, concerns, recommendation, model FROM interview_scorecards WHERE invite_id = ? ORDER BY id', [v.id]);
  const cards = rows.map((s) => ({ ...s, scores: parseJson(s.scores) || {}, competency_notes: parseJson(s.competency_notes) || {} }));
  const human = cards.filter((s) => s.source === 'human').map((s) => ({ ...s, weighted: weightedScore(competencies, s.scores) }));
  const [[company]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [v.company_id]);
  const spoken = await transcriptOf(v.id);
  const interviewers = [...new Set([...human.map((s) => s.reviewer_name), ...spoken.filter((r) => r.role === 'interviewer').map((r) => r.speaker)].filter(Boolean))];
  return {
    company: { name: company?.name || null, logo: company?.logo || null },
    candidate: { name: v.name, email: v.email, candidate_no: v.candidate_no },
    interview: { title: v.title, job_title: v.job_title, department: v.department },
    when: { scheduled_at: liveWhen(v), started_at: v.started_at, ended_at: v.submitted_at },
    interviewers, scale: scaleOf(v), competencies, show_weights: !!v.show_weights,
    summary: panelSummary(competencies, cards), ai: await reportOf(v.id), aiCard: cards.find((s) => s.source === 'ai') || null,
    scorecards: human, transcript: transcript ? turnsOf(spoken) : null,
  };
}

inv.get('/:inviteId', viewer, async (req, res) => {
  const wasReporting = isReporting(req.params.inviteId);
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  const competencies = await loadCompetencies(v.interview_id);
  // Reviewers see the questions as THIS candidate answered them: retired
  // questions they answered stay, and an answer keeps the wording it was given to.
  const [answers] = await pool.query('SELECT question_id, text_answer, audio_data, audio_mime, duration_sec, transcript, prompt_snapshot FROM interview_answers WHERE invite_id = ?', [v.id]);
  const aByQ = new Map(answers.map((a) => [a.question_id, a]));
  const questions = (await loadQuestions(v.interview_id, { includeRetired: true }))
    .filter((q) => !q.retired_at || aByQ.has(q.id))
    .map((q) => { const a = aByQ.get(q.id); const snap = a?.prompt_snapshot; return { ...q, retired: !!q.retired_at, prompt_now: q.prompt, prompt: snap || q.prompt, prompt_changed: !!snap && snap !== q.prompt }; });
  const [rows] = await pool.query('SELECT id, source, reviewer_id, reviewer_name, scores, competency_notes, strengths, concerns, notes, recommendation, model, updated_at FROM interview_scorecards WHERE invite_id = ? ORDER BY source = "ai" DESC, id', [v.id]);
  const scorecards = rows.map((s) => ({ ...s, scores: parseJson(s.scores) || {}, competency_notes: parseJson(s.competency_notes) || {} }));
  // Proctoring evidence: the stills captured during the interview and any integrity events
  const [frames] = await pool.query('SELECT id, question_id, image, taken_at FROM interview_frames WHERE invite_id = ? ORDER BY id LIMIT 40', [v.id]);
  const [events] = await pool.query('SELECT id, type, detail, snapshot, created_at FROM interview_events WHERE invite_id = ? ORDER BY id', [v.id]);
  res.json({
    invite: { id: v.id, status: v.status, ai_status: aiStatusOf(v, wasReporting), started_at: v.started_at, submitted_at: v.submitted_at, disqualified_at: v.disqualified_at, disqualify_reason: v.disqualify_reason, disqualify_label: DQ_REASON[v.disqualify_reason] || null, face_strikes: v.face_strikes || 0, second_chances: v.second_chances || 0, second_chance_by: v.second_chance_by, second_chance_at: v.second_chance_at, scheduled_at: v.mode === 'live' ? liveWhen(v) : v.scheduled_at, meeting_url: v.mode === 'live' ? liveUrl(v) : null, slot: bookingOf(v).slot, name: v.name, email: v.email, candidate_no: v.candidate_no },
    interview: { id: v.interview_id, title: v.title, mode: v.mode, attendance: attendanceOf(v), rules: rulesOf(v), answer_type: v.answer_type, job_title: v.job_title, department: v.department, job_description: v.job_description, jd_analysis: parseJson(v.jd_analysis), scale_labels: scaleOf(v), require_competency_feedback: !!v.require_competency_feedback, show_weights: !!v.show_weights, ai_assist: !!Number(v.ai_assist) },
    assist: v.mode === 'live' ? { ...(await assistView(v)), ...(await reportOf(v.id)) } : null,
    competencies, questions: questions.map((q) => ({ ...q, answer: aByQ.get(q.id) || null })),
    scorecards, summary: panelSummary(competencies, scorecards),
    frames, events,
    messages: await historyFor('interview', v.id),
    my_reviewer_id: req.user.id,
    ai: { configured: configured(), can_transcribe: canTranscribe() },
    can_manage: req.rights.manage,
    can_run: canRun(req, v.interview_id),
    can_second_chance: !!req.rights.second_chance,
  });
});

// Second chance after a disqualification (dead battery, lost connection, a
// wrongful lock): admins always, assessors only with the granted permission.
// Answers already given are kept; a timed interview restarts its clock when
// the candidate presses Start again.
inv.post('/:inviteId/second-chance', viewer, async (req, res) => {
  if (!req.rights.second_chance) return res.status(403).json({ error: 'You are not allowed to grant second chances' });
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (v.status !== 'disqualified') return res.status(409).json({ error: 'This candidate is not disqualified' });
  const resume = v.timed || !v.started_at ? 'sent' : 'in_progress';
  await pool.query(
    'UPDATE interview_invites SET status = ?, disqualified_at = NULL, face_strikes = 0, second_chances = second_chances + 1, second_chance_by = ?, second_chance_at = NOW(), started_at = ? WHERE id = ?',
    [resume, req.user.name || req.user.email, v.timed ? null : v.started_at, v.id]
  );
  const note = String(req.body?.note || '').trim().slice(0, 180);
  await pool.query('INSERT INTO interview_events (invite_id, type, detail) VALUES (?, ?, ?)', [v.id, 'second_chance', `Second chance granted by ${req.user.name || req.user.email}${note ? ': ' + note : ''}`]);
  audit(req.user, 'interview_second_chance', `Second chance for ${v.name || v.email} on "${v.title}" (was disqualified: ${v.disqualify_reason})`);
  res.json({ ok: true, status: resume });
});

// ---------------- the live interview room (interviewer side) ----------------
inv.get('/:inviteId/room', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  res.json({ ...roomState(v.id), status: v.status });
});
inv.post('/:inviteId/room/join', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  if (v.mode !== 'live') return res.status(400).json({ error: 'This interview is not a live interview' });
  if (v.status === 'disqualified') return res.status(409).json({ error: 'This candidate was disqualified' });
  if (v.status === 'submitted' || v.status === 'reviewed') return res.status(409).json({ error: 'This interview has ended' });
  const r = joinRoom(v.id, { userId: req.user.id, role: 'interviewer', name: req.user.name || req.user.email });
  if (!r) return res.status(409).json({ error: 'This interview has ended' });
  res.json({ ...r, ice_servers: iceServers(req.user.id), me: { name: req.user.name || req.user.email, role: 'interviewer' }, interview: { title: v.title, intro: v.intro }, candidate: { name: v.name, email: v.email, candidate_no: v.candidate_no }, scheduled_at: liveWhen(v), meeting_url: liveUrl(v), assist: await assistView(v) });
});
inv.post('/:inviteId/room/poll', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  const r = pollRoom(v.id, peerOf(req), req.user.id, { cam: req.body?.cam, mic: req.body?.mic });
  if (!r) return res.status(403).json({ error: 'You are not in this room. Join again.' });
  res.json(r);
});
inv.post('/:inviteId/room/signal', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  const type = String(req.body?.type || '');
  if (!SIGNAL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown signal' });
  if (!roomSignal(v.id, peerOf(req), req.user.id, String(req.body?.to || ''), type, req.body?.payload || {})) return res.status(404).json({ error: 'That participant has left the room' });
  res.json({ ok: true });
});
inv.post('/:inviteId/room/leave', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  leaveRoom(v.id, peerOf(req), req.user.id);
  res.json({ ok: true });
});
// End for everyone: the room closes and an interview that was running is submitted for review
inv.post('/:inviteId/room/end', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  const r = endRoom(v.id);
  let status = v.status;
  if (v.status === 'in_progress') {
    await pool.query("UPDATE interview_invites SET status = 'submitted', submitted_at = NOW() WHERE id = ? AND status = 'in_progress'", [v.id]);
    await roomEvent(v.id, `Interview ended by ${req.user.name || req.user.email}`);
    audit(req.user, 'interview_room_ended', `Ended the live interview of ${v.name || v.email} for "${v.title}"`);
    status = 'submitted';
    // The AI assistant writes its report once the last clips have been transcribed
    if (v.mode === 'live' && ((await assistStatus(v.id, v)).enabled || (await reportOf(v.id)).segments > 0)) {
      await pool.query("UPDATE interview_invites SET ai_status = 'pending' WHERE id = ?", [v.id]);
      runLiveReport(v.id, { user_id: req.user.id }, { settleMs: 6000 });
    }
  }
  res.json({ ok: true, ...r, status });
});

// ---------------- the AI assistant of the live room ----------------
// Each person in the room sends what THEY said, as short audio clips cut at
// pauses. A clip is transcribed and thrown away: only the text is kept.
const audioBody = express.raw({ type: () => true, limit: '3mb' });
const CLIP_GRACE_MS = 90_000; // the last clips arrive just after the room has ended
async function takeClip(req, res, v, role) {
  const g = await assistStatus(v.id, v);
  if (!g.enabled) return res.json({ ok: false, off: true, reason: g.reason });
  const p = participantOf(v.id, String(req.query.peer_id || '').slice(0, 40), req.user.id);
  if (!p || p.role !== role) return res.status(403).json({ error: 'You are not in this room. Join again.' });
  const ended = endedAtOf(v.id);
  if (!startedAtOf(v.id) || (ended && Date.now() - ended > CLIP_GRACE_MS)) return res.json({ ok: false, reason: 'not_running' });
  const mime = String(req.headers['content-type'] || '').toLowerCase();
  if (!/^audio\/(webm|mp4|ogg|mpeg|wav|x-m4a|aac)/.test(mime)) return res.status(415).json({ error: 'An audio clip is expected' });
  const buffer = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buffer || buffer.length < 600) return res.status(400).json({ error: 'The clip is empty' });
  if (!uploadAllowed(v.id, role, req.user.id)) return res.status(429).json({ error: 'Too many clips' });
  const durationMs = Math.max(500, Math.min(60_000, Number(req.query.ms) || 0));
  // transcribed in the background: the browser does not wait for it
  addSpeech({ inviteId: v.id, iv: v, role, userId: req.user.id, speaker: p.name, buffer, mime, durationMs, questionId: currentQuestionOf(v.id) });
  res.status(202).json({ ok: true });
}
inv.post('/:inviteId/room/audio', viewer, audioBody, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  await takeClip(req, res, v, 'interviewer');
});
// The question being asked now (null = none): shown to every interviewer, and told to the AI
inv.post('/:inviteId/room/question', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  const qid = Number(req.body?.question_id) || null;
  if (qid && !(await loadQuestions(v.interview_id)).some((q) => q.id === qid)) return res.status(404).json({ error: 'Question not found' });
  if (!setQuestion(v.id, peerOf(req), req.user.id, qid)) return res.status(403).json({ error: 'You are not in this room. Join again.' });
  nudge(v.id);
  res.json({ ok: true, current_question_id: qid });
});
// What the interviewer's screen polls: new transcript lines and the latest suggestions
inv.get('/:inviteId/assist', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  res.json({ ...(await assistView(v)), ...(await liveState(v.id, req.query.after)), current_question_id: currentQuestionOf(v.id) });
});
inv.get('/:inviteId/transcript', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  res.json({ turns: turnsOf(await transcriptOf(v.id)).map((t) => ({ role: t.role, speaker: t.speaker, question_id: t.question_id, body: t.body, at: new Date(t.at).toISOString() })) });
});
// Write the report again (for instance after a failure, or once AI credits are back)
inv.post('/:inviteId/live-report', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  if (v.mode !== 'live') return res.status(400).json({ error: 'This report is for live interviews' });
  if (v.status !== 'submitted' && v.status !== 'reviewed') return res.status(400).json({ error: 'The report is written once the interview has ended' });
  if (!(await aiGate(req, v.company_id, res))) return;
  await pool.query("UPDATE interview_invites SET ai_status = 'pending' WHERE id = ?", [v.id]);
  runLiveReport(v.id, { user_id: req.user.id });
  audit(req.user, 'ai_generate', `Requested the AI interview report of ${v.email} for "${v.title}"`);
  res.json({ ok: true, ai_status: 'pending' });
});
// The report as a PDF: the panel's scores, the AI proposal and, unless ?transcript=0, the transcript
inv.get('/:inviteId/report.pdf', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (v.mode !== 'live') return res.status(400).json({ error: 'This report is for live interviews' });
  const doc = interviewReportPdf(await reportBundle(v, { transcript: req.query.transcript !== '0' }));
  const safe = String(v.name || 'candidate').replace(/[^\w.-]+/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="interview-report-${safe}.pdf"`);
  doc.pipe(res);
  doc.end();
  audit(req.user, 'interview_report_pdf', `Downloaded the interview report of ${v.email} for "${v.title}"`);
});

inv.post('/:inviteId/scorecard', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  const b = req.body || {};
  const comps = await loadCompetencies(v.interview_id);
  const compIds = new Set(comps.map((c) => c.id));
  const scores = {}, notes = {};
  for (const [k, val] of Object.entries(b.scores || {})) { const id = Number(k), n = Number(val); if (compIds.has(id) && Number.isFinite(n) && n > 0) scores[id] = Math.max(1, Math.min(5, Math.round(n))); }
  for (const [k, val] of Object.entries(b.competency_notes || {})) { const id = Number(k); if (compIds.has(id) && String(val || '').trim()) notes[id] = String(val).trim().slice(0, 1000); }
  if (v.require_competency_feedback) {
    const missing = comps.filter((c) => !notes[c.id]).map((c) => c.name);
    if (missing.length) return res.status(400).json({ error: `This interview requires feedback for every competency. Missing: ${missing.join(', ')}`, missing });
  }
  const rec = RECS.includes(b.recommendation) ? b.recommendation : null;
  const strengths = b.strengths ? String(b.strengths).slice(0, 2000) : null;
  const concerns = b.concerns ? String(b.concerns).slice(0, 2000) : null;
  const generalNotes = b.notes ? String(b.notes).slice(0, 4000) : null;
  const [[existing]] = await pool.query("SELECT id FROM interview_scorecards WHERE invite_id = ? AND source = 'human' AND reviewer_id = ?", [v.id, req.user.id]);
  if (existing) await pool.query('UPDATE interview_scorecards SET scores = ?, competency_notes = ?, strengths = ?, concerns = ?, notes = ?, recommendation = ? WHERE id = ?', [JSON.stringify(scores), JSON.stringify(notes), strengths, concerns, generalNotes, rec, existing.id]);
  else await pool.query("INSERT INTO interview_scorecards (interview_id, invite_id, source, reviewer_id, reviewer_name, scores, competency_notes, strengths, concerns, notes, recommendation) VALUES (?, ?, 'human', ?, ?, ?, ?, ?, ?, ?, ?)", [v.interview_id, v.id, req.user.id, req.user.name || req.user.email, JSON.stringify(scores), JSON.stringify(notes), strengths, concerns, generalNotes, rec]);
  if (v.status === 'submitted') await pool.query("UPDATE interview_invites SET status = 'reviewed' WHERE id = ?", [v.id]);
  audit(req.user, 'interview_reviewed', `Scored interview of ${v.email} for "${v.title}"`);
  res.json({ ok: true, weighted: weightedScore(comps, scores) });
});

inv.delete('/:inviteId/scorecard', viewer, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v || !runnerOnly(req, res, v.interview_id)) return;
  await pool.query("DELETE FROM interview_scorecards WHERE invite_id = ? AND source = 'human' AND reviewer_id = ?", [v.id, req.user.id]);
  res.json({ ok: true });
});

inv.post('/:inviteId/ai-review', viewer, manager, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (v.mode !== 'ai') return res.status(400).json({ error: 'AI review applies to self-recorded interviews only' });
  if (v.status === 'sent') return res.status(400).json({ error: 'This candidate has not submitted yet' });
  if (!(await aiGate(req, v.company_id, res))) return;
  runAiReview(v.id, { user_id: req.user.id, company_id: v.company_id });
  await pool.query("UPDATE interview_invites SET ai_status = 'pending' WHERE id = ?", [v.id]);
  audit(req.user, 'ai_generate', `Requested AI review of ${v.email} for "${v.title}"`);
  res.json({ ok: true, ai_status: 'pending' });
});

inv.post('/:inviteId/schedule', viewer, manager, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  const when = req.body?.scheduled_at ? new Date(req.body.scheduled_at) : null;
  const url = req.body?.meeting_url ? String(req.body.meeting_url).slice(0, 500) : null;
  await pool.query('UPDATE interview_invites SET scheduled_at = ?, meeting_url = ? WHERE id = ?', [when && !isNaN(when) ? when : null, url, v.id]);
  audit(req.user, 'interview_scheduled', `Scheduled interview of ${v.email} for "${v.title}"`);
  res.json({ ok: true });
});

// ---------------- Booked slots ----------------
// Staff publish slots (a time range with a capacity: 1 = one-to-one, more = a
// group or panel session); candidates book one from their dashboard. The slot
// is the candidate's window (AI) or their meeting time and link (live).
const SLOT_MAX = 400;
const SLOT_MAX_HOURS = 24;
const slotRows = (interviewId) => pool.query(
  `SELECT s.id, s.starts_at, s.ends_at, s.capacity, s.meeting_url, s.label,
          (SELECT COUNT(*) FROM interview_invites v WHERE v.slot_id = s.id) AS booked
   FROM interview_slots s WHERE s.interview_id = ? ORDER BY s.starts_at, s.id`, [interviewId]
);
const shapeSlot = (s) => ({ ...s, booked: Number(s.booked), free: Math.max(0, s.capacity - Number(s.booked)) });
function cleanSlot(raw) {
  const starts = raw?.starts_at ? new Date(raw.starts_at) : null, ends = raw?.ends_at ? new Date(raw.ends_at) : null;
  if (!starts || isNaN(starts) || !ends || isNaN(ends)) return { error: 'Each time needs a start and an end' };
  if (ends <= starts) return { error: 'A time must end after it starts' };
  if (ends - starts > SLOT_MAX_HOURS * 3600e3) return { error: `A time cannot last more than ${SLOT_MAX_HOURS} hours` };
  if (ends.getTime() <= Date.now()) return { error: 'That time is already in the past' };
  const capacity = Math.round(Number(raw.capacity));
  if (!Number.isFinite(capacity) || capacity < 1 || capacity > 500) return { error: 'Capacity must be between 1 and 500' };
  return { starts_at: starts, ends_at: ends, capacity, meeting_url: cleanUrl(raw.meeting_url), label: String(raw.label || '').trim().slice(0, 120) || null };
}
// The interview as the booking mails need it, from an invite row loaded with the interview columns
const interviewFromInvite = (v) => ({ id: v.interview_id, title: v.title, company_id: v.company_id, mode: v.mode, closes_at: v.closes_at, opens_at: v.opens_at, attendance: v.attendance, booking_cutoff_hours: v.booking_cutoff_hours, meeting_url: v.interview_meeting_url });
// Book one slot for one invite. The slot row is locked so two candidates cannot
// take the last place at the same time. Staff may book a slot that has started.
async function bookInvite(v, slotId, { byStaff = false } = {}) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[s]] = await conn.query('SELECT * FROM interview_slots WHERE id = ? AND interview_id = ? FOR UPDATE', [slotId, v.interview_id]);
    if (!s) { await conn.rollback(); return { status: 404, error: 'That time no longer exists' }; }
    const started = new Date(s.starts_at).getTime() <= Date.now();
    if (new Date(s.ends_at).getTime() <= Date.now() || (started && !byStaff)) { await conn.rollback(); return { status: 409, error: 'That time has already passed. Please choose another one.' }; }
    const [[c]] = await conn.query('SELECT COUNT(*) AS n FROM interview_invites WHERE slot_id = ? AND id <> ?', [s.id, v.id]);
    if (c.n >= s.capacity) { await conn.rollback(); return { status: 409, error: 'That time is full. Please choose another one.' }; }
    await conn.query('UPDATE interview_invites SET slot_id = ?, booked_at = NOW(), scheduled_at = ?, meeting_url = ? WHERE id = ?', [s.id, s.starts_at, v.mode === 'live' ? s.meeting_url || v.interview_meeting_url || null : null, v.id]);
    await conn.commit();
    return { status: 200, slot: s };
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}
const unbookSql = 'UPDATE interview_invites SET slot_id = NULL, booked_at = NULL, scheduled_at = NULL, meeting_url = NULL WHERE id = ?';

router.get('/:id/slots', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [slots] = await slotRows(i.id);
  const [people] = await pool.query(
    `SELECT v.id, v.slot_id, v.status, v.booked_at, u.name, u.email, u.candidate_no FROM interview_invites v JOIN users u ON u.id = v.user_id
     WHERE v.interview_id = ? AND (v.slot_id IS NOT NULL OR v.status = 'sent') ORDER BY u.name, u.email`, [i.id]
  );
  const bySlot = new Map();
  for (const p of people) if (p.slot_id) { const arr = bySlot.get(p.slot_id) || []; arr.push(p); bySlot.set(p.slot_id, arr); }
  res.json({
    attendance: attendanceOf(i), booking_cutoff_hours: Number(i.booking_cutoff_hours ?? 24), meeting_url: i.meeting_url, mode: i.mode,
    slots: slots.map((s) => ({ ...shapeSlot(s), candidates: bySlot.get(s.id) || [] })),
    unbooked: people.filter((p) => !p.slot_id),
    can_manage: req.rights.manage,
  });
});

// Add slots: one object or a list (the client generates a day grid). Exact
// duplicates (same start, end and label) are skipped, never doubled.
router.post('/:id/slots', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const list = Array.isArray(req.body?.slots) ? req.body.slots : [req.body || {}];
  if (!list.length) return res.status(400).json({ error: 'Nothing to add to the schedule' });
  const [[cnt]] = await pool.query('SELECT COUNT(*) AS n FROM interview_slots WHERE interview_id = ?', [i.id]);
  if (cnt.n + list.length > SLOT_MAX) return res.status(400).json({ error: `An interview can have at most ${SLOT_MAX} scheduled times` });
  const clean = [];
  for (const raw of list) { const c = cleanSlot(raw); if (c.error) return res.status(400).json({ error: c.error }); clean.push(c); }
  const [existing] = await pool.query('SELECT starts_at, ends_at, label FROM interview_slots WHERE interview_id = ?', [i.id]);
  const key = (s) => `${new Date(s.starts_at).getTime()}|${new Date(s.ends_at).getTime()}|${s.label || ''}`;
  const seen = new Set(existing.map(key));
  const ids = [];
  let skipped = 0;
  for (const s of clean) {
    if (seen.has(key(s))) { skipped++; continue; }
    seen.add(key(s));
    const [r] = await pool.query('INSERT INTO interview_slots (interview_id, starts_at, ends_at, capacity, meeting_url, label, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [i.id, s.starts_at, s.ends_at, s.capacity, s.meeting_url, s.label, req.user.id]);
    ids.push(r.insertId);
  }
  if (ids.length) audit(req.user, 'interview_slots_added', `Added ${ids.length} time(s) to the schedule of "${i.title}"`);
  res.status(201).json({ created: ids.length, skipped, ids });
});

// Edit a slot. Capacity cannot drop below the bookings; a time or link change
// with bookings updates those candidates and tells them by email.
router.put('/:id/slots/:sid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[s]] = await pool.query('SELECT s.*, (SELECT COUNT(*) FROM interview_invites v WHERE v.slot_id = s.id) AS booked FROM interview_slots s WHERE s.id = ? AND s.interview_id = ?', [req.params.sid, i.id]);
  if (!s) return res.status(404).json({ error: 'Time not found' });
  const b = req.body || {};
  const next = cleanSlot({ starts_at: b.starts_at ?? s.starts_at, ends_at: b.ends_at ?? s.ends_at, capacity: b.capacity ?? s.capacity, meeting_url: b.meeting_url !== undefined ? b.meeting_url : s.meeting_url, label: b.label !== undefined ? b.label : s.label });
  if (next.error) return res.status(400).json({ error: next.error });
  if (next.capacity < Number(s.booked)) return res.status(409).json({ error: `${s.booked} candidate${Number(s.booked) === 1 ? ' has' : 's have'} already booked this time. Move them first or keep the capacity at ${s.booked} or more.` });
  await pool.query('UPDATE interview_slots SET starts_at = ?, ends_at = ?, capacity = ?, meeting_url = ?, label = ? WHERE id = ?', [next.starts_at, next.ends_at, next.capacity, next.meeting_url, next.label, s.id]);
  const timeChanged = next.starts_at.getTime() !== new Date(s.starts_at).getTime() || next.ends_at.getTime() !== new Date(s.ends_at).getTime();
  const linkChanged = (next.meeting_url || null) !== (s.meeting_url || null);
  let notified = 0;
  if (Number(s.booked) > 0 && (timeChanged || linkChanged)) {
    await pool.query('UPDATE interview_invites SET scheduled_at = ?, meeting_url = ? WHERE slot_id = ?', [next.starts_at, i.mode === 'live' ? next.meeting_url || i.meeting_url || null : null, s.id]);
    const [people] = await pool.query('SELECT u.name, u.email FROM interview_invites v JOIN users u ON u.id = v.user_id WHERE v.slot_id = ?', [s.id]);
    for (const p of people) { await sendBookingMail(i, p, { ...next }, 'changed'); notified++; }
  }
  audit(req.user, 'interview_slot_updated', `Updated a scheduled time of "${i.title}"${notified ? ` (${notified} candidate(s) notified)` : ''}`);
  res.json({ ok: true, notified });
});

// Remove a slot. With bookings it is refused unless force=1, which releases
// the candidates (they are emailed to pick another time).
router.delete('/:id/slots/:sid', viewer, manager, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const [[s]] = await pool.query('SELECT s.*, (SELECT COUNT(*) FROM interview_invites v WHERE v.slot_id = s.id) AS booked FROM interview_slots s WHERE s.id = ? AND s.interview_id = ?', [req.params.sid, i.id]);
  if (!s) return res.status(404).json({ error: 'Time not found' });
  const force = req.query.force === '1' || req.query.force === 'true';
  if (Number(s.booked) > 0 && !force) return res.status(409).json({ error: `${s.booked} candidate${Number(s.booked) === 1 ? ' has' : 's have'} booked this time. Move them first, or remove it anyway to release them (they will be asked to choose another time).`, booked: Number(s.booked) });
  let released = 0;
  if (Number(s.booked) > 0) {
    const [people] = await pool.query('SELECT v.id, u.name, u.email FROM interview_invites v JOIN users u ON u.id = v.user_id WHERE v.slot_id = ?', [s.id]);
    for (const p of people) { await pool.query(unbookSql, [p.id]); await sendBookingMail(i, p, s, 'cancelled'); released++; }
  }
  await pool.query('DELETE FROM interview_slots WHERE id = ?', [s.id]);
  audit(req.user, 'interview_slot_removed', `Removed a scheduled time of "${i.title}"${released ? ` and released ${released} candidate(s)` : ''}`);
  res.json({ ok: true, released });
});

// Staff place a candidate in a slot (or take them out with slot_id null),
// ignoring the candidate cut-off but never the capacity.
inv.post('/:inviteId/book', viewer, manager, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if (attendanceOf(v) !== 'slots') return res.status(400).json({ error: 'This interview does not use a booked schedule' });
  if (v.status !== 'sent') return res.status(409).json({ error: 'Only candidates who have not started can be moved' });
  const i = interviewFromInvite(v);
  const slotId = Number(req.body?.slot_id) || null;
  if (!slotId) {
    if (!v.slot_id) return res.json({ ok: true, slot: null });
    await pool.query(unbookSql, [v.id]);
    await sendBookingMail(i, v, { starts_at: v.slot_starts_at, ends_at: v.slot_ends_at }, 'cancelled');
    audit(req.user, 'interview_booking_removed', `Released the booked time of ${v.email} for "${v.title}"`);
    return res.json({ ok: true, slot: null });
  }
  if (slotId === v.slot_id) return res.json({ ok: true, slot: bookingOf(v).slot });
  const r = await bookInvite(v, slotId, { byStaff: true });
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  await sendBookingMail(i, v, r.slot, v.slot_id ? 'changed' : 'confirmed');
  audit(req.user, 'interview_booked', `Placed ${v.email} in the time of ${fmtWhen(r.slot.starts_at)} for "${v.title}"`);
  res.json({ ok: true, slot: { id: r.slot.id, starts_at: r.slot.starts_at, ends_at: r.slot.ends_at, label: r.slot.label } });
});

// ---- Live spotlight (staff side; P2P WebRTC, nothing recorded) ----
// 1. Staff POST an SDP offer, held in memory for the candidate.
// 2. The candidate's next heartbeat picks it up and posts back an answer.
// 3. Staff poll GET /answer until it arrives; video then flows browser to browser.
async function loadLiveInvite(req, res) {
  const v = await loadInviteForStaff(req, res);
  if (!v) return null;
  if (v.status !== 'in_progress' || v.mode !== 'ai') { res.status(404).json({ error: 'Candidate is not in a live interview' }); return null; }
  return v;
}
// Message one candidate who is answering right now
inv.post('/:inviteId/message', viewer, async (req, res) => {
  const v = await loadLiveInvite(req, res);
  if (!v) return;
  const body = cleanBody(req.body?.body);
  if (!body) return res.status(400).json({ error: 'body is required' });
  const r = await sendMessage({ companyId: req.user.company_id, kind: 'interview', contextId: v.interview_id, targetId: v.id, body, sender: msgSender(req), recipients: [v.id] });
  audit(req, 'live_message', { invite_id: v.id, recipients: 1 });
  res.status(201).json(r);
});
inv.post('/:inviteId/watch', viewer, async (req, res) => {
  const v = await loadLiveInvite(req, res);
  if (!v) return;
  const sdp = req.body?.sdp;
  const viewerId = viewerIdOf(req.body?.viewer_id);
  if (!viewerId) return res.status(400).json({ error: 'viewer_id required' });
  if (typeof sdp !== 'string' || !sdp.length || sdp.length > 200_000) return res.status(400).json({ error: 'sdp required' });
  requestWatch(ivKey(v.id), viewerId, sdp, 'tile'); // interviews stream the camera only
  res.json({ ok: true });
});
inv.get('/:inviteId/answer', viewer, async (req, res) => {
  const v = await loadLiveInvite(req, res);
  if (!v) return;
  const viewerId = viewerIdOf(req.query.viewer_id);
  if (!viewerId) return res.status(400).json({ error: 'viewer_id required' });
  res.json(takeAnswer(ivKey(v.id), viewerId) || { sdp: null, busy: false });
});
inv.delete('/:inviteId/watch', viewer, async (req, res) => {
  const v = await loadLiveInvite(req, res);
  if (!v) return;
  stopWatch(ivKey(v.id), viewerIdOf(req.query.viewer_id) || null);
  res.json({ ok: true });
});

inv.delete('/:inviteId', viewer, manager, async (req, res) => {
  const v = await loadInviteForStaff(req, res);
  if (!v) return;
  if ((v.status === 'submitted' || v.status === 'reviewed') && req.user.role === 'assessor') return res.status(403).json({ error: 'Only an admin can remove a submitted interview' });
  await pool.query('DELETE FROM interview_invites WHERE id = ?', [v.id]);
  audit(req.user, 'interview_invite_deleted', `Removed ${v.email} from interview "${v.title}" (${v.status})`);
  res.json({ ok: true });
});

// ---------------- Results: one row per candidate with weighted scores ----------------
router.get('/:id/results', viewer, async (req, res) => {
  const i = await loadInterview(req, res);
  if (!i) return;
  const competencies = await loadCompetencies(i.id);
  const [invites] = await pool.query(
    `SELECT v.id, v.status, v.ai_status, v.submitted_at, v.scheduled_at, v.slot_id, u.name, u.email, u.candidate_no, s.starts_at AS slot_starts_at, s.ends_at AS slot_ends_at, s.label AS slot_label
     FROM interview_invites v JOIN users u ON u.id = v.user_id LEFT JOIN interview_slots s ON s.id = v.slot_id WHERE v.interview_id = ? ORDER BY v.id DESC`, [i.id]
  );
  const [cards] = await pool.query('SELECT invite_id, source, scores, recommendation FROM interview_scorecards WHERE interview_id = ?', [i.id]);
  const byInvite = new Map();
  for (const c of cards) { const arr = byInvite.get(c.invite_id) || []; arr.push({ ...c, scores: parseJson(c.scores) || {} }); byInvite.set(c.invite_id, arr); }
  const rows = invites.map((v) => {
    const list = byInvite.get(v.id) || [];
    const s = panelSummary(competencies, list);
    return { ...v, scheduled_at: v.scheduled_at || (i.mode === 'live' && attendanceOf(i) === 'session' ? i.opens_at : null), reviews: s.reviewers, human_score: s.human.score, human_pct: s.human.pct, human_complete: s.human.complete, ai_score: s.ai?.score ?? null, ai_pct: s.ai?.pct ?? null, recommendation: list.find((c) => c.source === 'human' && c.recommendation)?.recommendation || null };
  });
  res.json({ interview: shape(i), competencies, rows });
});

// ================= Candidate side (self-recorded interviews) =================
my.get('/', async (req, res) => { res.json(await myInvites(req.user.id)); });

async function loadMyInvite(req, res) {
  const [[v]] = await pool.query(
    `SELECT v.*, i.title, i.intro, i.mode, i.answer_type, i.thanks_message, i.opens_at, i.closes_at, i.timed, i.require_camera, i.dq_tab_switch, i.dq_multiple_faces, i.dq_face_missing_limit, i.status AS interview_status,
            i.attendance, i.booking_cutoff_hours, i.meeting_url AS interview_meeting_url, i.company_id, i.ai_assist, i.assist_language, ${SLOT_COLS}
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id LEFT JOIN interview_slots s ON s.id = v.slot_id WHERE v.id = ? AND v.user_id = ? AND i.deleted_at IS NULL`, [req.params.inviteId, req.user.id]
  );
  if (!v) { res.status(404).json({ error: 'Interview not found' }); return null; }
  return applySlot(v);
}

const publicQuestion = (q, iv) => ({ id: q.id, prompt: q.prompt, help: q.help, required: q.required, position: q.position, answer_type: resolveType(q, iv), time_limit_sec: q.time_limit_sec, max_takes: q.max_takes });

my.get('/:inviteId', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode === 'live') return res.json({ id: v.id, title: v.title, intro: v.intro, mode: 'live', scheduled_at: liveWhen(v), meeting_url: liveUrl(v), status: v.status, booking: bookingOf(v) });
  if (v.status === 'disqualified') return res.json({ id: v.id, title: v.title, intro: v.intro, mode: 'ai', disqualified: dqPayload(v) });
  if (v.status === 'submitted' || v.status === 'reviewed') return res.status(409).json({ error: 'You have already submitted this interview' });
  if (v.interview_status !== 'open' || isClosedByDate(v)) return res.status(410).json({ error: 'This interview is closed' });
  // Booked slots without a booking: nothing to show yet except the way to choose a time
  if (v.unbooked) return res.json({ id: v.id, title: v.title, intro: v.intro, mode: 'ai', window: 'unbooked', booking: bookingOf(v), server_now: new Date().toISOString() });
  const questions = await loadQuestions(v.interview_id);
  if (notYetOpen(v)) {
    return res.json({
      id: v.id, title: v.title, intro: v.intro, mode: 'ai', answer_type: v.answer_type, window: 'upcoming',
      opens_at: v.opens_at, closes_at: v.closes_at, timed: !!v.timed, require_camera: !!v.require_camera, rules: rulesOf(v), face_strikes: v.face_strikes || 0, started_at: null, server_now: new Date().toISOString(), booking: bookingOf(v),
      questions: questions.map((q) => ({ id: q.id, required: q.required, time_limit_sec: v.timed ? limitOf(q) : null })),
    });
  }
  const [answers] = await pool.query('SELECT question_id, text_answer, audio_mime, duration_sec, (audio_data IS NOT NULL) AS has_audio FROM interview_answers WHERE invite_id = ?', [v.id]);
  const aByQ = new Map(answers.map((a) => [a.question_id, a]));
  res.json({
    id: v.id, title: v.title, intro: v.intro, mode: 'ai', answer_type: v.answer_type, window: 'open',
    opens_at: v.opens_at, closes_at: v.closes_at, timed: !!v.timed, require_camera: !!v.require_camera, rules: rulesOf(v), face_strikes: v.face_strikes || 0, started_at: v.started_at, server_now: new Date().toISOString(), booking: bookingOf(v),
    questions: questions.map((q) => { const a = aByQ.get(q.id); return { ...publicQuestion(q, v), time_limit_sec: v.timed ? limitOf(q) : null, text_answer: a?.text_answer || '', has_audio: !!a?.has_audio, duration_sec: a?.duration_sec || null }; }),
  });
});

my.post('/:inviteId/start', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode === 'live') return res.status(400).json({ error: 'This interview is conducted live' });
  if (v.status === 'disqualified') return res.status(409).json({ error: DQ_MESSAGE, disqualified: dqPayload(v) });
  if (v.status === 'submitted' || v.status === 'reviewed') return res.status(409).json({ error: 'Already submitted' });
  if (!openFor(v)) return res.status(410).json({ error: notOpenMsg(v) });
  await pool.query("UPDATE interview_invites SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ?", [v.id]);
  const [[row]] = await pool.query('SELECT started_at FROM interview_invites WHERE id = ?', [v.id]);
  res.json({ ok: true, started_at: row.started_at, server_now: new Date().toISOString() });
});

// ---- Booked slots: the candidate picks, changes or releases their time ----
// Only future slots with a free place are offered (plus the one they hold).
my.get('/:inviteId/slots', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (attendanceOf(v) !== 'slots') return res.status(400).json({ error: 'This interview has no schedule to choose from' });
  const [rows] = await slotRows(v.interview_id);
  const slots = rows
    .filter((s) => s.id === v.slot_id || (new Date(s.starts_at).getTime() > Date.now() && Number(s.booked) < s.capacity))
    .map((s) => ({ id: s.id, starts_at: s.starts_at, ends_at: s.ends_at, label: s.label, free: Math.max(0, s.capacity - Number(s.booked)), capacity: s.capacity, mine: s.id === v.slot_id }));
  res.json({ id: v.id, title: v.title, intro: v.intro, mode: v.mode, status: v.status, interview_status: v.interview_status, booking: bookingOf(v), meeting_url: v.mode === 'live' && v.slot_id ? liveUrl(v) : null, slots, server_now: new Date().toISOString() });
});
my.post('/:inviteId/book', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (attendanceOf(v) !== 'slots') return res.status(400).json({ error: 'This interview has no schedule to choose from' });
  if (v.interview_status !== 'open') return res.status(410).json({ error: 'This interview is not open' });
  if (v.status !== 'sent') return res.status(409).json({ error: v.status === 'disqualified' ? DQ_MESSAGE : 'The interview has already started' });
  if (v.slot_id && !canChangeSlot(v)) return res.status(409).json({ error: 'Your time can no longer be changed. Please contact the organisation if you cannot attend.' });
  const slotId = Number(req.body?.slot_id);
  if (!slotId) return res.status(400).json({ error: 'slot_id is required' });
  if (slotId === v.slot_id) return res.json({ ok: true, booking: bookingOf(v) });
  const r = await bookInvite(v, slotId);
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  const i = interviewFromInvite(v);
  await sendBookingMail(i, req.user, r.slot, v.slot_id ? 'changed' : 'confirmed');
  audit(req.user, 'interview_booked', `Booked the time of ${fmtWhen(r.slot.starts_at)} for "${v.title}"`);
  const fresh = await loadMyInvite(req, res);
  res.json({ ok: true, booking: bookingOf(fresh), scheduled_at: fresh.mode === 'live' ? liveWhen(fresh) : fresh.opens_at, meeting_url: fresh.mode === 'live' ? liveUrl(fresh) : null });
});
my.delete('/:inviteId/book', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (!v.slot_id) return res.json({ ok: true, booking: bookingOf(v) });
  if (!canChangeSlot(v)) return res.status(409).json({ error: 'Your time can no longer be changed. Please contact the organisation if you cannot attend.' });
  await pool.query(unbookSql, [v.id]);
  audit(req.user, 'interview_booking_removed', `Released the booked time of ${fmtWhen(v.slot_starts_at)} for "${v.title}"`);
  const fresh = await loadMyInvite(req, res);
  res.json({ ok: true, booking: bookingOf(fresh) });
});

// ---- Live proctoring (candidate side) ----
// Heartbeat every ~6 s while answering: the latest camera frame lives in
// memory for the wall (never stored); one still per question, and one a
// minute, is kept as evidence for the reviewer; the reply piggybacks a
// pending live-watch SDP offer so the invigilator can spotlight the candidate.
// ---------------- the live interview room (candidate side) ----------------
// The room opens 30 minutes before the scheduled time, or as soon as an
// interviewer is in. Joining puts the invite in progress; the interviewer
// ends the room, which submits the interview for review.
const ROOM_EARLY_MS = 30 * 60_000;
const roomEvent = (inviteId, detail) => pool.query('INSERT INTO interview_events (invite_id, type, detail) VALUES (?, ?, ?)', [inviteId, 'other', String(detail).slice(0, 255)]);
const peerOf = (req) => String(req.body?.peer_id || '').slice(0, 40);
const SIGNAL_TYPES = ['offer', 'answer', 'bye'];

my.post('/:inviteId/room/join', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode !== 'live') return res.status(400).json({ error: 'This interview is not a live interview' });
  if (v.status === 'disqualified') return res.status(409).json({ error: DQ_MESSAGE, disqualified: dqPayload(v) });
  if (v.status === 'submitted' || v.status === 'reviewed') return res.status(409).json({ error: 'This interview has ended' });
  if (v.interview_status !== 'open') return res.status(410).json({ error: 'This interview is closed' });
  if (v.unbooked) return res.status(400).json({ error: 'Choose your interview time first' });
  const when = liveWhen(v);
  const interviewerIn = roomState(v.id).participants.some((p) => p.role === 'interviewer');
  if (when && !interviewerIn && new Date(when).getTime() - Date.now() > ROOM_EARLY_MS) {
    return res.status(409).json({ error: `The room opens 30 minutes before your interview time (${fmtWhen(when)}), or as soon as your interviewer is in.`, opens_at: new Date(new Date(when).getTime() - ROOM_EARLY_MS).toISOString(), scheduled_at: when });
  }
  const r = joinRoom(v.id, { userId: req.user.id, role: 'candidate', name: req.user.name || req.user.email });
  if (!r) return res.status(409).json({ error: 'This interview has ended' });
  if (v.status === 'sent') {
    await pool.query("UPDATE interview_invites SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ? AND status = 'sent'", [v.id]);
    await roomEvent(v.id, 'Joined the interview room');
  }
  res.json({ ...r, ice_servers: iceServers(req.user.id), me: { name: req.user.name || req.user.email, role: 'candidate' }, interview: { title: v.title, intro: v.intro }, scheduled_at: when, meeting_url: liveUrl(v), assist: { enabled: (await assistStatus(v.id, v)).enabled } });
});
my.post('/:inviteId/room/poll', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  const r = pollRoom(v.id, peerOf(req), req.user.id, { cam: req.body?.cam, mic: req.body?.mic });
  if (!r) return res.status(403).json({ error: 'You are not in this room. Join again.' });
  res.json(r);
});
my.post('/:inviteId/room/signal', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  const type = String(req.body?.type || '');
  if (!SIGNAL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown signal' });
  if (!roomSignal(v.id, peerOf(req), req.user.id, String(req.body?.to || ''), type, req.body?.payload || {})) return res.status(404).json({ error: 'That participant has left the room' });
  res.json({ ok: true });
});
my.post('/:inviteId/room/leave', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  leaveRoom(v.id, peerOf(req), req.user.id);
  res.json({ ok: true });
});
// What the candidate said, as short clips for the AI assistant (text kept, audio not)
my.post('/:inviteId/room/audio', audioBody, async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  await takeClip(req, res, v, 'candidate');
});

my.post('/:inviteId/frames', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode === 'live' || v.status !== 'in_progress') { endSession(ivKey(v.id)); return res.status(409).json({ error: v.status === 'disqualified' ? DQ_MESSAGE : 'Interview is not active', ...(v.status === 'disqualified' ? { disqualified: dqPayload(v) } : {}) }); }
  const camera = imageOrNull(req.body?.camera);
  const qid = Number(req.body?.question_id) || null;
  if (camera) putFrames(ivKey(v.id), { camera });
  await pool.query('UPDATE interview_invites SET last_seen_at = NOW(), current_question_id = ?, camera_ok = ? WHERE id = ?', [qid, camera ? 1 : (v.camera_ok ? 1 : 0), v.id]);
  if (camera) {
    const [[last]] = await pool.query('SELECT question_id, taken_at FROM interview_frames WHERE invite_id = ? ORDER BY id DESC LIMIT 1', [v.id]);
    const [[cnt]] = await pool.query('SELECT COUNT(*) AS n FROM interview_frames WHERE invite_id = ?', [v.id]);
    const due = !last || last.question_id !== qid || Date.now() - new Date(last.taken_at).getTime() > 60_000;
    if (due && cnt.n < 80) await pool.query('INSERT INTO interview_frames (invite_id, question_id, image) VALUES (?, ?, ?)', [v.id, qid, camera]);
  }
  const messages = await takePending('interview', v.interview_id, v.id);
  res.json({ ok: true, watch_offers: takeOffers(ivKey(v.id)), messages });
});
// Staff messages: OK pressed (ok: true) or closed by itself (ok: false)
my.post('/:inviteId/messages/:messageId/ack', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  const found = await acknowledge(v.id, Number(req.params.messageId), req.body?.ok !== false);
  if (!found) return res.status(404).json({ error: 'Message not found' });
  res.json({ ok: true });
});
// Everything staff sent this candidate (the bell history)
my.get('/:inviteId/messages', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  res.json(await historyFor('interview', v.id));
});

// Candidate answers a live-watch offer (WebRTC SDP answer, relayed in memory)
my.post('/:inviteId/rtc-answer', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  const viewerId = viewerIdOf(req.body?.viewer_id);
  if (!viewerId) return res.status(400).json({ error: 'viewer_id required' });
  if (req.body?.busy === true) { putAnswer(ivKey(v.id), viewerId, null, true); return res.json({ ok: true }); }
  const sdp = req.body?.sdp;
  if (typeof sdp !== 'string' || !sdp.length || sdp.length > 200_000) return res.status(400).json({ error: 'sdp required' });
  putAnswer(ivKey(v.id), viewerId, sdp);
  res.json({ ok: true });
});

// Integrity events (camera denied / off, tab switch, focus lost), optionally with a still
my.post('/:inviteId/event', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode === 'live') return res.status(400).json({ error: 'This interview is conducted live' });
  const type = EVENT_TYPES.includes(req.body?.type) ? req.body.type : 'other';
  await pool.query('INSERT INTO interview_events (invite_id, type, detail, snapshot) VALUES (?, ?, ?, ?)', [v.id, type, String(req.body?.detail || '').slice(0, 255) || null, imageOrNull(req.body?.snapshot)]);
  // Integrity rules: the server decides, the client only reports what it saw
  const rules = rulesOf(v);
  let strikes = v.face_strikes || 0, dq = null;
  if (v.status === 'in_progress') {
    if (type === 'tab_switch' && rules.tab_switch) dq = 'tab_switch';
    else if (type === 'multiple_faces' && rules.multiple_faces) dq = 'multiple_faces';
    else if (type === 'face_missing' && rules.face_missing_limit) {
      strikes += 1;
      await pool.query('UPDATE interview_invites SET face_strikes = ? WHERE id = ?', [strikes, v.id]);
      if (strikes >= rules.face_missing_limit) dq = 'face_missing';
    }
    if (dq) await disqualifyInvite(v, dq, dq === 'face_missing' ? `${DQ_REASON.face_missing} (${strikes} of ${rules.face_missing_limit})` : DQ_REASON[dq]);
  }
  const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM interview_events WHERE invite_id = ?', [v.id]);
  res.status(201).json({ ok: true, event_count: c.n, face_strikes: strikes, face_missing_limit: rules.face_missing_limit, disqualified: dq ? { reason: dq, label: DQ_REASON[dq] } : null });
});

my.put('/:inviteId/answer/:qid', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode === 'live') return res.status(400).json({ error: 'This interview is conducted live' });
  if (v.status === 'disqualified') return res.status(409).json({ error: DQ_MESSAGE, disqualified: dqPayload(v) });
  if (v.status === 'submitted' || v.status === 'reviewed') return res.status(409).json({ error: 'Already submitted' });
  if (!openFor(v)) return res.status(410).json({ error: notOpenMsg(v) });
  const qs = await loadQuestions(v.interview_id);
  const q = qs.find((x) => x.id === Number(req.params.qid));
  if (!q) return res.status(404).json({ error: 'Question not found' });
  if (v.timed) {
    if (!v.started_at) return res.status(409).json({ error: 'Press Start before answering' });
    const deadline = deadlinesFor(qs, v.started_at)[qs.findIndex((x) => x.id === q.id)];
    if (Date.now() > deadline + DEADLINE_GRACE_MS) return res.status(410).json({ error: 'Time is up for this question' });
  }
  const type = resolveType(q, v);
  const b = req.body || {};
  const text = b.text !== undefined ? String(b.text || '').trim().slice(0, 10000) : null;
  const audio = typeof b.audio === 'string' && b.audio.startsWith('data:') ? b.audio : null;
  if (audio) {
    if (type === 'text') return res.status(400).json({ error: 'This question expects a written answer' });
    if (audio.length > AUDIO_MAX) return res.status(413).json({ error: 'That recording is too long. Please keep audio answers under about two minutes.' });
    const mime = (/data:([^;]+)/.exec(audio)?.[1] || 'audio/webm').slice(0, 60);
    const duration = Number.isInteger(Number(b.duration_sec)) ? Number(b.duration_sec) : null;
    await pool.query(`INSERT INTO interview_answers (invite_id, question_id, audio_data, audio_mime, duration_sec, prompt_snapshot) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE audio_data = VALUES(audio_data), audio_mime = VALUES(audio_mime), duration_sec = VALUES(duration_sec), text_answer = NULL, transcript = NULL, prompt_snapshot = VALUES(prompt_snapshot)`, [v.id, q.id, audio, mime, duration, q.prompt]);
  } else if (b.text !== undefined) {
    if (type === 'audio') return res.status(400).json({ error: 'This question expects an audio answer' });
    if (!text) await pool.query('DELETE FROM interview_answers WHERE invite_id = ? AND question_id = ?', [v.id, q.id]);
    else await pool.query(`INSERT INTO interview_answers (invite_id, question_id, text_answer, prompt_snapshot) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE text_answer = VALUES(text_answer), audio_data = NULL, audio_mime = NULL, duration_sec = NULL, transcript = NULL, prompt_snapshot = VALUES(prompt_snapshot)`, [v.id, q.id, text, q.prompt]);
  } else if (b.clear) {
    await pool.query('DELETE FROM interview_answers WHERE invite_id = ? AND question_id = ?', [v.id, q.id]);
  } else {
    return res.status(400).json({ error: 'Nothing to save' });
  }
  if (v.status === 'sent') await pool.query("UPDATE interview_invites SET status = 'in_progress', started_at = COALESCE(started_at, NOW()) WHERE id = ?", [v.id]);
  res.json({ ok: true });
});

my.post('/:inviteId/submit', async (req, res) => {
  const v = await loadMyInvite(req, res);
  if (!v) return;
  if (v.mode === 'live') return res.status(400).json({ error: 'This interview is conducted live' });
  if (v.status === 'disqualified') return res.status(409).json({ error: DQ_MESSAGE, disqualified: dqPayload(v) });
  if (v.status === 'submitted' || v.status === 'reviewed') return res.status(409).json({ error: 'Already submitted' });
  if (!openFor(v)) return res.status(410).json({ error: notOpenMsg(v) });
  const questions = await loadQuestions(v.interview_id);
  const [answers] = await pool.query('SELECT question_id FROM interview_answers WHERE invite_id = ? AND (text_answer IS NOT NULL OR audio_data IS NOT NULL)', [v.id]);
  const have = new Set(answers.map((a) => a.question_id));
  const missing = questions.filter((q) => q.required && !have.has(q.id));
  const timeUp = !!v.timed && !!v.started_at && questions.length > 0 && Date.now() > deadlinesFor(questions, v.started_at)[questions.length - 1];
  if (missing.length && !timeUp) return res.status(400).json({ error: `Please answer every required question (${missing.length} left)`, missing: missing.map((q) => q.id) });
  await pool.query("UPDATE interview_invites SET status = 'submitted', submitted_at = NOW() WHERE id = ?", [v.id]);
  notifyInterviewDone(v.id).catch((e) => console.error('notification failed:', e.message));
  endSession(ivKey(v.id));
  audit(req.user, 'interview_submitted', `Submitted interview "${v.title}" (invite #${v.id})`);
  const [[iv]] = await pool.query('SELECT company_id FROM interviews WHERE id = ?', [v.interview_id]);
  notifySubmission(v).catch((e) => console.error('interview notify failed:', e.message));
  if (configured() && iv?.company_id && (await companyAiEnabled(iv.company_id))) runAiReview(v.id, { user_id: req.user.id, company_id: iv.company_id });
  res.json({ ok: true, thanks_message: v.thanks_message || DEFAULT_THANKS });
});

async function notifySubmission(v) {
  if (!v.invited_by) return;
  const link = `/interviews/${v.interview_id}/review/${v.id}`;
  // the notice is written in the language of the person who sent the invitation
  const [[who]] = await pool.query('SELECT language FROM users WHERE id = ?', [v.invited_by]);
  const fr = who?.language === 'fr';
  await pool.query('INSERT INTO notices (user_id, subject, body, link) VALUES (?, ?, ?, ?)', [v.invited_by, fr ? 'Entretien soumis' : 'Interview submitted', fr ? `Un candidat a soumis l'entretien « ${v.title} ».` : `A candidate has submitted the interview "${v.title}".`, link]);
}

// Background sweep (every minute): an in-progress interview whose window
// closed, or whose total time ran out, is submitted with whatever was answered.
export async function finalizeLapsedInterviews() {
  const [rows] = await pool.query(
    `SELECT v.id, v.started_at, v.invited_by, v.slot_id, i.id AS interview_id, i.title, i.timed, i.opens_at, i.closes_at, i.company_id, i.attendance, ${SLOT_COLS}
     FROM interview_invites v JOIN interviews i ON i.id = v.interview_id LEFT JOIN interview_slots s ON s.id = v.slot_id
     WHERE v.status = 'in_progress' AND i.mode = 'ai' AND i.deleted_at IS NULL`
  );
  let n = 0;
  for (const v of rows.map(applySlot)) {
    let lapsed = isClosedByDate(v);
    if (!lapsed && v.timed && v.started_at) {
      const qs = await loadQuestions(v.interview_id);
      lapsed = qs.length > 0 && Date.now() > deadlinesFor(qs, v.started_at)[qs.length - 1] + DEADLINE_GRACE_MS;
    }
    if (!lapsed) continue;
    const [r] = await pool.query("UPDATE interview_invites SET status = 'submitted', submitted_at = NOW() WHERE id = ? AND status = 'in_progress'", [v.id]);
    if (!r.affectedRows) continue;
    endSession(ivKey(v.id));
    n++;
    notifySubmission(v).catch((e) => console.error('interview notify failed:', e.message));
    if (configured() && v.company_id && (await companyAiEnabled(v.company_id))) runAiReview(v.id, { user_id: null, company_id: v.company_id });
  }
  return n;
}

export default router;
