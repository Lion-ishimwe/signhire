// Survey results: aggregation per question and the Excel export.
import ExcelJS from 'exceljs';
import { pool } from '../db.js';

// An anonymous survey shows nothing until this many people have answered:
// with fewer, answers could be guessed from who took part.
export const MIN_ANONYMOUS = 5;

export const parseValue = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
  return v;
};

export async function loadQuestions(surveyId) {
  const [qs] = await pool.query('SELECT * FROM survey_questions WHERE survey_id = ? ORDER BY position, id', [surveyId]);
  const [opts] = qs.length
    ? await pool.query('SELECT id, question_id, label, position FROM survey_options WHERE question_id IN (?) ORDER BY position, id', [qs.map((q) => q.id)])
    : [[]];
  return qs.map((q) => ({ ...q, required: !!q.required, options: opts.filter((o) => o.question_id === q.id) }));
}

// Everything the results page needs: completion stats and, per question,
// the distribution of answers. Text answers come with the respondent only
// on identified surveys.
export async function aggregate(survey) {
  const questions = await loadQuestions(survey.id);
  const [[inv]] = await pool.query(
    `SELECT COUNT(*) AS invited,
            SUM(status = 'submitted') AS submitted,
            SUM(status = 'in_progress') AS in_progress
     FROM survey_invites WHERE survey_id = ?`, [survey.id]
  );
  const invited = Number(inv.invited), submitted = Number(inv.submitted || 0), inProgress = Number(inv.in_progress || 0);
  const hidden = !!survey.anonymous && submitted < MIN_ANONYMOUS;
  const stats = { invited, submitted, in_progress: inProgress, rate: invited ? Math.round((submitted / invited) * 100) : 0 };
  if (hidden) return { stats, hidden: true, min_anonymous: MIN_ANONYMOUS, questions: questions.map((q) => ({ id: q.id, type: q.type, prompt: q.prompt, position: q.position })) };

  const [rows] = await pool.query(
    `SELECT a.question_id, a.value, r.id AS response_id, r.submitted_at, u.name, u.email, u.candidate_no
     FROM survey_answers a
     JOIN survey_responses r ON r.id = a.response_id
     LEFT JOIN survey_invites v ON v.id = r.invite_id
     LEFT JOIN users u ON u.id = v.user_id
     WHERE a.survey_id = ? ORDER BY r.submitted_at, r.id`, [survey.id]
  );
  const byQ = new Map();
  for (const r of rows) { if (!byQ.has(r.question_id)) byQ.set(r.question_id, []); byQ.get(r.question_id).push(r); }

  const out = questions.map((q) => {
    const answers = (byQ.get(q.id) || []).map((r) => ({ ...r, value: parseValue(r.value) })).filter((r) => r.value != null && r.value !== '');
    const base = { id: q.id, type: q.type, prompt: q.prompt, position: q.position, required: q.required, answered: answers.length };
    if (q.type === 'section') return base;
    if (q.type === 'single' || q.type === 'multi') {
      const counts = new Map(q.options.map((o) => [o.id, 0]));
      for (const a of answers) for (const id of (Array.isArray(a.value) ? a.value : [a.value])) if (counts.has(Number(id))) counts.set(Number(id), counts.get(Number(id)) + 1);
      return { ...base, options: q.options.map((o) => ({ id: o.id, label: o.label, count: counts.get(o.id), pct: answers.length ? Math.round((counts.get(o.id) / answers.length) * 100) : 0 })) };
    }
    if (q.type === 'yesno') {
      const yes = answers.filter((a) => a.value === 'yes').length;
      return { ...base, yes, no: answers.length - yes, yes_pct: answers.length ? Math.round((yes / answers.length) * 100) : 0 };
    }
    if (q.type === 'scale') {
      const dist = {};
      for (let v = q.scale_min; v <= q.scale_max; v++) dist[v] = 0;
      let sum = 0;
      for (const a of answers) { const v = Number(a.value); if (v in dist) { dist[v]++; sum += v; } }
      return { ...base, scale_min: q.scale_min, scale_max: q.scale_max, scale_low: q.scale_low, scale_high: q.scale_high, average: answers.length ? Math.round((sum / answers.length) * 10) / 10 : null, distribution: dist };
    }
    // text / longtext
    return { ...base, texts: answers.map((a) => ({ text: String(a.value), respondent: survey.anonymous ? null : (a.name || a.email || null), submitted_at: a.submitted_at })) };
  });
  return { stats, hidden: false, questions: out };
}

