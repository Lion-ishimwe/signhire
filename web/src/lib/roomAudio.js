// Cuts one microphone into short clips for the AI assistant of a live
// interview. A clip ends at a natural pause (or after MAX_MS at the latest),
// and a clip in which nobody spoke is thrown away here, so silence is never
// sent anywhere. Each clip is a complete little recording that can be
// transcribed on its own.
const MIN_MS = 6500      // a clip is at least this long before a pause may end it
const MAX_MS = 22000     // and never longer than this
const PAUSE_MS = 650     // silence that counts as the end of a sentence
const VOICE_MIN_MS = 450 // speech a clip must contain to be worth sending
const IDLE_MS = 4000     // while nobody speaks, start over this often (keeps the lead-in short)
const LEVEL = 0.012      // loudness (RMS) above which the microphone is hearing a voice

// onClip(blob, durationMs) may return a promise. Returns { stop } or null when
// the browser cannot record; stop() sends what was being said and resolves
// once it has been handed over.
export function startSpeechClips(stream, onClip) {
  const track = stream?.getAudioTracks?.()[0]
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!track || !window.MediaRecorder || !Ctx) return null
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m)) || ''
  const audio = new MediaStream([track])
  let ctx, analyser, buf
  try {
    ctx = new Ctx()
    analyser = ctx.createAnalyser(); analyser.fftSize = 1024
    ctx.createMediaStreamSource(audio).connect(analyser)
    buf = new Float32Array(analyser.fftSize)
    ctx.resume?.().catch(() => {})
  } catch { return null }

  let rec = null, t0 = 0, voiced = 0, lastVoice = 0, lastTick = Date.now(), stopped = false
  const sending = new Set()
  const begin = () => {
    voiced = 0; lastVoice = 0; t0 = Date.now()
    let mine
    try { mine = new MediaRecorder(audio, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 }) } catch { rec = null; return }
    const parts = [], started = t0
    mine.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data) }
    mine.onstop = () => {
      if (mine.keep && parts.length) {
        const blob = new Blob(parts, { type: mine.mimeType || mime || 'audio/webm' })
        const p = Promise.resolve().then(() => onClip(blob, Date.now() - started)).catch(() => {}).finally(() => sending.delete(p))
        sending.add(p)
      }
      if (!stopped) begin()
    }
    rec = mine
    try { mine.start() } catch { rec = null }
  }
  const cut = (keep) => { if (rec && rec.state === 'recording') { rec.keep = keep; rec.stop() } }
  const timer = setInterval(() => {
    const now = Date.now(), dt = Math.min(1500, now - lastTick)
    lastTick = now
    analyser.getFloatTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
    if (track.enabled && track.readyState === 'live' && Math.sqrt(sum / buf.length) > LEVEL) { voiced += dt; lastVoice = now }
    if (!rec) { if (!stopped && track.readyState === 'live') begin(); return }
    if (rec.state !== 'recording') return
    const len = now - t0, spoke = voiced >= VOICE_MIN_MS
    if (spoke && len >= MIN_MS && now - lastVoice >= PAUSE_MS) cut(true)
    else if (len >= MAX_MS) cut(spoke)
    else if (!voiced && len >= IDLE_MS) cut(false)
  }, 120)
  begin()

  return {
    stop: async () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      cut(voiced >= VOICE_MIN_MS)
      await new Promise((r) => setTimeout(r, 300)) // let the recorder hand over its last piece
      await Promise.race([Promise.allSettled([...sending]), new Promise((r) => setTimeout(r, 5000))])
      try { await ctx.close() } catch { /* already closed */ }
    },
  }
}
