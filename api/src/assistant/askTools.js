// Ask AI tools: read-only, organization-scoped lookups the assistant can
// call, plus the superadmin variant that spans every organization.
import { pool } from '../db.js';
import { stripHtml } from './text.js';

// ---------------- Ask AI ----------------
// Free-form assistant with read-only, company-scoped tools so it can look up
// candidates, attempts and exams and answer questions about them.
export const ASK_TOOLS = [
  {
    name: 'list_exams',
    description: 'Every exam of this organization (all statuses) with code, title, status, dates, question count, maximum marks, pass mark and how many attempts are submitted, marked or in progress. Use it first when the user names a position, role or exam without giving the exact code.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Optional partial code or title to filter by' } } },
  },
  {
    name: 'list_exam_results',
    description: 'Every candidate attempt of one exam: candidate, status, auto-marked score, final score when marked, AI-suggested total when the assessor has not yet confirmed (auto-marked plus AI suggestions), maximum marks, percentage (final if marked, otherwise the AI-suggested one, flagged as provisional), violations and timing. Sorted best first. Use this to analyse, rank, shortlist or compare all candidates of an exam or position.',
    input_schema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Exam code, e.g. WAS-002' },
        min_percent: { type: 'number', description: 'Optional: only attempts at or above this percentage' },
        status: { type: 'string', enum: ['submitted', 'marked', 'in_progress', 'all'], description: 'Optional filter, default all' },
      },
      required: ['code'],
    },
  },
  {
    name: 'find_candidate',
    description: 'Look up candidates of this organization by (partial) name, email or candidate number, with every exam attempt summarised (scores, AI-suggested totals, violations). Returns up to 50 matches.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Name, email or candidate number to search for' } },
      required: ['query'],
    },
  },
  {
    name: 'list_candidates',
    description: 'All candidates of this organization, 200 per page, with the number of attempts each has. Use for headcounts or when no search term is known.',
    input_schema: { type: 'object', properties: { page: { type: 'integer', description: '1-based page, default 1' } } },
  },
  {
    name: 'get_attempt_detail',
    description: 'Full detail of one exam attempt: every question, the candidate\'s answer, the awarded score and feedback, the AI-suggested score and feedback where present, and the proctoring violations recorded during the attempt.',
    input_schema: {
      type: 'object',
      properties: { attempt_id: { type: 'integer' } },
      required: ['attempt_id'],
    },
  },
  {
    name: 'get_exam_overview',
    description: 'Overview of one exam by its code: configuration, participation, score statistics and per-question averages.',
    input_schema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Exam code, e.g. WAS-002' } },
      required: ['code'],
    },
  },
  {
    name: 'list_staff',
    description: 'Admins, assessors and guests of this organization with role, status and, for assessors and guests, their permissions.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_organization_dashboard',
    description: 'A snapshot of the whole organization: counts of candidates, staff, exams by status, attempts by status, submissions awaiting marking, violations, Psychometric assessments activity and the most recent submissions.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'list_talent_insights',
    description: 'Psychometric assessments (personality and work-style) assessments of this organization, with every invited participant and their status. Use the invite_id with get_talent_insights_report.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Optional partial assessment title' } } },
  },
  {
    name: 'get_talent_insights_report',
    description: 'The full Psychometric assessments report of one submitted participant: score per dimension (1 to 10), level, group averages, the AI interpretation per dimension, the general profile and the assessor comments.',
    input_schema: { type: 'object', properties: { invite_id: { type: 'integer' } }, required: ['invite_id'] },
  },
];

