// Intelligent report (v3.2): a deterministic analyst. Every number comes from
// the database and every sentence from a rule, so the report costs nothing to
// produce, is reproducible and works for every organisation whether or not
// their AI switch is on. An optional AI commentary (commentary.js) reads the
// same facts afterwards.
//
//   examInsights({ examId, companyId, from, to, lang })        one exam, one period
//   overallInsights({ companyId, from, to, lang, access })     the organisation, one period
import { pool } from '../db.js';
import { numberQuestions } from '../questionNumbers.js';

const AUTO_TYPES = new Set(['mcq', 'multi', 'truefalse', 'fib']);
const round = (x, d = 0) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const pct = (x) => (x == null ? null : Math.round(x * 100));
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const stdev = (xs) => { if (xs.length < 2) return null; const m = mean(xs); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)); };

// Date window on a column, from 'YYYY-MM-DD' strings (both optional)
function window(column, from, to) {
  const sql = [], params = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '')) { sql.push(`AND ${column} >= ?`); params.push(`${from} 00:00:00`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to || '')) { sql.push(`AND ${column} <= ?`); params.push(`${to} 23:59:59`); }
  return { sql: sql.length ? ' ' + sql.join(' ') : '', params };
}

// ---------------------------------------------------------------- wording
// Each finding/recommendation is a code with parameters; the sentence is built
// here in the requested language so the same report reads in English or French.
const EN = {
  // findings
  sample_none: () => 'No marked submission in this period: there is nothing to analyse yet.',
  sample_small: ({ n }) => `Only ${n} marked submission${n === 1 ? '' : 's'}: the statistics below are indicative, not conclusive.`,
  pass_low: ({ rate, pass_mark }) => `Low pass rate: ${rate}% of candidates reached the ${pass_mark}% pass mark.`,
  pass_high: ({ rate }) => `Very high pass rate (${rate}%): the exam may be too easy to separate candidates.`,
  median_below_pass: ({ median: m, pass_mark }) => `The median score (${m}%) is below the pass mark (${pass_mark}%): more than half of the candidates failed.`,
  spread_low: ({ sd }) => `Scores are tightly clustered (standard deviation ${sd} points): the exam separates candidates weakly.`,
  topic_weak: ({ topic, percent }) => `Weak area: "${topic}" averaged ${percent}%.`,
  topic_strong: ({ topic, percent }) => `Strong area: "${topic}" averaged ${percent}%.`,
  item_review: ({ q, percent }) => `Q${q}: ${percent}% correct and it does not separate strong from weak candidates. Review the wording or the marking key.`,
  item_negative: ({ q }) => `Q${q}: weaker candidates did better than stronger ones. The marking key may be wrong.`,
  item_hard: ({ q, percent }) => `Q${q} was hard: ${percent}% of candidates answered it correctly.`,
  item_distractor: ({ q, label, percent }) => `Q${q}: the wrong option "${label}" was chosen by ${percent}% of candidates, more than the correct answer.`,
  item_unanswered: ({ q, percent }) => `Q${q} was left unanswered by ${percent}% of candidates: possible time pressure or unclear wording.`,
  items_easy_many: ({ n, total }) => `${n} of ${total} questions were easy (over 85% correct): the exam is dominated by easy items.`,
  time_pressure: ({ percent }) => `${percent}% of candidates used over 90% of the allowed time: the duration may be tight.`,
  time_fast: ({ n }) => `${n} candidate${n === 1 ? '' : 's'} finished in less than a third of the median time and passed. Worth a look.`,
  violations_rate: ({ rate }) => `On average ${rate} proctoring event${rate === 1 ? '' : 's'} per submission.`,
  violations_high_scorers: ({ n }) => `${n} high-scoring candidate${n === 1 ? '' : 's'} also had 3 or more proctoring events. Review before approving marks.`,
  appeals_upheld: ({ n, upheld, rate }) => `${upheld} of ${n} appeals were upheld or partly upheld (${rate}%): the marking key deserves a second look.`,
  appeals_question: ({ q, n }) => `Q${q} is the most appealed question (${n} appeal${n === 1 ? '' : 's'}).`,
  marking_pending: ({ n, provisional }) => `${n} submission${n === 1 ? '' : 's'} still await${n === 1 ? 's' : ''} final marking${provisional ? `, ${provisional} with provisional AI marks` : ''}.`,
  trend_up: ({ delta, prev }) => `Pass rate up ${delta} points on the previous period (${prev}%).`,
  trend_down: ({ delta, prev }) => `Pass rate down ${delta} points on the previous period (${prev}%).`,
  vs_org_low: ({ org }) => `This exam's pass rate is well below the organisation's average (${org}%).`,
  participation_low: ({ percent }) => `Participation: only ${percent}% of assigned candidates submitted.`,
  exam_low_pass: ({ code, rate }) => `${code}: low pass rate (${rate}%).`,
  exam_high_violations: ({ code, rate }) => `${code}: ${rate} proctoring events per submission.`,
  exam_pending: ({ code, n }) => `${code}: ${n} submission${n === 1 ? '' : 's'} awaiting final marking.`,
  org_summary_ok: () => 'No exam in this period shows a critical signal.',
  // recommendations
  rec_topic: ({ topics }) => `Strengthen preparation material on ${topics}, and check that those questions are pitched at the right level.`,
  rec_items: ({ qs }) => `Review question${qs.includes(',') ? 's' : ''} ${qs} in the item bank before the next sitting.`,
  rec_difficulty: () => 'Raise the difficulty: replace some easy items with ones that separate candidates.',
  rec_duration: () => 'Extend the duration or reduce the number of questions.',
  rec_integrity: () => 'Review the flagged candidates before approving their marks, and consider camera proctoring for the next sitting.',
  rec_appeals: () => 'Re-check the marking key for the appealed questions and re-finalize affected attempts.',
  rec_marking: () => 'Complete the pending marking so this report reflects final results.',
  rec_participation: () => 'Follow up candidates who were assigned but did not sit, or tidy the assignment list.',
  rec_exam_attention: ({ codes }) => `Give attention to ${codes}: open each exam's report for the detail.`,
  rec_none: () => 'No action needed from this report.',
  // verdict labels (item analysis)
  v_easy: 'Easy', v_fair: 'Fair', v_hard: 'Hard', v_review: 'Review', v_good: 'Good', v_weak: 'Weak', v_negative: 'Negative', v_na: '—',
  // summary
  summary_exam: ({ n, mean: m, rate, pass_mark, critical, warn }) => `${n} marked candidate${n === 1 ? '' : 's'}; mean score ${m}%, pass rate ${rate}% against a ${pass_mark}% pass mark. ${critical ? `${critical} critical finding${critical === 1 ? '' : 's'}` : 'No critical finding'}${warn ? ` and ${warn} to watch` : ''}.`,
  summary_overall: ({ exams, n, mean: m, rate, critical, warn }) => `${exams} exam${exams === 1 ? '' : 's'} with ${n} marked submission${n === 1 ? '' : 's'}; mean score ${m}%, pass rate ${rate}%. ${critical ? `${critical} critical finding${critical === 1 ? '' : 's'}` : 'No critical finding'}${warn ? ` and ${warn} to watch` : ''}.`,
  summary_empty: () => 'No marked submission in this period.',
};
const FR = {
  sample_none: () => "Aucune soumission corrigée sur cette période : rien à analyser pour l'instant.",
  sample_small: ({ n }) => `Seulement ${n} soumission${n === 1 ? '' : 's'} corrigée${n === 1 ? '' : 's'} : les statistiques ci-dessous sont indicatives, pas concluantes.`,
  pass_low: ({ rate, pass_mark }) => `Taux de réussite faible : ${rate} % des candidats ont atteint le seuil de ${pass_mark} %.`,
  pass_high: ({ rate }) => `Taux de réussite très élevé (${rate} %) : l'examen est peut-être trop facile pour départager les candidats.`,
  median_below_pass: ({ median: m, pass_mark }) => `La note médiane (${m} %) est sous le seuil de réussite (${pass_mark} %) : plus de la moitié des candidats ont échoué.`,
  spread_low: ({ sd }) => `Les notes sont très resserrées (écart-type ${sd} points) : l'examen départage peu les candidats.`,
  topic_weak: ({ topic, percent }) => `Point faible : « ${topic} » obtient ${percent} % en moyenne.`,
  topic_strong: ({ topic, percent }) => `Point fort : « ${topic} » obtient ${percent} % en moyenne.`,
  item_review: ({ q, percent }) => `Q${q} : ${percent} % de bonnes réponses et elle ne distingue pas les bons candidats des faibles. Vérifiez l'énoncé ou le corrigé.`,
  item_negative: ({ q }) => `Q${q} : les candidats faibles ont mieux réussi que les forts. Le corrigé est peut-être erroné.`,
  item_hard: ({ q, percent }) => `Q${q} était difficile : ${percent} % des candidats ont répondu juste.`,
  item_distractor: ({ q, label, percent }) => `Q${q} : la mauvaise option « ${label} » a été choisie par ${percent} % des candidats, plus que la bonne réponse.`,
  item_unanswered: ({ q, percent }) => `Q${q} est restée sans réponse pour ${percent} % des candidats : manque de temps ou énoncé peu clair.`,
  items_easy_many: ({ n, total }) => `${n} questions sur ${total} étaient faciles (plus de 85 % de bonnes réponses) : l'examen est dominé par des items faciles.`,
  time_pressure: ({ percent }) => `${percent} % des candidats ont utilisé plus de 90 % du temps imparti : la durée est peut-être juste.`,
  time_fast: ({ n }) => `${n} candidat${n === 1 ? '' : 's'} ${n === 1 ? 'a' : 'ont'} terminé en moins d'un tiers du temps médian et réussi. À regarder.`,
  violations_rate: ({ rate }) => `En moyenne ${rate} événement${rate === 1 ? '' : 's'} de surveillance par soumission.`,
  violations_high_scorers: ({ n }) => `${n} candidat${n === 1 ? '' : 's'} bien noté${n === 1 ? '' : 's'} ${n === 1 ? 'a' : 'ont'} aussi 3 événements de surveillance ou plus. À vérifier avant d'approuver les notes.`,
  appeals_upheld: ({ n, upheld, rate }) => `${upheld} recours sur ${n} ont été acceptés ou partiellement acceptés (${rate} %) : le corrigé mérite un second regard.`,
  appeals_question: ({ q, n }) => `Q${q} est la question la plus contestée (${n} recours).`,
  marking_pending: ({ n, provisional }) => `${n} soumission${n === 1 ? '' : 's'} attend${n === 1 ? '' : 'ent'} encore la correction finale${provisional ? `, dont ${provisional} avec des notes IA provisoires` : ''}.`,
  trend_up: ({ delta, prev }) => `Taux de réussite en hausse de ${delta} points par rapport à la période précédente (${prev} %).`,
  trend_down: ({ delta, prev }) => `Taux de réussite en baisse de ${delta} points par rapport à la période précédente (${prev} %).`,
  vs_org_low: ({ org }) => `Le taux de réussite de cet examen est nettement sous la moyenne de l'organisation (${org} %).`,
  participation_low: ({ percent }) => `Participation : seulement ${percent} % des candidats assignés ont soumis.`,
  exam_low_pass: ({ code, rate }) => `${code} : taux de réussite faible (${rate} %).`,
  exam_high_violations: ({ code, rate }) => `${code} : ${rate} événements de surveillance par soumission.`,
  exam_pending: ({ code, n }) => `${code} : ${n} soumission${n === 1 ? '' : 's'} en attente de correction finale.`,
  org_summary_ok: () => "Aucun examen de la période ne présente de signal critique.",
  rec_topic: ({ topics }) => `Renforcez la préparation sur ${topics} et vérifiez que ces questions sont du bon niveau.`,
  rec_items: ({ qs }) => `Revoyez la ou les questions ${qs} dans la banque d'items avant la prochaine session.`,
  rec_difficulty: () => 'Relevez la difficulté : remplacez quelques items faciles par des items plus discriminants.',
  rec_duration: () => 'Allongez la durée ou réduisez le nombre de questions.',
  rec_integrity: () => 'Vérifiez les candidats signalés avant d\'approuver leurs notes et envisagez la surveillance par caméra.',
  rec_appeals: () => 'Revérifiez le corrigé des questions contestées et refinalisez les copies concernées.',
  rec_marking: () => 'Terminez la correction en attente pour que ce rapport reflète les résultats finaux.',
  rec_participation: () => "Relancez les candidats assignés qui n'ont pas composé, ou nettoyez la liste des assignations.",
  rec_exam_attention: ({ codes }) => `Portez attention à ${codes} : ouvrez le rapport de chaque examen pour le détail.`,
  rec_none: () => 'Aucune action requise à partir de ce rapport.',
  v_easy: 'Facile', v_fair: 'Correcte', v_hard: 'Difficile', v_review: 'À revoir', v_good: 'Bonne', v_weak: 'Faible', v_negative: 'Négative', v_na: '—',
  summary_exam: ({ n, mean: m, rate, pass_mark, critical, warn }) => `${n} candidat${n === 1 ? '' : 's'} corrigé${n === 1 ? '' : 's'} ; note moyenne ${m} %, taux de réussite ${rate} % pour un seuil de ${pass_mark} %. ${critical ? `${critical} constat${critical === 1 ? '' : 's'} critique${critical === 1 ? '' : 's'}` : 'Aucun constat critique'}${warn ? ` et ${warn} à surveiller` : ''}.`,
  summary_overall: ({ exams, n, mean: m, rate, critical, warn }) => `${exams} examen${exams === 1 ? '' : 's'} et ${n} soumission${n === 1 ? '' : 's'} corrigée${n === 1 ? '' : 's'} ; note moyenne ${m} %, taux de réussite ${rate} %. ${critical ? `${critical} constat${critical === 1 ? '' : 's'} critique${critical === 1 ? '' : 's'}` : 'Aucun constat critique'}${warn ? ` et ${warn} à surveiller` : ''}.`,
  summary_empty: () => 'Aucune soumission corrigée sur cette période.',
};
const WORDS = { en: EN, fr: FR };
export const langOf = (x) => (String(x || '').toLowerCase().startsWith('fr') ? 'fr' : 'en');

