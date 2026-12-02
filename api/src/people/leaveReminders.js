// Reminders of upcoming leave (Settings -> Leave settings -> Custom settings).
// A few days before approved leave starts, the employee is reminded, and so is
// their backup person. Each request is reminded once. Runs every hour for every
// organisation that switched it on; HR can also run it by hand.
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { notifyUser } from '../notify.js';
import { L, sendMail, APP_URL, niceDate } from '../mailer.js';
import { getSettings } from './leave.js';

export async function sendLeaveReminders(onlyCompanyId = null) {
  const [companies] = await pool.query(`SELECT id FROM companies WHERE people_enabled = 1 AND leave_settings IS NOT NULL${onlyCompanyId ? ' AND id = ?' : ''}`, onlyCompanyId ? [onlyCompanyId] : []);
  let sent = 0;
  for (const c of companies) {
    const { custom } = await getSettings(c.id);
    if (!custom.reminders.enabled) continue;
    const [rows] = await pool.query(
      `SELECT r.id, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date, r.days, t.name AS type,
              CONCAT(e.first_name, ' ', e.last_name) AS employee, e.user_id, b.user_id AS backup_user_id
       FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.type_id LEFT JOIN employees b ON b.id = r.backup_id
       WHERE r.company_id = ? AND r.status = 'approved' AND r.reminded_at IS NULL AND r.start_date > CURDATE() AND r.start_date <= DATE_ADD(CURDATE(), INTERVAL ? DAY)`, [c.id, custom.reminders.days_before]);
    for (const r of rows) {
      // marked first, so two runs never remind twice
      const [m] = await pool.query('UPDATE leave_requests SET reminded_at = NOW() WHERE id = ? AND reminded_at IS NULL', [r.id]);
      if (!m.affectedRows) continue;
      const when = `${Number(r.days)} day(s), from ${r.start_date} to ${r.end_date}`;
      const whenFr = `${Number(r.days)} jour(s), du ${r.start_date} au ${r.end_date}`;
      if (r.user_id) await notifyUser(r.user_id, 'leave_reminder', { subject: L(`Your ${r.type} starts on ${r.start_date}`, `Votre congé (${r.type}) commence le ${r.start_date}`), body: L(`${when}. Remember to hand over before you leave.`, `${whenFr}. Pensez à effectuer la passation avant votre départ.`), link: '/my/leave', companyId: c.id }).catch(() => {});
      if (r.backup_user_id) await notifyUser(r.backup_user_id, 'leave_reminder', { subject: L(`${r.employee} is on leave from ${r.start_date}`, `${r.employee} est en congé à partir du ${r.start_date}`), body: L(`You are their backup person. ${when}.`, `Vous assurez son remplacement. ${whenFr}.`), link: '/my/leave', companyId: c.id }).catch(() => {});
      sent++;
    }
  }
  return sent;
}

// Leave plans. A plan is not a request: a set number of days before the planned
// leave starts, the planner gets an email with two buttons, "Request this leave"
// and "Cancel the plan". Each plan is asked about once. The link is private to
// the plan (only its hash is kept), so the buttons work without signing in.
export async function sendPlanReminders(onlyCompanyId = null) {
  const [companies] = await pool.query(`SELECT id FROM companies WHERE people_enabled = 1${onlyCompanyId ? ' AND id = ?' : ''}`, onlyCompanyId ? [onlyCompanyId] : []);
  let sent = 0;
  for (const c of companies) {
    const { custom } = await getSettings(c.id);
    const rule = custom.plans;
    if (!rule.enabled || !rule.remind_days) continue;
    const [rows] = await pool.query(
      `SELECT p.id, DATE_FORMAT(p.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(p.end_date, '%Y-%m-%d') AS end_date, p.note, t.name AS type,
              e.first_name, e.email AS work_email, u.email AS account_email
       FROM leave_plans p JOIN employees e ON e.id = p.employee_id AND e.deleted_at IS NULL LEFT JOIN users u ON u.id = e.user_id AND u.deleted_at IS NULL LEFT JOIN leave_types t ON t.id = p.type_id
       WHERE p.company_id = ? AND p.reminded_at IS NULL AND p.start_date >= CURDATE() AND p.start_date <= DATE_ADD(CURDATE(), INTERVAL ? DAY)`, [c.id, rule.remind_days]);
    for (const p of rows) {
      const to = p.account_email || p.work_email;
      if (!to) continue;
      const token = crypto.randomBytes(24).toString('hex');
      // marked first, so two runs never ask twice
      const [m] = await pool.query('UPDATE leave_plans SET reminded_at = NOW(), token_hash = ? WHERE id = ? AND reminded_at IS NULL', [crypto.createHash('sha256').update(token).digest('hex'), p.id]);
      if (!m.affectedRows) continue;
      const link = `${APP_URL}/leave/plan/${token}`;
      const one = p.start_date === p.end_date;
      await sendMail({
        companyId: c.id, to,
        subject: L(`Your planned leave starts on ${niceDate(p.start_date, 'en')}: request it or cancel it`, `Votre congé planifié commence le ${niceDate(p.start_date, 'fr')} : demandez-le ou annulez-le`),
        body: L(
          `Hello ${p.first_name || ''},\n\nYou planned leave${p.type ? ` (${p.type})` : ''} ${one ? `on ${niceDate(p.start_date, 'en')}` : `from ${niceDate(p.start_date, 'en')} to ${niceDate(p.end_date, 'en')}`}.${p.note ? `\n\nYour note: ${p.note}` : ''}\n\nA plan is not a request. If you still want this leave, send the request now so it can be approved in time. If your plans changed, cancel it.`,
          `Bonjour ${p.first_name || ''},\n\nVous avez planifié un congé${p.type ? ` (${p.type})` : ''} ${one ? `le ${niceDate(p.start_date, 'fr')}` : `du ${niceDate(p.start_date, 'fr')} au ${niceDate(p.end_date, 'fr')}`}.${p.note ? `\n\nVotre note : ${p.note}` : ''}\n\nUn congé planifié n'est pas une demande. Si vous souhaitez toujours prendre ce congé, envoyez la demande maintenant afin qu'elle soit approuvée à temps. Si vos projets ont changé, annulez-le.`),
        buttons: [
          { label: L('Request this leave', 'Demander ce congé'), url: `${link}?do=request`, kind: 'approve' },
          { label: L('Cancel the plan', 'Annuler le congé planifié'), url: `${link}?do=cancel`, kind: 'decline' },
          { label: L('View the plan', 'Voir le congé planifié'), url: `${link}?do=view`, kind: 'plain' },
        ],
      }).catch((e) => console.error('leave plan reminder failed:', e.message));
      sent++;
    }
  }
  return sent;
}
