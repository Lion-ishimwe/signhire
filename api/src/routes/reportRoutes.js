import { Router } from 'express';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { VIOLATION_LABELS, riskLevel, fmtDate } from '../reports/labels.js';
import { buildResultsWorkbook } from '../reports/workbook.js';
import { renderReportPdf } from '../reports/pdf.js';
import { examInsights, overallInsights, langOf } from '../reports/insights.js';
import { getCommentary, generateCommentary, commentaryAvailability } from '../reports/commentary.js';
import { buildOverview } from '../reports/overview.js';
export { buildResultsWorkbook, renderReportPdf };

const router = Router();
router.use(requireAuth, requireRole('admin', 'assessor'));

function accessFilter(req) {
  if (req.user.role === 'assessor') {
    return {
      sql: ` AND (
        (SELECT restrict_exams FROM users WHERE id = ?) = 0
        OR e.id IN (SELECT exam_id FROM assessor_exams WHERE assessor_id = ?)
      )`,
      params: [req.user.id, req.user.id],
    };
  }
  return { sql: '', params: [] };
}

// Staff dashboard: needs attention, today, the period (?days=7|30|90)
router.get('/overview', async (req, res) => {
  // period: ?from=YYYY-MM-DD&to=YYYY-MM-DD, or ?days=7|30|90 ending today
  res.json(await buildOverview(req.user, req.query.days, { from: req.query.from, to: req.query.to }));
});

