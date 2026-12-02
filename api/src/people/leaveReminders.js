// Reminders of upcoming leave (Settings -> Leave settings -> Custom settings).
// A few days before approved leave starts, the employee is reminded, and so is
// their backup person. Each request is reminded once. Runs every hour for every
// organisation that switched it on; HR can also run it by hand.
import { pool } from '../db.js';
import { notifyUser } from '../notify.js';
import { L } from '../mailer.js';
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