// Findings are collected with a code, a severity and parameters, then worded.
function collector(lang) {
  const W = WORDS[lang] || EN;
  const findings = [], recs = [];
  return {
    W,
    find: (severity, code, params = {}, extra = {}) => findings.push({ severity, code, text: W[code](params), ...extra }),
    rec: (code, params = {}) => { if (!recs.some((r) => r.code === code)) recs.push({ code, text: W[code](params) }); },
    has: (severity) => findings.some((f) => f.severity === severity),
    done: () => {
      const order = { critical: 0, warn: 1, info: 2, good: 3 };
      findings.sort((a, b) => order[a.severity] - order[b.severity]);
      if (!recs.length) recs.push({ code: 'rec_none', text: W.rec_none() });
      return { findings, recommendations: recs };
    },
  };
}

// ---------------------------------------------------------------- item analysis
// facility = mean fraction of marks earned; discrimination = facility of the
// top 27% minus facility of the bottom 27% (by total score). Needs 4+ marked.
function analyseItems(questions, options, marked, answersByAttempt, W) {
  const n = marked.length;
  const k = n >= 4 ? Math.max(1, Math.round(n * 0.27)) : 0;
  const sorted = [...marked].sort((a, b) => b.total_score - a.total_score);
  const upper = new Set(sorted.slice(0, k).map((a) => a.id));
  const lower = new Set(sorted.slice(n - k).map((a) => a.id));
  return questions.map((q) => {
    const fr = [], up = [], lo = [];
    let full = 0, unanswered = 0;
    const chosen = new Map();
    for (const a of marked) {
      const ans = answersByAttempt.get(a.id)?.get(q.id);
      const selected = Array.isArray(ans?.selected) ? ans.selected.map(Number) : [];
      const blank = !ans || (selected.length === 0 && !ans.has_body);
      if (blank) unanswered++;
      const f = q.marks ? Math.max(0, Math.min(1, (ans?.score ?? 0) / q.marks)) : 0;
      fr.push(f);
      if ((ans?.score ?? 0) >= q.marks) full++;
      if (upper.has(a.id)) up.push(f);
      if (lower.has(a.id)) lo.push(f);
      for (const id of selected) chosen.set(id, (chosen.get(id) || 0) + 1);
    }
    const facility = mean(fr);
    const disc = k ? mean(up) - mean(lo) : null;
    const correctRate = n ? full / n : null;
    // distractor analysis for single-answer objective items
    let distractor = null;
    if (['mcq', 'truefalse'].includes(q.type) && n) {
      const opts = options.filter((o) => o.question_id === q.id);
      const correct = opts.find((o) => o.is_correct);
      const correctN = correct ? chosen.get(correct.id) || 0 : 0;
      const worst = opts.filter((o) => !o.is_correct).map((o) => ({ ...o, n: chosen.get(o.id) || 0 })).sort((a, b) => b.n - a.n)[0];
      if (worst && worst.n > correctN) distractor = { label: worst.label, percent: pct(worst.n / n) };
    }
    const difficulty = facility == null ? null : facility >= 0.85 ? 'easy' : facility >= 0.35 ? 'fair' : 'hard';
    const discrimination = disc == null ? null : disc < 0 ? 'negative' : disc < 0.15 ? 'weak' : disc < 0.3 ? 'fair' : 'good';
    const review = (difficulty === 'hard' && (discrimination === 'weak' || discrimination === 'negative')) || discrimination === 'negative' || !!distractor;
    const verdict = review ? 'review' : difficulty;
    return {
      id: q.id, position: q.position, type: q.type, topic: q.topic || null, marks: q.marks, prompt: q.prompt,
      answered: n - unanswered, unanswered_rate: n ? round(unanswered / n, 2) : null,
      facility: facility == null ? null : round(facility, 2), correct_rate: correctRate == null ? null : round(correctRate, 2),
      discrimination: disc == null ? null : round(disc, 2),
      difficulty, discrimination_label: discrimination, distractor, review, verdict,
      verdict_label: W[`v_${verdict || 'na'}`] || W.v_na,
    };
  });
}

