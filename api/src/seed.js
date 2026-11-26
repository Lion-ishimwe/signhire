import bcrypt from 'bcryptjs';
import { pool, initSchema } from './db.js';

async function seed() {
  await initSchema();

  const [[{ count }]] = await pool.query('SELECT COUNT(*) AS count FROM users');
  if (count > 0) {
    console.log('Database already seeded skipping.');
    return;
  }

  const hash = (pw) => bcrypt.hashSync(pw, 10);

  // Platform superadmin (no company)
  await pool.query(
    `INSERT INTO users (company_id, name, email, password_hash, role) VALUES (NULL, 'Platform Owner', 'super@signhire.local', ?, 'superadmin')`,
    [hash('super123')]
  );

  // Demo company
  const [co] = await pool.query("INSERT INTO companies (name) VALUES ('Acme Assessments Ltd')");
  const cid = co.insertId;

  const [admin] = await pool.query(
    `INSERT INTO users (company_id, name, email, password_hash, role) VALUES (?, 'Alice Admin', 'admin@exam.local', ?, 'admin')`,
    [cid, hash('admin123')]
  );
  await pool.query(
    `INSERT INTO users (company_id, name, email, password_hash, role) VALUES (?, 'Sam Assessor', 'assessor@exam.local', ?, 'assessor')`,
    [cid, hash('assess123')]
  );

  // Candidate 1: fully onboarded. Candidate 2: fresh account (forced password change + profile wizard).
  const [c1] = await pool.query(
    `INSERT INTO users (company_id, name, email, password_hash, role, candidate_no,
       gender, age, id_number, phone, profile_completed)
     VALUES (?, 'Chris Candidate', 'candidate1@exam.local', ?, 'candidate', 'C-010001',
       'male', 27, '1199880011223344', '+250780000001', 1)`,
    [cid, hash('cand1234')]
  );
  const [c2] = await pool.query(
    `INSERT INTO users (company_id, name, email, password_hash, role, candidate_no,
       must_change_password, profile_completed)
     VALUES (?, '', 'candidate2@exam.local', ?, 'candidate', 'C-010002', 1, 0)`,
    [cid, hash('Temp-Pass1')]
  );

  // Topics + item bank
  const topicIds = {};
  for (const name of ['Normalization', 'SQL', 'Indexing & Performance', 'Security']) {
    const [r] = await pool.query('INSERT INTO topics (company_id, name) VALUES (?, ?)', [cid, name]);
    topicIds[name] = r.insertId;
  }
  const bank = [
    { topic: 'Normalization', type: 'mcq', marks: 5,
      prompt: 'Which normal form removes partial dependencies on a composite primary key?',
      feedback: '2NF requires every non-key attribute to depend on the whole key.',
      options: [['First normal form (1NF)', 0], ['Second normal form (2NF)', 1], ['Third normal form (3NF)', 0], ['Boyce-Codd normal form (BCNF)', 0]] },
    { topic: 'Normalization', type: 'truefalse', marks: 2,
      prompt: 'Denormalization is sometimes applied deliberately to improve read performance.',
      feedback: 'True it trades redundancy for fewer joins.',
      options: [['True', 1], ['False', 0]] },
    { topic: 'SQL', type: 'multi', marks: 6,
      prompt: 'Which of the following are aggregate functions in standard SQL? (Select all that apply.)',
      feedback: 'COUNT, SUM and AVG aggregate rows; SUBSTRING does not.',
      options: [['COUNT', 1], ['SUM', 1], ['SUBSTRING', 0], ['AVG', 1]] },
    { topic: 'SQL', type: 'fib', marks: 4,
      prompt: 'The SQL keyword used to remove duplicate rows from a SELECT result is ________.',
      feedback: 'SELECT DISTINCT removes duplicates.',
      options: [['DISTINCT', 1]] },
    { topic: 'Indexing & Performance', type: 'mcq', marks: 5,
      prompt: 'What is the main trade-off of adding an index to a frequently written table?',
      feedback: 'Indexes speed reads but slow writes and use storage.',
      options: [['Slower writes and extra storage', 1], ['Slower reads', 0], ['Loss of referential integrity', 0], ['Reduced durability', 0]] },
    { topic: 'Security', type: 'mcq', marks: 5,
      prompt: 'Which technique best prevents SQL injection?',
      feedback: 'Parameterized queries keep data separate from SQL text.',
      options: [['String concatenation with escaping', 0], ['Parameterized queries / prepared statements', 1], ['Hiding error messages', 0], ['Base64-encoding user input', 0]] },
    { topic: 'Normalization', type: 'essay', marks: 10,
      prompt: 'Define normalization and explain, with an example, when you would deliberately denormalize a schema.',
      feedback: null, options: [] },
    { topic: 'Security', type: 'essay', marks: 10,
      prompt: 'Explain the principle of least privilege and give one practical example from a web application.',
      feedback: null, options: [] },
    { topic: 'SQL', type: 'truefalse', marks: 2,
      prompt: 'A LEFT JOIN returns all rows from the left table even when there is no match in the right table.',
      feedback: 'True unmatched right-side columns are NULL.',
      options: [['True', 1], ['False', 0]] },
    { topic: 'Indexing & Performance', type: 'multi', marks: 6,
      prompt: 'Which situations usually benefit from adding an index? (Select all that apply.)',
      feedback: 'Index lookup and join columns; tiny tables and hot append-only logs rarely benefit.',
      options: [['Columns used in WHERE clauses', 1], ['Join key columns', 1], ['A 10-row lookup table', 0], ['An append-only log written thousands of times per second', 0]] },
  ];
  const qIds = [];
  for (const q of bank) {
    const [r] = await pool.query(
      'INSERT INTO questions (company_id, topic_id, type, prompt, marks, feedback, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [cid, topicIds[q.topic], q.type, q.prompt, q.marks, q.feedback, admin.insertId]
    );
    qIds.push(r.insertId);
    let pos = 1;
    for (const [label, correct] of q.options) {
      await pool.query(
        'INSERT INTO question_options (question_id, position, label, is_correct) VALUES (?, ?, ?, ?)',
        [r.insertId, pos++, label, correct]
      );
    }
  }

  const [exam1] = await pool.query(
    `INSERT INTO exams (company_id, code, title, description, instructions, duration_minutes, status,
       pass_mark, shuffle_options, results_release, show_answers, created_by)
     VALUES (?, 'INF-201', 'Database Systems', 'Relational databases, normalization, SQL and security.',
       'Answer all questions. Objective questions are scored automatically; written answers are marked by an assessor. Stay in full screen and do not switch tabs violations are recorded with a screen snapshot. You may flag questions and review before submitting.',
       60, 'published', 50, 1, 'after_marking', 1, ?)`,
    [cid, admin.insertId]
  );
  let pos = 1;
  for (const qid of [qIds[0], qIds[1], qIds[2], qIds[3], qIds[4], qIds[5], qIds[6], qIds[7]]) {
    await pool.query('INSERT INTO exam_questions (exam_id, question_id, position) VALUES (?, ?, ?)', [exam1.insertId, qid, pos++]);
  }
  const [exam2] = await pool.query(
    `INSERT INTO exams (company_id, code, title, description, instructions, duration_minutes, status,
       pass_mark, shuffle_questions, shuffle_options, results_release, show_answers, created_by)
     VALUES (?, 'SQL-101', 'SQL Fundamentals Quiz', 'Short auto-marked quiz on SQL and indexing.',
       'This quiz is scored automatically your result appears immediately after submission.',
       15, 'published', 60, 1, 1, 'immediate', 1, ?)`,
    [cid, admin.insertId]
  );
  pos = 1;
  for (const qid of [qIds[2], qIds[3], qIds[8], qIds[9], qIds[4]]) {
    await pool.query('INSERT INTO exam_questions (exam_id, question_id, position) VALUES (?, ?, ?)', [exam2.insertId, qid, pos++]);
  }
  for (const uid of [c1.insertId, c2.insertId]) {
    for (const eid of [exam1.insertId, exam2.insertId]) {
      await pool.query('INSERT INTO assignments (exam_id, candidate_id) VALUES (?, ?)', [eid, uid]);
    }
  }

  console.log('Seeded v3 (SaaS):');
  console.log('  superadmin: super@signhire.local / super123');
  console.log('  company "Acme Assessments Ltd":');
  console.log('    admin@exam.local / admin123 (admin)');
  console.log('    assessor@exam.local / assess123 (assessor)');
  console.log('    candidate1@exam.local / cand1234 (onboarded, C-010001)');
  console.log('    candidate2@exam.local / Temp-Pass1 (forced password change + profile wizard, C-010002)');
  console.log('  Exams: INF-201 (mixed, after marking, answers visible) · SQL-101 (auto, instant)');
}

seed()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
