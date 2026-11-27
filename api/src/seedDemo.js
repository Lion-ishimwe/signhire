// Demo activity for local development: fills the demo company created by
// seed.js ("Acme Assessments Ltd") with a month of realistic work, so every
// block of the staff dashboard has something to show.
//
//   npm run seed        first (demo company, users, two exams)
//   npm run seed:demo   then this
//
// It only ever touches that demo company and refuses to run anywhere else, or
// twice. All people are invented; every demo account uses the address
// demo.<n>@signhire.demo. Never run it against a live database.
import bcrypt from 'bcryptjs';
import { pool, initSchema } from './db.js';
import { ensureStages } from './careers/pipeline.js';
import { ensureDefaultClient } from './careers/access.js';
import { DEFAULT_FIELDS } from './appeals/form.js';
import { backfillDemoAnswers } from './demoAnswers.js';
import { linkDemoApplicants } from './demoLinks.js';

// small deterministic generator: the same demo data on every machine
let seedN = 20261126;
const rnd = () => { seedN = (seedN * 1664525 + 1013904223) % 4294967296; return seedN / 4294967296; };
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (list) => list[Math.floor(rnd() * list.length)];

const FIRST = ['Aline', 'Eric', 'Grace', 'Patrick', 'Diane', 'Jean', 'Claire', 'Samuel', 'Nadia', 'David', 'Esther', 'Kevin', 'Sarah', 'Brian', 'Joy', 'Peter', 'Ruth', 'Daniel', 'Alice', 'Moses', 'Irene', 'Frank', 'Linda', 'Paul', 'Agnes', 'Victor', 'Mary', 'Simon', 'Rose', 'Henry', 'Carine', 'Yves', 'Sandra', 'Emmanuel', 'Lydia', 'Martin', 'Olive', 'Thierry', 'Vanessa', 'Joseph'];
const LAST = ['Mugisha', 'Uwase', 'Kamanzi', 'Ingabire', 'Habimana', 'Mutoni', 'Nkurunziza', 'Umutoni', 'Bizimana', 'Mukamana', 'Ndayisaba', 'Uwimana', 'Rukundo', 'Iradukunda', 'Gasana', 'Niyonsaba', 'Karangwa', 'Mbabazi', 'Tumusiime', 'Okello', 'Mwangi', 'Achieng', 'Kato', 'Nanyonga', 'Otieno', 'Wanjiru', 'Mensah', 'Adeyemi', 'Banda', 'Phiri'];

const ago = (hours) => new Date(Date.now() - hours * 3600000);
const ahead = (hours) => new Date(Date.now() + hours * 3600000);