// One row per response, with the respondent on identified surveys only.
export async function responseRows(survey) {
  const questions = (await loadQuestions(survey.id)).filter((q) => q.type !== 'section');
  const [resps] = await pool.query(
    `SELECT r.id, r.submitted_at, u.name, u.email, u.candidate_no, c.name AS company
     FROM survey_responses r
     LEFT JOIN survey_invites v ON v.id = r.invite_id
     LEFT JOIN users u ON u.id = v.user_id
     LEFT JOIN companies c ON c.id = u.company_id
     WHERE r.survey_id = ? ORDER BY r.submitted_at, r.id`, [survey.id]
  );
  const [answers] = resps.length
    ? await pool.query('SELECT response_id, question_id, value FROM survey_answers WHERE response_id IN (?)', [resps.map((r) => r.id)])
    : [[]];
  const byResp = new Map();
  for (const a of answers) { if (!byResp.has(a.response_id)) byResp.set(a.response_id, new Map()); byResp.get(a.response_id).set(a.question_id, parseValue(a.value)); }
  const label = (q, v) => {
    if (v == null || v === '') return '';
    if (q.type === 'single') return q.options.find((o) => o.id === Number(v))?.label || '';
    if (q.type === 'multi') return (Array.isArray(v) ? v : [v]).map((id) => q.options.find((o) => o.id === Number(id))?.label).filter(Boolean).join('; ');
    if (q.type === 'yesno') return v === 'yes' ? 'Yes' : 'No';
    return String(v);
  };
  return {
    questions,
    rows: resps.map((r) => ({
      id: r.id, submitted_at: r.submitted_at,
      respondent: survey.anonymous ? null : { name: r.name, email: r.email, candidate_no: r.candidate_no, company: r.company },
      answers: Object.fromEntries(questions.map((q) => [q.id, label(q, byResp.get(r.id)?.get(q.id))])),
    })),
  };
}

export async function buildWorkbook(survey, companyName) {
  const agg = await aggregate(survey);
  const wb = new ExcelJS.Workbook();
  wb.creator = companyName || 'Signhire';
  wb.created = new Date();
  const headFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF9D1218' } };
  const styleHead = (row) => { row.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = headFill; }); row.height = 20; };

  const s = wb.addWorksheet('Summary');
  s.columns = [{ width: 48 }, { width: 18 }, { width: 14 }, { width: 14 }];
  s.addRow([survey.title]).font = { bold: true, size: 14 };
  s.addRow([companyName || 'Platform']);
  s.addRow([`Anonymous: ${survey.anonymous ? 'yes' : 'no'}`, `Invited: ${agg.stats.invited}`, `Submitted: ${agg.stats.submitted}`, `Rate: ${agg.stats.rate}%`]);
  s.addRow([]);
  if (agg.hidden) {
    s.addRow([`Results are hidden until at least ${agg.min_anonymous} people have answered (anonymous survey).`]);
  } else {
    for (const q of agg.questions) {
      if (q.type === 'section') { s.addRow([q.prompt]).font = { bold: true, size: 12 }; continue; }
      s.addRow([q.prompt, `${q.answered} answer(s)`]).font = { bold: true };
      if (q.options) { styleHead(s.addRow(['Option', 'Count', '%'])); for (const o of q.options) s.addRow([o.label, o.count, o.pct]); }
      else if (q.type === 'yesno') { styleHead(s.addRow(['Answer', 'Count', '%'])); s.addRow(['Yes', q.yes, q.yes_pct]); s.addRow(['No', q.no, q.answered ? 100 - q.yes_pct : 0]); }
      else if (q.type === 'scale') { styleHead(s.addRow(['Value', 'Count'])); for (const [v, n] of Object.entries(q.distribution)) s.addRow([Number(v), n]); s.addRow(['Average', q.average ?? '']); }
      else { for (const t of q.texts) s.addRow([t.text, t.respondent || '']); }
      s.addRow([]);
    }
  }

  if (!agg.hidden) {
    const { questions, rows } = await responseRows(survey);
    const r = wb.addWorksheet('Responses');
    const head = ['#', 'Submitted', ...(survey.anonymous ? [] : ['Name', 'Email', 'Number', 'Organisation']), ...questions.map((q) => q.prompt)];
    styleHead(r.addRow(head));
    r.columns = head.map((h, i) => ({ width: i < 2 ? 12 : i < (survey.anonymous ? 2 : 6) ? 22 : 36 }));
    rows.forEach((row, i) => r.addRow([
      i + 1, row.submitted_at ? new Date(row.submitted_at) : '',
      ...(survey.anonymous ? [] : [row.respondent?.name || '', row.respondent?.email || '', row.respondent?.candidate_no || '', row.respondent?.company || '']),
      ...questions.map((q) => row.answers[q.id] || ''),
    ]));
    r.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return wb;
}
