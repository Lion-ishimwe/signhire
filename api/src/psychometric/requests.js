// Paid psychometric assessments.
//
// The platform owner sets a price per taker on an assessment. An organisation
// does not invite people to a priced assessment directly: it sends a request
// (the dates it will be used, the people who will take it), sees the amount,
// and confirms it has paid. The platform owner gets an email with an Approve
// button. Only on approval are the takers invited, for those dates.
import crypto from 'crypto';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { sendMail, APP_URL, L, niceDate } from '../mailer.js';
import { cleanPeople, ensureTakers, welcomeTaker, dropUnusedTakers } from './outside.js';

export const CURRENCY = 'RWF';
export const money = (n) => `${CURRENCY} ${Number(n || 0).toLocaleString('en-US')}`;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const nice = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const ROW = `SELECT r.id, r.company_id, r.test_id, r.requested_by, r.norm_group_id, r.unit_price, r.takers, r.amount, r.paid_confirmed, r.payment_ref,
    r.status, r.token, r.decided_by_name, r.decided_at, r.decline_reason, r.created_at,
    DATE_FORMAT(r.starts_on, '%Y-%m-%d') AS starts_on, DATE_FORMAT(r.ends_on, '%Y-%m-%d') AS ends_on,
    t.title AS test_title, c.name AS company, u.name AS requester, u.email AS requester_email
  FROM psychometric_requests r
  JOIN psychometric_tests t ON t.id = r.test_id
  JOIN companies c ON c.id = r.company_id
  LEFT JOIN users u ON u.id = r.requested_by`;

const shape = (r, { withToken = false } = {}) => r && ({
  id: r.id, company_id: r.company_id, company: r.company, test_id: r.test_id, test_title: r.test_title,
  requester: r.requester || r.requester_email || '', starts_on: r.starts_on, ends_on: r.ends_on,
  unit_price: r.unit_price, takers: r.takers, amount: r.amount, currency: CURRENCY,
  paid_confirmed: !!r.paid_confirmed, payment_ref: r.payment_ref || '', status: r.status,
  decided_by_name: r.decided_by_name || '', decided_at: r.decided_at, decline_reason: r.decline_reason || '', created_at: r.created_at,
  ...(withToken ? { token: r.token } : {}),
});

export async function requestById(id) {
  const [[r]] = await pool.query(`${ROW} WHERE r.id = ?`, [id]);
  return r || null;
}
export async function requestByToken(token) {
  if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
  const [[r]] = await pool.query(`${ROW} WHERE r.token = ?`, [token]);
  return r || null;
}
export async function takersOf(requestId) {
  const [rows] = await pool.query(
    'SELECT u.id, u.name, u.email, k.created_account FROM psychometric_request_takers k JOIN users u ON u.id = k.candidate_id WHERE k.request_id = ? ORDER BY u.name, u.id', [requestId]);
  return rows;
}
export async function listRequests({ companyId = null } = {}) {
  const [rows] = await pool.query(`${ROW} ${companyId ? 'WHERE r.company_id = ?' : ''} ORDER BY r.status = 'pending' DESC, r.id DESC LIMIT 300`, companyId ? [companyId] : []);
  return rows.map((r) => shape(r));
}
export const publicView = async (r) => ({ ...shape(r), takers_list: (await takersOf(r.id)).map((k) => k.name || k.email) });