async function main() {
  await initSchema();
  const [[co]] = await pool.query("SELECT c.id FROM companies c JOIN users u ON u.company_id = c.id WHERE c.name = 'Acme Assessments Ltd' AND u.email = 'admin@exam.local' LIMIT 1");
  if (!co) throw new Error('The demo company is not here. Run "npm run seed" on an empty development database first.');
  const cid = co.id;
  const [[already]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'demo.%@signhire.demo'");
  if (already.n > 0) throw new Error('The demo activity is already loaded in this database.');
  const [[admin]] = await pool.query("SELECT id FROM users WHERE email = 'admin@exam.local'");
  const [qs] = await pool.query('SELECT id, marks FROM questions WHERE company_id = ? ORDER BY id', [cid]);
  if (qs.length < 6) throw new Error('The demo item bank is missing: run "npm run seed" first.');

  await pool.query('UPDATE companies SET careers_enabled = 1, interviews_enabled = 1 WHERE id = ?', [cid]);

  // ---------- people ----------
  const hash = bcrypt.hashSync('Demo-Pass1', 10);
  const people = [];
  for (let i = 1; i <= 60; i++) {
    const name = `${FIRST[(i * 7) % FIRST.length]} ${LAST[(i * 11) % LAST.length]}`;
    const [r] = await pool.query(
      `INSERT INTO users (company_id, name, email, password_hash, role, candidate_no, gender, age, phone, profile_completed)
       VALUES (?, ?, ?, ?, 'candidate', ?, ?, ?, ?, 1)`,
      [cid, name, `demo.${i}@signhire.demo`, hash, `C-02${String(i).padStart(4, '0')}`, i % 2 ? 'female' : 'male', int(21, 44), `+25078${String(1000000 + i * 137).slice(0, 7)}`]
    );
    people.push({ id: r.insertId, name });
  }

  // ---------- exams ----------
  const newExam = async (code, title, description, minutes, pass, qIds, extra = {}) => {
    const [r] = await pool.query(
      `INSERT INTO exams (company_id, code, title, description, instructions, duration_minutes, status, pass_mark,
         shuffle_options, results_release, show_answers, created_by, opens_at, closes_at, appeals_enabled)
       VALUES (?, ?, ?, ?, 'Answer all questions. Stay in full screen for the whole exam.', ?, 'published', ?, 1, 'after_marking', 1, ?, ?, ?, 1)`,
      [cid, code, title, description, minutes, pass, admin.id, extra.opens_at || null, extra.closes_at || null]
    );
    let pos = 1;
    for (const q of qIds) await pool.query('INSERT INTO exam_questions (exam_id, question_id, position) VALUES (?, ?, ?)', [r.insertId, q, pos++]);
    return r.insertId;
  };
  const ids = qs.map((q) => q.id);
  const [[inf]] = await pool.query("SELECT id FROM exams WHERE company_id = ? AND code = 'INF-201'", [cid]);
  const [[sql]] = await pool.query("SELECT id FROM exams WHERE company_id = ? AND code = 'SQL-101'", [cid]);
  const fin = await newExam('FIN-310', 'Finance Officer Assessment', 'Accounting basics, reconciliation and reporting.', 45, 55, ids.slice(0, 6));
  const sup = await newExam('ITS-120', 'IT Support Assessment', 'Troubleshooting, networking basics and customer handling.', 40, 50, ids.slice(2, 9));
  const xls = await newExam('XLS-105', 'Excel Skills Test', 'Formulas, pivot tables and data cleaning.', 30, 60, ids.slice(4, 10), { opens_at: ahead(21) });
  await pool.query('UPDATE exams SET appeals_enabled = 1, closes_at = ? WHERE id = ?', [ahead(5), inf.id]);

  const maxOf = async (examId) => {
    const [[m]] = await pool.query('SELECT COALESCE(SUM(q.marks), 0) AS m FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = ?', [examId]);
    return Number(m.m);
  };
  const assign = (examId, userId) => pool.query('INSERT IGNORE INTO assignments (exam_id, candidate_id) VALUES (?, ?)', [examId, userId]);
  const attempt = async (examId, userId, f) => {
    await assign(examId, userId);
    const [r] = await pool.query(
      `INSERT INTO attempts (exam_id, candidate_id, status, started_at, ends_at, submitted_at, auto_score, total_score, disqualified_at, disqualify_reason, share_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [examId, userId, f.status, f.started, f.ends, f.submitted || null, f.score ?? null, f.status === 'marked' ? f.score : null, f.dq || null, f.dq ? 'tab_switch' : null, f.status === 'in_progress' ? 1 : 0]
    );
    return r.insertId;
  };
  const violation = (attemptId, type, at, detail) => pool.query('INSERT INTO violations (attempt_id, type, detail, occurred_at) VALUES (?, ?, ?, ?)', [attemptId, type, detail, at]);

  // one cursor per exam so nobody gets two attempts at the same exam
  const cursor = new Map();
  const next = (examId) => { const i = cursor.get(examId) || 0; cursor.set(examId, i + 1); return people[i % people.length]; };

  // marked results spread over the last 30 days (pass rates differ per exam)
  const plan = [[inf.id, 16, 0.62], [sql.id, 14, 0.74], [fin, 18, 0.5], [sup, 15, 0.66]];
  const markedByExam = new Map();
  for (const [examId, count, level] of plan) {
    const max = await maxOf(examId);
    for (let k = 0; k < count; k++) {
      const p = next(examId);
      const hours = int(30, 29 * 24);
      const pct = Math.max(0.08, Math.min(1, level + (rnd() - 0.5) * 0.7));
      const id = await attempt(examId, p.id, { status: 'marked', started: ago(hours + 1), ends: ago(hours), submitted: ago(hours), score: Math.round(max * pct) });
      if (rnd() < 0.18) await violation(id, 'tab_switch', ago(hours + 0.4), 'Left the exam tab');
      (markedByExam.get(examId) || markedByExam.set(examId, []).get(examId)).push({ id, user: p.id });
    }
  }

  // waiting to be marked: the oldest has waited five days, two carry integrity flags
  const waiting = [[fin, 122], [fin, 70], [sup, 49], [sup, 26], [inf.id, 20], [fin, 9], [sql.id, 4], [sup, 2]];
  for (let k = 0; k < waiting.length; k++) {
    const [examId, hours] = waiting[k];
    const p = next(examId);
    const id = await attempt(examId, p.id, { status: 'submitted', started: ago(hours + 1), ends: ago(hours), submitted: ago(hours), score: int(4, 14) });
    if (k === 2) { await violation(id, 'tab_switch', ago(hours + 0.5), 'Left the exam tab'); await violation(id, 'focus_lost', ago(hours + 0.3), 'Window lost focus'); }
    if (k === 5) await violation(id, 'multiple_faces', ago(hours + 0.2), 'A second person appeared on camera');
  }

  // ended by a rule this week
  for (const [examId, hours] of [[sup, 30], [fin, 75]]) {
    const p = next(examId);
    const id = await attempt(examId, p.id, { status: 'disqualified', started: ago(hours + 0.5), ends: ago(hours - 0.5), submitted: ago(hours), dq: ago(hours) });
    await violation(id, 'tab_switch', ago(hours), 'Left the exam tab');
    await violation(id, 'disqualified', ago(hours), 'Exam ended: left the exam page');
  }

  // sitting right now (these close by themselves when their time runs out)
  for (const [examId, count, assignedExtra] of [[sup, 9, 6], [fin, 6, 4], [inf.id, 3, 2]]) {
    for (let k = 0; k < count; k++) {
      const p = next(examId);
      const id = await attempt(examId, p.id, { status: 'in_progress', started: ago(rnd() * 0.5 + 0.1), ends: ahead(6) });
      if (examId === fin && k === 1) await violation(id, 'tab_switch', ago(0.1), 'Left the exam tab');
      if (examId === fin && k === 4) await violation(id, 'face_missing', ago(0.05), 'Face not visible');
    }
    for (let k = 0; k < assignedExtra; k++) await assign(examId, next(examId).id); // assigned, not started yet
  }
  for (let k = 0; k < 18; k++) await assign(xls, people[k].id);

  // every finished attempt gets real answers; its mark becomes the sum of their marks
  await backfillDemoAnswers(cid);

  // ---------- appeals: two awaiting a reply, the older one for four days ----------
  const form = JSON.stringify(DEFAULT_FIELDS); // the form as the candidate saw it: the list of fields
  let n = 0;
  for (const [examId, hours] of [[inf.id, 98], [inf.id, 7]]) {
    const a = markedByExam.get(examId)[n++];
    const [eq] = await pool.query('SELECT question_id FROM exam_questions WHERE exam_id = ? ORDER BY position LIMIT 1', [examId]);
    await pool.query(
      "INSERT INTO appeals (company_id, exam_id, attempt_id, candidate_id, form, answers, question_ids, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)",
      [cid, examId, a.id, a.user, form, JSON.stringify({ reason: 'The mark given', argument: 'My answer covers every point of the model answer, but I received half of the marks. Please review it.', expected: 'A second marking of this question.' }), JSON.stringify([eq[0].question_id]), ago(hours)]
    );
  }

  // ---------- interviews ----------
  const [iv1] = await pool.query(
    `INSERT INTO interviews (company_id, mode, title, intro, answer_type, status, created_by, sent_at, attendance, job_title)
     VALUES (?, 'ai', 'Finance Officer: first interview', 'Answer each question in your own words.', 'either', 'open', ?, ?, 'anytime', 'Finance Officer')`,
    [cid, admin.id, ago(96)]
  );
  const states = [['submitted', 52], ['submitted', 20], ['submitted', 3], ['reviewed', 60], ['sent', null], ['sent', null], ['in_progress', null]];
  for (let k = 0; k < states.length; k++) {
    const [status, hours] = states[k];
    await pool.query(
      'INSERT INTO interview_invites (interview_id, user_id, status, invited_by, invited_at, started_at, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [iv1.insertId, people[20 + k].id, status, admin.id, ago(96), hours ? ago(hours + 0.5) : (status === 'in_progress' ? ago(0.2) : null), hours ? ago(hours) : null]
    );
  }
  const live = async (title, jobTitle, slots) => {
    const [iv] = await pool.query(
      `INSERT INTO interviews (company_id, mode, title, intro, answer_type, status, created_by, sent_at, attendance, job_title)
       VALUES (?, 'live', ?, 'A panel interview by video, in the Signhire interview room.', 'either', 'open', ?, ?, 'slots', ?)`,
      [cid, title, admin.id, ago(72), jobTitle]
    );
    let u = 0;
    for (const [hours, booked, label] of slots) {
      const [s] = await pool.query('INSERT INTO interview_slots (interview_id, starts_at, ends_at, capacity, label, created_by) VALUES (?, ?, ?, ?, ?, ?)',
        [iv.insertId, ahead(hours), ahead(hours + 0.75), Math.max(booked, 1), label, admin.id]);
      for (let k = 0; k < booked; k++) {
        await pool.query("INSERT INTO interview_invites (interview_id, user_id, status, invited_by, invited_at, slot_id, booked_at) VALUES (?, ?, 'sent', ?, ?, ?, ?)",
          [iv.insertId, people[30 + (iv.insertId % 7) * 3 + u++].id, admin.id, ago(72), s.insertId, ago(40)]);
      }
    }
  };
  await live('Software Engineer: panel interview', 'Software Engineer', [[2.5, 3, 'Panel A'], [22, 2, 'Panel A']]);
  await live('HR Manager: final interview', 'HR Manager', [[26, 1, 'Board room']]);

  // ---------- recruitment: open positions and applicants along the pipeline ----------
  const stages = await ensureStages(cid);
  const client = await ensureDefaultClient(cid);
  const open = stages.filter((s) => s.kind === 'open');
  const hired = stages.find((s) => s.kind === 'hired');
  const rejected = stages.find((s) => s.kind === 'rejected');
  let who = 0;
  for (const [title, dept, total] of [['Finance Officer', 'Finance', 34], ['Software Engineer', 'Technology', 27], ['HR Manager', 'People', 16], ['IT Support Technician', 'Technology', 21]]) {
    const [j] = await pool.query(
      "INSERT INTO jobs (company_id, client_id, title, department, location, employment_type, description, status, created_by, closes_at) VALUES (?, ?, ?, ?, 'Kigali', 'Full-time', ?, 'published', ?, ?)",
      [cid, client, title, dept, `We are hiring a ${title} to join the ${dept} team.`, admin.id, ahead(24 * 20)]
    );
    for (let k = 0; k < total; k++) {
      const person = `${FIRST[(who * 3 + 5) % FIRST.length]} ${LAST[(who * 5 + 2) % LAST.length]}`;
      const applied = int(4, 38 * 24);
      // how far this applicant got: most stop early, a few reach the end
      let reach = 0;
      while (reach < open.length - 1 && rnd() < 0.62) reach++;
      const outcome = reach === open.length - 1 && rnd() < 0.5 ? 'hired' : rnd() < 0.42 ? 'rejected' : 'open';
      const final = outcome === 'hired' ? hired : outcome === 'rejected' ? rejected : open[reach];
      const [a] = await pool.query(
        `INSERT INTO applicants (company_id, job_id, source, name, email, phone, status, applied_at, stage_id, stage_changed_at, drop_reason, consent_at)
         VALUES (?, ?, 'job', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [cid, j.insertId, person, `applicant.${++who}@signhire.demo`, `+25072${String(2000000 + who * 311).slice(0, 7)}`,
          outcome === 'hired' ? 'hired' : outcome === 'rejected' ? 'rejected' : reach >= 2 ? 'shortlisted' : 'new',
          ago(applied), final.id, ago(Math.max(1, applied - reach * 20)), outcome === 'rejected' ? pick(['Not enough experience', 'Does not meet the requirements', 'Salary expectations', 'Withdrew']) : null, ago(applied)]
      );
      let from = null;
      for (let s = 0; s <= reach; s++) {
        await pool.query('INSERT INTO applicant_stage_history (applicant_id, from_stage_id, to_stage_id, by_user_id, created_at) VALUES (?, ?, ?, ?, ?)',
          [a.insertId, from, open[s].id, admin.id, ago(Math.max(1, applied - s * 20))]);
        from = open[s].id;
      }
      if (final.kind !== 'open') {
        await pool.query('INSERT INTO applicant_stage_history (applicant_id, from_stage_id, to_stage_id, by_user_id, created_at) VALUES (?, ?, ?, ?, ?)',
          [a.insertId, from, final.id, admin.id, ago(Math.max(1, applied - (reach + 1) * 20))]);
      }
    }
  }

  // the candidate profile: applicants far in the pipeline are linked to candidates with results
  const [[reviewer]] = await pool.query('SELECT id, name FROM users WHERE id = ?', [admin.id]);
  const links = await linkDemoApplicants(cid, reviewer);

  console.log('Demo activity loaded into "Acme Assessments Ltd":');
  console.log(`  ${people.length} candidates (demo.<n>@signhire.demo), 3 more exams, a month of results`);
  console.log('  submissions to mark, flagged and ended exams, 2 open appeals, 18 candidates sitting now');
  console.log('  3 interviews (3 to review, live slots today and tomorrow), 4 open positions with applicants');
  console.log(`  ${links.linked} applicants linked to candidates with results, ${links.scored} interviews scored (candidate profile, compare)`);
  console.log('  Sign in as admin@exam.local to see the dashboard.');
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e.message); process.exit(1); });