// Superadmin variant: every organization-scoped tool takes an "organization"
// argument, plus two platform-wide tools.
export const SUPER_TOOLS = [
  {
    name: 'list_organizations',
    description: 'Every organization (company) on the platform with id, name, status, user and exam counts and which AI features are switched on. Call this first to find the organization the user means, then pass its name or id as "organization" to the other tools.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Optional partial organization name' } } },
  },
  {
    name: 'get_platform_overview',
    description: 'Platform-wide snapshot across all organizations: organizations, users by role, exams, attempts by status, exams live right now, submissions awaiting marking, Psychometric assessments activity, and estimated AI spend this month by organization.',
    input_schema: { type: 'object', properties: {} },
  },
  ...ASK_TOOLS.map((t) => ({
    ...t,
    description: `${t.description} Scoped to one organization: pass its name or id as "organization".`,
    input_schema: {
      ...t.input_schema,
      properties: { ...(t.input_schema.properties || {}), organization: { type: 'string', description: 'Organization name (partial is fine) or numeric id' } },
      required: [...(t.input_schema.required || []), 'organization'],
    },
  })),
];

async function resolveOrganization(ref) {
  const s = String(ref ?? '').trim();
  if (!s) return { error: 'Which organization? Call list_organizations and pass its name or id as "organization".' };
  const [rows] = /^\d+$/.test(s)
    ? await pool.query('SELECT id, name FROM companies WHERE id = ?', [Number(s)])
    : await pool.query('SELECT id, name FROM companies WHERE name LIKE ? ORDER BY (name = ?) DESC, name LIMIT 5', [`%${s.slice(0, 100)}%`, s]);
  if (!rows.length) return { error: `No organization matches "${s}". Call list_organizations to see them.` };
  if (rows.length > 1 && rows[0].name.toLowerCase() !== s.toLowerCase()) {
    return { error: `Several organizations match "${s}": ${rows.map((r) => `${r.name} (id ${r.id})`).join(', ')}. Ask the user which one, or pass the id.` };
  }
  return { company: rows[0] };
}

export async function runSuperTool(name, input) {
  if (name === 'list_organizations') {
    const q = String(input.query || '').trim();
    const [rows] = await pool.query(
      `SELECT c.id, c.name, c.is_active, c.ai_enabled, c.psychometric_enabled, c.created_at,
              (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.role = 'candidate' AND u.deleted_at IS NULL) AS candidates,
              (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.role IN ('admin','assessor','guest') AND u.deleted_at IS NULL) AS staff,
              (SELECT COUNT(*) FROM exams e WHERE e.company_id = c.id AND e.deleted_at IS NULL) AS exams
       FROM companies c ${q ? 'WHERE c.name LIKE ?' : ''} ORDER BY c.name`,
      q ? [`%${q}%`] : []
    );
    return rows.length ? rows : 'No organizations on the platform yet.';
  }
  if (name === 'get_platform_overview') {
    const [[counts]] = await pool.query(
      `SELECT (SELECT COUNT(*) FROM companies) AS organizations,
              (SELECT COUNT(*) FROM companies WHERE is_active = 1) AS active_organizations,
              (SELECT COUNT(*) FROM users WHERE role = 'candidate' AND deleted_at IS NULL) AS candidates,
              (SELECT COUNT(*) FROM users WHERE role = 'admin' AND deleted_at IS NULL) AS admins,
              (SELECT COUNT(*) FROM users WHERE role = 'assessor' AND deleted_at IS NULL) AS assessors,
              (SELECT COUNT(*) FROM exams WHERE deleted_at IS NULL) AS exams,
              (SELECT COUNT(*) FROM attempts t JOIN exams e ON e.id = t.exam_id WHERE t.status IN ('in_progress','grace')) AS live_attempts,
              (SELECT COUNT(*) FROM attempts WHERE status = 'submitted') AS awaiting_marking,
              (SELECT COUNT(*) FROM attempts WHERE status = 'marked') AS marked,
              (SELECT COUNT(*) FROM psychometric_tests) AS talent_insights_tests,
              (SELECT COUNT(*) FROM psychometric_invites WHERE status = 'submitted') AS talent_insights_completed`
    );
    const [live] = await pool.query(
      `SELECT c.name AS organization, e.code, e.title, COUNT(*) AS live
       FROM attempts t JOIN exams e ON e.id = t.exam_id JOIN companies c ON c.id = e.company_id
       WHERE t.status IN ('in_progress','grace') GROUP BY c.name, e.code, e.title ORDER BY live DESC`
    );
    const [spend] = await pool.query(
      `SELECT COALESCE(c.name, 'Platform') AS organization, COUNT(*) AS calls, ROUND(COALESCE(SUM(u.cost_usd), 0), 4) AS estimated_usd
       FROM ai_usage u LEFT JOIN companies c ON c.id = u.company_id
       WHERE u.created_at >= DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-01') GROUP BY c.name ORDER BY estimated_usd DESC`
    );
    return { counts, live_exams: live, ai_spend_this_month: spend };
  }
  const { organization, ...rest } = input || {};
  const r = await resolveOrganization(organization);
  if (r.error) return r.error;
  const result = await runAskTool(name, rest, r.company.id);
  return typeof result === 'string' ? `[${r.company.name}] ${result}` : { organization: r.company, ...(Array.isArray(result) ? { results: result } : result) };
}