// The organisation asks to use a priced assessment
// people: [{ name, email }] for takers who are not in the system yet
export async function createRequest({ user, testId, candidateIds = [], applicantIds = [], people = [], startsOn, endsOn, normGroupId = null, paidConfirmed = false, paymentRef = '' }) {
  const companyId = user.company_id;
  const [[test]] = await pool.query(
    "SELECT id, title, price FROM psychometric_tests WHERE id = ? AND deleted_at IS NULL AND status = 'published' AND is_standard = 1 AND company_id IS NULL", [testId]);
  if (!test) throw fail('That assessment is not available any more', 404);
  if (!(test.price > 0)) throw fail('This assessment is free. Invite the participants directly.');
  if (!isDate(startsOn) || !isDate(endsOn)) throw fail('Choose the first and the last day the assessment will be used');
  if (endsOn < startsOn) throw fail('The last day cannot be before the first day');
  const [[{ today }]] = await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
  if (endsOn < today) throw fail('The last day is already past');
  if (!paidConfirmed) throw fail('Confirm that the amount has been paid before sending the request');

  // who takes it: candidate accounts picked directly, or the accounts of applicants on the board
  const ids = new Set(candidateIds.map(Number).filter(Number.isInteger));
  const noAccount = [];
  const wantedApplicants = applicantIds.map(Number).filter(Number.isInteger);
  if (wantedApplicants.length) {
    const [apps] = await pool.query('SELECT id, name, candidate_user_id FROM applicants WHERE id IN (?) AND company_id = ?', [wantedApplicants, companyId]);
    for (const a of apps) { if (a.candidate_user_id) ids.add(a.candidate_user_id); else noAccount.push(a.name); }
  }
  // people outside the system get a candidate account, quietly: they hear nothing until the request is approved
  const outside = cleanPeople(people);
  if (ids.size + outside.length === 0 && !noAccount.length) throw fail('Choose at least one person to take the assessment');
  const made = outside.length ? await ensureTakers({ companyId, people: outside, actor: user, welcomeNow: false }) : { users: [], problems: [] };
  if (outside.length && !made.users.length && !ids.size) throw fail(made.problems.join('. '));
  const createdIds = new Set(made.users.filter((u) => u.created).map((u) => u.id));
  for (const u of made.users) ids.add(u.id);
  const [cands] = ids.size ? await pool.query(
    "SELECT id, name, email FROM users WHERE id IN (?) AND company_id = ? AND role = 'candidate' AND deleted_at IS NULL", [[...ids], companyId]) : [[]];
  // leave out anyone who already has this assessment or is already waiting in another request
  const [busy] = cands.length ? await pool.query(
    `SELECT candidate_id FROM psychometric_invites WHERE test_id = ? AND candidate_id IN (?)
     UNION SELECT k.candidate_id FROM psychometric_request_takers k JOIN psychometric_requests r ON r.id = k.request_id
           WHERE r.test_id = ? AND r.status = 'pending' AND k.candidate_id IN (?)`,
    [test.id, cands.map((c) => c.id), test.id, cands.map((c) => c.id)]) : [[]];
  const taken = new Set(busy.map((b) => b.candidate_id));
  const takers = cands.filter((c) => !taken.has(c.id));
  if (!takers.length) {
    await dropUnusedTakers([...createdIds]);
    throw fail(noAccount.length && !cands.length ? 'These candidates have no account yet, so they cannot take an assessment'
      : cands.length ? 'Everyone chosen already has this assessment, or is already in a request that is waiting for approval' : 'Choose at least one person to take the assessment');
  }

  const [groups] = await pool.query('SELECT id FROM psychometric_norm_groups WHERE test_id = ?', [test.id]);
  let group = null;
  if (groups.length) {
    group = groups.find((g) => g.id === Number(normGroupId))?.id || (groups.length === 1 ? groups[0].id : null);
    if (!group) { await dropUnusedTakers([...createdIds]); throw fail('Choose the norm group these participants belong to'); }
  }

  const amount = test.price * takers.length;
  const token = crypto.randomBytes(24).toString('hex');
  const ref = String(paymentRef || '').trim().slice(0, 190) || null;
  const [ins] = await pool.query(
    `INSERT INTO psychometric_requests (company_id, test_id, requested_by, starts_on, ends_on, norm_group_id, unit_price, takers, amount, paid_confirmed, payment_ref, token)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [companyId, test.id, user.id, startsOn, endsOn, group, test.price, takers.length, amount, ref, token]);
  await pool.query('INSERT INTO psychometric_request_takers (request_id, candidate_id, created_account) VALUES ?', [takers.map((k) => [ins.insertId, k.id, createdIds.has(k.id) ? 1 : 0])]);
  audit(user, 'psych_request', `Requested "${test.title}" for ${takers.length} taker(s), ${money(amount)}, ${startsOn} to ${endsOn}`);

  const r = await requestById(ins.insertId);
  const [owners] = await pool.query("SELECT email, name FROM users WHERE role = 'superadmin' AND is_active = 1 AND deleted_at IS NULL");
  const link = `${APP_URL}/approve/psychometric/${token}`;
  for (const o of owners) {
    await sendMail({
      to: o.email,
      subject: L(`Approve: ${r.company} paid ${money(amount)} for "${test.title}"`, `À approuver : ${r.company} a payé ${money(amount)} pour « ${test.title} »`),
      body: L([
        `Hello ${o.name || ''},`,
        `${r.company} asks to use the assessment "${test.title}" and confirms that it has paid.`,
        [`Amount: ${money(amount)} (${takers.length} taker${takers.length === 1 ? '' : 's'} x ${money(test.price)})`,
          `Dates of use: ${nice(startsOn)} to ${nice(endsOn)}`,
          `Requested by: ${r.requester || ''} (${r.requester_email || ''})`,
          ref ? `Payment reference: ${ref}` : null].filter(Boolean).join('\n'),
        `Takers:\n${takers.map((k) => `- ${k.name || k.email}`).join('\n')}`,
        'Check that the payment arrived, then approve. The takers are invited only once you approve.',
      ].join('\n\n'), [
        `Bonjour ${o.name || ''},`,
        `${r.company} demande à utiliser l'évaluation « ${test.title} » et confirme avoir payé.`,
        [`Montant : ${money(amount)} (${takers.length} participant${takers.length === 1 ? '' : 's'} x ${money(test.price)})`,
          `Dates d'utilisation : du ${niceDate(startsOn, 'fr')} au ${niceDate(endsOn, 'fr')}`,
          `Demandé par : ${r.requester || ''} (${r.requester_email || ''})`,
          ref ? `Référence de paiement : ${ref}` : null].filter(Boolean).join('\n'),
        `Participants :\n${takers.map((k) => `- ${k.name || k.email}`).join('\n')}`,
        "Vérifiez que le paiement est bien arrivé, puis approuvez. Les participants ne sont invités qu'une fois la demande approuvée.",
      ].join('\n\n')),
      buttons: [
        { label: L('Approve', 'Approuver'), url: `${link}?do=approve`, kind: 'approve' },
        { label: L('Decline', 'Refuser'), url: `${link}?do=decline`, kind: 'decline' },
        { label: L('View the request', 'Voir la demande'), url: `${link}?do=view`, kind: 'plain' },
      ],
    }).catch((e) => console.error('psychometric request email failed:', e.message));
  }
  return { ...shape(r), skipped: cands.length - takers.length, no_account: noAccount, problems: made.problems };
}

