// In-memory live-proctoring state. Nothing in this module is ever persisted:
// camera/screen frames exist only until replaced (or the attempt ends), and
// the WebRTC signaling mailboxes vanish when the viewer closes. The only
// proctoring evidence that reaches the database is violation snapshots,
// which are stored by the violations endpoint as before.
//
// Several staff viewers can watch one candidate at the same time (the live
// wall tile and a spotlight, or two invigilators): each viewer has its own
// mailbox under the session key, identified by a viewer id the browser makes.

const frames = new Map(); // key -> { camera, screen, updatedAt }
const rtc = new Map();    // key -> Map<viewerId, { offer, mode, answer, busy, requestedAt, answeredAt }>

const FRAME_TTL_MS = 60_000;
export const MAX_VIEWERS = 6; // per candidate; beyond this the candidate answers "busy"

export function putFrames(key, { camera, screen }) {
  const entry = frames.get(key) || {};
  if (camera) entry.camera = camera;
  if (screen) entry.screen = screen;
  entry.updatedAt = Date.now();
  frames.set(key, entry);
}

export function getFrames(key) {
  const entry = frames.get(key);
  if (!entry || Date.now() - entry.updatedAt > FRAME_TTL_MS) return null;
  return entry;
}

const box = (key) => {
  let m = rtc.get(key);
  if (!m) { m = new Map(); rtc.set(key, m); }
  return m;
};

// Viewer asks to watch: store the SDP offer; the candidate's browser picks it
// up on its next frames heartbeat and posts back an answer (or "busy").
// mode: 'tile' = camera only, small; 'full' = camera + screen (spotlight).
export function requestWatch(key, viewerId, offer, mode = 'full') {
  box(key).set(viewerId, { offer, mode, requestedAt: Date.now() });
}

// Every pending offer for this candidate, cleared once handed over.
export function takeOffers(key) {
  const m = rtc.get(key);
  if (!m) return [];
  const out = [];
  for (const [viewerId, s] of m) {
    if (s.offer) { out.push({ viewer_id: viewerId, sdp: s.offer, mode: s.mode }); s.offer = null; }
  }
  return out;
}

export function putAnswer(key, viewerId, answer, busy = false) {
  const s = rtc.get(key)?.get(viewerId);
  if (s) { s.answer = answer; s.busy = busy; s.answeredAt = Date.now(); }
}

export function takeAnswer(key, viewerId) {
  const m = rtc.get(key);
  const s = m?.get(viewerId);
  if (!s || (!s.answer && !s.busy)) return null;
  m.delete(viewerId);
  if (!m.size) rtc.delete(key);
  return { sdp: s.answer || null, busy: !!s.busy };
}

// Viewer closes: drop its mailbox only (other viewers keep theirs).
export function stopWatch(key, viewerId) {
  const m = rtc.get(key);
  if (!m) return;
  if (viewerId == null) { rtc.delete(key); return; }
  m.delete(viewerId);
  if (!m.size) rtc.delete(key);
}

// Called when an attempt is submitted/finalized — wipe everything immediately.
export function endAttempt(attemptId) {
  frames.delete(Number(attemptId));
  rtc.delete(Number(attemptId));
}

// Same for any other kind of session keyed by a string (interviews use 'iv:<invite id>').
export function endSession(key) {
  frames.delete(key);
  rtc.delete(key);
}

// Safety net: sweep stale entries (crashed tabs, lapsed attempts)
setInterval(() => {
  const now = Date.now();
  for (const [id, e] of frames) if (now - e.updatedAt > FRAME_TTL_MS * 5) frames.delete(id);
  for (const [id, m] of rtc) {
    for (const [v, s] of m) if (now - (s.answeredAt || s.requestedAt) > 120_000) m.delete(v);
    if (!m.size) rtc.delete(id);
  }
}, 60_000).unref();