// Earlier dashboard figures (kept for the AI assistant and older clients)
router.get('/dashboard', async (req, res) => {
  const cid = req.user.company_id;
  const [[stats]] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM exams WHERE company_id = :cid AND deleted_at IS NULL AND status = 'published') AS active_exams,
       (SELECT COUNT(*) FROM exams WHERE company_id = :cid AND deleted_at IS NULL AND status = 'draft'
          AND (opens_at IS NULL OR (MONTH(opens_at) = MONTH(NOW()) AND YEAR(opens_at) = YEAR(NOW())))) AS pending_exams_month,
       (SELECT COUNT(*) FROM users WHERE company_id = :cid AND deleted_at IS NULL AND role = 'candidate') AS candidates,
       (SELECT COUNT(DISTINCT t.candidate_id) FROM attempts t
          JOIN exams e ON e.id = t.exam_id
          WHERE e.company_id = :cid AND t.status IN ('in_progress','grace')) AS active_candidates,
       (SELECT COUNT(*) FROM attempts t JOIN exams e ON e.id = t.exam_id
          WHERE e.company_id = :cid AND t.status IN ('in_progress','grace')) AS active_submissions,
       (SELECT COUNT(*) FROM attempts t JOIN exams e ON e.id = t.exam_id
          WHERE e.company_id = :cid AND t.status IN ('submitted','marked')) AS submissions,
       (SELECT COUNT(*) FROM violations v JOIN attempts t ON t.id = v.attempt_id
          JOIN exams e ON e.id = t.exam_id WHERE e.company_id = :cid) AS violations,
       (SELECT COUNT(*) FROM questions WHERE company_id = :cid) AS bank_questions`,
    { cid }
  );
  const [genderRows] = await pool.query(
    `SELECT COALESCE(gender, 'unspecified') AS label, COUNT(*) AS n
     FROM users WHERE company_id = ? AND deleted_at IS NULL AND role = 'candidate' GROUP BY gender`,
    [cid]
  );
  const [ageRows] = await pool.query(
    `SELECT CASE
        WHEN age IS NULL THEN 'unspecified'
        WHEN age < 20 THEN '< 20'
        WHEN age < 30 THEN '20-29'
        WHEN age < 40 THEN '30-39'
        WHEN age < 50 THEN '40-49'
        ELSE '50+'
      END AS label, COUNT(*) AS n
     FROM users WHERE company_id = ? AND deleted_at IS NULL AND role = 'candidate' GROUP BY label ORDER BY label`,
    [cid]
  );
  const [recent] = await pool.query(
    `(SELECT 'submission' AS kind, CONCAT(u.name, ' submitted ', e.code) AS text, t.submitted_at AS at
      FROM attempts t JOIN users u ON u.id = t.candidate_id JOIN exams e ON e.id = t.exam_id
      WHERE e.company_id = ? AND t.submitted_at IS NOT NULL ORDER BY t.submitted_at DESC LIMIT 5)
     UNION ALL
     (SELECT 'violation' AS kind, CONCAT(v.type, ' - ', u.name) AS text, v.occurred_at AS at
      FROM violations v JOIN attempts t ON t.id = v.attempt_id
      JOIN users u ON u.id = t.candidate_id JOIN exams e ON e.id = t.exam_id
      WHERE e.company_id = ? ORDER BY v.occurred_at DESC LIMIT 5)
     ORDER BY at DESC LIMIT 8`,
    [cid, cid]
  );
  const [byExam] = await pool.query(
    `SELECT e.code, COUNT(t.id) AS submissions
     FROM exams e LEFT JOIN attempts t ON t.exam_id = e.id AND t.status IN ('submitted','marked')
     WHERE e.company_id = ? AND e.deleted_at IS NULL
     GROUP BY e.id ORDER BY submissions DESC LIMIT 6`,
    [cid]
  );
  // 14-day activity trend: submissions and violations per day
  const [subsDaily] = await pool.query(
    `SELECT DATE_FORMAT(t.submitted_at, '%Y-%m-%d') AS d, COUNT(*) AS n
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND t.submitted_at >= DATE_SUB(CURDATE(), INTERVAL 13 DAY)
     GROUP BY d`,
    [cid]
  );
  const [violDaily] = await pool.query(
    `SELECT DATE_FORMAT(v.occurred_at, '%Y-%m-%d') AS d, COUNT(*) AS n
     FROM violations v JOIN attempts t ON t.id = v.attempt_id JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND v.occurred_at >= DATE_SUB(CURDATE(), INTERVAL 13 DAY)
     GROUP BY d`,
    [cid]
  );
  res.json({ stats, gender: genderRows, ages: ageRows, recent, byExam, subsDaily, violDaily });
});

// Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD range applied to a datetime column
function dateFilter(req, column) {
  const sql = [];
  const params = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '')) { sql.push(`AND ${column} >= ?`); params.push(`${req.query.from} 00:00:00`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '')) { sql.push(`AND ${column} <= ?`); params.push(`${req.query.to} 23:59:59`); }
  return { sql: sql.length ? ' ' + sql.join(' ') : '', params };
}

// Per-exam report: participation, distribution, pass rate, item analysis.
// Accepts an optional from/to date range filtering by submission date.
router.get('/exams/:id', async (req, res) => {
  const f = accessFilter(req);
  const d = dateFilter(req, 't.submitted_at');
  const [[exam]] = await pool.query(
    `SELECT e.* FROM exams e WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.id, req.user.company_id, ...f.params]
  );
  if (!exam) return res.status(404).json({ error: 'Exam not found' });

  const [attempts] = await pool.query(
    `SELECT t.id, t.status, t.total_score, t.auto_score, t.started_at, t.submitted_at,
            u.name AS candidate_name, u.email, u.candidate_no,
            (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violation_count
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked')${d.sql}
     ORDER BY t.total_score DESC`,
    [exam.id, ...d.params]
  );
  const [[{ max_score }]] = await pool.query(
    `SELECT COALESCE(SUM(q.marks),0) AS max_score FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?`,
    [exam.id]
  );
  const [[{ assigned }]] = await pool.query(
    'SELECT COUNT(*) AS assigned FROM assignments WHERE exam_id = ?', [exam.id]
  );
  const [[{ attended }]] = await pool.query(
    'SELECT COUNT(*) AS attended FROM attendance WHERE exam_id = ? AND checkin_at IS NOT NULL', [exam.id]
  );

  const marked = attempts.filter((a) => a.status === 'marked' && a.total_score != null);
  const percents = marked.map((a) => (max_score ? (a.total_score / max_score) * 100 : 0));
  const passCount = percents.filter((p) => p >= exam.pass_mark).length;
  const failCount = marked.length - passCount;
  const passRate = percents.length ? Math.round((passCount / percents.length) * 100) : null;
  const avg = percents.length ? Math.round(percents.reduce((s, p) => s + p, 0) / percents.length) : null;
  const buckets = [0, 0, 0, 0, 0];
  for (const p of percents) buckets[Math.min(4, Math.floor(p / 20))]++;
  // attempts arrive sorted by total_score DESC, so marked[0] is the top score
  const highest = marked.length ? marked[0].total_score : null;
  const lowest = marked.length ? marked[marked.length - 1].total_score : null;

  // Cheating / violation breakdown by type for this exam's submissions
  const [violationTypes] = await pool.query(
    `SELECT v.type AS label, COUNT(*) AS n
     FROM violations v JOIN attempts t ON t.id = v.attempt_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked')${d.sql}
     GROUP BY v.type ORDER BY n DESC`,
    [exam.id, ...d.params]
  );

  // Competency performance: score earned vs available per topic (marked only)
  const [competencyRows] = await pool.query(
    `SELECT COALESCE(tp.name, 'General') AS label,
            COALESCE(SUM(a.score), 0) AS got, COALESCE(SUM(q.marks), 0) AS max
     FROM answers a
     JOIN attempts t ON t.id = a.attempt_id
     JOIN questions q ON q.id = a.question_id
     LEFT JOIN topics tp ON tp.id = q.topic_id
     WHERE t.exam_id = ? AND t.status = 'marked'${d.sql}
     GROUP BY label ORDER BY label`,
    [exam.id, ...d.params]
  );
  const competency = competencyRows.map((c) => ({
    label: c.label, got: Number(c.got), max: Number(c.max),
    percent: Number(c.max) ? Math.round((Number(c.got) / Number(c.max)) * 100) : null,
  }));

  // Demographics of the candidates who took this exam
  const [gender] = await pool.query(
    `SELECT COALESCE(u.gender, 'unspecified') AS label, COUNT(*) AS n
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked')${d.sql}
     GROUP BY u.gender`,
    [exam.id, ...d.params]
  );
  const [ages] = await pool.query(
    `SELECT CASE
        WHEN u.age IS NULL THEN 'unspecified'
        WHEN u.age < 20 THEN '< 20'
        WHEN u.age < 30 THEN '20-29'
        WHEN u.age < 40 THEN '30-39'
        WHEN u.age < 50 THEN '40-49'
        ELSE '50+'
      END AS label, COUNT(*) AS n
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked')${d.sql}
     GROUP BY label ORDER BY label`,
    [exam.id, ...d.params]
  );

  const [[{ question_count }]] = await pool.query(
    'SELECT COUNT(DISTINCT COALESCE(qq.parent_id, qq.id)) AS question_count FROM exam_questions eq JOIN questions qq ON qq.id = eq.question_id WHERE eq.exam_id = ?', [exam.id]
  );

  res.json({
    exam: {
      id: exam.id, code: exam.code, title: exam.title, pass_mark: exam.pass_mark,
      duration_minutes: exam.duration_minutes, opens_at: exam.opens_at, closes_at: exam.closes_at,
    },
    question_count,
    max_score,
    participation: { assigned, attended, submitted: attempts.length, marked: marked.length },
    avg_percent: avg,
    pass_rate: passRate,
    pass_count: passCount,
    fail_count: failCount,
    highest,
    highest_by: marked.length ? (marked[0].candidate_name || marked[0].email) : null,
    lowest,
    lowest_by: marked.length ? (marked[marked.length - 1].candidate_name || marked[marked.length - 1].email) : null,
    distribution: buckets,
    attempts,
    gender,
    ages,
    violation_types: violationTypes,
    total_violations: violationTypes.reduce((s, v) => s + v.n, 0),
    competency,
  });
});

