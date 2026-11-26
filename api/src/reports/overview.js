// Staff dashboard ("overview"): what needs attention now, what is happening
// today, and how the organisation is doing over a chosen period.
//
// Everything is scoped to the caller's company. An assessor restricted to
// particular exams only sees those exams. Interviews and the hiring pipeline
// appear only when the module is switched on for the company and the caller
// may open it; the page simply leaves out a block that comes back null.
import { pool } from '../db.js';
import { permsFor } from '../auth.js';
import { moduleEnabled as careersEnabled, rights as careersRights } from '../careers/access.js';
import { ensureStages } from '../careers/pipeline.js';

export const PERIODS = [7, 30, 90];

function examAccess(user) {
  if (user.role !== 'assessor') return { sql: '', params: [] };
  return {
    sql: ` AND ((SELECT restrict_exams FROM users WHERE id = ?) = 0
            OR e.id IN (SELECT exam_id FROM assessor_exams WHERE assessor_id = ?))`,
    params: [user.id, user.id],
  };
}

async function interviewsVisible(user) {
  const [[c]] = await pool.query('SELECT interviews_enabled FROM companies WHERE id = ?', [user.company_id]);
  if (!c?.interviews_enabled) return false;
  if (user.role === 'admin') return true;
  const [[u]] = await pool.query('SELECT permissions FROM users WHERE id = ?', [user.id]);
  const p = permsFor({ ...user, permissions: u?.permissions });
  return p.view_interviews === true || p.manage_interviews === true;
}