// ---------------------------------------------------------------- per exam
export async function examInsights({ examId, companyId, from, to, lang = 'en' }) {
  lang = langOf(lang);
  const c = collector(lang);
  const W = c.W;
  const [[exam]] = await pool.query('SELECT id, code, title, pass_mark, duration_minutes FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [examId, companyId]);
  if (!exam) return null;
  const d = window('t.submitted_at', from, to);

  const [questions] = await pool.query(
    `SELECT q.id, q.parent_id, q.type, q.marks, q.prompt, eq.position, tp.name AS topic FROM exam_questions eq
     JOIN questions q ON q.id = eq.question_id LEFT JOIN topics tp ON tp.id = q.topic_id
     WHERE eq.exam_id = ? ORDER BY eq.position, eq.id`, [exam.id]
  );
  // The report names items as the paper does: "Q2 (b)", never a sub-question as its own number
  numberQuestions(questions);
  for (const q of questions) q.position = q.q_label;
  const maxScore = questions.reduce((s, q) => s + q.marks, 0);
  const [options] = questions.length
    ? await pool.query('SELECT id, question_id, label, is_correct FROM question_options WHERE question_id IN (?)', [questions.map((q) => q.id)])
    : [[]];
  const [attempts] = await pool.query(
    `SELECT t.id, t.status, t.total_score, t.started_at, t.submitted_at, t.ai_marked_at, t.marks_approved_at, u.candidate_no,
            (SELECT COUNT(*) FROM violations v WHERE v.attempt_id = t.id) AS violations
     FROM attempts t JOIN users u ON u.id = t.candidate_id
     WHERE t.exam_id = ? AND t.status IN ('submitted','marked')${d.sql}`, [exam.id, ...d.params]
  );
  const marked = attempts.filter((a) => a.status === 'marked' && a.total_score != null);
  const pending = attempts.filter((a) => a.status === 'submitted');
  const n = marked.length;

  const answersByAttempt = new Map();
  if (marked.length) {
    const [answers] = await pool.query(
      `SELECT attempt_id, question_id, score, selected, (body IS NOT NULL AND body <> '') AS has_body
       FROM answers WHERE attempt_id IN (?)`, [marked.map((a) => a.id)]
    );
    for (const a of answers) {
      if (!answersByAttempt.has(a.attempt_id)) answersByAttempt.set(a.attempt_id, new Map());
      answersByAttempt.get(a.attempt_id).set(a.question_id, { score: a.score, selected: a.selected, has_body: !!a.has_body });
    }
  }

  // --- scores
  const percents = marked.map((a) => (maxScore ? (a.total_score / maxScore) * 100 : 0));
  const passRate = n ? pct(percents.filter((p) => p >= exam.pass_mark).length / n) : null;
  const buckets = [0, 0, 0, 0, 0];
  for (const p of percents) buckets[Math.min(4, Math.floor(p / 20))]++;
  const scores = {
    marked: n, submitted: attempts.length, pending: pending.length, max_score: maxScore, pass_mark: exam.pass_mark,
    mean: round(mean(percents)), median: round(median(percents)), sd: round(stdev(percents), 1),
    min: round(Math.min(...percents)), max: round(Math.max(...percents)), pass_rate: passRate, distribution: buckets,
  };
  if (!n) { scores.min = null; scores.max = null; }

  // --- items + topics
  const items = n ? analyseItems(questions, options, marked, answersByAttempt, W) : [];
  const topicMap = new Map();
  for (const q of questions) {
    const label = q.topic || (lang === 'fr' ? 'Général' : 'General');
    const t = topicMap.get(label) || { label, got: 0, max: 0, questions: 0 };
    t.questions++;
    for (const a of marked) { t.got += answersByAttempt.get(a.id)?.get(q.id)?.score ?? 0; t.max += q.marks; }
    topicMap.set(label, t);
  }
  const topics = [...topicMap.values()].map((t) => ({ ...t, percent: t.max ? pct(t.got / t.max) : null })).sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101));

  // --- timing
  const minutes = marked.filter((a) => a.started_at && a.submitted_at).map((a) => ({ id: a.id, min: (new Date(a.submitted_at) - new Date(a.started_at)) / 60000, pct: maxScore ? (a.total_score / maxScore) * 100 : 0 }));
  const medMin = median(minutes.map((m) => m.min));
  const nearLimit = exam.duration_minutes ? minutes.filter((m) => m.min >= exam.duration_minutes * 0.9).length : 0;
  const fastPass = medMin ? minutes.filter((m) => m.min < medMin / 3 && m.pct >= exam.pass_mark) : [];
  const timing = { median_minutes: round(medMin, 1), duration_minutes: exam.duration_minutes, near_limit: nearLimit, near_limit_rate: minutes.length ? round(nearLimit / minutes.length, 2) : null, fast_passes: fastPass.length };

  // --- integrity
  const totalViolations = attempts.reduce((s, a) => s + Number(a.violations), 0);
  const [vTypes] = attempts.length
    ? await pool.query('SELECT type AS label, COUNT(*) AS n FROM violations WHERE attempt_id IN (?) GROUP BY type ORDER BY n DESC', [attempts.map((a) => a.id)])
    : [[]];
  const q3 = percents.length ? [...percents].sort((a, b) => a - b)[Math.floor(percents.length * 0.75)] : null;
  const suspicious = marked.filter((a) => Number(a.violations) >= 3 && maxScore && (a.total_score / maxScore) * 100 >= (q3 ?? 101)).map((a) => a.candidate_no || `#${a.id}`);
  const integrity = { total: totalViolations, per_submission: attempts.length ? round(totalViolations / attempts.length, 1) : null, types: vTypes, with_violations: attempts.filter((a) => Number(a.violations) > 0).length, suspicious };

  // --- appeals
  const [appealRows] = await pool.query(
    `SELECT a.status, a.decision, a.question_ids FROM appeals a JOIN attempts t ON t.id = a.attempt_id WHERE a.exam_id = ?${d.sql}`, [exam.id, ...d.params]
  );
  const appealQ = new Map();
  for (const a of appealRows) for (const id of (Array.isArray(a.question_ids) ? a.question_ids : [])) appealQ.set(Number(id), (appealQ.get(Number(id)) || 0) + 1);
  const upheld = appealRows.filter((a) => a.decision === 'upheld' || a.decision === 'partly').length;
  const mostAppealed = [...appealQ.entries()].sort((a, b) => b[1] - a[1])[0];
  const appeals = {
    total: appealRows.length, open: appealRows.filter((a) => a.status !== 'closed').length, upheld,
    rejected: appealRows.filter((a) => a.decision === 'rejected').length, upheld_rate: appealRows.length ? pct(upheld / appealRows.length) : null,
    most_appealed: mostAppealed ? { question_id: mostAppealed[0], position: questions.find((q) => q.id === mostAppealed[0])?.position || null, n: mostAppealed[1] } : null,
  };

  // --- marking
  const marking = { pending: pending.length, provisional: pending.filter((a) => a.ai_marked_at).length, approved: marked.filter((a) => a.marks_approved_at).length };

  // --- comparison: the same exam before this period, else the organisation's other exams in the period
  let comparison = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '')) {
    const [[prev]] = await pool.query(
      `SELECT COUNT(*) AS n, AVG(t.total_score) AS avg_score,
              SUM(CASE WHEN ? > 0 AND t.total_score / ? * 100 >= ? THEN 1 ELSE 0 END) AS passed
       FROM attempts t WHERE t.exam_id = ? AND t.status = 'marked' AND t.total_score IS NOT NULL AND t.submitted_at < ?`,
      [maxScore, maxScore || 1, exam.pass_mark, exam.id, `${from} 00:00:00`]
    );
    if (Number(prev.n) > 0) comparison = { kind: 'previous_period', n: Number(prev.n), mean: maxScore ? pct(Number(prev.avg_score) / maxScore) : null, pass_rate: pct(Number(prev.passed) / Number(prev.n)) };
  }
  if (!comparison) {
    const [[org]] = await pool.query(
      `SELECT COUNT(*) AS n, SUM(CASE WHEN t.total_score / NULLIF(m.max_score,0) * 100 >= e.pass_mark THEN 1 ELSE 0 END) AS passed,
              AVG(t.total_score / NULLIF(m.max_score,0) * 100) AS mean_pct
       FROM attempts t JOIN exams e ON e.id = t.exam_id
       JOIN (SELECT eq.exam_id, SUM(q.marks) AS max_score FROM exam_questions eq JOIN questions q ON q.id = eq.question_id GROUP BY eq.exam_id) m ON m.exam_id = e.id
       WHERE e.company_id = ? AND e.id <> ? AND e.deleted_at IS NULL AND t.status = 'marked' AND t.total_score IS NOT NULL${d.sql}`,
      [companyId, exam.id, ...d.params]
    );
    if (Number(org.n) > 0) comparison = { kind: 'organisation', n: Number(org.n), mean: round(Number(org.mean_pct)), pass_rate: pct(Number(org.passed) / Number(org.n)) };
  }

  // --- participation
  const [[{ assigned }]] = await pool.query('SELECT COUNT(*) AS assigned FROM assignments WHERE exam_id = ?', [exam.id]);
  const participation = { assigned: Number(assigned), submitted: attempts.length, rate: Number(assigned) ? pct(attempts.length / Number(assigned)) : null };

  // ---------------------------------------------------------------- rules
  if (!n) c.find('info', 'sample_none');
  else {
    const small = n < 5;
    if (small) c.find('info', 'sample_small', { n });
    if (passRate != null && passRate < 40) c.find('critical', 'pass_low', { rate: passRate, pass_mark: exam.pass_mark });
    else if (passRate != null && passRate > 90 && !small) c.find('info', 'pass_high', { rate: passRate });
    if (scores.median != null && scores.median < exam.pass_mark) c.find('warn', 'median_below_pass', { median: scores.median, pass_mark: exam.pass_mark });
    if (scores.sd != null && scores.sd < 8 && !small) c.find('info', 'spread_low', { sd: scores.sd });

    const weakTopics = topics.filter((t) => t.percent != null && t.percent < 50 && topics.length > 1).slice(0, 3);
    for (const t of weakTopics) c.find('warn', 'topic_weak', { topic: t.label, percent: t.percent });
    for (const t of topics.filter((t) => t.percent != null && t.percent >= 85 && topics.length > 1).slice(-2)) c.find('good', 'topic_strong', { topic: t.label, percent: t.percent });
    if (weakTopics.length) c.rec('rec_topic', { topics: weakTopics.map((t) => `"${t.label}"`).join(', ') });

    const reviewItems = items.filter((i) => i.review);
    for (const i of reviewItems.slice(0, 6)) {
      if (i.distractor) c.find('critical', 'item_distractor', { q: i.position, label: i.distractor.label, percent: i.distractor.percent }, { question_id: i.id });
      else if (i.discrimination_label === 'negative') c.find('critical', 'item_negative', { q: i.position }, { question_id: i.id });
      else c.find('critical', 'item_review', { q: i.position, percent: pct(i.correct_rate) }, { question_id: i.id });
    }
    for (const i of items.filter((i) => !i.review && i.difficulty === 'hard').slice(0, 4)) c.find('warn', 'item_hard', { q: i.position, percent: pct(i.correct_rate) }, { question_id: i.id });
    for (const i of items.filter((i) => i.unanswered_rate != null && i.unanswered_rate > 0.3).slice(0, 4)) c.find('warn', 'item_unanswered', { q: i.position, percent: pct(i.unanswered_rate) }, { question_id: i.id });
    if (reviewItems.length) c.rec('rec_items', { qs: reviewItems.map((i) => `Q${i.position}`).join(', ') });
    const easy = items.filter((i) => i.difficulty === 'easy').length;
    if (items.length >= 4 && easy / items.length > 0.5) { c.find('info', 'items_easy_many', { n: easy, total: items.length }); c.rec('rec_difficulty'); }
    else if (passRate != null && passRate > 90 && !small) c.rec('rec_difficulty');

    if (timing.near_limit_rate != null && timing.near_limit_rate > 0.4 && minutes.length >= 3) { c.find('warn', 'time_pressure', { percent: pct(timing.near_limit_rate) }); c.rec('rec_duration'); }
    if (timing.fast_passes) c.find('info', 'time_fast', { n: timing.fast_passes });

    if (integrity.per_submission != null && integrity.per_submission >= 1) c.find('warn', 'violations_rate', { rate: integrity.per_submission });
    if (suspicious.length) { c.find('critical', 'violations_high_scorers', { n: suspicious.length }); c.rec('rec_integrity'); }
    else if (integrity.per_submission != null && integrity.per_submission >= 1) c.rec('rec_integrity');

    if (appeals.total && appeals.upheld_rate != null && appeals.upheld_rate >= 30) { c.find('warn', 'appeals_upheld', { n: appeals.total, upheld, rate: appeals.upheld_rate }); c.rec('rec_appeals'); }
    if (appeals.most_appealed?.position && appeals.most_appealed.n >= 2) c.find('info', 'appeals_question', { q: appeals.most_appealed.position, n: appeals.most_appealed.n });

    if (comparison?.kind === 'previous_period' && comparison.pass_rate != null && passRate != null) {
      const delta = passRate - comparison.pass_rate;
      if (delta >= 10) c.find('good', 'trend_up', { delta, prev: comparison.pass_rate });
      else if (delta <= -10) c.find('warn', 'trend_down', { delta: -delta, prev: comparison.pass_rate });
    } else if (comparison?.kind === 'organisation' && comparison.pass_rate != null && passRate != null && passRate < comparison.pass_rate - 20 && !small) {
      c.find('warn', 'vs_org_low', { org: comparison.pass_rate });
    }
  }
  if (pending.length) { c.find('info', 'marking_pending', { n: pending.length, provisional: marking.provisional }); c.rec('rec_marking'); }
  if (participation.rate != null && participation.rate < 60 && participation.assigned >= 5) { c.find('warn', 'participation_low', { percent: participation.rate }); c.rec('rec_participation'); }

  const { findings, recommendations } = c.done();
  const critical = findings.filter((f) => f.severity === 'critical').length, warn = findings.filter((f) => f.severity === 'warn').length;
  const summary = n ? W.summary_exam({ n, mean: scores.mean, rate: passRate, pass_mark: exam.pass_mark, critical, warn }) : W.summary_empty();
  return {
    scope: 'exam', lang, generated_at: new Date().toISOString(), range: { from: from || null, to: to || null },
    exam: { id: exam.id, code: exam.code, title: exam.title, pass_mark: exam.pass_mark, duration_minutes: exam.duration_minutes, question_count: questions.length },
    sample: { marked: n, submitted: attempts.length, small: n > 0 && n < 5 },
    summary, scores, items, topics, timing, integrity, appeals, marking, comparison, participation, findings, recommendations,
  };
}

