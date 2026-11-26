// In-memory state of the live interview rooms: who is in the room of one
// invite (candidate and interviewers), the WebRTC signalling mailboxes between
// them, and when the interview started and ended. Nothing here is persisted:
// a room exists while people poll it, and the only facts that reach the
// database are the invite's status changes and the room events logged by the
// routes. Browser-to-browser media never passes through the API: peers
// exchange offers and answers here, then talk directly (or via the TURN relay).
import crypto from 'node:crypto';

const rooms = new Map(); // inviteId -> { participants: Map<peerId, p>, inbox: Map<peerId, msg[]>, startedAt, endedAt, seq }
const STALE_MS = 20_000;          // a participant who stopped polling is gone after this
const KEEP_ENDED_MS = 10 * 60_000; // an ended room stays around so late polls learn it ended
const MAX_INBOX = 60;

const get = (id) => {
  let r = rooms.get(id);
  if (!r) { r = { participants: new Map(), inbox: new Map(), startedAt: null, endedAt: null, seq: 0, questionId: null }; rooms.set(id, r); }
  return r;
};
const iso = (t) => (t ? new Date(t).toISOString() : null);
const pub = (p) => ({ peer_id: p.peerId, role: p.role, name: p.name, joined_at: p.joinedAt, cam: p.cam, mic: p.mic });
const snapshot = (r) => ({ participants: [...r.participants.values()].map(pub), started_at: iso(r.startedAt), ended_at: iso(r.endedAt), current_question_id: r.questionId || null, server_now: new Date().toISOString() });

function bye(r, peerId) {
  for (const [pid, box] of r.inbox) if (pid !== peerId) box.push({ id: ++r.seq, from: peerId, type: 'bye', payload: {}, at: Date.now() });
}
function prune(r) {
  const now = Date.now();
  for (const [pid, p] of r.participants) {
    if (now - p.lastSeen > STALE_MS) { r.participants.delete(pid); r.inbox.delete(pid); bye(r, pid); }
  }
}
// The interview starts when a candidate and an interviewer are in the room together
function maybeStart(r) {
  if (r.startedAt) return;
  const roles = new Set([...r.participants.values()].map((p) => p.role));
  if (roles.has('candidate') && roles.has('interviewer')) r.startedAt = Date.now();
}

export function roomState(inviteId) {
  const r = rooms.get(inviteId);
  if (!r) return { participants: [], started_at: null, ended_at: null, current_question_id: null, server_now: new Date().toISOString() };
  prune(r);
  return snapshot(r);
}

// Returns null when the room has ended. A person joining again (page reload)
// replaces their previous presence, and the others are told to drop it.
export function joinRoom(inviteId, { userId, role, name }) {
  const r = get(inviteId);
  if (r.endedAt) return null;
  prune(r);
  for (const [pid, p] of r.participants) if (p.userId === userId && p.role === role) { r.participants.delete(pid); r.inbox.delete(pid); bye(r, pid); }
  const peerId = crypto.randomBytes(6).toString('hex');
  const now = Date.now();
  r.participants.set(peerId, { peerId, userId, role, name, joinedAt: now, lastSeen: now, cam: true, mic: true });
  r.inbox.set(peerId, []);
  maybeStart(r);
  return { peer_id: peerId, joined_at: now, room: snapshot(r) };
}

// Heartbeat + mailbox: returns the room and the messages waiting for this peer.
// null = this peer is not (or no longer) in the room.
export function pollRoom(inviteId, peerId, userId, { cam, mic } = {}) {
  const r = rooms.get(inviteId);
  if (!r) return null;
  const p = r.participants.get(peerId);
  if (!p || p.userId !== userId) return r.endedAt ? { ...snapshot(r), messages: [] } : null;
  p.lastSeen = Date.now();
  if (cam !== undefined) p.cam = !!cam;
  if (mic !== undefined) p.mic = !!mic;
  prune(r);
  maybeStart(r);
  const messages = r.inbox.get(peerId) || [];
  r.inbox.set(peerId, []);
  return { ...snapshot(r), messages };
}

export function signal(inviteId, fromPeer, userId, toPeer, type, payload) {
  const r = rooms.get(inviteId);
  const from = r?.participants.get(fromPeer);
  if (!from || from.userId !== userId || !r.participants.has(toPeer)) return false;
  const box = r.inbox.get(toPeer);
  box.push({ id: ++r.seq, from: fromPeer, type, payload, at: Date.now() });
  if (box.length > MAX_INBOX) box.splice(0, box.length - MAX_INBOX);
  return true;
}

export function leaveRoom(inviteId, peerId, userId) {
  const r = rooms.get(inviteId);
  const p = r?.participants.get(peerId);
  if (!p || p.userId !== userId) return false;
  r.participants.delete(peerId); r.inbox.delete(peerId); bye(r, peerId);
  return true;
}

// Who this peer is in the room (null when not in it): used by the audio clips of the AI assistant
export function participantOf(inviteId, peerId, userId) {
  const p = rooms.get(inviteId)?.participants.get(peerId);
  return p && p.userId === userId ? p : null;
}
// When the room ended (ms), or null: late clips are accepted for a short while after
export const endedAtOf = (inviteId) => rooms.get(inviteId)?.endedAt || null;
export const startedAtOf = (inviteId) => rooms.get(inviteId)?.startedAt || null;

// The question the interviewers are asking now (an interviewer sets it; null clears it)
export const currentQuestionOf = (inviteId) => rooms.get(inviteId)?.questionId || null;
export function setQuestion(inviteId, peerId, userId, questionId) {
  const r = rooms.get(inviteId);
  const p = r?.participants.get(peerId);
  if (!p || p.userId !== userId || p.role !== 'interviewer' || r.endedAt) return false;
  r.questionId = questionId || null;
  return true;
}

export function endRoom(inviteId) {
  const r = get(inviteId);
  r.endedAt = r.endedAt || Date.now();
  const t = setTimeout(() => { if (rooms.get(inviteId) === r) rooms.delete(inviteId); }, KEEP_ENDED_MS);
  t.unref?.();
  return snapshot(r);
}

export const _rooms = rooms; // tests only
