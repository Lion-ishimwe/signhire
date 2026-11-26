// Live messages from staff to candidates who are sitting an exam or an
// interview right now. Delivery rides on the candidate's existing heartbeat
// (every ~6 s), so nothing new is polled. Each recipient gets one receipt:
// delivered (shown as a pop-up), acknowledged (OK pressed) or dismissed
// (auto-closed after 15 s without OK). Messages stay on the record and are
// shown to reviewers next to the candidate's evidence.
import { pool } from './db.js';

export const MAX_BODY = 1000;

export const cleanBody = (v) => String(v ?? '').trim().slice(0, MAX_BODY);

// Create the message and a receipt for every recipient sitting right now.
export async function sendMessage({ companyId, kind, contextId, targetId = null, includeLate = false, body, sender, recipients }) {
  const [r] = await pool.query(
    'INSERT INTO live_messages (company_id, kind, context_id, target_id, include_late, body, sender_id, sender_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [companyId, kind, contextId, targetId, includeLate ? 1 : 0, body, sender?.id || null, sender?.name || null]
  );
  const ids = [...new Set(recipients.map(Number).filter(Boolean))];
  if (ids.length) {
    await pool.query('INSERT IGNORE INTO live_message_receipts (message_id, recipient_id) VALUES ?', [ids.map((id) => [r.insertId, id])]);
  }
  return { id: r.insertId, recipients: ids.length };
}

// Messages waiting for one recipient: receipts not yet delivered, plus
// "everyone" messages flagged include_late that this recipient never got
// (they started after it was sent). Marks them delivered and returns them.
export async function takePending(kind, contextId, recipientId) {
  const [rows] = await pool.query(
    `SELECT m.id, m.body, m.sender_name, m.created_at
     FROM live_messages m
     LEFT JOIN live_message_receipts r ON r.message_id = m.id AND r.recipient_id = ?
     WHERE m.kind = ? AND m.context_id = ?
       AND ((r.id IS NOT NULL AND r.delivered_at IS NULL)
            OR (r.id IS NULL AND m.target_id IS NULL AND m.include_late = 1 AND m.created_at > DATE_SUB(NOW(), INTERVAL 1 DAY)))
     ORDER BY m.created_at`,
    [recipientId, kind, contextId]
  );
  if (!rows.length) return [];
  await pool.query(
    'INSERT INTO live_message_receipts (message_id, recipient_id, delivered_at) VALUES ? ON DUPLICATE KEY UPDATE delivered_at = COALESCE(delivered_at, NOW())',
    [rows.map((m) => [m.id, recipientId, new Date()])]
  );
  return rows.map((m) => ({ id: m.id, body: m.body, from: m.sender_name || 'Invigilator', at: m.created_at }));
}

// OK pressed (ok=true) or closed by itself after the timeout (ok=false)
export async function acknowledge(recipientId, messageId, ok) {
  const col = ok ? 'acked_at' : 'dismissed_at';
  const [r] = await pool.query(
    `UPDATE live_message_receipts SET ${col} = COALESCE(${col}, NOW()), delivered_at = COALESCE(delivered_at, NOW()) WHERE message_id = ? AND recipient_id = ?`,
    [messageId, recipientId]
  );
  return r.affectedRows > 0;
}

const stateOf = (r) => (r.acked_at ? 'ok' : r.dismissed_at ? 'dismissed' : r.delivered_at ? 'shown' : 'sent');

// Everything one recipient received (candidate's history / reviewer's record)
export async function historyFor(kind, recipientId) {
  const [rows] = await pool.query(
    `SELECT m.id, m.body, m.sender_name, m.created_at, m.target_id, r.delivered_at, r.acked_at, r.dismissed_at
     FROM live_message_receipts r JOIN live_messages m ON m.id = r.message_id
     WHERE m.kind = ? AND r.recipient_id = ? ORDER BY m.created_at`,
    [kind, recipientId]
  );
  return rows.map((r) => ({ id: r.id, body: r.body, from: r.sender_name || 'Invigilator', at: r.created_at, to_all: r.target_id == null, state: stateOf(r), delivered_at: r.delivered_at, acked_at: r.acked_at, dismissed_at: r.dismissed_at }));
}

// Latest message per recipient (for the live wall tiles): { [recipientId]: {body, state, at} }
export async function lastMessageMap(kind, recipientIds) {
  const ids = recipientIds.map(Number).filter(Boolean);
  if (!ids.length) return {};
  const [rows] = await pool.query(
    `SELECT r.recipient_id, m.id, m.body, m.created_at, r.delivered_at, r.acked_at, r.dismissed_at
     FROM live_message_receipts r JOIN live_messages m ON m.id = r.message_id
     WHERE m.kind = ? AND r.recipient_id IN (?) ORDER BY m.id DESC`,
    [kind, ids]
  );
  const out = {};
  for (const r of rows) if (!out[r.recipient_id]) out[r.recipient_id] = { id: r.id, body: r.body, at: r.created_at, state: stateOf(r) };
  return out;
}

// Recent messages sent in one exam / interview with receipt counts (staff panel)
export async function sentIn(kind, contextId, companyId, limit = 30) {
  const [rows] = await pool.query(
    `SELECT m.id, m.body, m.sender_name, m.created_at, m.target_id, m.include_late,
            (SELECT COUNT(*) FROM live_message_receipts r WHERE r.message_id = m.id) AS recipients,
            (SELECT COUNT(*) FROM live_message_receipts r WHERE r.message_id = m.id AND r.delivered_at IS NOT NULL) AS shown,
            (SELECT COUNT(*) FROM live_message_receipts r WHERE r.message_id = m.id AND r.acked_at IS NOT NULL) AS ok
     FROM live_messages m
     WHERE m.kind = ? AND m.context_id = ? AND m.company_id = ?
     ORDER BY m.created_at DESC LIMIT ?`,
    [kind, contextId, companyId, limit]
  );
  return rows.map((m) => ({ id: m.id, body: m.body, from: m.sender_name, at: m.created_at, to_all: m.target_id == null, include_late: !!m.include_late, recipients: m.recipients, shown: m.shown, ok: m.ok }));
}