export async function buildOverview(user, daysIn) {
  const cid = user.company_id;
  const days = PERIODS.includes(Number(daysIn)) ? Number(daysIn) : 30;
  const f = examAccess(user);
  const live = "t.status IN ('in_progress','grace')";

  // ---------- 1. Needs attention ----------
  const [[marking]] = await pool.query(
    `SELECT COUNT(*) AS n, MIN(t.submitted_at) AS oldest
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status = 'submitted'${f.sql}`,
    [cid, ...f.params]
  );
  const [[appeals]] = await pool.query(
    `SELECT COUNT(*) AS n, MIN(a.created_at) AS oldest
     FROM appeals a JOIN exams e ON e.id = a.exam_id
     WHERE a.company_id = ? AND a.status = 'open' AND e.deleted_at IS NULL${f.sql}`,
    [cid, ...f.params]
  );
  // Submissions still to be marked that carry integrity flags, and exams ended by a rule in the last 7 days
  const [[flagged]] = await pool.query(
    `SELECT COUNT(*) AS n FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status = 'submitted'
       AND EXISTS (SELECT 1 FROM violations v WHERE v.attempt_id = t.id AND v.type NOT IN ('second_chance'))${f.sql}`,
    [cid, ...f.params]
  );
  const [[ended]] = await pool.query(
    `SELECT COUNT(*) AS n FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status = 'disqualified'
       AND t.disqualified_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)${f.sql}`,
    [cid, ...f.params]
  );
  const showInterviews = await interviewsVisible(user);
  let interviewsToReview = null;
  if (showInterviews) {
    const [[r]] = await pool.query(
      `SELECT COUNT(*) AS n, MIN(v.submitted_at) AS oldest
       FROM interview_invites v JOIN interviews i ON i.id = v.interview_id
       WHERE i.company_id = ? AND i.deleted_at IS NULL AND i.is_template = 0 AND v.status = 'submitted'`,
      [cid]
    );
    interviewsToReview = { n: r.n, oldest: r.oldest };
  }

  // ---------- 2. Today ----------
  const [liveExams] = await pool.query(
    `SELECT e.id, e.code, e.title,
            COUNT(*) AS sitting,
            (SELECT COUNT(*) FROM assignments a WHERE a.exam_id = e.id) AS assigned,
            (SELECT COUNT(*) FROM violations v JOIN attempts t2 ON t2.id = v.attempt_id
              WHERE t2.exam_id = e.id AND t2.status IN ('in_progress','grace') AND v.type NOT IN ('second_chance')) AS flags
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND ${live}${f.sql}
     GROUP BY e.id ORDER BY sitting DESC LIMIT 6`,
    [cid, ...f.params]
  );
  // Schedule: from now to the end of tomorrow
  const until = 'DATE_ADD(CURDATE(), INTERVAL 2 DAY)';
  const [examEvents] = await pool.query(
    `SELECT 'exam_opens' AS kind, e.id, e.code, e.title, e.opens_at AS at, NULL AS people
       FROM exams e WHERE e.company_id = ? AND e.deleted_at IS NULL AND e.status = 'published'
        AND e.opens_at >= NOW() AND e.opens_at < ${until}${f.sql}
     UNION ALL
     SELECT 'exam_closes', e.id, e.code, e.title, e.closes_at, NULL
       FROM exams e WHERE e.company_id = ? AND e.deleted_at IS NULL AND e.status = 'published'
        AND e.closes_at >= NOW() AND e.closes_at < ${until}${f.sql}`,
    [cid, ...f.params, cid, ...f.params]
  );
  let interviewEvents = [];
  if (showInterviews) {
    [interviewEvents] = await pool.query(
      `SELECT 'interview' AS kind, i.id, NULL AS code, i.title, s.starts_at AS at,
              (SELECT COUNT(*) FROM interview_invites v WHERE v.slot_id = s.id) AS people
         FROM interview_slots s JOIN interviews i ON i.id = s.interview_id
        WHERE i.company_id = ? AND i.deleted_at IS NULL AND s.starts_at >= NOW() AND s.starts_at < ${until}
          AND EXISTS (SELECT 1 FROM interview_invites v WHERE v.slot_id = s.id)
       UNION ALL
       SELECT 'interview', i.id, NULL, i.title, v.scheduled_at, COUNT(*)
         FROM interview_invites v JOIN interviews i ON i.id = v.interview_id
        WHERE i.company_id = ? AND i.deleted_at IS NULL AND v.slot_id IS NULL
          AND v.scheduled_at >= NOW() AND v.scheduled_at < ${until}
        GROUP BY i.id, v.scheduled_at`,
      [cid, cid]
    );
  }
  const schedule = [...examEvents, ...interviewEvents]
    .filter((x) => x.at)
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .slice(0, 8);

  // ---------- 3. The period ----------
  const [outcomeRows] = await pool.query(
    `SELECT e.id, e.code, e.title, e.pass_mark,
            (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id) AS max_score,
            COUNT(*) AS submitted,
            SUM(t.status = 'marked' AND t.total_score IS NOT NULL) AS marked,
            SUM(CASE WHEN t.status = 'marked' AND t.total_score IS NOT NULL THEN t.total_score ELSE 0 END) AS score_sum,
            GROUP_CONCAT(CASE WHEN t.status = 'marked' AND t.total_score IS NOT NULL THEN t.total_score END) AS scores
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status IN ('submitted','marked')
       AND t.submitted_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)${f.sql}
     GROUP BY e.id ORDER BY submitted DESC LIMIT 6`,
    [cid, days - 1, ...f.params]
  );
  const outcomes = outcomeRows.map((r) => {
    const max = Number(r.max_score) || 0;
    const marked = Number(r.marked) || 0;
    const scores = String(r.scores || '').split(',').filter(Boolean).map(Number);
    const passed = max ? scores.filter((s) => (s / max) * 100 >= r.pass_mark).length : 0;
    return {
      id: r.id, code: r.code, title: r.title, pass_mark: r.pass_mark,
      submitted: Number(r.submitted), marked,
      avg: marked && max ? Math.round((Number(r.score_sum) / marked / max) * 100) : null,
      pass_rate: marked && max ? Math.round((passed / marked) * 100) : null,
    };
  });

  const [startedDaily] = await pool.query(
    `SELECT DATE_FORMAT(t.started_at, '%Y-%m-%d') AS d, COUNT(*) AS n
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.started_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)${f.sql}
     GROUP BY d`,
    [cid, days - 1, ...f.params]
  );
  const [completedDaily] = await pool.query(
    `SELECT DATE_FORMAT(t.submitted_at, '%Y-%m-%d') AS d, COUNT(*) AS n
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status IN ('submitted','marked')
       AND t.submitted_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)${f.sql}
     GROUP BY d`,
    [cid, days - 1, ...f.params]
  );
  const [[today]] = await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d");

  // ---------- Hiring funnel (Careers module only) ----------
  let funnel = null;
  if ((await careersEnabled(cid)) && (await careersRights(user))) {
    const stages = await ensureStages(cid);
    const [apps] = await pool.query(
      `SELECT a.job_id, a.stage_id, a.applied_at, j.title,
              (SELECT MAX(ps.position) FROM applicant_stage_history h JOIN pipeline_stages ps ON ps.id = h.to_stage_id
                WHERE h.applicant_id = a.id AND ps.kind = 'open') AS reached_position
       FROM applicants a JOIN jobs j ON j.id = a.job_id
       WHERE a.company_id = ? AND j.deleted_at IS NULL AND j.status = 'published'`,
      [cid]
    );
    const [[{ open_jobs }]] = await pool.query(
      "SELECT COUNT(*) AS open_jobs FROM jobs WHERE company_id = ? AND deleted_at IS NULL AND status = 'published'", [cid]
    );
    const byId = new Map(stages.map((s) => [s.id, s]));
    const openStages = stages.filter((s) => s.kind === 'open');
    // A candidate counts for a stage once they reached it or a later one, now or
    // earlier (so a rejected candidate still counts for the stages they passed);
    // hired candidates count for every stage.
    const reached = (a, stage) => {
      const st = byId.get(a.stage_id);
      if (st?.kind === 'hired') return true;
      const now = st?.kind === 'open' ? st.position : -1;
      // someone with no stage yet sits in the first one
      const first = !st && stage.id === openStages[0]?.id;
      return first || Math.max(now, a.reached_position ?? -1) >= stage.position;
    };
    const steps = openStages.map((s) => ({ id: s.id, name: s.name, n: apps.filter((a) => reached(a, s)).length }));
    const hired = apps.filter((a) => byId.get(a.stage_id)?.kind === 'hired').length;
    if (steps.length) steps[0].n = Math.max(steps[0].n, apps.length); // everyone applied
    const since = Date.now() - days * 86400000;
    const jobs = new Map();
    for (const a of apps) {
      const j = jobs.get(a.job_id) || { id: a.job_id, title: a.title, applicants: 0, recent: 0, in_pipeline: 0, hired: 0 };
      const st = byId.get(a.stage_id);
      j.applicants++;
      if (a.applied_at && new Date(a.applied_at).getTime() >= since) j.recent++;
      if (st?.kind === 'hired') j.hired++; else if (st?.kind !== 'rejected') j.in_pipeline++;
      jobs.set(a.job_id, j);
    }
    funnel = {
      open_jobs, applicants: apps.length, hired,
      steps: [...steps, { id: 'hired', name: null, hired: true, n: hired }],
      jobs: [...jobs.values()].sort((a, b) => b.in_pipeline - a.in_pipeline || b.applicants - a.applicants).slice(0, 5),
    };
  }

  return {
    days, today: today.d,
    attention: {
      marking: { n: marking.n, oldest: marking.oldest },
      appeals: { n: appeals.n, oldest: appeals.oldest },
      flagged: { n: flagged.n },
      ended: { n: ended.n },
      interviews: interviewsToReview,
    },
    live: liveExams.map((r) => ({ ...r, sitting: Number(r.sitting), assigned: Number(r.assigned), flags: Number(r.flags) })),
    schedule,
    outcomes,
    activity: { started: startedDaily, completed: completedDaily },
    funnel,
  };
}
