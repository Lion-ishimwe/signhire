import { Router } from 'express';
import { pool } from '../db.js';
import { prefsFor, savePrefs } from '../notify.js';
import { examRulesFor } from '../examRules.js';
import { audit } from '../audit.js';
import { requireAuth, requireRole } from '../auth.js';

const router = Router();

// The logged-in user's company brand (name + logo) — shown in the sidebar
// for every role. Superadmin has no company, so returns the platform brand.
router.get('/brand', requireAuth, async (req, res) => {
  if (!req.user.company_id) return res.json({ name: null, logo: null });
  const [[c]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({ name: c?.name || null, logo: c?.logo || null });
});

router.get('/settings', requireAuth, requireRole('admin', 'assessor'), async (req, res) => {
  const [[c]] = await pool.query('SELECT id, name, logo FROM companies WHERE id = ?', [req.user.company_id]);
  res.json(c || {});
});

router.put('/settings', requireAuth, requireRole('admin'), async (req, res) => {
  const { name, logo } = req.body || {};
  await pool.query(
    'UPDATE companies SET name = COALESCE(?, name), logo = COALESCE(?, logo) WHERE id = ?',
    [name ?? null, logo ?? null, req.user.company_id]
  );
  res.json({ ok: true });
});

// Exam access rules (company-wide, admins): leaving the tab disqualifies,
// camera mandatory, a second person disqualifies, N face misses disqualify.
// The two camera rules only apply while the camera is mandatory.
router.get('/access', requireAuth, requireRole('admin', 'assessor'), async (req, res) => {
  const [[c]] = await pool.query('SELECT exam_dq_tab_switch, exam_camera_required, exam_dq_multiple_faces, exam_dq_face_missing_limit FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({
    exam_dq_tab_switch: !!c?.exam_dq_tab_switch, exam_camera_required: c ? c.exam_camera_required !== 0 : true,
    exam_dq_multiple_faces: !!c?.exam_dq_multiple_faces, exam_dq_face_missing_limit: c?.exam_dq_face_missing_limit || null,
    effective: await examRulesFor(req.user.company_id),
  });
});
router.put('/access', requireAuth, requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  const cam = b.exam_camera_required !== false;
  const limit = Number(b.exam_dq_face_missing_limit);
  await pool.query(
    'UPDATE companies SET exam_dq_tab_switch = ?, exam_camera_required = ?, exam_dq_multiple_faces = ?, exam_dq_face_missing_limit = ? WHERE id = ?',
    [b.exam_dq_tab_switch ? 1 : 0, cam ? 1 : 0, cam && b.exam_dq_multiple_faces ? 1 : 0, cam && Number.isInteger(limit) && limit >= 1 && limit <= 20 ? limit : null, req.user.company_id]
  );
  audit(req.user, 'access_rules_updated', `Exam access rules: tab ${b.exam_dq_tab_switch ? 'on' : 'off'}, camera ${cam ? 'required' : 'optional'}, second person ${cam && b.exam_dq_multiple_faces ? 'on' : 'off'}, face misses ${cam && Number.isInteger(limit) && limit >= 1 ? limit : 'off'}`);
  const [[c]] = await pool.query('SELECT exam_dq_tab_switch, exam_camera_required, exam_dq_multiple_faces, exam_dq_face_missing_limit FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({ exam_dq_tab_switch: !!c.exam_dq_tab_switch, exam_camera_required: c.exam_camera_required !== 0, exam_dq_multiple_faces: !!c.exam_dq_multiple_faces, exam_dq_face_missing_limit: c.exam_dq_face_missing_limit || null, effective: await examRulesFor(req.user.company_id) });
});

// End message: shown to candidates and participants in a modal right after
// they submit (exams and Talent Insights). Empty means no modal. Admins and
// assessors edit it; every member of the company can read it.
// Two messages: end_message after an exam, talent_end_message after a
// Talent Insights assessment.
const END_MESSAGE_FIELDS = ['end_message', 'talent_end_message'];

// Keep simple formatting only: strip anything that could run
function cleanHtml(raw) {
  const clean = String(raw || '').slice(0, 20000)
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)[^>]*\/?>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, '')
    // pasted styling (colours, fonts, sizes) would fight the app's theme
    .replace(/\s(style|class|color|face|size|bgcolor)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<\/?font[^>]*>/gi, '');
  const isEmpty = clean.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim() === '';
  return isEmpty ? '' : clean;
}