// ---------------- Intelligent report (v3.2) ----------------
// Deterministic insights for one exam or the whole organisation, in the
// user's language, plus an optional cached AI commentary on the same facts.
const insightArgs = (req) => ({ from: req.query.from, to: req.query.to, lang: langOf(req.query.lang) });

async function loadInsights(req, res) {
  const args = insightArgs(req);
  if (req.params.id) {
    const f = accessFilter(req);
    const [[exam]] = await pool.query(`SELECT e.id FROM exams e WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`, [req.params.id, req.user.company_id, ...f.params]);
    if (!exam) { res.status(404).json({ error: 'Exam not found' }); return null; }
    const ins = await examInsights({ examId: exam.id, companyId: req.user.company_id, ...args });
    return { ins, key: { companyId: req.user.company_id, examId: exam.id, ...args } };
  }
  const ins = await overallInsights({ companyId: req.user.company_id, access: accessFilter(req), ...args });
  return { ins, key: { companyId: req.user.company_id, examId: 0, ...args } };
}

async function sendInsights(req, res) {
  const loaded = await loadInsights(req, res);
  if (!loaded) return;
  const ai = await commentaryAvailability(req.user.company_id);
  const commentary = await getCommentary(loaded.key, loaded.ins);
  res.json({ ...loaded.ins, ai: { ...ai, commentary } });
}
async function makeCommentary(req, res) {
  const loaded = await loadInsights(req, res);
  if (!loaded) return;
  if (!loaded.ins.sample.marked) return res.status(409).json({ error: 'Nothing to comment on yet: no marked submission in this period' });
  const cached = await getCommentary(loaded.key, loaded.ins);
  if (cached && !cached.stale && !req.body?.force) return res.json({ commentary: cached, reused: true });
  try {
    const commentary = await generateCommentary(loaded.key, loaded.ins, req.user);
    res.json({ commentary, reused: false });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
}
router.get('/insights', sendInsights);
router.get('/exams/:id/insights', sendInsights);
router.post('/insights/ai', makeCommentary);
router.post('/exams/:id/insights/ai', makeCommentary);

// Shared loader for the export endpoints: exam + company branding + ranked
// result rows + every aggregate the management report needs.
async function loadFullReport(req, res) {
  const f = accessFilter(req);
  const [[exam]] = await pool.query(
    `SELECT e.id, e.code, e.title, e.pass_mark, e.duration_minutes, e.opens_at, e.closes_at FROM exams e
     WHERE e.id = ? AND e.company_id = ? AND e.deleted_at IS NULL${f.sql}`,
    [req.params.id, req.user.company_id, ...f.params]
  );
  if (!exam) { res.status(404).json({ error: 'Exam not found' }); return null; }
  const d = dateFilter(req, 't.submitted_at');
  const [[company]] = await pool.query('SELECT name, logo FROM companies WHERE id = ?', [req.user.company_id]);
  const insights = await examInsights({ examId: exam.id, companyId: req.user.company_id, from: req.query.from, to: req.query.to, lang: 'en' });
  const commentary = await getCommentary({ companyId: req.user.company_id, examId: exam.id, from: req.query.from, to: req.query.to, lang: 'en' }, insights);
  const [[{ max_score }]] = await pool.query(
    `SELECT COALESCE(SUM(q.marks),0) AS max_score FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?`,
    [exam.id]
  );
  const [[{ question_count }]] = await pool.query(
    'SELECT COUNT(DISTINCT COALESCE(qq.parent_id, qq.id)) AS question_count FROM exam_questions eq JOIN questions qq ON qq.id = eq.question_id WHERE eq.exam_id = ?', [exam.id]
  );
  const [[{ assigned }]] = await pool.query(
    'SELECT COUNT(*) AS assigned FROM assignments WHERE exam_id = ?', [exam.id]
  );
  const [rows] = await pool.query(
    `SELECT t.id AS attempt_id, u.name, u.email, u.candidate_no, t.status, t.started_at, t.submitted_at,
            t.auto_score, t.total_score,
            (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violations
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ?${d.sql} ORDER BY (t.total_score IS NULL), t.total_score DESC, u.name`,
    [exam.id, ...d.params]
  );
  // Competition ranking on marked scores (ties share a rank) + derived fields
  let rank = 0, prevScore = null, seen = 0;
  for (const r of rows) {
    r.time_used = r.started_at && r.submitted_at
      ? Math.max(0, Math.round((new Date(r.submitted_at) - new Date(r.started_at)) / 60000))
      : null;
    if (r.total_score == null) { r.rank = null; continue; }
    seen++;
    if (r.total_score !== prevScore) { rank = seen; prevScore = r.total_score; }
    r.rank = rank;
    r.percent = max_score ? Math.round((r.total_score / max_score) * 100) : 0;
    r.result = r.percent >= exam.pass_mark ? 'PASS' : 'FAIL';
  }

  const marked = rows.filter((r) => r.total_score != null);
  const submitted = rows.filter((r) => ['submitted', 'marked'].includes(r.status));
  const passCount = marked.filter((r) => r.result === 'PASS').length;
  const failCount = marked.length - passCount;
  const passRate = marked.length ? Math.round((passCount / marked.length) * 100) : null;
  const avgPercent = marked.length
    ? Math.round(marked.reduce((s, r) => s + r.percent, 0) / marked.length) : null;
  const absent = Math.max(0, assigned - submitted.length);
  const times = submitted.map((r) => r.time_used).filter((t) => t != null);
  const avgTime = times.length ? Math.round(times.reduce((s, t) => s + t, 0) / times.length) : null;
  const buckets = [0, 0, 0, 0, 0];
  for (const r of marked) buckets[Math.min(4, Math.floor(r.percent / 20))]++;

  const [competencyRows] = await pool.query(
    `SELECT COALESCE(tp.name, 'General') AS label,
            COALESCE(SUM(a.score), 0) AS got, COALESCE(SUM(q.marks), 0) AS max
     FROM answers a
     JOIN attempts t ON t.id = a.attempt_id
     JOIN questions q ON q.id = a.question_id
     LEFT JOIN topics tp ON tp.id = q.topic_id
     WHERE t.exam_id = ? AND t.status = 'marked'${d.sql}
     GROUP BY label ORDER BY got / NULLIF(max, 0) DESC`,
    [exam.id, ...d.params]
  );
  const competency = competencyRows.map((c) => ({
    label: c.label, got: Number(c.got), max: Number(c.max),
    percent: Number(c.max) ? Math.round((Number(c.got) / Number(c.max)) * 100) : null,
  }));

  const [violationTypes] = await pool.query(
    `SELECT v.type AS label, COUNT(*) AS n
     FROM violations v JOIN attempts t ON t.id = v.attempt_id
     WHERE t.exam_id = ?${d.sql} GROUP BY v.type ORDER BY n DESC`,
    [exam.id, ...d.params]
  );
  const totalViolations = violationTypes.reduce((s, v) => s + v.n, 0);
  const [perAttempt] = await pool.query(
    `SELECT v.attempt_id, v.type, COUNT(*) AS n
     FROM violations v JOIN attempts t ON t.id = v.attempt_id
     WHERE t.exam_id = ?${d.sql} GROUP BY v.attempt_id, v.type`,
    [exam.id, ...d.params]
  );
  const primaryEvent = {};
  for (const p of perAttempt) {
    if (!primaryEvent[p.attempt_id] || p.n > primaryEvent[p.attempt_id].n) {
      primaryEvent[p.attempt_id] = { type: p.type, n: p.n };
    }
  }
  const flagged = rows.filter((r) => r.violations > 0).sort((a, b) => b.violations - a.violations);

  const periodLabel = (req.query.from || req.query.to)
    ? `${fmtDate(req.query.from) || 'start'} – ${fmtDate(req.query.to) || 'today'}`
    : (exam.opens_at || exam.closes_at)
      ? `${fmtDate(exam.opens_at) || '—'} – ${fmtDate(exam.closes_at) || '—'}`
      : 'Full exam history';

  return {
    exam, company, max_score, question_count, assigned, rows, marked, submitted,
    passCount, failCount, passRate, avgPercent, absent, avgTime, buckets,
    competency, violationTypes, totalViolations, primaryEvent, flagged, periodLabel,
    insights, commentary,
  };
}

// CSV export of results
router.get('/exams/:id/export', async (req, res) => {
  const data = await loadFullReport(req, res);
  if (!data) return;
  const { exam, max_score, rows } = data;
  const esc = (v) => v == null ? '' : `"${String(v).replace(/"/g, '""')}"`;
  const header = 'Rank,Name,Email,CandidateNo,Status,Started,Submitted,TimeUsedMin,TotalScore,MaxScore,Percent,Result,Violations';
  const lines = rows.map((r) =>
    [r.rank ?? '', r.name, r.email, r.candidate_no, r.status,
     r.started_at?.toISOString?.() || r.started_at,
     r.submitted_at?.toISOString?.() || r.submitted_at || '',
     r.time_used ?? '', r.total_score ?? '', max_score, r.percent != null ? `${r.percent}%` : '',
     r.result ?? '', r.violations]
      .map(esc).join(',')
  );
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${exam.code}-results.csv"`);
  res.send([header, ...lines].join('\n'));
});

// Excel export: a real .xlsx workbook (Summary / Results / Violations sheets)
router.get('/exams/:id/export-excel', async (req, res) => {
  const data = await loadFullReport(req, res);
  if (!data) return;
  const wb = buildResultsWorkbook(data);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${data.exam.code}-results.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// PDF export endpoint
router.get('/exams/:id/export-pdf', async (req, res) => {
  const data = await loadFullReport(req, res);
  if (!data) return;
  const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 46, left: 40, right: 40 }, bufferPages: true });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${data.exam.code}-report.pdf"`);
  doc.pipe(res);
  renderReportPdf(doc, data);
  doc.end();
});

export default router;
