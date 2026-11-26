// Automatic AI marking: when an attempt with written answers is finalized,
// the AI marks them in the background. The marks are only suggestions until
// an assessor or admin approves them, so results stay unreleased meanwhile.
//
// Built to keep the rest of the system healthy while it runs:
//  - at most WORKERS attempts are marked at a time (a cohort submitting
//    together is worked through steadily, never as a burst to the AI account);
//  - every job is capped at JOB_LIMIT_MS so one hung call cannot stall the
//    queue (the AI client has its own hard timeout as well);
//  - a failed attempt is retried with back-off; a budget error pauses the
//    whole queue for an hour instead of failing every attempt in turn;
//  - a sweep on start-up and every few minutes re-queues anything missed
//    (for example attempts finalized just before a restart);
//  - everything is in-process and skipped when the exam's switch, the
//    company's AI toggle or the server's AI key is off.
import { pool } from './db.js';
import { configured } from './ai.js';

const WORKERS = 2;
const JOB_LIMIT_MS = 3 * 60 * 1000;
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];
const BUDGET_PAUSE_MS = 60 * 60 * 1000;
const SWEEP_EVERY_MS = 5 * 60 * 1000;
const SWEEP_WINDOW_DAYS = 7;

const queue = [];                 // attempt ids waiting
const inFlight = new Set();       // attempt ids being marked
const attempts = new Map();       // attempt id -> number of tries so far
const stats = { done: 0, failed: 0, retried: 0, last_error: null, last_error_at: null, paused_until: null, last_sweep_at: null };
let active = 0;
const SYSTEM_ACTOR = (companyId) => ({ id: null, name: 'Automatic AI marking', role: 'system', company_id: companyId });

export function queueAutoAiMark(attemptId, { delayMs = 1500 } = {}) {
  const id = Number(attemptId);
  if (!id || queue.includes(id) || inFlight.has(id)) return false;
  queue.push(id);
  setTimeout(pump, delayMs).unref?.();
  return true;
}

export function autoMarkStatus() {
  return { queued: queue.length, running: inFlight.size, ...stats, paused: !!(stats.paused_until && stats.paused_until > Date.now()) };
}

function pump() {
  if (stats.paused_until && stats.paused_until > Date.now()) return;
  while (active < WORKERS && queue.length) {
    const id = queue.shift();
    active++; inFlight.add(id);
    runOne(id).finally(() => { active--; inFlight.delete(id); pump(); });
  }
}

const withLimit = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} took longer than ${Math.round(ms / 60000)} minutes`)), ms).unref?.()),
]);

async function runOne(attemptId) {
  const tries = (attempts.get(attemptId) || 0) + 1;
  attempts.set(attemptId, tries);
  try {
    const outcome = await withLimit(markOne(attemptId), JOB_LIMIT_MS, 'AI marking');
    if (outcome === 'marked') stats.done++;
    attempts.delete(attemptId);
  } catch (e) {
    const message = String(e?.message || e).slice(0, 255);
    stats.last_error = message; stats.last_error_at = new Date().toISOString();
    await pool.query('UPDATE attempts SET ai_auto_error = ? WHERE id = ?', [message, attemptId]).catch(() => {});
    if (/budget/i.test(message)) {
      // Nothing will succeed until the budget is raised: pause instead of burning through the queue
      stats.paused_until = Date.now() + BUDGET_PAUSE_MS;
      queue.unshift(attemptId); attempts.delete(attemptId);
      console.error(`auto AI marking paused for an hour: ${message}`);
      setTimeout(pump, BUDGET_PAUSE_MS).unref?.();
      return;
    }
    const delay = RETRY_DELAYS_MS[tries - 1];
    if (delay != null) {
      stats.retried++;
      console.error(`auto AI marking failed for attempt #${attemptId} (try ${tries}): ${message} — retrying in ${Math.round(delay / 1000)} s`);
      setTimeout(() => queueAutoAiMark(attemptId, { delayMs: 0 }), delay).unref?.();
    } else {
      stats.failed++; attempts.delete(attemptId);
      console.error(`auto AI marking gave up on attempt #${attemptId}: ${message}`);
    }
  }
}

// Returns 'marked', or 'skipped' when the attempt no longer qualifies
async function markOne(attemptId) {
  const [[row]] = await pool.query(
    `SELECT t.id, t.status, e.company_id, e.ai_auto_mark,
            (SELECT COUNT(*) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id AND q.type = 'essay') AS essay_count,
            (SELECT COUNT(*) FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = t.id AND q.type = 'essay' AND a.ai_score IS NOT NULL) AS ai_marked
     FROM attempts t JOIN exams e ON e.id = t.exam_id WHERE t.id = ?`, [attemptId]
  );
  if (!row || row.status !== 'submitted' || !row.ai_auto_mark || !row.essay_count || row.ai_marked > 0) return 'skipped';
  if (!configured()) return 'skipped';
  // Imported lazily: the routes module pulls in the rest of the app
  const { companyAiEnabled, markAttemptWithAI } = await import('./routes/aiRoutes.js');
  if (!(await companyAiEnabled(row.company_id))) return 'skipped';
  await markAttemptWithAI(row.id, row.company_id, SYSTEM_ACTOR(row.company_id));
  return 'marked';
}

// Re-queue anything that should have been marked but was not: finalized just
// before a restart, or failed earlier (its error is older than 15 minutes).
export async function sweepAutoMark() {
  if (!configured()) return 0;
  const [rows] = await pool.query(
    `SELECT t.id FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE t.status = 'submitted' AND e.ai_auto_mark = 1 AND e.deleted_at IS NULL
       AND t.submitted_at > DATE_SUB(NOW(), INTERVAL ? DAY)
       AND EXISTS (SELECT 1 FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id AND q.type = 'essay')
       AND NOT EXISTS (SELECT 1 FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = t.id AND q.type = 'essay' AND a.ai_score IS NOT NULL)
       AND (t.ai_auto_error IS NULL OR t.updated_at IS NULL OR t.updated_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE))
     ORDER BY t.submitted_at LIMIT 200`, [SWEEP_WINDOW_DAYS]
  ).catch(async () => {
    // attempts has no updated_at column: same query without the staleness guard
    const [r] = await pool.query(
      `SELECT t.id FROM attempts t JOIN exams e ON e.id = t.exam_id
       WHERE t.status = 'submitted' AND e.ai_auto_mark = 1 AND e.deleted_at IS NULL
         AND t.submitted_at > DATE_SUB(NOW(), INTERVAL ? DAY)
         AND EXISTS (SELECT 1 FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id AND q.type = 'essay')
         AND NOT EXISTS (SELECT 1 FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = t.id AND q.type = 'essay' AND a.ai_score IS NOT NULL)
       ORDER BY t.submitted_at LIMIT 200`, [SWEEP_WINDOW_DAYS]
    );
    return [r];
  });
  let n = 0;
  for (const r of rows) if (!attempts.has(r.id) && queueAutoAiMark(r.id, { delayMs: 500 })) n++;
  stats.last_sweep_at = new Date().toISOString();
  return n;
}

export function startAutoMarkSweep() {
  const run = () => sweepAutoMark().then((n) => { if (n) console.log(`auto AI marking: ${n} attempt(s) picked up by the sweep`); })
    .catch((e) => console.error('auto AI marking sweep failed:', e.message));
  setTimeout(run, 10_000).unref?.();
  setInterval(run, SWEEP_EVERY_MS).unref?.();
}