const MAX_SCORE_SQL = '(SELECT COALESCE(SUM(qq.marks),0) FROM exam_questions eq JOIN questions qq ON qq.id = eq.question_id WHERE eq.exam_id = e.id)';
const AI_TOTAL_SQL = '(SELECT CAST(COALESCE(SUM(an.ai_score),0) AS SIGNED) FROM answers an JOIN questions qq ON qq.id = an.question_id WHERE an.attempt_id = t.id AND qq.type = \'essay\' AND an.ai_score IS NOT NULL)';
const AI_COUNT_SQL = '(SELECT COUNT(*) FROM answers an JOIN questions qq ON qq.id = an.question_id WHERE an.attempt_id = t.id AND qq.type = \'essay\' AND an.ai_score IS NOT NULL)';

// Shape one attempt row for the assistant: final vs provisional (AI) totals
function attemptRow(t) {
  const max = Number(t.max_score) || 0;
  const aiTotal = t.ai_count > 0 ? Number(t.auto_score || 0) + Number(t.ai_total || 0) : null;
  const finalScore = t.total_score != null ? Number(t.total_score) : null;
  const basis = finalScore != null ? finalScore : aiTotal;
  return {
    attempt_id: t.id, candidate_id: t.candidate_id, candidate_name: t.candidate_name, candidate_no: t.candidate_no, candidate_email: t.candidate_email,
    exam_code: t.code, exam_title: t.title, status: t.status,
    auto_marked_score: t.auto_score != null ? Number(t.auto_score) : null,
    final_score: finalScore,
    ai_suggested_total: aiTotal,
    max_score: max,
    percent: basis != null && max ? Math.round((basis / max) * 1000) / 10 : null,
    percent_basis: finalScore != null ? 'final' : aiTotal != null ? 'ai_suggested_provisional' : 'auto_marked_only',
    violations: Number(t.violations || 0),
    started_at: t.started_at, submitted_at: t.submitted_at,
  };
}