router.get('/end-message', requireAuth, async (req, res) => {
  if (!req.user.company_id) return res.json({ end_message: '', talent_end_message: '' });
  const [[c]] = await pool.query('SELECT end_message, talent_end_message FROM companies WHERE id = ?', [req.user.company_id]);
  res.json({ end_message: c?.end_message || '', talent_end_message: c?.talent_end_message || '' });
});

router.put('/end-message', requireAuth, requireRole('admin', 'assessor'), async (req, res) => {
  const out = {};
  for (const f of END_MESSAGE_FIELDS) {
    if (req.body?.[f] === undefined) continue;
    const clean = cleanHtml(req.body[f]);
    await pool.query(`UPDATE companies SET ${f} = ? WHERE id = ?`, [clean || null, req.user.company_id]);
    out[f] = clean;
  }
  res.json({ ok: true, ...out });
});

// Company-scoped mail outbox (admin)
router.get('/outbox', requireAuth, requireRole('admin'), async (req, res) => {
  const [rows] = await pool.query(
    'SELECT * FROM mail_outbox WHERE company_id = ? ORDER BY id DESC LIMIT 100', [req.user.company_id]
  );
  res.json(rows);
});

// Audit logs are superadmin-only — see GET /super/audit in superRoutes.js.

// Platform broadcasts for the admin notification bell. Unread ones also pop
// up on the dashboard; closing the popup marks them read. A read message
// stays in the bell for 7 days, then disappears — and organizations created
// after a broadcast was sent never see it.
//
// Personal notices (e.g. "a candidate submitted an assessment") appear in the
// same bell for admins and assessors, with ids prefixed "n" so the two kinds
// never collide client-side.
// Settings -> Notifications: what I want to hear about, under the bell and by email
router.get('/notification-prefs', requireAuth, async (req, res) => {
  res.json(await prefsFor(req.user.id));
});
router.put('/notification-prefs', requireAuth, async (req, res) => {
  res.json(await savePrefs(req.user.id, req.body));
});

// Settings -> Notifications, for admins: what the organisation tells its applicants
async function candidateNotices(companyId) {
  const [[c]] = await pool.query('SELECT careers_enabled, documents_enabled, notify_stage_change, auto_offer, auto_contract, language FROM companies WHERE id = ?', [companyId]);
  return { available: !!c?.careers_enabled, documents: !!c?.documents_enabled, stage_change: !!c?.notify_stage_change, auto_offer: !!c?.auto_offer, auto_contract: !!c?.auto_contract, language: c?.language === 'fr' ? 'fr' : 'en' };
}
router.get('/candidate-notices', requireAuth, async (req, res) => {
  if (req.user.role !== 'admin' || !req.user.company_id) return res.status(403).json({ error: 'Admins only' });
  res.json(await candidateNotices(req.user.company_id));
});
router.put('/candidate-notices', requireAuth, async (req, res) => {
  if (req.user.role !== 'admin' || !req.user.company_id) return res.status(403).json({ error: 'Admins only' });
  // only what is sent changes; what is left out stays as it is
  const cur = await candidateNotices(req.user.company_id);
  const next = Object.fromEntries(['stage_change', 'auto_offer', 'auto_contract'].map((k) => [k, typeof req.body?.[k] === 'boolean' ? req.body[k] : cur[k]]));
  const language = ['en', 'fr'].includes(req.body?.language) ? req.body.language : cur.language;
  await pool.query('UPDATE companies SET notify_stage_change = ?, auto_offer = ?, auto_contract = ?, language = ? WHERE id = ?', [next.stage_change ? 1 : 0, next.auto_offer ? 1 : 0, next.auto_contract ? 1 : 0, language, req.user.company_id]);
  if (language !== cur.language) audit(req.user, 'settings', `Language of emails to people without an account set to ${language === 'fr' ? 'French' : 'English'}`);
  const NAMES = { stage_change: 'Email to candidates when they change stage', auto_offer: 'Offer letter sent by itself at the Offer stage', auto_contract: 'Contract sent by itself at Hired' };
  for (const k of Object.keys(NAMES)) if (next[k] !== cur[k]) audit(req.user, 'settings', `${NAMES[k]} switched ${next[k] ? 'on' : 'off'}`);
  res.json(await candidateNotices(req.user.company_id));
});