// The platform owner approves or declines. `by` is a display name.
export async function decideRequest({ r, action, reason = '', by, user = null }) {
  if (r.status !== 'pending') throw fail(`This request was already ${r.status}${r.decided_by_name ? ` by ${r.decided_by_name}` : ''}`, 409);
  const approve = action === 'approve';
  const why = approve ? null : String(reason || '').trim().slice(0, 500) || null;
  const [upd] = await pool.query(
    "UPDATE psychometric_requests SET status = ?, decided_by = ?, decided_by_name = ?, decided_at = NOW(), decline_reason = ? WHERE id = ? AND status = 'pending'",
    [approve ? 'approved' : 'declined', user?.id || null, String(by || '').slice(0, 190), why, r.id]);
  if (!upd.affectedRows) throw fail('This request was already decided', 409);
  const takers = await takersOf(r.id);
  let invited = 0;
  if (approve) {
    for (const k of takers) {
      // someone from outside the system: now they get their account details, then the invitation
      if (k.created_account) await welcomeTaker(k.id, r.company_id);
      try {
        await pool.query(
          'INSERT INTO psychometric_invites (test_id, candidate_id, invited_by, norm_group_id, opens_on, closes_on, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [r.test_id, k.id, r.requested_by, r.norm_group_id, r.starts_on, r.ends_on, r.id]);
      } catch (e) { if (e.code === 'ER_DUP_ENTRY') continue; throw e; }
      invited++;
      await sendMail({
        companyId: r.company_id, to: k.email, subject: L(`Assessment invitation: ${r.test_title}`, `Invitation à une évaluation : ${r.test_title}`),
        body: L(`Hello ${k.name || ''},\n\nYou have been invited to complete the assessment "${r.test_title}".\n\nIt is open from ${nice(r.starts_on)} to ${nice(r.ends_on)}.\n\nThere are no right or wrong answers and no time limit. Answer each statement honestly, based on how you usually think and behave.\n\nSign in to start.`,
          `Bonjour ${k.name || ''},\n\nNous vous invitons à passer l'évaluation « ${r.test_title} ».\n\nElle est ouverte du ${niceDate(r.starts_on, 'fr')} au ${niceDate(r.ends_on, 'fr')}.\n\nIl n'y a pas de bonnes ou de mauvaises réponses, ni de limite de temps. Répondez honnêtement à chaque affirmation, selon votre façon habituelle de penser et d'agir.\n\nConnectez-vous pour commencer.`),
        buttons: [{ label: L('Open my assessments', 'Ouvrir mes évaluations'), url: `${APP_URL}/login`, kind: 'primary' }],
      }).catch((e) => console.error('assessment invitation email failed:', e.message));
    }
  }
  if (r.requester_email) {
    await sendMail({
      companyId: r.company_id, to: r.requester_email,
      subject: approve
        ? L(`Approved: "${r.test_title}" for ${r.takers} taker${r.takers === 1 ? '' : 's'}`, `Approuvée : « ${r.test_title} » pour ${r.takers} participant${r.takers === 1 ? '' : 's'}`)
        : L(`Not approved: "${r.test_title}"`, `Non approuvée : « ${r.test_title} »`),
      body: approve
        ? L(`Hello ${r.requester || ''},\n\nYour request to use "${r.test_title}" was approved (${money(r.amount)}).\n\n${invited} participant${invited === 1 ? ' has' : 's have'} been invited by email. The assessment is open from ${nice(r.starts_on)} to ${nice(r.ends_on)}.`,
          `Bonjour ${r.requester || ''},\n\nVotre demande d'utilisation de « ${r.test_title} » a été approuvée (${money(r.amount)}).\n\n${invited} participant${invited === 1 ? ' a été invité' : 's ont été invités'} par e-mail. L'évaluation est ouverte du ${niceDate(r.starts_on, 'fr')} au ${niceDate(r.ends_on, 'fr')}.`)
        : L(`Hello ${r.requester || ''},\n\nYour request to use "${r.test_title}" (${money(r.amount)}) was not approved.${why ? `\n\nReason: ${why}` : ''}\n\nNobody was invited. Reply to this email if you think this is a mistake.`,
          `Bonjour ${r.requester || ''},\n\nVotre demande d'utilisation de « ${r.test_title} » (${money(r.amount)}) n'a pas été approuvée.${why ? `\n\nMotif : ${why}` : ''}\n\nPersonne n'a été invité. Répondez à cet e-mail si vous pensez qu'il s'agit d'une erreur.`),
      buttons: [{ label: L('Open psychometric assessments', 'Ouvrir les évaluations psychométriques'), url: `${APP_URL}/psychometric`, kind: 'primary' }],
    }).catch((e) => console.error('psychometric decision email failed:', e.message));
  }
  // declined: the accounts made only for this request, and never used, go away again
  if (!approve) await dropUnusedTakers(takers.filter((k) => k.created_account).map((k) => k.id));
  audit(user || { id: null, company_id: null, role: 'superadmin', name: by }, 'psych_request_decided',
    `${approve ? 'Approved' : 'Declined'} request #${r.id} of ${r.company} for "${r.test_title}" (${money(r.amount)})${approve ? `, ${invited} invited` : ''}`);
  return { status: approve ? 'approved' : 'declined', invited };
}

// The organisation withdraws a request nobody decided yet
export async function withdrawRequest({ id, user }) {
  const [[cur]] = await pool.query("SELECT id FROM psychometric_requests WHERE id = ? AND company_id = ? AND status = 'pending'", [id, user.company_id]);
  if (!cur) throw fail('Only a request that is still waiting can be withdrawn', 409);
  const made = (await takersOf(cur.id)).filter((k) => k.created_account).map((k) => k.id);
  const [d] = await pool.query("DELETE FROM psychometric_requests WHERE id = ? AND company_id = ? AND status = 'pending'", [id, user.company_id]);
  if (!d.affectedRows) throw fail('Only a request that is still waiting can be withdrawn', 409);
  await dropUnusedTakers(made);
  audit(user, 'psych_request', `Withdrew psychometric request #${id}`);
}