export async function runAskTool(name, input, companyId) {
  if (name === 'list_exams') {
    const q = String(input.query || '').trim();
    const [rows] = await pool.query(
      `SELECT e.id, e.code, e.title, e.status, e.duration_minutes, e.pass_mark, e.opens_at, e.closes_at, e.created_at,
              (SELECT COUNT(*) FROM exam_questions eq WHERE eq.exam_id = e.id) AS question_count,
              ${MAX_SCORE_SQL} AS max_score,
              (SELECT COUNT(*) FROM assignments a WHERE a.exam_id = e.id) AS assigned,
              (SELECT COUNT(*) FROM attempts t WHERE t.exam_id = e.id AND t.status IN ('in_progress','grace')) AS in_progress,
              (SELECT COUNT(*) FROM attempts t WHERE t.exam_id = e.id AND t.status = 'submitted') AS awaiting_marking,
              (SELECT COUNT(*) FROM attempts t WHERE t.exam_id = e.id AND t.status = 'marked') AS marked
       FROM exams e WHERE e.company_id = ? AND e.deleted_at IS NULL ${q ? 'AND (e.code LIKE ? OR e.title LIKE ?)' : ''}
       ORDER BY e.created_at DESC LIMIT 200`,
      q ? [companyId, `%${q}%`, `%${q}%`] : [companyId]
    );
    return rows.length ? rows : 'No exams found.';
  }
  if (name === 'list_exam_results') {
    const [[e]] = await pool.query(
      'SELECT id, code, title, pass_mark FROM exams WHERE company_id = ? AND code = ? AND deleted_at IS NULL',
      [companyId, String(input.code || '').trim().slice(0, 40)]
    );
    if (!e) return 'No exam with that code in this organization. Call list_exams to find the right code.';
    const status = ['submitted', 'marked', 'in_progress'].includes(input.status) ? input.status : null;
    const [rows] = await pool.query(
      `SELECT t.id, t.candidate_id, t.status, t.auto_score, t.total_score, t.started_at, t.submitted_at,
              u.name AS candidate_name, u.candidate_no, u.email AS candidate_email, e.code, e.title,
              ${MAX_SCORE_SQL} AS max_score, ${AI_TOTAL_SQL} AS ai_total, ${AI_COUNT_SQL} AS ai_count,
              (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violations
       FROM attempts t JOIN users u ON u.id = t.candidate_id JOIN exams e ON e.id = t.exam_id
       WHERE t.exam_id = ? ${status ? (status === 'in_progress' ? "AND t.status IN ('in_progress','grace')" : 'AND t.status = ?') : ''}
       ORDER BY t.submitted_at DESC LIMIT 1000`,
      status && status !== 'in_progress' ? [e.id, status] : [e.id]
    );
    let results = rows.map(attemptRow).sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1));
    const min = Number(input.min_percent);
    if (Number.isFinite(min)) results = results.filter((r) => r.percent != null && r.percent >= min);
    return {
      exam: { code: e.code, title: e.title, pass_mark_percent: e.pass_mark },
      count: results.length,
      note: 'percent_basis "ai_suggested_provisional" means the assessor has not confirmed the marks yet; say so when reporting.',
      results,
    };
  }
  if (name === 'find_candidate' || name === 'list_candidates') {
    let users;
    if (name === 'find_candidate') {
      const q = `%${String(input.query || '').slice(0, 100)}%`;
      [users] = await pool.query(
        `SELECT id, name, email, candidate_no, gender, age, is_active
         FROM users WHERE company_id = ? AND role = 'candidate' AND deleted_at IS NULL
           AND (name LIKE ? OR email LIKE ? OR candidate_no LIKE ?) ORDER BY name LIMIT 50`,
        [companyId, q, q, q]
      );
    } else {
      const page = Math.max(1, Number(input.page) || 1);
      const [[cnt]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND role = 'candidate' AND deleted_at IS NULL", [companyId]);
      [users] = await pool.query(
        `SELECT u.id, u.name, u.email, u.candidate_no, u.is_active,
                (SELECT COUNT(*) FROM attempts t WHERE t.candidate_id = u.id) AS attempts
         FROM users u WHERE u.company_id = ? AND u.role = 'candidate' AND u.deleted_at IS NULL
         ORDER BY u.name LIMIT 200 OFFSET ?`, [companyId, (page - 1) * 200]
      );
      return { total: cnt.n, page, page_size: 200, candidates: users };
    }
    for (const u of users) {
      const [attempts] = await pool.query(
        `SELECT t.id, t.candidate_id, t.status, t.auto_score, t.total_score, t.started_at, t.submitted_at,
                u.name AS candidate_name, u.candidate_no, u.email AS candidate_email, e.code, e.title,
                ${MAX_SCORE_SQL} AS max_score, ${AI_TOTAL_SQL} AS ai_total, ${AI_COUNT_SQL} AS ai_count,
                (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violations
         FROM attempts t JOIN users u ON u.id = t.candidate_id JOIN exams e ON e.id = t.exam_id
         WHERE t.candidate_id = ? AND e.company_id = ?`,
        [u.id, companyId]
      );
      u.attempts = attempts.map(attemptRow);
    }
    return users.length ? users : 'No candidate matches that query. Try list_candidates or a shorter search term.';
  }
  if (name === 'get_attempt_detail') {
    const [[a]] = await pool.query(
      `SELECT t.id, t.status, t.total_score, t.auto_score, t.started_at, t.submitted_at,
              u.name AS candidate_name, u.candidate_no, e.code, e.title
       FROM attempts t JOIN exams e ON e.id = t.exam_id JOIN users u ON u.id = t.candidate_id
       WHERE t.id = ? AND e.company_id = ?`,
      [Number(input.attempt_id) || 0, companyId]
    );
    if (!a) return 'Attempt not found in this organization.';
    const [questions] = await pool.query(
      `SELECT q.id, q.type, LEFT(q.prompt, 300) AS prompt, q.marks, an.score, an.feedback, an.ai_score, an.ai_feedback,
              LEFT(an.body, 1500) AS answer_text, an.selected
       FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
       LEFT JOIN answers an ON an.question_id = q.id AND an.attempt_id = ?
       WHERE eq.exam_id = (SELECT exam_id FROM attempts WHERE id = ?) ORDER BY eq.position`,
      [a.id, a.id]
    );
    const [violations] = await pool.query(
      'SELECT type, detail, occurred_at FROM violations WHERE attempt_id = ? ORDER BY occurred_at', [a.id]
    );
    return { attempt: a, questions: questions.map((x) => ({ ...x, answer_text: stripHtml(x.answer_text) })), violations };
  }
  if (name === 'list_staff') {
    const [rows] = await pool.query(
      `SELECT id, name, email, role, is_active, permissions, guest_expires_at, created_at
       FROM users WHERE company_id = ? AND role IN ('admin','assessor','guest') AND deleted_at IS NULL ORDER BY role, name`,
      [companyId]
    );
    return rows;
  }
  if (name === 'get_organization_dashboard') {
    const [[c]] = await pool.query('SELECT name, ai_enabled, psychometric_enabled, created_at FROM companies WHERE id = ?', [companyId]);
    const [[people]] = await pool.query(
      `SELECT SUM(role='candidate') AS candidates, SUM(role='admin') AS admins, SUM(role='assessor') AS assessors, SUM(role='guest') AS guests
       FROM users WHERE company_id = ? AND deleted_at IS NULL`, [companyId]
    );
    const [examsByStatus] = await pool.query(
      'SELECT status, COUNT(*) AS n FROM exams WHERE company_id = ? AND deleted_at IS NULL GROUP BY status', [companyId]
    );
    const [attemptsByStatus] = await pool.query(
      `SELECT t.status, COUNT(*) AS n FROM attempts t JOIN exams e ON e.id = t.exam_id
       WHERE e.company_id = ? AND e.deleted_at IS NULL GROUP BY t.status`, [companyId]
    );
    const [[viol]] = await pool.query(
      `SELECT COUNT(*) AS n FROM violations v JOIN attempts t ON t.id = v.attempt_id JOIN exams e ON e.id = t.exam_id WHERE e.company_id = ?`, [companyId]
    );
    const [recent] = await pool.query(
      `SELECT t.id AS attempt_id, u.name AS candidate_name, e.code, t.status, t.submitted_at
       FROM attempts t JOIN users u ON u.id = t.candidate_id JOIN exams e ON e.id = t.exam_id
       WHERE e.company_id = ? AND t.submitted_at IS NOT NULL ORDER BY t.submitted_at DESC LIMIT 10`, [companyId]
    );
    const [[ti]] = await pool.query(
      `SELECT COUNT(DISTINCT t.id) AS assessments,
              (SELECT COUNT(*) FROM psychometric_invites v JOIN psychometric_tests tt ON tt.id = v.test_id WHERE tt.company_id = ?) AS invited,
              (SELECT COUNT(*) FROM psychometric_invites v JOIN psychometric_tests tt ON tt.id = v.test_id WHERE tt.company_id = ? AND v.status = 'submitted') AS completed
       FROM psychometric_tests t WHERE t.company_id = ? AND t.deleted_at IS NULL`, [companyId, companyId, companyId]
    );
    return { organization: c, people, exams_by_status: examsByStatus, attempts_by_status: attemptsByStatus, total_violations: viol.n, talent_insights: ti, recent_submissions: recent };
  }
  if (name === 'list_talent_insights') {
    const q = String(input.query || '').trim();
    const [tests] = await pool.query(
      `SELECT id, title, status, scale_points, created_at,
              (SELECT COUNT(*) FROM psychometric_dimensions d WHERE d.test_id = t.id) AS dimensions,
              (SELECT COUNT(*) FROM psychometric_items i WHERE i.test_id = t.id) AS statements
       FROM psychometric_tests t WHERE t.company_id = ? AND t.deleted_at IS NULL ${q ? 'AND t.title LIKE ?' : ''} ORDER BY t.id DESC LIMIT 100`,
      q ? [companyId, `%${q}%`] : [companyId]
    );
    for (const t of tests) {
      const [inv] = await pool.query(
        `SELECT v.id AS invite_id, u.name AS participant_name, u.email AS participant_email, u.candidate_no, v.status, v.invited_at, v.submitted_at, v.share_report
         FROM psychometric_invites v JOIN users u ON u.id = v.candidate_id WHERE v.test_id = ? ORDER BY v.submitted_at DESC, v.id DESC LIMIT 500`, [t.id]
      );
      t.participants = inv;
    }
    return tests.length ? tests : 'No psychometric assessments yet.';
  }
  if (name === 'get_talent_insights_report') {
    const { buildReport, INVITE_ROW } = await import('../routes/psychometricRoutes.js');
    const [[v]] = await pool.query(`${INVITE_ROW} WHERE v.id = ? AND t.company_id = ?`, [Number(input.invite_id) || 0, companyId]);
    if (!v) return 'No psychometric assessment participant with that invite id in this organization.';
    if (v.status !== 'submitted') return `This participant has not submitted yet (status: ${v.status}).`;
    const r = await buildReport(v);
    return {
      participant: r.participant, assessment: r.test.title, submitted_at: r.submitted_at, indicators: r.indicators,
      dimensions: r.dimensions.map((d) => ({ name: d.name, group: d.cluster, score10: d.score10, level: d.band, description: d.description, interpretation: d.interpretation })),
      general_profile: r.overall, narrative_status: r.narrative_status, assessor_comments: r.notes || null,
    };
  }
  if (name === 'get_exam_overview') {
    const [[e]] = await pool.query(
      'SELECT id, code, title, status, duration_minutes, pass_mark, opens_at, closes_at FROM exams WHERE company_id = ? AND code = ? AND deleted_at IS NULL',
      [companyId, String(input.code || '').slice(0, 40)]
    );
    if (!e) return 'No exam with that code in this organization.';
    const [[stats]] = await pool.query(
      `SELECT COUNT(*) AS attempts,
              SUM(status = 'marked') AS marked,
              ROUND(AVG(NULLIF(total_score, 0)), 1) AS avg_score,
              MAX(total_score) AS best, MIN(total_score) AS worst
       FROM attempts WHERE exam_id = ?`, [e.id]
    );
    const [perQ] = await pool.query(
      `SELECT LEFT(q.prompt, 120) AS prompt, q.marks, ROUND(AVG(an.score), 2) AS avg_awarded
       FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
       LEFT JOIN answers an ON an.question_id = q.id
       WHERE eq.exam_id = ? GROUP BY q.id ORDER BY eq.position`, [e.id]
    );
    return { exam: e, stats, per_question: perQ };
  }
  return `Unknown tool ${name}`;
}