// ---------------------------------------------------------------- organisation
// access: { sql, params } restricting exams (alias e) for assessors; optional.
export async function overallInsights({ companyId, from, to, lang = 'en', access = { sql: '', params: [] } }) {
  lang = langOf(lang);
  const c = collector(lang);
  const W = c.W;
  const d = window('t.submitted_at', from, to);
  const [rows] = await pool.query(
    `SELECT e.id, e.code, e.title, e.pass_mark, m.max_score,
            COUNT(t.id) AS submitted,
            SUM(t.status = 'marked' AND t.total_score IS NOT NULL) AS marked,
            SUM(t.status = 'submitted') AS pending,
            AVG(CASE WHEN t.status = 'marked' THEN t.total_score / NULLIF(m.max_score,0) * 100 END) AS mean_pct,
            SUM(CASE WHEN t.status = 'marked' AND t.total_score / NULLIF(m.max_score,0) * 100 >= e.pass_mark THEN 1 ELSE 0 END) AS passed,
            (SELECT COUNT(*) FROM violations v JOIN attempts t2 ON t2.id = v.attempt_id WHERE t2.exam_id = e.id AND t2.status IN ('submitted','marked')${d.sql.replace(/t\.submitted_at/g, 't2.submitted_at')}) AS violations,
            (SELECT COUNT(*) FROM assignments g WHERE g.exam_id = e.id) AS assigned,
            (SELECT COUNT(*) FROM appeals ap WHERE ap.exam_id = e.id) AS appeals,
            (SELECT COUNT(*) FROM appeals ap WHERE ap.exam_id = e.id AND ap.decision IN ('upheld','partly')) AS appeals_upheld
     FROM exams e
     LEFT JOIN (SELECT eq.exam_id, SUM(q.marks) AS max_score FROM exam_questions eq JOIN questions q ON q.id = eq.question_id GROUP BY eq.exam_id) m ON m.exam_id = e.id
     JOIN attempts t ON t.exam_id = e.id AND t.status IN ('submitted','marked')${d.sql}
     WHERE e.company_id = ? AND e.deleted_at IS NULL${access.sql}
     GROUP BY e.id ORDER BY submitted DESC, e.id DESC`,
    [...d.params, ...d.params, companyId, ...access.params]
  );
  const exams = rows.map((r) => {
    const marked = Number(r.marked), submitted = Number(r.submitted);
    return {
      id: r.id, code: r.code, title: r.title, pass_mark: r.pass_mark, submitted, marked, pending: Number(r.pending),
      mean: marked ? round(Number(r.mean_pct)) : null, pass_rate: marked ? pct(Number(r.passed) / marked) : null,
      violations: Number(r.violations), violations_per_submission: submitted ? round(Number(r.violations) / submitted, 1) : null,
      assigned: Number(r.assigned), participation: Number(r.assigned) ? pct(submitted / Number(r.assigned)) : null,
      appeals: Number(r.appeals), appeals_upheld: Number(r.appeals_upheld),
    };
  });
  const withMarks = exams.filter((e) => e.marked);
  const totalMarked = withMarks.reduce((s, e) => s + e.marked, 0);
  const totalSubmitted = exams.reduce((s, e) => s + e.submitted, 0);
  const totals = {
    exams: exams.length, submitted: totalSubmitted, marked: totalMarked, pending: exams.reduce((s, e) => s + e.pending, 0),
    mean: totalMarked ? round(withMarks.reduce((s, e) => s + e.mean * e.marked, 0) / totalMarked) : null,
    pass_rate: totalMarked ? round(withMarks.reduce((s, e) => s + (e.pass_rate / 100) * e.marked, 0) / totalMarked * 100) : null,
    violations: exams.reduce((s, e) => s + e.violations, 0),
    violations_per_submission: totalSubmitted ? round(exams.reduce((s, e) => s + e.violations, 0) / totalSubmitted, 1) : null,
    assigned: exams.reduce((s, e) => s + e.assigned, 0),
    appeals: exams.reduce((s, e) => s + e.appeals, 0), appeals_upheld: exams.reduce((s, e) => s + e.appeals_upheld, 0),
  };
  totals.participation = totals.assigned ? pct(totalSubmitted / totals.assigned) : null;

  // topics across the organisation (marked answers in the period)
  const [topicRows] = await pool.query(
    `SELECT COALESCE(tp.name, ?) AS label, SUM(a.score) AS got, SUM(q.marks) AS max, COUNT(DISTINCT q.id) AS questions
     FROM answers a JOIN attempts t ON t.id = a.attempt_id JOIN exams e ON e.id = t.exam_id
     JOIN questions q ON q.id = a.question_id LEFT JOIN topics tp ON tp.id = q.topic_id
     WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status = 'marked'${d.sql}${access.sql}
     GROUP BY label ORDER BY label`,
    [lang === 'fr' ? 'Général' : 'General', companyId, ...d.params, ...access.params]
  );
  const topics = topicRows.map((t) => ({ label: t.label, got: Number(t.got), max: Number(t.max), questions: Number(t.questions), percent: Number(t.max) ? pct(Number(t.got) / Number(t.max)) : null })).sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101));

  // previous period of equal length (only when a range is given)
  let comparison = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '') && /^\d{4}-\d{2}-\d{2}$/.test(to || '')) {
    const f = new Date(`${from}T00:00:00Z`), tEnd = new Date(`${to}T00:00:00Z`);
    const days = Math.max(1, Math.round((tEnd - f) / 86400000) + 1);
    const pf = new Date(f.getTime() - days * 86400000), pt = new Date(f.getTime() - 86400000);
    const iso = (x) => x.toISOString().slice(0, 10);
    const [[prev]] = await pool.query(
      `SELECT COUNT(*) AS n, SUM(CASE WHEN t.total_score / NULLIF(m.max_score,0) * 100 >= e.pass_mark THEN 1 ELSE 0 END) AS passed,
              AVG(t.total_score / NULLIF(m.max_score,0) * 100) AS mean_pct
       FROM attempts t JOIN exams e ON e.id = t.exam_id
       JOIN (SELECT eq.exam_id, SUM(q.marks) AS max_score FROM exam_questions eq JOIN questions q ON q.id = eq.question_id GROUP BY eq.exam_id) m ON m.exam_id = e.id
       WHERE e.company_id = ? AND e.deleted_at IS NULL AND t.status = 'marked' AND t.total_score IS NOT NULL
         AND t.submitted_at >= ? AND t.submitted_at <= ?${access.sql}`,
      [companyId, `${iso(pf)} 00:00:00`, `${iso(pt)} 23:59:59`, ...access.params]
    );
    if (Number(prev.n) > 0) comparison = { kind: 'previous_period', from: iso(pf), to: iso(pt), n: Number(prev.n), mean: round(Number(prev.mean_pct)), pass_rate: pct(Number(prev.passed) / Number(prev.n)) };
  }

  // ---------------------------------------------------------------- rules
  if (!totalMarked) c.find('info', 'sample_none');
  else {
    if (totalMarked < 5) c.find('info', 'sample_small', { n: totalMarked });
    const attention = [];
    for (const e of withMarks.filter((e) => e.pass_rate < 40 && e.marked >= 3)) { c.find('critical', 'exam_low_pass', { code: e.code, rate: e.pass_rate }, { exam_id: e.id }); attention.push(e.code); }
    for (const e of exams.filter((e) => e.violations_per_submission >= 1 && e.submitted >= 3)) { c.find('warn', 'exam_high_violations', { code: e.code, rate: e.violations_per_submission }, { exam_id: e.id }); if (!attention.includes(e.code)) attention.push(e.code); }
    for (const e of exams.filter((e) => e.pending > 0)) c.find('info', 'exam_pending', { code: e.code, n: e.pending }, { exam_id: e.id });
    if (exams.some((e) => e.pending > 0)) c.rec('rec_marking');
    const weak = topics.filter((t) => t.percent != null && t.percent < 50 && topics.length > 1).slice(0, 3);
    for (const t of weak) c.find('warn', 'topic_weak', { topic: t.label, percent: t.percent });
    for (const t of topics.filter((t) => t.percent != null && t.percent >= 85 && topics.length > 1).slice(-2)) c.find('good', 'topic_strong', { topic: t.label, percent: t.percent });
    if (weak.length) c.rec('rec_topic', { topics: weak.map((t) => `"${t.label}"`).join(', ') });
    if (totals.participation != null && totals.participation < 60 && totals.assigned >= 5) { c.find('warn', 'participation_low', { percent: totals.participation }); c.rec('rec_participation'); }
    if (totals.appeals && totals.appeals_upheld / totals.appeals >= 0.3) { c.find('warn', 'appeals_upheld', { n: totals.appeals, upheld: totals.appeals_upheld, rate: pct(totals.appeals_upheld / totals.appeals) }); c.rec('rec_appeals'); }
    if (comparison && totals.pass_rate != null) {
      const delta = totals.pass_rate - comparison.pass_rate;
      if (delta >= 10) c.find('good', 'trend_up', { delta, prev: comparison.pass_rate });
      else if (delta <= -10) c.find('warn', 'trend_down', { delta: -delta, prev: comparison.pass_rate });
    }
    if (attention.length) c.rec('rec_exam_attention', { codes: attention.join(', ') });
    if (exams.some((e) => e.violations_per_submission >= 1 && e.submitted >= 3)) c.rec('rec_integrity');
    if (!c.has('critical')) c.find('good', 'org_summary_ok');
  }
  const { findings, recommendations } = c.done();
  const critical = findings.filter((f) => f.severity === 'critical').length, warn = findings.filter((f) => f.severity === 'warn').length;
  const summary = totalMarked ? W.summary_overall({ exams: exams.length, n: totalMarked, mean: totals.mean, rate: totals.pass_rate, critical, warn }) : W.summary_empty();
  return {
    scope: 'overall', lang, generated_at: new Date().toISOString(), range: { from: from || null, to: to || null },
    sample: { marked: totalMarked, submitted: totalSubmitted, small: totalMarked > 0 && totalMarked < 5 },
    summary, totals, exams, topics, comparison, findings, recommendations,
  };
}