// The bell: notices addressed to me (every role), plus platform broadcasts for admins
router.get('/notifications', requireAuth, async (req, res) => {
  const list = [];
  if (req.user.role === 'admin') {
    const [rows] = await pool.query(
      `SELECT b.id, b.subject, b.body, b.created_at, (r.id IS NOT NULL) AS is_read
       FROM broadcasts b
       JOIN companies c ON c.id = ?
       LEFT JOIN broadcast_reads r ON r.broadcast_id = b.id AND r.user_id = ?
       WHERE b.created_at >= c.created_at
         AND (r.id IS NULL OR r.read_at > DATE_SUB(NOW(), INTERVAL 7 DAY))
       ORDER BY b.id DESC LIMIT 20`,
      [req.user.company_id, req.user.id]
    );
    list.push(...rows.map((n) => ({ ...n, is_read: !!n.is_read, link: null })));
  }
  const [notices] = await pool.query(
    `SELECT id, subject, body, link, created_at, (read_at IS NOT NULL) AS is_read
     FROM notices
     WHERE user_id = ? AND (read_at IS NULL OR read_at > DATE_SUB(NOW(), INTERVAL 7 DAY))
     ORDER BY id DESC LIMIT 30`,
    [req.user.id]
  );
  list.push(...notices.map((n) => ({ ...n, id: `n${n.id}`, is_read: !!n.is_read })));
  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json(list);
});

router.post('/notifications/read', requireAuth, async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  for (const raw of ids) {
    const m = /^n(\d+)$/.exec(String(raw));
    if (m) {
      await pool.query('UPDATE notices SET read_at = COALESCE(read_at, NOW()) WHERE id = ? AND user_id = ?', [m[1], req.user.id]);
    } else if (Number.isInteger(Number(raw)) && req.user.role === 'admin') {
      await pool.query('INSERT IGNORE INTO broadcast_reads (broadcast_id, user_id) VALUES (?, ?)', [Number(raw), req.user.id]);
    }
  }
  res.json({ ok: true });
});

// Items soft-deleted by ASSESSORS in this company — admins can see what was
// deleted, by whom, and when. Items deleted by admins themselves are only
// visible to superadmins (see GET /super/deleted).
// Mixed table collations in production (see superRoutes /deleted): collate explicitly
const C = 'COLLATE utf8mb4_unicode_ci';
router.get('/deleted', requireAuth, requireRole('admin'), async (req, res) => {
  const [rows] = await pool.query(
    `SELECT 'user' ${C} AS type, u.id, COALESCE(NULLIF(u.name, ''), u.email) ${C} AS label, u.email ${C} AS detail,
            u.role ${C} AS sub, u.deleted_at, u.deleted_by_name ${C} AS deleted_by_name, u.deleted_by_role ${C} AS deleted_by_role
     FROM users u
     WHERE u.company_id = ? AND u.deleted_at IS NOT NULL AND u.deleted_by_role = 'assessor'
     UNION ALL
     SELECT 'exam' ${C}, e.id, e.title ${C}, e.code ${C}, e.status ${C}, e.deleted_at, e.deleted_by_name ${C}, e.deleted_by_role ${C}
     FROM exams e
     WHERE e.company_id = ? AND e.deleted_at IS NOT NULL AND e.deleted_by_role = 'assessor'
     UNION ALL
     SELECT 'survey' ${C}, s.id, s.title ${C}, s.scope ${C}, s.status ${C}, s.deleted_at, s.deleted_by_name ${C}, s.deleted_by_role ${C}
     FROM surveys s
     WHERE s.company_id = ? AND s.deleted_at IS NOT NULL AND s.deleted_by_role = 'assessor'
     UNION ALL
     SELECT 'interview' ${C}, n.id, n.title ${C}, n.mode ${C}, n.status ${C}, n.deleted_at, n.deleted_by_name ${C}, n.deleted_by_role ${C}
     FROM interviews n
     WHERE n.company_id = ? AND n.deleted_at IS NOT NULL AND n.deleted_by_role = 'assessor'
     ORDER BY deleted_at DESC LIMIT 200`,
    [req.user.company_id, req.user.company_id, req.user.company_id, req.user.company_id]
  );
  res.json(rows);
});

export default router;
