import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

// All times in the system mean Kigali time (CAT, UTC+2): the session
// timezone makes MySQL's NOW() run in Kigali time, and the client timezone
// makes DATETIME values parse to correct instants regardless of where the
// API container runs.
const APP_TZ = process.env.APP_TZ || '+02:00';

// Minutes east of UTC of the business time zone ('+02:00' -> 120)
const TZ_MINUTES = (() => { const m = /^([+-])(\d{2}):?(\d{2})$/.exec(APP_TZ); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0; })();
// A moment as the wall clock of the business time zone shows it: a Date whose UTC parts are the local ones.
// Use it to read a calendar day (toISOString().slice(0, 10)) or to write a time into a spreadsheet.
export const wallClock = (d = new Date()) => new Date(new Date(d).getTime() + TZ_MINUTES * 60000);
export const localDay = (d = new Date()) => wallClock(d).toISOString().slice(0, 10);

export const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  namedPlaceholders: true,
  timezone: APP_TZ,
});

pool.on('connection', (conn) => {
  conn.query(`SET time_zone = '${APP_TZ}'`);
});

export async function initSchema() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS companies (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(190) NOT NULL,
      logo MEDIUMTEXT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      name VARCHAR(120) NOT NULL DEFAULT '',
      email VARCHAR(190) NOT NULL UNIQUE,
      password_hash VARCHAR(100) NOT NULL,
      role ENUM('superadmin','admin','assessor','candidate','guest') NOT NULL DEFAULT 'candidate',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      must_change_password TINYINT(1) NOT NULL DEFAULT 0,
      profile_completed TINYINT(1) NOT NULL DEFAULT 1,
      twofa_enabled TINYINT(1) NOT NULL DEFAULT 0,
      totp_secret VARCHAR(64) NULL,
      gender ENUM('male','female','other') NULL,
      age INT NULL,
      id_number VARCHAR(60) NULL,
      phone VARCHAR(40) NULL,
      photo MEDIUMTEXT NULL,
      candidate_no VARCHAR(20) NULL UNIQUE,
      language ENUM('en','fr') NOT NULL DEFAULT 'en',
      restrict_exams TINYINT(1) NOT NULL DEFAULT 0,
      guest_expires_at DATETIME NULL,
      guest_view_answers TINYINT(1) NOT NULL DEFAULT 0,
      guest_view_report TINYINT(1) NOT NULL DEFAULT 0,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS topics (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      UNIQUE KEY uniq_topic (company_id, name),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      topic_id INT NULL,
      type ENUM('mcq','multi','truefalse','fib','essay') NOT NULL DEFAULT 'mcq',
      prompt TEXT NOT NULL,
      marks INT NOT NULL DEFAULT 10,
      feedback TEXT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS question_options (
      id INT AUTO_INCREMENT PRIMARY KEY,
      question_id INT NOT NULL,
      position INT NOT NULL DEFAULT 1,
      label VARCHAR(500) NOT NULL,
      is_correct TINYINT(1) NOT NULL DEFAULT 0,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS exams (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      code VARCHAR(30) NOT NULL,
      title VARCHAR(190) NOT NULL,
      description TEXT,
      instructions TEXT,
      duration_minutes INT NOT NULL DEFAULT 60,
      status ENUM('draft','published','closed') NOT NULL DEFAULT 'draft',
      opens_at DATETIME NULL,
      closes_at DATETIME NULL,
      pass_mark INT NOT NULL DEFAULT 50,
      shuffle_questions TINYINT(1) NOT NULL DEFAULT 0,
      shuffle_options TINYINT(1) NOT NULL DEFAULT 0,
      results_release ENUM('immediate','after_marking','none') NOT NULL DEFAULT 'after_marking',
      show_answers TINYINT(1) NOT NULL DEFAULT 0,
      enrollment_key VARCHAR(20) NULL,
      created_by INT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_exam_code (company_id, code),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS exam_questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      question_id INT NOT NULL,
      position INT NOT NULL DEFAULT 1,
      UNIQUE KEY uniq_exam_question (exam_id, question_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS assignments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      candidate_id INT NOT NULL,
      UNIQUE KEY uniq_assignment (exam_id, candidate_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (candidate_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS assessor_exams (
      id INT AUTO_INCREMENT PRIMARY KEY,
      assessor_id INT NOT NULL,
      exam_id INT NOT NULL,
      UNIQUE KEY uniq_assessor_exam (assessor_id, exam_id),
      FOREIGN KEY (assessor_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS guest_exams (
      id INT AUTO_INCREMENT PRIMARY KEY,
      guest_id INT NOT NULL,
      exam_id INT NOT NULL,
      UNIQUE KEY uniq_guest_exam (guest_id, exam_id),
      FOREIGN KEY (guest_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS attempts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      candidate_id INT NOT NULL,
      status ENUM('in_progress','grace','submitted','marked') NOT NULL DEFAULT 'in_progress',
      started_at DATETIME NOT NULL,
      ends_at DATETIME NOT NULL,
      grace_ends_at DATETIME NULL,
      submitted_at DATETIME NULL,
      question_order JSON NULL,
      share_active TINYINT(1) NOT NULL DEFAULT 0,
      share_at DATETIME NULL,
      auto_score INT NULL,
      total_score INT NULL,
      UNIQUE KEY uniq_attempt (exam_id, candidate_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (candidate_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS answers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      attempt_id INT NOT NULL,
      question_id INT NOT NULL,
      body MEDIUMTEXT,
      draft MEDIUMTEXT,
      selected JSON NULL,
      flagged TINYINT(1) NOT NULL DEFAULT 0,
      score INT NULL,
      feedback TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_answer (attempt_id, question_id),
      FOREIGN KEY (attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS violations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      attempt_id INT NOT NULL,
      type ENUM('tab_switch','fullscreen_exit','other') NOT NULL,
      detail VARCHAR(255),
      snapshot MEDIUMTEXT NULL,
      occurred_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (attempt_id) REFERENCES attempts(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS attendance (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      candidate_id INT NOT NULL,
      checkin_at DATETIME NULL,
      checkout_at DATETIME NULL,
      recorded_by INT NULL,
      UNIQUE KEY uniq_attendance (exam_id, candidate_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (candidate_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS mail_outbox (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      to_email VARCHAR(190) NOT NULL,
      subject VARCHAR(255) NOT NULL,
      body TEXT NOT NULL,
      status ENUM('queued','sent','failed') NOT NULL DEFAULT 'queued',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      user_id INT NULL,
      user_name VARCHAR(190) NULL,
      action VARCHAR(60) NOT NULL,
      detail VARCHAR(400) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_audit_company_date (company_id, created_at)
    )`,
    `CREATE TABLE IF NOT EXISTS password_resets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      token VARCHAR(64) NOT NULL UNIQUE,
      expires_at DATETIME NOT NULL,
      used TINYINT(1) NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS broadcasts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      subject VARCHAR(255) NOT NULL,
      body TEXT NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS broadcast_reads (
      id INT AUTO_INCREMENT PRIMARY KEY,
      broadcast_id INT NOT NULL,
      user_id INT NOT NULL,
      read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_broadcast_read (broadcast_id, user_id),
      FOREIGN KEY (broadcast_id) REFERENCES broadcasts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS ai_chats (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      title VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS ai_chat_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      chat_id INT NOT NULL,
      role ENUM('user','assistant') NOT NULL,
      content MEDIUMTEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (chat_id) REFERENCES ai_chats(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS exam_comments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      question_id INT NULL,
      user_id INT NULL,
      user_name VARCHAR(190),
      role VARCHAR(20),
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
    )`,
    // Psychometric assessments: a questionnaire of statements answered on an
    // agreement scale, grouped into dimensions (traits). Scored per dimension
    // on submit; nothing here is right or wrong.
    `CREATE TABLE IF NOT EXISTS psychometric_tests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      title VARCHAR(190) NOT NULL,
      intro TEXT NULL,
      scale_points TINYINT NOT NULL DEFAULT 5,
      scale_labels JSON NULL,
      status ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_dimensions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      test_id INT NOT NULL,
      name VARCHAR(190) NOT NULL,
      description TEXT NULL,
      cluster VARCHAR(120) NULL,
      position INT NOT NULL DEFAULT 0,
      FOREIGN KEY (test_id) REFERENCES psychometric_tests(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      test_id INT NOT NULL,
      dimension_id INT NOT NULL,
      prompt TEXT NOT NULL,
      reverse TINYINT(1) NOT NULL DEFAULT 0,
      position INT NOT NULL DEFAULT 0,
      FOREIGN KEY (test_id) REFERENCES psychometric_tests(id) ON DELETE CASCADE,
      FOREIGN KEY (dimension_id) REFERENCES psychometric_dimensions(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_invites (
      id INT AUTO_INCREMENT PRIMARY KEY,
      test_id INT NOT NULL,
      candidate_id INT NOT NULL,
      status ENUM('sent','in_progress','submitted') NOT NULL DEFAULT 'sent',
      invited_by INT NULL,
      invited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      started_at DATETIME NULL,
      submitted_at DATETIME NULL,
      UNIQUE KEY uniq_psych_invite (test_id, candidate_id),
      FOREIGN KEY (test_id) REFERENCES psychometric_tests(id) ON DELETE CASCADE,
      FOREIGN KEY (candidate_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_responses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invite_id INT NOT NULL,
      item_id INT NOT NULL,
      value TINYINT NOT NULL,
      UNIQUE KEY uniq_psych_response (invite_id, item_id),
      FOREIGN KEY (invite_id) REFERENCES psychometric_invites(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES psychometric_items(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_results (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invite_id INT NOT NULL UNIQUE,
      scores JSON NOT NULL,
      narrative MEDIUMTEXT NULL,
      narrative_status ENUM('pending','ready','skipped','failed') NOT NULL DEFAULT 'pending',
      model VARCHAR(80) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (invite_id) REFERENCES psychometric_invites(id) ON DELETE CASCADE
    )`,
    // Every AI call, for billing visibility and the monthly budget gate
    `CREATE TABLE IF NOT EXISTS ai_usage (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      user_id INT NULL,
      feature VARCHAR(30) NOT NULL,
      provider VARCHAR(20) NOT NULL,
      model VARCHAR(80) NOT NULL,
      input_tokens INT NOT NULL DEFAULT 0,
      output_tokens INT NOT NULL DEFAULT 0,
      cost_usd DECIMAL(12,6) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ai_usage_created (created_at),
      INDEX idx_ai_usage_company (company_id)
    )`,
    // Platform-wide key/value settings (AI prices, monthly budget)
    `CREATE TABLE IF NOT EXISTS platform_settings (
      k VARCHAR(60) PRIMARY KEY,
      v JSON NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    // Surveys: questionnaires sent to candidates by a company (or to admins /
    // assessors across companies by the superadmin, company_id NULL).
    // Anonymous surveys never link an answer to the person who gave it.
    `CREATE TABLE IF NOT EXISTS surveys (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      scope ENUM('candidates','admins','assessors') NOT NULL DEFAULT 'candidates',
      title VARCHAR(190) NOT NULL,
      intro TEXT NULL,
      thanks_message TEXT NULL,
      anonymous TINYINT(1) NOT NULL DEFAULT 0,
      keep_visible TINYINT(1) NOT NULL DEFAULT 1,
      closes_at DATETIME NULL,
      status ENUM('draft','open','closed','archived') NOT NULL DEFAULT 'draft',
      email_subject VARCHAR(255) NULL,
      email_body TEXT NULL,
      target_companies JSON NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      sent_at DATETIME NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS survey_questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      survey_id INT NOT NULL,
      type ENUM('single','multi','scale','yesno','text','longtext','section') NOT NULL DEFAULT 'single',
      prompt TEXT NOT NULL,
      help TEXT NULL,
      required TINYINT(1) NOT NULL DEFAULT 1,
      position INT NOT NULL DEFAULT 0,
      scale_min TINYINT NOT NULL DEFAULT 1,
      scale_max TINYINT NOT NULL DEFAULT 5,
      scale_low VARCHAR(60) NULL,
      scale_high VARCHAR(60) NULL,
      FOREIGN KEY (survey_id) REFERENCES surveys(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS survey_options (
      id INT AUTO_INCREMENT PRIMARY KEY,
      question_id INT NOT NULL,
      label VARCHAR(255) NOT NULL,
      position INT NOT NULL DEFAULT 0,
      FOREIGN KEY (question_id) REFERENCES survey_questions(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS survey_invites (
      id INT AUTO_INCREMENT PRIMARY KEY,
      survey_id INT NOT NULL,
      user_id INT NOT NULL,
      status ENUM('sent','in_progress','submitted') NOT NULL DEFAULT 'sent',
      invited_by INT NULL,
      invited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      started_at DATETIME NULL,
      submitted_at DATETIME NULL,
      reminded_at DATETIME NULL,
      UNIQUE KEY uniq_survey_invite (survey_id, user_id),
      FOREIGN KEY (survey_id) REFERENCES surveys(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    // One row per submitted questionnaire. invite_id is NULL on anonymous
    // surveys, which is what makes the answers untraceable.
    `CREATE TABLE IF NOT EXISTS survey_responses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      survey_id INT NOT NULL,
      invite_id INT NULL,
      submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (survey_id) REFERENCES surveys(id) ON DELETE CASCADE,
      FOREIGN KEY (invite_id) REFERENCES survey_invites(id) ON DELETE CASCADE
    )`,
    // Answers: while the person is still answering, rows carry invite_id and
    // no response_id (a draft). On submit they get the response_id; on an
    // anonymous survey the invite_id is cleared at the same time.
    `CREATE TABLE IF NOT EXISTS survey_answers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      survey_id INT NOT NULL,
      question_id INT NOT NULL,
      invite_id INT NULL,
      response_id INT NULL,
      value JSON NULL,
      UNIQUE KEY uniq_survey_answer (invite_id, question_id),
      INDEX idx_survey_answers_resp (response_id),
      FOREIGN KEY (survey_id) REFERENCES surveys(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES survey_questions(id) ON DELETE CASCADE,
      FOREIGN KEY (invite_id) REFERENCES survey_invites(id) ON DELETE CASCADE,
      FOREIGN KEY (response_id) REFERENCES survey_responses(id) ON DELETE CASCADE
    )`,
    // In-app notices for one user (e.g. "a candidate submitted an assessment"),
    // shown in the notification bell next to platform broadcasts.
    `CREATE TABLE IF NOT EXISTS notices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      subject VARCHAR(255) NOT NULL,
      body TEXT NOT NULL,
      link VARCHAR(255) NULL,
      read_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    // Interviews: structured interviews for candidates. Two modes:
    //   'ai'   the candidate answers each question by text or short audio on
    //          their own time; AI proposes a score per competency and a human
    //          confirms it. (Audio is a base64 data URL in a MEDIUMTEXT column,
    //          the same lightweight pattern used for photos and snapshots — no
    //          object storage. Video is a later upgrade that needs S3.)
    //   'live' an interviewer meets the candidate and fills a scorecard.
    // The superadmin owns the templates (company_id NULL, is_template = 1).
    `CREATE TABLE IF NOT EXISTS interviews (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      mode ENUM('ai','live') NOT NULL DEFAULT 'ai',
      is_template TINYINT(1) NOT NULL DEFAULT 0,
      title VARCHAR(190) NOT NULL,
      intro TEXT NULL,
      thanks_message TEXT NULL,
      answer_type ENUM('text','audio','either') NOT NULL DEFAULT 'either',
      closes_at DATETIME NULL,
      status ENUM('draft','open','closed','archived') NOT NULL DEFAULT 'draft',
      email_subject VARCHAR(255) NULL,
      email_body TEXT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      sent_at DATETIME NULL,
      deleted_at DATETIME NULL,
      deleted_by INT NULL,
      deleted_by_name VARCHAR(190) NULL,
      deleted_by_role VARCHAR(20) NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    // The rubric: what the interview measures. Questions map to a competency,
    // and every scorecard rates each competency 1..5.
    `CREATE TABLE IF NOT EXISTS interview_competencies (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interview_id INT NOT NULL,
      name VARCHAR(190) NOT NULL,
      description TEXT NULL,
      position INT NOT NULL DEFAULT 0,
      FOREIGN KEY (interview_id) REFERENCES interviews(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS interview_questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interview_id INT NOT NULL,
      competency_id INT NULL,
      prompt TEXT NOT NULL,
      help TEXT NULL,
      answer_type ENUM('text','audio','either') NULL,
      time_limit_sec INT NULL,
      max_takes TINYINT NOT NULL DEFAULT 1,
      required TINYINT(1) NOT NULL DEFAULT 1,
      position INT NOT NULL DEFAULT 0,
      FOREIGN KEY (interview_id) REFERENCES interviews(id) ON DELETE CASCADE,
      FOREIGN KEY (competency_id) REFERENCES interview_competencies(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS interview_invites (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interview_id INT NOT NULL,
      user_id INT NOT NULL,
      status ENUM('sent','in_progress','submitted','reviewed') NOT NULL DEFAULT 'sent',
      invited_by INT NULL,
      invited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      started_at DATETIME NULL,
      submitted_at DATETIME NULL,
      reminded_at DATETIME NULL,
      scheduled_at DATETIME NULL,
      meeting_url VARCHAR(500) NULL,
      ai_status ENUM('none','pending','ready','skipped','failed') NOT NULL DEFAULT 'none',
      UNIQUE KEY uniq_interview_invite (interview_id, user_id),
      FOREIGN KEY (interview_id) REFERENCES interviews(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    // One answer per question (self-recorded mode). Audio rides the existing
    // base64-in-MEDIUMTEXT pattern; a transcript is filled in later by AI.
    `CREATE TABLE IF NOT EXISTS interview_answers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invite_id INT NOT NULL,
      question_id INT NOT NULL,
      text_answer MEDIUMTEXT NULL,
      audio_data MEDIUMTEXT NULL,
      audio_mime VARCHAR(60) NULL,
      duration_sec INT NULL,
      transcript MEDIUMTEXT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_interview_answer (invite_id, question_id),
      FOREIGN KEY (invite_id) REFERENCES interview_invites(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES interview_questions(id) ON DELETE CASCADE
    )`,
    // Scorecards: the AI proposal (source 'ai', reviewer_id NULL) and each
    // human reviewer's scores (source 'human'). scores is {competency_id: 1..5}.
    // A panel is simply several 'human' scorecards on one invite.
    `CREATE TABLE IF NOT EXISTS interview_scorecards (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interview_id INT NOT NULL,
      invite_id INT NOT NULL,
      source ENUM('ai','human') NOT NULL DEFAULT 'human',
      reviewer_id INT NULL,
      reviewer_name VARCHAR(190) NULL,
      scores JSON NULL,
      strengths TEXT NULL,
      concerns TEXT NULL,
      notes TEXT NULL,
      recommendation ENUM('strong_yes','yes','maybe','no') NULL,
      model VARCHAR(80) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (interview_id) REFERENCES interviews(id) ON DELETE CASCADE,
      FOREIGN KEY (invite_id) REFERENCES interview_invites(id) ON DELETE CASCADE
    )`,
  ];
  for (const sql of statements) await pool.query(sql);

  // Idempotent migrations for columns added after the initial schema —
  // safe to run on every start (duplicate-column errors are expected).
  const migrations = [
    'ALTER TABLE attempts ADD COLUMN overall_feedback TEXT NULL',
    'ALTER TABLE users ADD COLUMN permissions JSON NULL',
    'ALTER TABLE attempts ADD COLUMN reviewer_notes TEXT NULL',
    'ALTER TABLE companies ADD COLUMN contact_email VARCHAR(190) NULL',
    'ALTER TABLE companies ADD COLUMN suspend_reason VARCHAR(255) NULL',
    'ALTER TABLE assignments ADD COLUMN key_unlocked TINYINT(1) NOT NULL DEFAULT 0',
    // Soft delete: deleted users/exams stay in the database with a record of
    // who deleted them. Assessor deletions are visible to admins+superadmins;
    // admin deletions are visible to superadmins only.
    'ALTER TABLE users ADD COLUMN deleted_at DATETIME NULL',
    'ALTER TABLE users ADD COLUMN deleted_by INT NULL',
    'ALTER TABLE users ADD COLUMN deleted_by_name VARCHAR(190) NULL',
    'ALTER TABLE users ADD COLUMN deleted_by_role VARCHAR(20) NULL',
    'ALTER TABLE exams ADD COLUMN deleted_at DATETIME NULL',
    'ALTER TABLE exams ADD COLUMN deleted_by INT NULL',
    'ALTER TABLE exams ADD COLUMN deleted_by_name VARCHAR(190) NULL',
    'ALTER TABLE exams ADD COLUMN deleted_by_role VARCHAR(20) NULL',
    // Finer-grained proctoring categories (safe to re-run: MODIFY is idempotent)
    "ALTER TABLE violations MODIFY COLUMN type ENUM('tab_switch','fullscreen_exit','copy_attempt','focus_lost','camera_off','multiple_faces','face_missing','disqualified','second_chance','other') NOT NULL", // every MODIFY must list every type in use
    // Camera proctoring: violation snapshots may carry a camera frame
    // alongside the screen frame ("who was at the keyboard when it happened")
    'ALTER TABLE violations ADD COLUMN snapshot_camera MEDIUMTEXT NULL',
    // One-device-at-a-time sessions for candidates
    'ALTER TABLE users ADD COLUMN session_jti VARCHAR(32) NULL',
    // AI assistant: per-company opt-in (superadmin controls), and AI marking
    // suggestions stored per answer until an assessor approves them
    'ALTER TABLE companies ADD COLUMN ai_enabled TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE answers ADD COLUMN ai_score INT NULL',
    'ALTER TABLE answers ADD COLUMN ai_feedback TEXT NULL',
    // Exam review shares: a guest can be invited to review an exam's
    // questions before it runs, optionally commenting or editing
    'ALTER TABLE guest_exams ADD COLUMN review TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE guest_exams ADD COLUMN can_comment TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE guest_exams ADD COLUMN can_edit TINYINT(1) NOT NULL DEFAULT 0',
    // Case studies: a 'section' question is a scenario stem whose sub-questions
    // (parent_id set) are the real, individually-marked exam questions.
    // Every MODIFY here re-runs on each start, so it must always list EVERY type
    // in use (a narrower list would truncate existing rows and stop the API).
    "ALTER TABLE questions MODIFY COLUMN type ENUM('mcq','multi','truefalse','fib','essay','section','code') NOT NULL DEFAULT 'mcq'",
    'ALTER TABLE questions ADD COLUMN parent_id INT NULL',
    // An essay with sub-questions (a, b, c ...) is stored like a case study: a stem
    // of type 'section' with its parts under it. stem_kind = 'essay' tells them apart.
    'ALTER TABLE questions ADD COLUMN stem_kind VARCHAR(12) NULL',
    // Attempt rescue: who restored a lost attempt, and when
    'ALTER TABLE attempts ADD COLUMN reopened_at DATETIME NULL',
    'ALTER TABLE attempts ADD COLUMN reopened_by INT NULL',
    // Item Bank v2: difficulty, tags, last-edited tracking
    "ALTER TABLE questions ADD COLUMN difficulty ENUM('easy','medium','hard') NOT NULL DEFAULT 'medium'",
    'ALTER TABLE questions ADD COLUMN tags JSON NULL',
    'ALTER TABLE questions ADD COLUMN updated_at DATETIME NULL',
    'ALTER TABLE questions ADD COLUMN updated_by INT NULL',
    // Psychometric assessments: per-company opt-in (superadmin controls)
    'ALTER TABLE companies ADD COLUMN psychometric_enabled TINYINT(1) NOT NULL DEFAULT 0',
    // Message shown to candidates in a modal right after they submit
    'ALTER TABLE companies ADD COLUMN end_message TEXT NULL',
    'ALTER TABLE companies ADD COLUMN talent_end_message TEXT NULL',
    // Psychometric: participant may view their own report; assessor comments
    'ALTER TABLE psychometric_invites ADD COLUMN share_report TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE psychometric_results ADD COLUMN notes TEXT NULL',
    'ALTER TABLE psychometric_invites ADD COLUMN reminded_at DATETIME NULL',
    // Surveys: per-company opt-in (superadmin controls)
    'ALTER TABLE companies ADD COLUMN surveys_enabled TINYINT(1) NOT NULL DEFAULT 0',
    // Survey templates maintained by the superadmin (company_id NULL, never sent)
    'ALTER TABLE surveys ADD COLUMN is_template TINYINT(1) NOT NULL DEFAULT 0',
    // Soft delete for surveys and Talent Insights assessments: kept with who
    // deleted them, restorable or purged from the superadmin Deleted tab
    'ALTER TABLE surveys ADD COLUMN deleted_at DATETIME NULL',
    'ALTER TABLE surveys ADD COLUMN deleted_by INT NULL',
    'ALTER TABLE surveys ADD COLUMN deleted_by_name VARCHAR(190) NULL',
    'ALTER TABLE surveys ADD COLUMN deleted_by_role VARCHAR(20) NULL',
    'ALTER TABLE psychometric_tests ADD COLUMN deleted_at DATETIME NULL',
    'ALTER TABLE psychometric_tests ADD COLUMN deleted_by INT NULL',
    'ALTER TABLE psychometric_tests ADD COLUMN deleted_by_name VARCHAR(190) NULL',
    'ALTER TABLE psychometric_tests ADD COLUMN deleted_by_role VARCHAR(20) NULL',
    // Standard instruments: superadmin-owned (company_id NULL), versioned and
    // frozen once published, with norm groups and norm tables
    'ALTER TABLE psychometric_tests MODIFY COLUMN company_id INT NULL',
    'ALTER TABLE psychometric_tests ADD COLUMN is_standard TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE psychometric_tests ADD COLUMN version INT NOT NULL DEFAULT 1',
    'ALTER TABLE psychometric_tests ADD COLUMN locked_at DATETIME NULL',
    'ALTER TABLE psychometric_invites ADD COLUMN norm_group_id INT NULL',
    `CREATE TABLE IF NOT EXISTS psychometric_norm_groups (
      id INT AUTO_INCREMENT PRIMARY KEY,
      test_id INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      description VARCHAR(255) NULL,
      position INT NOT NULL DEFAULT 0,
      active TINYINT(1) NOT NULL DEFAULT 0,
      provisional TINYINT(1) NOT NULL DEFAULT 0,
      n_last INT NOT NULL DEFAULT 0,
      computed_at DATETIME NULL,
      FOREIGN KEY (test_id) REFERENCES psychometric_tests(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_norms (
      id INT AUTO_INCREMENT PRIMARY KEY,
      test_id INT NOT NULL,
      norm_group_id INT NOT NULL,
      dimension_id INT NOT NULL,
      n INT NOT NULL DEFAULT 0,
      mean DECIMAL(6,3) NULL,
      sd DECIMAL(6,3) NULL,
      dist JSON NULL,
      computed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (test_id) REFERENCES psychometric_tests(id) ON DELETE CASCADE,
      FOREIGN KEY (norm_group_id) REFERENCES psychometric_norm_groups(id) ON DELETE CASCADE,
      FOREIGN KEY (dimension_id) REFERENCES psychometric_dimensions(id) ON DELETE CASCADE
    )`,
    // Interviews: per-company opt-in (superadmin controls)
    'ALTER TABLE companies ADD COLUMN interviews_enabled TINYINT(1) NOT NULL DEFAULT 0',
    // Interview scheduling: an opens/closes window (closes is the hard cut-off)
    // and timed questions, each candidate's clock starting when they press Start
    'ALTER TABLE interviews ADD COLUMN opens_at DATETIME NULL',
    'ALTER TABLE interviews ADD COLUMN timed TINYINT(1) NOT NULL DEFAULT 0',
    // Intelligent interviews: the job description drives question generation and
    // AI evaluation; competencies carry percentage weights; the 1-5 rating scale
    // is stored per interview so AI and humans score against the same anchors
    'ALTER TABLE interviews ADD COLUMN job_title VARCHAR(190) NULL',
    'ALTER TABLE interviews ADD COLUMN department VARCHAR(120) NULL',
    'ALTER TABLE interviews ADD COLUMN job_description MEDIUMTEXT NULL',
    'ALTER TABLE interviews ADD COLUMN jd_analysis JSON NULL',
    'ALTER TABLE interviews ADD COLUMN jd_analyzed_at DATETIME NULL',
    'ALTER TABLE interviews ADD COLUMN jd_model VARCHAR(80) NULL',
    'ALTER TABLE interviews ADD COLUMN scale_labels JSON NULL',
    'ALTER TABLE interviews ADD COLUMN require_competency_feedback TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE interviews ADD COLUMN show_weights TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE interview_competencies ADD COLUMN weight INT NULL',
    'ALTER TABLE interview_scorecards ADD COLUMN competency_notes JSON NULL',
    // Interview proctoring: the camera is required by default (admins can relax
    // it per interview); presence for the live wall; still frames and integrity
    // events are kept as evidence for the reviewer. No video is ever recorded.
    'ALTER TABLE interviews ADD COLUMN require_camera TINYINT(1) NOT NULL DEFAULT 1',
    'ALTER TABLE interview_invites ADD COLUMN last_seen_at DATETIME NULL',
    'ALTER TABLE interview_invites ADD COLUMN current_question_id INT NULL',
    'ALTER TABLE interview_invites ADD COLUMN camera_ok TINYINT(1) NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS interview_frames (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invite_id INT NOT NULL,
      question_id INT NULL,
      image MEDIUMTEXT NOT NULL,
      taken_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_interview_frames_invite (invite_id),
      FOREIGN KEY (invite_id) REFERENCES interview_invites(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS interview_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invite_id INT NOT NULL,
      type ENUM('camera_denied','camera_off','face_missing','multiple_faces','tab_switch','focus_lost','fullscreen_exit','other') NOT NULL DEFAULT 'other',
      detail VARCHAR(255) NULL,
      snapshot MEDIUMTEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_interview_events_invite (invite_id),
      FOREIGN KEY (invite_id) REFERENCES interview_invites(id) ON DELETE CASCADE
    )`,
    // Face-check events (idempotent MODIFY, keeps databases created before them in step)
    "ALTER TABLE interview_events MODIFY COLUMN type ENUM('camera_denied','camera_off','face_missing','multiple_faces','tab_switch','focus_lost','fullscreen_exit','disqualified','second_chance','other') NOT NULL DEFAULT 'other'", // every MODIFY must list every type in use
    // Integrity rules (per interview) and disqualification / second chance (per invite)
    'ALTER TABLE interviews ADD COLUMN dq_tab_switch TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE interviews ADD COLUMN dq_multiple_faces TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE interviews ADD COLUMN dq_face_missing_limit INT NULL',
    "ALTER TABLE interview_invites MODIFY COLUMN status ENUM('sent','in_progress','submitted','reviewed','disqualified') NOT NULL DEFAULT 'sent'",
    'ALTER TABLE interview_invites ADD COLUMN disqualified_at DATETIME NULL',
    'ALTER TABLE interview_invites ADD COLUMN disqualify_reason VARCHAR(40) NULL',
    'ALTER TABLE interview_invites ADD COLUMN face_strikes INT NOT NULL DEFAULT 0',
    'ALTER TABLE interview_invites ADD COLUMN second_chances INT NOT NULL DEFAULT 0',
    'ALTER TABLE interview_invites ADD COLUMN second_chance_by VARCHAR(190) NULL',
    'ALTER TABLE interview_invites ADD COLUMN second_chance_at DATETIME NULL',
    // Name of the uploaded job-description file (its text is stored in job_description)
    'ALTER TABLE interviews ADD COLUMN jd_file_name VARCHAR(190) NULL',
    // Appeals (v3.1): a candidate disputes the marks of one attempt through the
    // company's appeal form (or the built-in default); staff reply, record a
    // decision and may change marks on the marking page; the AI can draft a hint.
    'ALTER TABLE exams ADD COLUMN appeals_enabled TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE exams ADD COLUMN appeals_days INT NOT NULL DEFAULT 7',
    // Exam feedback (one-way survey shown after submitting; results as charts)
    'ALTER TABLE exams ADD COLUMN feedback_survey_id INT NULL',
    // Feedback is the organisation's evaluation: candidates never see it again once answered
    'UPDATE surveys s JOIN exams e ON e.feedback_survey_id = s.id SET s.keep_visible = 0 WHERE s.keep_visible = 1',
    'ALTER TABLE companies ADD COLUMN appeals_ai TINYINT(1) NOT NULL DEFAULT 1',
    // Exam access rules (Settings → Access), company-wide. Camera stays mandatory by default.
    'ALTER TABLE companies ADD COLUMN exam_dq_tab_switch TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE companies ADD COLUMN exam_camera_required TINYINT(1) NOT NULL DEFAULT 1',
    'ALTER TABLE companies ADD COLUMN exam_dq_multiple_faces TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE companies ADD COLUMN exam_dq_face_missing_limit INT NULL',
    "ALTER TABLE attempts MODIFY COLUMN status ENUM('in_progress','grace','submitted','marked','disqualified') NOT NULL DEFAULT 'in_progress'",
    'ALTER TABLE attempts ADD COLUMN disqualified_at DATETIME NULL',
    'ALTER TABLE attempts ADD COLUMN disqualify_reason VARCHAR(40) NULL',
    'ALTER TABLE attempts ADD COLUMN face_strikes INT NOT NULL DEFAULT 0',
    'ALTER TABLE attempts ADD COLUMN remaining_sec INT NULL',
    'ALTER TABLE attempts ADD COLUMN second_chances INT NOT NULL DEFAULT 0',
    'ALTER TABLE attempts ADD COLUMN second_chance_by VARCHAR(190) NULL',
    'ALTER TABLE attempts ADD COLUMN second_chance_at DATETIME NULL',
    // Careers add-on: public pages per company (/c/<slug>/jobs, /c/<slug>/talent), positions, applicants (CVs on disk)
    'ALTER TABLE companies ADD COLUMN slug VARCHAR(40) NULL UNIQUE',
    'ALTER TABLE companies ADD COLUMN careers_enabled TINYINT(1) NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS career_pages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      kind ENUM('jobs','talent') NOT NULL,
      published TINYINT(1) NOT NULL DEFAULT 0,
      title VARCHAR(120) NOT NULL,
      intro TEXT NULL,
      logo MEDIUMTEXT NULL,
      background MEDIUMTEXT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_company_kind (company_id, kind)
    )`,
    `CREATE TABLE IF NOT EXISTS jobs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      title VARCHAR(150) NOT NULL,
      department VARCHAR(100) NULL,
      location VARCHAR(100) NULL,
      employment_type VARCHAR(60) NULL,
      description TEXT NULL,
      closes_at DATE NULL,
      status ENUM('draft','published','closed') NOT NULL DEFAULT 'draft',
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      INDEX idx_company_status (company_id, status)
    )`,
    `CREATE TABLE IF NOT EXISTS applicants (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      job_id INT NULL,
      source ENUM('job','talent') NOT NULL DEFAULT 'job',
      name VARCHAR(120) NOT NULL,
      email VARCHAR(190) NOT NULL,
      phone VARCHAR(40) NULL,
      cover_note TEXT NULL,
      cv_path VARCHAR(255) NULL,
      cv_name VARCHAR(150) NULL,
      cv_ext VARCHAR(8) NULL,
      cv_size INT NULL,
      cv_text MEDIUMTEXT NULL,
      status ENUM('new','shortlisted','rejected','hired') NOT NULL DEFAULT 'new',
      note TEXT NULL,
      candidate_user_id INT NULL,
      consent_at DATETIME NULL,
      ip VARCHAR(64) NULL,
      applied_at DATETIME NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_company_job (company_id, job_id),
      INDEX idx_company_email (company_id, email)
    )`,
    // Careers site: design draft/live (JSON), application form (JSON), per-page publish flags
    `CREATE TABLE IF NOT EXISTS career_site (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL UNIQUE,
      draft MEDIUMTEXT NULL,
      live MEDIUMTEXT NULL,
      form MEDIUMTEXT NULL,
      jobs_published TINYINT(1) NOT NULL DEFAULT 0,
      talent_published TINYINT(1) NOT NULL DEFAULT 0,
      published_at DATETIME NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    'ALTER TABLE applicants ADD COLUMN answers MEDIUMTEXT NULL',
    // The talent pool's own questions; NULL = the same form as the positions
    'ALTER TABLE career_site ADD COLUMN talent_form MEDIUMTEXT NULL',
    // Careers → Clients: employers you recruit for; every position belongs to one
    `CREATE TABLE IF NOT EXISTS clients (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      name VARCHAR(150) NOT NULL,
      logo MEDIUMTEXT NULL,
      description TEXT NULL,
      website VARCHAR(300) NULL,
      industry VARCHAR(100) NULL,
      location VARCHAR(150) NULL,
      address VARCHAR(300) NULL,
      stage ENUM('prospect','active','inactive') NOT NULL DEFAULT 'active',
      is_default TINYINT(1) NOT NULL DEFAULT 0,
      owner_id INT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      INDEX idx_client_company (company_id)
    )`,
    `CREATE TABLE IF NOT EXISTS client_contacts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      client_id INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      title VARCHAR(120) NULL,
      email VARCHAR(190) NULL,
      phone VARCHAR(40) NULL,
      is_primary TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_contact_client (client_id)
    )`,
    'ALTER TABLE jobs ADD COLUMN client_id INT NULL',
    // Recruitment pipeline: stages per company, one stage per applicant, a history of moves
    `CREATE TABLE IF NOT EXISTS pipeline_stages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      name VARCHAR(40) NOT NULL,
      kind ENUM('open','hired','rejected') NOT NULL DEFAULT 'open',
      position INT NOT NULL DEFAULT 0,
      color VARCHAR(7) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_stage_company (company_id, position)
    )`,
    `CREATE TABLE IF NOT EXISTS applicant_stage_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      applicant_id INT NOT NULL,
      from_stage_id INT NULL,
      to_stage_id INT NULL,
      by_user_id INT NULL,
      note VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_history_applicant (applicant_id)
    )`,
    'ALTER TABLE applicants ADD COLUMN stage_id INT NULL',
    'ALTER TABLE applicants ADD COLUMN stage_changed_at DATETIME NULL',
    'ALTER TABLE applicants ADD COLUMN drop_reason VARCHAR(200) NULL',
    'ALTER TABLE applicants ADD COLUMN files MEDIUMTEXT NULL',
    // Attachments shared with the client's guests: one row per shared file of an
    // applicant ('cv' or the application-form field key of an extra file)
    `CREATE TABLE IF NOT EXISTS applicant_file_shares (
      id INT AUTO_INCREMENT PRIMARY KEY,
      applicant_id INT NOT NULL,
      file_key VARCHAR(60) NOT NULL,
      shared_by INT NULL,
      shared_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_applicant_file_share (applicant_id, file_key),
      FOREIGN KEY (applicant_id) REFERENCES applicants(id) ON DELETE CASCADE
    )`,
    // Talent pool entries (no position) shared with a client's guests: one row per file and client
    `CREATE TABLE IF NOT EXISTS talent_shares (
      id INT AUTO_INCREMENT PRIMARY KEY,
      applicant_id INT NOT NULL,
      client_id INT NOT NULL,
      file_key VARCHAR(60) NOT NULL,
      shared_by INT NULL,
      shared_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_talent_share (applicant_id, client_id, file_key),
      FOREIGN KEY (applicant_id) REFERENCES applicants(id) ON DELETE CASCADE,
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
    )`,
    // Interview panel: extra interviewers invited to one interview. A staff
    // member on the panel sees that interview, joins its live room and fills a
    // scorecard even without the general interviews permission.
    `CREATE TABLE IF NOT EXISTS interview_panel (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interview_id INT NOT NULL,
      user_id INT NOT NULL,
      invited_by INT NULL,
      invited_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_interview_panel (interview_id, user_id),
      FOREIGN KEY (interview_id) REFERENCES interviews(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    // AI screening: match score (0..100) against the position, the review JSON (basics from the CV, strengths, gaps), its state
    'ALTER TABLE applicants ADD COLUMN ai_score TINYINT UNSIGNED NULL',
    'ALTER TABLE applicants ADD COLUMN ai_review MEDIUMTEXT NULL',
    "ALTER TABLE applicants ADD COLUMN ai_status VARCHAR(12) NULL",
    'ALTER TABLE applicants ADD COLUMN ai_scored_at DATETIME NULL',
    // Talent pool entries (job_id NULL) have a simple status of their own: new / contacted / archived
    "ALTER TABLE applicants ADD COLUMN talent_status VARCHAR(12) NOT NULL DEFAULT 'new'",
    // NULL = not set by an admin yet: Assessment and Interview create the candidate account on entry
    'ALTER TABLE pipeline_stages ADD COLUMN creates_account TINYINT(1) NULL',
    // Key pipeline stages (Settings → Career → Pipeline): the stage from which the client's guests see
    // candidates (default for new positions), the interview stage and the offer stage (summary counters)
    'ALTER TABLE pipeline_stages ADD COLUMN key_guests TINYINT(1) NULL',
    'ALTER TABLE pipeline_stages ADD COLUMN key_interview TINYINT(1) NULL',
    'ALTER TABLE pipeline_stages ADD COLUMN key_offer TINYINT(1) NULL',
    // Careers: the organisation's own drop reasons (Settings → Career → Drop reasons), on top of the built-in defaults
    `CREATE TABLE IF NOT EXISTS drop_reasons (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      label VARCHAR(120) NOT NULL,
      position INT NOT NULL DEFAULT 0,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_drop_reasons_company (company_id)
    )`,
    // Careers phase C: a position is shared with the client's guests from this stage onwards (NULL = not shared)
    'ALTER TABLE jobs ADD COLUMN guest_from_stage_id INT NULL',
    `CREATE TABLE IF NOT EXISTS client_guests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      client_id INT NOT NULL,
      user_id INT NOT NULL,
      see_names TINYINT(1) NOT NULL DEFAULT 1,
      see_stages TINYINT(1) NOT NULL DEFAULT 1,
      see_cvs TINYINT(1) NOT NULL DEFAULT 0,
      see_contacts TINYINT(1) NOT NULL DEFAULT 0,
      see_notes TINYINT(1) NOT NULL DEFAULT 0,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_client_guest (client_id, user_id),
      INDEX idx_client_guest_user (user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS client_files (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      client_id INT NOT NULL,
      name VARCHAR(150) NOT NULL,
      label VARCHAR(100) NULL,
      ext VARCHAR(8) NOT NULL,
      size INT NOT NULL DEFAULT 0,
      path VARCHAR(255) NOT NULL,
      uploaded_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_client_files (client_id)
    )`,
    `CREATE TABLE IF NOT EXISTS appeal_forms (
      company_id INT PRIMARY KEY,
      fields JSON NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      updated_by INT NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS appeals (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      exam_id INT NOT NULL,
      attempt_id INT NOT NULL,
      candidate_id INT NOT NULL,
      form JSON NOT NULL,
      answers JSON NOT NULL,
      question_ids JSON NULL,
      status ENUM('open','answered','closed') NOT NULL DEFAULT 'open',
      decision ENUM('upheld','partly','rejected') NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      answered_at DATETIME NULL,
      closed_at DATETIME NULL,
      closed_by INT NULL,
      ai_summary JSON NULL,
      ai_recommendation VARCHAR(20) NULL,
      ai_reply TEXT NULL,
      ai_at DATETIME NULL,
      ai_error VARCHAR(255) NULL,
      UNIQUE KEY uq_appeal_attempt (attempt_id),
      INDEX idx_appeals_exam (exam_id, status),
      INDEX idx_appeals_candidate (candidate_id),
      FOREIGN KEY (attempt_id) REFERENCES attempts(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS appeal_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      appeal_id INT NOT NULL,
      author_id INT NULL,
      author_name VARCHAR(190) NULL,
      author_role ENUM('candidate','staff') NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_appeal_messages (appeal_id),
      FOREIGN KEY (appeal_id) REFERENCES appeals(id) ON DELETE CASCADE
    )`,
    // Automatic AI marking (v3.1): written answers are marked by the AI as soon
    // as an attempt is finalized (per exam, default on); results stay unreleased
    // until an assessor or admin approves the marks (or re-marks and finalizes).
    'ALTER TABLE exams ADD COLUMN ai_auto_mark TINYINT(1) NOT NULL DEFAULT 1',
    'ALTER TABLE attempts ADD COLUMN ai_marked_at DATETIME NULL',
    'ALTER TABLE attempts ADD COLUMN ai_auto_error VARCHAR(255) NULL',
    'ALTER TABLE attempts ADD COLUMN marks_approved_at DATETIME NULL',
    'ALTER TABLE attempts ADD COLUMN marks_approved_by INT NULL',
    'ALTER TABLE attempts ADD COLUMN marks_approved_by_name VARCHAR(190) NULL',
    // Code questions (v3.1): the program runs in the candidate's browser against
    // tests kept in code_config; the browser's outputs are graded server-side
    // and kept per answer in code_results (the code itself is the answer body).
    // (the 'code' type is added to the ENUM in the earlier MODIFY above)
    'ALTER TABLE questions ADD COLUMN code_config JSON NULL',
    'ALTER TABLE answers ADD COLUMN code_results JSON NULL',
    // Interview questions are versioned by answers: each answer keeps the wording
    // it was given to, and a question that already has answers is retired
    // (hidden from new candidates) instead of deleted.
    'ALTER TABLE interview_answers ADD COLUMN prompt_snapshot TEXT NULL',
    'ALTER TABLE interview_questions ADD COLUMN retired_at DATETIME NULL',
    // Live messages: staff -> candidates sitting an exam (kind=exam, recipient =
    // attempt) or an interview (kind=interview, recipient = invite). target_id
    // NULL = everyone sitting at send time (+ later starters when include_late).
    // One receipt per recipient records shown / OK / auto-dismissed.
    `CREATE TABLE IF NOT EXISTS live_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      kind ENUM('exam','interview') NOT NULL,
      context_id INT NOT NULL,
      target_id INT NULL,
      include_late TINYINT(1) NOT NULL DEFAULT 0,
      body VARCHAR(1000) NOT NULL,
      sender_id INT NULL,
      sender_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_live_messages_ctx (kind, context_id, created_at)
    )`,
    `CREATE TABLE IF NOT EXISTS live_message_receipts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      message_id INT NOT NULL,
      recipient_id INT NOT NULL,
      delivered_at DATETIME NULL,
      acked_at DATETIME NULL,
      dismissed_at DATETIME NULL,
      UNIQUE KEY uq_live_message_receipt (message_id, recipient_id),
      INDEX idx_live_message_receipts_recipient (recipient_id),
      FOREIGN KEY (message_id) REFERENCES live_messages(id) ON DELETE CASCADE
    )`,
    // Intelligent report (v3.2): cached AI commentary per scope (exam_id 0 = whole
    // organisation), period and language; regenerated only when the facts change
    `CREATE TABLE IF NOT EXISTS report_commentaries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      exam_id INT NOT NULL DEFAULT 0,
      range_key VARCHAR(30) NOT NULL DEFAULT '|',
      lang VARCHAR(5) NOT NULL DEFAULT 'en',
      facts_hash CHAR(40) NOT NULL,
      content JSON NOT NULL,
      model VARCHAR(80) NULL,
      created_by INT NULL,
      created_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_report_commentary (company_id, exam_id, range_key, lang),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    // Interview attendance (v3.3): how candidates attend. 'anytime' = within the
    // opens/closes window (default); 'session' = everyone starts together at
    // opens_at (AI: timed questions, closing derived; live: one meeting);
    // 'slots' = each candidate books one of the published slots, which becomes
    // their personal window (AI) or their meeting time (live).
    "ALTER TABLE interviews ADD COLUMN attendance ENUM('anytime','session','slots') NOT NULL DEFAULT 'anytime'",
    "UPDATE interviews SET attendance = 'session' WHERE timed = 1 AND attendance = 'anytime'",
    'ALTER TABLE interviews ADD COLUMN meeting_url VARCHAR(500) NULL',
    'ALTER TABLE interviews ADD COLUMN booking_cutoff_hours INT NOT NULL DEFAULT 24',
    `CREATE TABLE IF NOT EXISTS interview_slots (
      id INT AUTO_INCREMENT PRIMARY KEY,
      interview_id INT NOT NULL,
      starts_at DATETIME NOT NULL,
      ends_at DATETIME NOT NULL,
      capacity INT NOT NULL DEFAULT 1,
      meeting_url VARCHAR(500) NULL,
      label VARCHAR(120) NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_interview_slots (interview_id, starts_at),
      FOREIGN KEY (interview_id) REFERENCES interviews(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE interview_invites ADD COLUMN slot_id INT NULL',
    'ALTER TABLE interview_invites ADD COLUMN booked_at DATETIME NULL',
    // AI assistant of live interviews: what is said in the room is transcribed
    // (text only, the audio is never stored), the AI suggests scores and
    // follow-up questions to the interviewers, and writes a report at the end.
    'ALTER TABLE interviews ADD COLUMN ai_assist TINYINT(1) NOT NULL DEFAULT 1',
    'ALTER TABLE interviews ADD COLUMN assist_language VARCHAR(8) NULL',
    `CREATE TABLE IF NOT EXISTS interview_transcript (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      invite_id INT NOT NULL,
      role ENUM('candidate','interviewer') NOT NULL,
      user_id INT NULL,
      speaker VARCHAR(190) NULL,
      question_id INT NULL,
      body TEXT NOT NULL,
      spoken_at DATETIME(3) NOT NULL,
      duration_ms INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_interview_transcript (invite_id, spoken_at),
      FOREIGN KEY (invite_id) REFERENCES interview_invites(id) ON DELETE CASCADE
    )`,
    // live = the latest suggestions shown in the room; report = the long report written at the end
    `CREATE TABLE IF NOT EXISTS interview_assist (
      invite_id INT PRIMARY KEY,
      live JSON NULL,
      live_at DATETIME NULL,
      live_upto BIGINT NULL,
      report JSON NULL,
      report_model VARCHAR(80) NULL,
      report_at DATETIME NULL,
      report_error VARCHAR(255) NULL,
      FOREIGN KEY (invite_id) REFERENCES interview_invites(id) ON DELETE CASCADE
    )`,
    // Documents to sign (e-signature): a PDF, its signers in order ("levels"), the
    // fields each signer fills in, and a log of everything that happened to it.
    'ALTER TABLE companies ADD COLUMN documents_enabled TINYINT(1) NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS sign_documents (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      title VARCHAR(190) NOT NULL,
      message TEXT NULL,
      file_path VARCHAR(255) NOT NULL,
      file_name VARCHAR(190) NOT NULL,
      file_size INT NOT NULL DEFAULT 0,
      file_hash CHAR(64) NOT NULL,
      page_count INT NOT NULL DEFAULT 1,
      status ENUM('draft','sent','completed','declined','cancelled') NOT NULL DEFAULT 'draft',
      current_level INT NULL,
      signed_path VARCHAR(255) NULL,
      signed_hash CHAR(64) NULL,
      created_by INT NULL,
      created_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      sent_at DATETIME NULL,
      completed_at DATETIME NULL,
      deleted_at DATETIME NULL,
      INDEX idx_sign_documents_company (company_id, status)
    )`,
    `CREATE TABLE IF NOT EXISTS sign_signers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      document_id INT NOT NULL,
      level INT NOT NULL DEFAULT 1,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(190) NOT NULL,
      user_id INT NULL,
      token CHAR(48) NOT NULL UNIQUE,
      status ENUM('pending','notified','signed','declined') NOT NULL DEFAULT 'pending',
      code_hash CHAR(64) NULL,
      code_expires_at DATETIME NULL,
      code_sent_at DATETIME NULL,
      code_attempts INT NOT NULL DEFAULT 0,
      verified_by VARCHAR(20) NULL,
      notified_at DATETIME NULL,
      reminded_at DATETIME NULL,
      viewed_at DATETIME NULL,
      signed_at DATETIME NULL,
      declined_at DATETIME NULL,
      decline_reason VARCHAR(500) NULL,
      signature MEDIUMTEXT NULL,
      initials MEDIUMTEXT NULL,
      ip VARCHAR(64) NULL,
      user_agent VARCHAR(255) NULL,
      INDEX idx_sign_signers_user (user_id),
      INDEX idx_sign_signers_email (email),
      FOREIGN KEY (document_id) REFERENCES sign_documents(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sign_fields (
      id INT AUTO_INCREMENT PRIMARY KEY,
      document_id INT NOT NULL,
      signer_id INT NOT NULL,
      type ENUM('signature','initials','name','date','text') NOT NULL,
      page INT NOT NULL,
      x DECIMAL(7,5) NOT NULL,
      y DECIMAL(7,5) NOT NULL,
      w DECIMAL(7,5) NOT NULL,
      h DECIMAL(7,5) NOT NULL,
      required TINYINT(1) NOT NULL DEFAULT 1,
      label VARCHAR(80) NULL,
      value TEXT NULL,
      FOREIGN KEY (document_id) REFERENCES sign_documents(id) ON DELETE CASCADE,
      FOREIGN KEY (signer_id) REFERENCES sign_signers(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sign_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      document_id INT NOT NULL,
      signer_id INT NULL,
      kind VARCHAR(30) NOT NULL,
      detail VARCHAR(300) NULL,
      actor VARCHAR(190) NULL,
      ip VARCHAR(64) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (document_id) REFERENCES sign_documents(id) ON DELETE CASCADE
    )`,
    // Document templates: the same kind of document sent again and again. A template keeps
    // the file, the signers as roles ("Client", "Employee") and where their fields go.
    'ALTER TABLE sign_documents ADD COLUMN is_template TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE sign_documents ADD COLUMN from_template_id INT NULL',
    'ALTER TABLE sign_signers ADD COLUMN role VARCHAR(80) NULL',
    // Notification choices of each person (Settings -> Notifications): only what differs from the defaults
    'ALTER TABLE users ADD COLUMN notify_prefs JSON NULL',
    // Offers: a text field of a document can be filled in by the sender (candidate name, position, salary, start date)
    'ALTER TABLE sign_fields ADD COLUMN fill VARCHAR(20) NULL',
    // Settings -> Notifications (admins): email an applicant when they move to another pipeline stage
    'ALTER TABLE companies ADD COLUMN notify_stage_change TINYINT(1) NOT NULL DEFAULT 0',
    // What recruiters keep on a candidate themselves (owner, vendor, rating, start / probation / leave dates)
    'ALTER TABLE applicants ADD COLUMN record JSON NULL',
    // A position's offer letter: sent by itself when a candidate enters the Offer stage
    // A client's guest follows every position of the client (NULL) or only the listed ones
    'ALTER TABLE client_guests ADD COLUMN job_ids JSON NULL',
    // Settings -> Notifications (admins): send the offer letter / the contract by itself (on unless switched off)
    'ALTER TABLE companies ADD COLUMN auto_offer TINYINT(1) NOT NULL DEFAULT 1',
    'ALTER TABLE companies ADD COLUMN auto_contract TINYINT(1) NOT NULL DEFAULT 1',
    // How the organisation recruits, set by the superadmin: 'agency' (for clients) or 'own' (for itself)
    "ALTER TABLE companies ADD COLUMN hiring_mode VARCHAR(10) NOT NULL DEFAULT 'agency'",
    // A document template can belong to a client, as its offer letter or its contract
    'ALTER TABLE sign_documents ADD COLUMN client_id INT NULL',
    'ALTER TABLE sign_documents ADD COLUMN template_kind VARCHAR(20) NULL',
    'ALTER TABLE jobs ADD COLUMN offer_template_id INT NULL',
    'ALTER TABLE jobs ADD COLUMN offer_salary VARCHAR(120) NULL',
    'ALTER TABLE jobs ADD COLUMN offer_signer_id INT NULL',
    `CREATE TABLE IF NOT EXISTS offers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      applicant_id INT NOT NULL,
      job_id INT NULL,
      document_id INT NOT NULL,
      template_id INT NULL,
      salary VARCHAR(120) NULL,
      start_date DATE NULL,
      created_by INT NULL,
      created_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_offer_document (document_id),
      INDEX idx_offer_applicant (applicant_id),
      INDEX idx_offer_job (job_id),
      FOREIGN KEY (applicant_id) REFERENCES applicants(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES sign_documents(id) ON DELETE CASCADE
    )`,
    // An offers row is an offer letter or a contract (sent at the Hired stage)
    "ALTER TABLE offers ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'offer'",
    // ---- People (HRIS): employees, their employer, organisation structure and documents
    'ALTER TABLE companies ADD COLUMN people_enabled TINYINT(1) NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS departments (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, name VARCHAR(120) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_department_company (company_id)
    )`,
    `CREATE TABLE IF NOT EXISTS branches (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, name VARCHAR(120) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_branch_company (company_id)
    )`,
    `CREATE TABLE IF NOT EXISTS employees (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      client_id INT NULL,
      user_id INT NULL,
      applicant_id INT NULL,
      employee_no VARCHAR(30) NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'inactive',
      first_name VARCHAR(80) NOT NULL,
      last_name VARCHAR(80) NOT NULL,
      email VARCHAR(190) NOT NULL,
      phone VARCHAR(40) NULL,
      job_title VARCHAR(120) NULL,
      department_id INT NULL,
      branch_id INT NULL,
      supervisor_id INT NULL,
      joining_date DATE NULL,
      personal JSON NULL,
      identification JSON NULL,
      work JSON NULL,
      payment JSON NULL,
      signature MEDIUMTEXT NULL,
      photo MEDIUMTEXT NULL,
      invited_at DATETIME NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at DATETIME NULL,
      INDEX idx_employee_company (company_id, status),
      INDEX idx_employee_user (user_id),
      INDEX idx_employee_email (company_id, email)
    )`,
    `CREATE TABLE IF NOT EXISTS employee_folders (
      id INT AUTO_INCREMENT PRIMARY KEY, employee_id INT NOT NULL, name VARCHAR(80) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_folder_employee (employee_id),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS employee_files (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id INT NOT NULL,
      folder_id INT NULL,
      name VARCHAR(190) NOT NULL,
      path VARCHAR(255) NOT NULL,
      ext VARCHAR(8) NOT NULL,
      size INT NOT NULL DEFAULT 0,
      source VARCHAR(20) NOT NULL DEFAULT 'upload',
      uploaded_by INT NULL,
      uploaded_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_file_employee (employee_id),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    // ---- Leave (People, phase 2)
    'ALTER TABLE companies ADD COLUMN leave_settings JSON NULL',
    `CREATE TABLE IF NOT EXISTS leave_types (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, name VARCHAR(80) NOT NULL,
      accrual VARCHAR(10) NOT NULL DEFAULT 'constant', employee_group VARCHAR(12) NOT NULL DEFAULT 'all',
      days DECIMAL(6,2) NOT NULL DEFAULT 0, frequency VARCHAR(6) NOT NULL DEFAULT 'year',
      carry_over TINYINT(1) NOT NULL DEFAULT 0, needs_attachment TINYINT(1) NOT NULL DEFAULT 0, active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_leave_type_company (company_id)
    )`,
    `CREATE TABLE IF NOT EXISTS leave_holidays (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, day DATE NOT NULL, name VARCHAR(120) NOT NULL,
      UNIQUE KEY uq_leave_holiday (company_id, day)
    )`,
    `CREATE TABLE IF NOT EXISTS leave_approvers (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, kind VARCHAR(12) NOT NULL DEFAULT 'person', approver_id INT NULL,
      scope VARCHAR(12) NOT NULL DEFAULT 'company', scope_ids JSON NULL, step INT NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_leave_approver_company (company_id)
    )`,
    `CREATE TABLE IF NOT EXISTS leave_entries (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, employee_id INT NOT NULL, type_id INT NOT NULL, year INT NOT NULL,
      kind VARCHAR(10) NOT NULL, days DECIMAL(6,2) NOT NULL DEFAULT 0, recurring TINYINT(1) NOT NULL DEFAULT 0, expires_on DATE NULL,
      reason VARCHAR(300) NULL, created_by INT NULL, created_by_name VARCHAR(190) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_leave_entry (company_id, employee_id, year),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS leave_requests (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, employee_id INT NOT NULL, type_id INT NOT NULL,
      start_date DATE NOT NULL, end_date DATE NOT NULL, half_day TINYINT(1) NOT NULL DEFAULT 0, days DECIMAL(6,2) NOT NULL,
      backup_id INT NULL, reason VARCHAR(1000) NULL, attachment_path VARCHAR(255) NULL, attachment_name VARCHAR(190) NULL, attachment_ext VARCHAR(8) NULL,
      status VARCHAR(10) NOT NULL DEFAULT 'pending', chain JSON NULL, current_step INT NOT NULL DEFAULT 1,
      requested_by INT NULL, requested_by_name VARCHAR(190) NULL, source VARCHAR(10) NOT NULL DEFAULT 'request',
      decided_by_name VARCHAR(190) NULL, decided_at DATETIME NULL, decline_reason VARCHAR(500) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_leave_request (company_id, status), INDEX idx_leave_request_employee (employee_id, start_date),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    // Leave: a colour and an icon per type; when the reminder of an upcoming leave was sent
    "ALTER TABLE leave_types ADD COLUMN color VARCHAR(9) NULL",
    "ALTER TABLE leave_types ADD COLUMN icon VARCHAR(20) NULL",
    'ALTER TABLE leave_requests ADD COLUMN reminded_at DATETIME NULL',
    // Audit fixes: carried days are written once per employee, type and year (a unique key, so two requests at once cannot double them);
    // an account closed by an employee status is remembered, so only that closing is undone
    'ALTER TABLE leave_entries ADD COLUMN carry_key VARCHAR(60) NULL',
    'ALTER TABLE leave_entries ADD UNIQUE KEY uq_leave_carry (carry_key)',
    'ALTER TABLE employees ADD COLUMN access_closed TINYINT(1) NOT NULL DEFAULT 0',
    // Why an email could not be sent (shown to the superadmin under Email)
    'ALTER TABLE mail_outbox ADD COLUMN error VARCHAR(300) NULL',
    // The Approve / Decline / View details buttons of the leave approval email: one private link per approver and request
    `CREATE TABLE IF NOT EXISTS leave_action_tokens (
      id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL, request_id INT NOT NULL, employee_id INT NOT NULL,
      expires_at DATETIME NOT NULL, used_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_leave_token (token_hash), INDEX idx_leave_token_request (request_id),
      FOREIGN KEY (request_id) REFERENCES leave_requests(id) ON DELETE CASCADE
    )`,
    // Organisations use the platform's psychometric assessments; making their own is a per-organisation exception
    'ALTER TABLE companies ADD COLUMN psych_own_tests TINYINT(1) NOT NULL DEFAULT 0',
    // A stage may ask for something to be assigned on entry: 'exam' or 'psychometric'
    'ALTER TABLE pipeline_stages ADD COLUMN assigns VARCHAR(16) NULL',
    'ALTER TABLE companies ADD COLUMN psych_stage_seeded TINYINT(1) NOT NULL DEFAULT 0',
    // Paid psychometric assessments: a price per taker (RWF), and the organisation's request to use one
    'ALTER TABLE psychometric_tests ADD COLUMN price INT NOT NULL DEFAULT 0',
    `CREATE TABLE IF NOT EXISTS psychometric_requests (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      test_id INT NOT NULL,
      requested_by INT NULL,
      starts_on DATE NOT NULL,
      ends_on DATE NOT NULL,
      norm_group_id INT NULL,
      unit_price INT NOT NULL,
      takers INT NOT NULL,
      amount INT NOT NULL,
      paid_confirmed TINYINT(1) NOT NULL DEFAULT 0,
      payment_ref VARCHAR(190) NULL,
      status ENUM('pending','approved','declined') NOT NULL DEFAULT 'pending',
      token VARCHAR(64) NOT NULL,
      decided_by INT NULL,
      decided_by_name VARCHAR(190) NULL,
      decided_at DATETIME NULL,
      decline_reason VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_psych_request_token (token), INDEX idx_psych_request_company (company_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (test_id) REFERENCES psychometric_tests(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS psychometric_request_takers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      request_id INT NOT NULL,
      candidate_id INT NOT NULL,
      UNIQUE KEY uq_psych_request_taker (request_id, candidate_id),
      FOREIGN KEY (request_id) REFERENCES psychometric_requests(id) ON DELETE CASCADE,
      FOREIGN KEY (candidate_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE psychometric_invites ADD COLUMN opens_on DATE NULL',
    'ALTER TABLE psychometric_invites ADD COLUMN closes_on DATE NULL',
    'ALTER TABLE psychometric_invites ADD COLUMN request_id INT NULL',
    // Plans: a named bundle of module switches. Documents may be limited to recruitment (offers and contracts).
    'ALTER TABLE companies ADD COLUMN plan VARCHAR(16) NULL',
    "ALTER TABLE companies ADD COLUMN documents_scope VARCHAR(16) NOT NULL DEFAULT 'full'",
    // The platform owner who sent a document while working in an organisation in support mode
    'ALTER TABLE sign_documents ADD COLUMN sent_by_support INT NULL',
    // The language of emails to people who have no account in the organisation (outside signers, new applicants)
    "ALTER TABLE companies ADD COLUMN language VARCHAR(2) NOT NULL DEFAULT 'en'",
    // Leave plans: leave someone intends to take. Not a request: no approval, no days taken.
    `CREATE TABLE IF NOT EXISTS leave_plans (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      employee_id INT NOT NULL,
      type_id INT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      note VARCHAR(300) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_leave_plan_company (company_id, start_date), INDEX idx_leave_plan_employee (employee_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    // the planner is asked once, shortly before the planned leave, to request it or cancel it (a private link)
    'ALTER TABLE leave_plans ADD COLUMN reminded_at DATETIME NULL',
    'ALTER TABLE leave_plans ADD COLUMN token_hash VARCHAR(64) NULL',
    'ALTER TABLE leave_plans ADD INDEX idx_leave_plan_token (token_hash)',
    // a taker whose account was made for this request (someone outside the system): welcomed on approval, removed if it is declined
    'ALTER TABLE psychometric_request_takers ADD COLUMN created_account TINYINT(1) NOT NULL DEFAULT 0',
    // a stage may email the candidate when they are dropped from it (moved from it to the rejected stage)
    'ALTER TABLE pipeline_stages ADD COLUMN notify_drop TINYINT(1) NULL',
    // The organisation's own emails, and the ones each stage sends (on entering it, on being dropped from it)
    `CREATE TABLE IF NOT EXISTS email_templates (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      subject VARCHAR(200) NOT NULL,
      body TEXT NOT NULL,
      created_by INT NULL,
      created_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NULL,
      INDEX idx_email_template_company (company_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE companies ADD COLUMN email_templates_seeded TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE pipeline_stages ADD COLUMN enter_template_id INT NULL',
    'ALTER TABLE pipeline_stages ADD COLUMN drop_template_id INT NULL',
    // Requests (People): what staff ask for day to day that is not leave. Types are the organisation's own.
    `CREATE TABLE IF NOT EXISTS request_types (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, name VARCHAR(80) NOT NULL, description VARCHAR(300) NULL,
      fields JSON NULL, steps JSON NULL, fulfil TINYINT(1) NOT NULL DEFAULT 0, fulfil_ids JSON NULL, active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_request_type (company_id, name),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS staff_requests (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, type_id INT NULL, type_name VARCHAR(80) NOT NULL, employee_id INT NOT NULL,
      title VARCHAR(190) NOT NULL, field_values JSON NULL, amount DECIMAL(14,2) NULL,
      status ENUM('pending','approved','declined','cancelled','issued') NOT NULL DEFAULT 'pending',
      chain JSON NULL, current_step INT NOT NULL DEFAULT 1, needs_fulfil TINYINT(1) NOT NULL DEFAULT 0, fulfil_ids JSON NULL,
      decided_by_name VARCHAR(190) NULL, decided_at DATETIME NULL, decline_reason VARCHAR(500) NULL,
      fulfilled_by_name VARCHAR(190) NULL, fulfilled_at DATETIME NULL, fulfil_note VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_staff_request_company (company_id, status), INDEX idx_staff_request_employee (employee_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      FOREIGN KEY (type_id) REFERENCES request_types(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS staff_request_tokens (
      id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL, request_id INT NOT NULL, employee_id INT NOT NULL,
      expires_at DATETIME NOT NULL, used_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_staff_request_token (token_hash), INDEX idx_staff_request_token_request (request_id),
      FOREIGN KEY (request_id) REFERENCES staff_requests(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE companies ADD COLUMN request_types_seeded TINYINT(1) NOT NULL DEFAULT 0',
    // Requests may carry one supporting file (a quotation, a receipt), when the organisation switches that on
    'ALTER TABLE companies ADD COLUMN request_attachments TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE request_types ADD COLUMN needs_attachment TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE staff_requests ADD COLUMN attachment_path VARCHAR(255) NULL',
    'ALTER TABLE staff_requests ADD COLUMN attachment_name VARCHAR(190) NULL',
    'ALTER TABLE staff_requests ADD COLUMN attachment_ext VARCHAR(8) NULL',
    // An approver may be asked only from a given amount ("the director signs from 500,000"), when the organisation switches that on
    'ALTER TABLE companies ADD COLUMN request_amount_rules TINYINT(1) NOT NULL DEFAULT 0',
    // Requests: hand a step to the cover of an approver who is on leave, or pass it over (see people/away.js)
    'ALTER TABLE companies ADD COLUMN request_skip_away TINYINT(1) NOT NULL DEFAULT 0',
    // Assets (People): what was handed to an employee, their confirmation that they received it, and its return
    `CREATE TABLE IF NOT EXISTS employee_assets (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, employee_id INT NOT NULL,
      name VARCHAR(150) NOT NULL, category VARCHAR(20) NOT NULL DEFAULT 'other', serial VARCHAR(120) NULL, condition_out VARCHAR(12) NOT NULL DEFAULT 'good',
      value DECIMAL(14,2) NULL, note VARCHAR(500) NULL, given_on DATE NOT NULL,
      status ENUM('pending','accepted','disputed','returned') NOT NULL DEFAULT 'pending',
      assigned_by_name VARCHAR(190) NULL, assigned_by_user INT NULL,
      ack_at DATETIME NULL, ack_name VARCHAR(190) NULL, ack_signature MEDIUMTEXT NULL, snapshot JSON NULL, dispute_reason VARCHAR(500) NULL,
      returned_on DATE NULL, return_condition VARCHAR(12) NULL, return_note VARCHAR(500) NULL, returned_by_name VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_asset_company (company_id, status), INDEX idx_asset_employee (employee_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE companies ADD COLUMN asset_settings JSON NULL',
    // The "I received this" button of the email: one private link per assigned item, for the employee it was assigned to
    `CREATE TABLE IF NOT EXISTS asset_tokens (
      id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL, asset_id INT NOT NULL,
      expires_at DATETIME NOT NULL, used_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_asset_token (token_hash), INDEX idx_asset_token_asset (asset_id),
      FOREIGN KEY (asset_id) REFERENCES employee_assets(id) ON DELETE CASCADE
    )`,
    // ---- Payroll (People): the statutory rules of an organisation, dated, because the law changes the rates over time
    `CREATE TABLE IF NOT EXISTS payroll_rules (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, effective_from DATE NOT NULL, rules JSON NOT NULL,
      saved_by_name VARCHAR(190) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NULL,
      UNIQUE KEY uq_payroll_rules (company_id, effective_from),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    // what an organisation pays or withholds besides the basic salary: allowances, other deductions, reimbursements
    `CREATE TABLE IF NOT EXISTS pay_components (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, name VARCHAR(80) NOT NULL, kind VARCHAR(14) NOT NULL DEFAULT 'allowance',
      transport TINYINT(1) NOT NULL DEFAULT 0, active TINYINT(1) NOT NULL DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_pay_component (company_id, name),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE companies ADD COLUMN pay_components_seeded TINYINT(1) NOT NULL DEFAULT 0',
    // the pay of an employee from a date on; earlier rows are the history of their pay. items keeps the name of each
    // component as it was, so an old row still reads right after a component is renamed or removed
    `CREATE TABLE IF NOT EXISTS employee_pay (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, employee_id INT NOT NULL, effective_from DATE NOT NULL,
      base_salary DECIMAL(14,2) NOT NULL DEFAULT 0, items JSON NULL, note VARCHAR(300) NULL,
      saved_by INT NULL, saved_by_name VARCHAR(190) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NULL,
      UNIQUE KEY uq_employee_pay (employee_id, effective_from), INDEX idx_employee_pay_company (company_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )`,
    // ---- Payroll, step 2: a month of pay. One run per organisation and month. The rules it was worked out
    // under are copied into it, so a later change of the rules never alters a month that was already paid.
    // status: draft (being prepared) -> pending (with the approvers) -> approved (locked for good)
    `CREATE TABLE IF NOT EXISTS payroll_runs (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, period CHAR(7) NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'draft',
      pay_date DATE NULL, rules_from DATE NOT NULL, rules JSON NOT NULL, approvers JSON NULL, step INT NOT NULL DEFAULT 0, totals JSON NULL,
      created_by INT NULL, created_by_name VARCHAR(190) NULL, submitted_by INT NULL, submitted_by_name VARCHAR(190) NULL, submitted_at DATETIME NULL,
      approved_at DATETIME NULL, declined_by_name VARCHAR(190) NULL, declined_reason VARCHAR(500) NULL, declined_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NULL,
      UNIQUE KEY uq_payroll_run (company_id, period),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    // one line per employee in a run: who they were that month (name, job, bank details as they stood), what
    // they were paid, and the result. A payslip is printed from this row alone, so it never changes afterwards.
    // No foreign key to employees: a payslip outlives the employee's record.
    `CREATE TABLE IF NOT EXISTS payroll_run_lines (
      id INT AUTO_INCREMENT PRIMARY KEY, run_id INT NOT NULL, company_id INT NOT NULL, employee_id INT NOT NULL,
      employee_no VARCHAR(30) NULL, name VARCHAR(190) NOT NULL, job_title VARCHAR(120) NULL, department VARCHAR(190) NULL, info JSON NULL,
      base_salary DECIMAL(14,2) NOT NULL DEFAULT 0, items JSON NULL, calc JSON NULL, net_pay DECIMAL(14,2) NOT NULL DEFAULT 0,
      included TINYINT(1) NOT NULL DEFAULT 1, adjusted TINYINT(1) NOT NULL DEFAULT 0, note VARCHAR(300) NULL,
      UNIQUE KEY uq_payroll_line (run_id, employee_id), INDEX idx_payroll_line_employee (employee_id),
      FOREIGN KEY (run_id) REFERENCES payroll_runs(id) ON DELETE CASCADE
    )`,
    // who approves a payroll before it is locked, in order (user ids)
    'ALTER TABLE companies ADD COLUMN payroll_approvers JSON NULL',
    // ---- Payroll, step 3: money that payroll settles over one or more months. An advance (or a loan) is taken
    // back from the net pay by instalments; a reimbursement is paid with the salary, once. One comes from an
    // approved request of a type marked for payroll, or is entered by hand.
    `CREATE TABLE IF NOT EXISTS payroll_dues (
      id INT AUTO_INCREMENT PRIMARY KEY, company_id INT NOT NULL, employee_id INT NOT NULL, kind VARCHAR(14) NOT NULL, label VARCHAR(80) NOT NULL,
      total DECIMAL(14,2) NOT NULL, months INT NOT NULL DEFAULT 1, start_period CHAR(7) NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'open',
      request_id INT NULL, note VARCHAR(300) NULL, created_by_name VARCHAR(190) NULL, closed_by_name VARCHAR(190) NULL, closed_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_payroll_due_request (request_id), INDEX idx_payroll_due_employee (company_id, employee_id),
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    )`,
    // what each month of pay took from (or paid toward) one of them; a draft that is deleted takes its rows with it
    `CREATE TABLE IF NOT EXISTS payroll_due_lines (
      id INT AUTO_INCREMENT PRIMARY KEY, due_id INT NOT NULL, run_id INT NOT NULL, amount DECIMAL(14,2) NOT NULL,
      UNIQUE KEY uq_payroll_due_line (due_id, run_id),
      FOREIGN KEY (due_id) REFERENCES payroll_dues(id) ON DELETE CASCADE,
      FOREIGN KEY (run_id) REFERENCES payroll_runs(id) ON DELETE CASCADE
    )`,
    'ALTER TABLE payroll_run_lines ADD COLUMN dues JSON NULL',
    // a request type can feed payroll: none, advance (taken back from the salary) or reimbursement (paid with it)
    "ALTER TABLE request_types ADD COLUMN payroll_kind VARCHAR(14) NOT NULL DEFAULT 'none'",
    // Payroll is in development: its own switch per organisation, off until the superadmin turns it on (needs People)
    'ALTER TABLE companies ADD COLUMN payroll_enabled TINYINT(1) NOT NULL DEFAULT 0',
  ];
  for (const sql of migrations) {
    try { await pool.query(sql); } catch (e) {
      if (e.code !== 'ER_DUP_FIELDNAME' && e.code !== 'ER_DUP_KEYNAME') throw e;
    }
  }
}
