// Giving a candidate an exam or a psychometric assessment at the moment they
// enter a stage that asks for one (Assessment -> an exam, Psychometrics -> a
// psychometric assessment). The recruiter picks it in the window shown by the
// board; one choice can be applied to several candidates moved together.
import { pool } from '../db.js';
import { sendMail, APP_URL, L } from '../mailer.js';

export const ASSIGNS = ['exam', 'psychometric'];

// What can be picked for a stage of this kind
export async function assignOptions(companyId, kind) {
  if (kind === 'exam') {
    const [exams] = await pool.query(
      "SELECT id, code, title, duration_minutes, status FROM exams WHERE company_id = ? AND deleted_at IS NULL AND status IN ('draft', 'published') ORDER BY status = 'published' DESC, id DESC LIMIT 300", [companyId]);
    return { kind, items: exams.map((e) => ({ id: e.id, title: e.title, detail: [e.code, `${e.duration_minutes} min`, e.status === 'draft' ? 'draft: publish it before candidates can start' : null].filter(Boolean).join(' · ') })) };
  }
  if (kind === 'psychometric') {
    const [[c]] = await pool.query('SELECT psychometric_enabled FROM companies WHERE id = ?', [companyId]);
    if (!c?.psychometric_enabled) return { kind, items: [], unavailable: 'Psychometric assessments are not switched on for your organisation. Ask the platform owner to enable them.' };
    const [tests] = await pool.query(
      "SELECT t.id, t.title, t.is_standard, t.price, (SELECT COUNT(*) FROM psychometric_items i WHERE i.test_id = t.id) AS items FROM psychometric_tests t WHERE t.deleted_at IS NULL AND t.status = 'published' AND (t.company_id = ? OR (t.is_standard = 1 AND t.company_id IS NULL)) ORDER BY t.is_standard DESC, t.id DESC LIMIT 300", [companyId]);
    const ids = tests.map((t) => t.id);
    const [groups] = ids.length ? await pool.query('SELECT id, test_id, name FROM psychometric_norm_groups WHERE test_id IN (?) ORDER BY id', [ids]) : [[]];
    return { kind, items: tests.map((t) => ({ id: t.id, title: t.title, detail: `${t.items} statement${t.items === 1 ? '' : 's'}`, price: t.is_standard ? t.price : 0, currency: 'RWF', groups: groups.filter((g) => g.test_id === t.id).map((g) => ({ id: g.id, name: g.name })) })) };
  }
  return { kind: null, items: [] };
}

const fail = (message) => Object.assign(new Error(message), { status: 400 });

// Assign to the candidate account of one applicant. Returns { kind, title, already }.
export async function assignToApplicant({ applicantId, companyId, user, kind, itemId, normGroupId = null }) {
  const [[a]] = await pool.query('SELECT a.id, a.name, a.candidate_user_id, u.email, u.name AS user_name FROM applicants a LEFT JOIN users u ON u.id = a.candidate_user_id AND u.deleted_at IS NULL WHERE a.id = ? AND a.company_id = ?', [applicantId, companyId]);
  if (!a?.candidate_user_id || !a.email) throw fail('This candidate has no account yet, so nothing could be assigned. Open the candidate and create the account first.');
  if (kind === 'exam') {
    const [[exam]] = await pool.query("SELECT id, code, title, duration_minutes FROM exams WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND status IN ('draft', 'published')", [itemId, companyId]);
    if (!exam) throw fail('That exam is not available any more');
    try {
      await pool.query('INSERT INTO assignments (exam_id, candidate_id) VALUES (?, ?)', [exam.id, a.candidate_user_id]);
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') return { kind, title: exam.title, already: true }; throw e; }
    await sendMail({
      companyId, to: a.email, subject: L(`New exam assigned: ${exam.code}`, `Nouvel examen attribué : ${exam.code}`),
      body: L(`Hello ${a.user_name || a.name || ''},\n\nYou have been assigned the exam "${exam.title}" (${exam.code}).\nDuration: ${exam.duration_minutes} minutes.\n\nSign in to see it.`,
        `Bonjour ${a.user_name || a.name || ''},\n\nL'examen « ${exam.title} » (${exam.code}) vous a été attribué.\nDurée : ${exam.duration_minutes} minutes.\n\nConnectez-vous pour le consulter.`),
      buttons: [{ label: L('Open my exams', 'Ouvrir mes examens'), url: `${APP_URL}/login`, kind: 'primary' }],
    }).catch((e) => console.error('exam assignment email failed:', e.message));
    return { kind, title: exam.title, already: false };
  }
  if (kind === 'psychometric') {
    const [[c]] = await pool.query('SELECT psychometric_enabled FROM companies WHERE id = ?', [companyId]);
    if (!c?.psychometric_enabled) throw fail('Psychometric assessments are not switched on for your organisation');
    const [[test]] = await pool.query("SELECT id, title, is_standard, price FROM psychometric_tests WHERE id = ? AND deleted_at IS NULL AND status = 'published' AND (company_id = ? OR (is_standard = 1 AND company_id IS NULL))", [itemId, companyId]);
    if (!test) throw fail('That assessment is not available any more');
    if (test.is_standard && test.price > 0) throw fail('That assessment is paid. Send a request for it; the candidate is invited once the request is approved.');
    const [groups] = await pool.query('SELECT id FROM psychometric_norm_groups WHERE test_id = ?', [test.id]);
    let group = null;
    if (groups.length) {
      group = groups.find((g) => g.id === Number(normGroupId))?.id || (groups.length === 1 ? groups[0].id : null);
      if (!group) throw fail('Choose the norm group these candidates belong to');
    }
    try {
      await pool.query('INSERT INTO psychometric_invites (test_id, candidate_id, invited_by, norm_group_id) VALUES (?, ?, ?, ?)', [test.id, a.candidate_user_id, user.id, group]);
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') return { kind, title: test.title, already: true }; throw e; }
    await sendMail({
      companyId, to: a.email, subject: L(`Assessment invitation: ${test.title}`, `Invitation à une évaluation : ${test.title}`),
      body: L(`Hello ${a.user_name || a.name || ''},\n\nYou have been invited to complete the assessment "${test.title}".\n\nThere are no right or wrong answers and no time limit. Answer each statement honestly, based on how you usually think and behave.\n\nSign in to start.`,
        `Bonjour ${a.user_name || a.name || ''},\n\nVous êtes invité(e) à passer l'évaluation « ${test.title} ».\n\nIl n'y a ni bonne ni mauvaise réponse, et aucune limite de temps. Répondez à chaque affirmation honnêtement, selon votre façon habituelle de penser et d'agir.\n\nConnectez-vous pour commencer.`),
      buttons: [{ label: L('Open my assessments', 'Ouvrir mes évaluations'), url: `${APP_URL}/login`, kind: 'primary' }],
    }).catch((e) => console.error('assessment invitation email failed:', e.message));
    return { kind, title: test.title, already: false };
  }
  throw fail('Nothing to assign');
}
