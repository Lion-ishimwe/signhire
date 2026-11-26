// Demo data only (used by seedDemo.js): gives the demo attempts real answers,
// so the marking page, results and appeals have something to show. The mark of
// each attempt is then the sum of the marks of its answers.
import { pool } from './db.js';

const ESSAYS = [
  'Normalization organises the columns and tables of a database so that each fact is stored once. It removes repeating groups, then partial and transitive dependencies. I would denormalize a reporting table that is read far more often than it is written, for example a daily sales summary, to avoid joining five tables on every page load.',
  'The principle of least privilege means every user and program gets only the access needed for its task and nothing more. In a web application the database account used by the site should be able to read and write its own tables, but not create users or drop tables, so a stolen password does limited damage.',
  'It is about keeping data consistent. You split tables so that updates happen in one place. Sometimes you combine them again for speed.',
  'Each account should have the minimum permissions. For example an intern should not have admin rights on the production server.',
];
const WRONG_WORDS = ['UNIQUE', 'GROUP BY', 'FILTER', 'ONLY'];

let n = 987654321;
const rnd = () => { n = (n * 1103515245 + 12345) % 2147483648; return n / 2147483648; };

// Answers for one attempt. level = how well the candidate did (0..1).
async function fillAttempt(attempt, questions, options, level) {
  const marked = attempt.status === 'marked';
  let auto = 0, total = 0, pending = false;
  for (const q of questions) {
    const opts = options.filter((o) => o.question_id === q.id);
    const right = rnd() < level;
    let body = null, selected = null, score = null;
    if (q.type === 'essay') {
      body = `<p>${ESSAYS[Math.floor(rnd() * ESSAYS.length)]}</p>`;
      if (marked) score = Math.max(1, Math.round(q.marks * Math.min(1, level + (rnd() - 0.5) * 0.4)));
      else pending = true;
    } else if (q.type === 'fib') {
      body = right ? (opts.find((o) => o.is_correct)?.label || '') : WRONG_WORDS[Math.floor(rnd() * WRONG_WORDS.length)];
      score = right ? q.marks : 0;
      auto += score;
    } else {
      const correct = opts.filter((o) => o.is_correct).map((o) => o.id);
      const wrong = opts.filter((o) => !o.is_correct).map((o) => o.id);
      selected = right || !wrong.length ? correct : [wrong[Math.floor(rnd() * wrong.length)], ...(q.type === 'multi' ? correct.slice(0, 1) : [])];
      score = right ? q.marks : 0;
      auto += score;
    }
    total += score || 0;
    await pool.query(
      'INSERT IGNORE INTO answers (attempt_id, question_id, body, selected, score, feedback) VALUES (?, ?, ?, ?, ?, ?)',
      [attempt.id, q.id, body, selected ? JSON.stringify(selected) : null, score,
        q.type === 'essay' && marked ? (score >= q.marks * 0.7 ? 'Clear and complete answer.' : 'Partly correct: the example is missing or too general.') : null]
    );
  }
  // submitted = objective questions scored, written ones still waiting for a marker
  await pool.query('UPDATE attempts SET auto_score = ?, total_score = ? WHERE id = ?', [auto, marked || !pending ? total : null, attempt.id]);
}

// Every finished attempt of the company that has no answers yet
export async function backfillDemoAnswers(companyId) {
  const [attempts] = await pool.query(
    `SELECT t.id, t.exam_id, t.status, t.total_score,
            (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = t.exam_id) AS max_score
     FROM attempts t JOIN exams e ON e.id = t.exam_id
     WHERE e.company_id = ? AND t.status IN ('marked','submitted')
       AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.attempt_id = t.id)`,
    [companyId]
  );
  const byExam = new Map();
  for (const t of attempts) {
    if (!byExam.has(t.exam_id)) {
      const [questions] = await pool.query(
        'SELECT q.id, q.type, q.marks FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ? ORDER BY eq.position', [t.exam_id]);
      const [options] = questions.length
        ? await pool.query('SELECT id, question_id, label, is_correct FROM question_options WHERE question_id IN (?) ORDER BY position', [questions.map((q) => q.id)])
        : [[]];
      byExam.set(t.exam_id, { questions, options });
    }
    const { questions, options } = byExam.get(t.exam_id);
    const max = Number(t.max_score) || 1;
    const level = t.status === 'marked' && t.total_score != null ? Math.min(1, t.total_score / max) : 0.35 + rnd() * 0.5;
    await fillAttempt(t, questions, options, level);
  }
  return attempts.length;
}
