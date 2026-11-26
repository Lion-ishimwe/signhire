import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { iceServers, answerOffer, MAX_WATCHERS } from '../../lib/rtc.js'
import { loadFaceDetector, assessFrame, FACE_HINT } from '../../lib/faceCheck.js'
import { useLiveMessages } from '../../components/LiveMessages.jsx'
import Icon from '../../components/icons.jsx'

const FACE_CHECK_MS = 400        // how often the face is checked during a question
const FACE_LOST_CHECKS = 2       // consecutive checks without a face -> locked (≈ 0.8 s: one dropped frame is ignored, a turned head is not)
const FACE_BACK_CHECKS = 2       // consecutive good checks -> unlocked
const FACE_EVENT_GAP_MS = 30000  // at most one face event per half minute
// Self-pacing: a check runs synchronously on the main thread, so on a slow
// machine (no GPU) the next one waits long enough to leave ≥ 2/3 of the time
// free for recording, the heartbeat and the page itself.
const paceAfter = (elapsedMs) => Math.max(FACE_CHECK_MS, Math.round(elapsedMs * 2))
const MAX_SECONDS = 120          // safety auto-stop for a single recording; keeps files small
const AUDIO_BITRATE = 32000      // 32 kbps Opus: clear speech, ~0.5 MB for 2 min
const HEARTBEAT_MS = 6000        // live-proctoring heartbeat (camera frame + position)

function pickMime() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(m)) return m
  }
  return ''
}
const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) })
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
const fmtMin = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ''}` : `${sec} s`)
const when = (iso) => new Date(iso).toLocaleString()

// Full-screen candidate interview. One question at a time, question on the
// left, a calm recording orb on the right. Tap the orb to start talking, then
// click "Done" — which stops the recording, saves it, and moves on. No stop
// button, no re-record, no going back, no playback.
//
// Proctoring: the camera is required (unless the admin relaxed it for this
// interview). It is NEVER recorded as video: a small self-view reassures the
// candidate, a heartbeat sends the latest frame for the live wall, a still per
// question is kept as evidence, and integrity events (camera off, tab switch,
// focus lost) are logged. Staff can spotlight the live camera over WebRTC.
export default function TakeInterview() {
  const { inviteId } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [idx, setIdx] = useState(0)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [camOn, setCamOn] = useState(false)
  const [camError, setCamError] = useState('')
  const [face, setFace] = useState('loading')   // loading | none | multiple | small | offcentre | ok | unavailable
  const [faceOk, setFaceOk] = useState(false)   // steady "ok" for a few consecutive checks
  const [faceWarn, setFaceWarn] = useState('')  // warning shown on the self-view during questions
  const [faceLost, setFaceLost] = useState(false) // face not identified (or camera dropped): interview locked until re-identified
  const [faceIssue, setFaceIssue] = useState('')  // why it is locked: none | multiple | small | offcentre
  const [faceAttempt, setFaceAttempt] = useState(0) // bumped by "Retry" when the detector failed to load
  const [dq, setDq] = useState(null) // disqualified by an integrity rule: { reason, label }
  const [strikes, setStrikes] = useState(0) // face-missing warnings used so far (server-counted)
  const episode = useRef({}) // one integrity event per face-loss episode
  const [mode, setMode] = useState('audio')      // how the current question is answered: audio | text
  const detectorRef = useRef(null)
  const faceRun = useRef({ good: 0, bad: 0 })
  const faceSeen = useRef(0)
  const faceEventAt = useRef({})
  const offset = useRef(0)
  const autoFired = useRef(-1)
  const capture = useRef({ flush: async () => false })
  const camStream = useRef(null)
  const camVideo = useRef(null)      // hidden element used for frame capture
  const selfView = useRef(null)      // visible self-view element
  const pcRef = useRef(null)
  const peersRef = useRef(new Map()) // viewer id -> RTCPeerConnection
  const qRef = useRef(null)

  // Messages from staff arrive on the heartbeat and pop up over everything (even the lock)
  const ackMessage = useCallback((id, ok) => api.post(`/interviews/my/${inviteId}/messages/${id}/ack`, { ok }), [inviteId])
  const loadMessages = useCallback(() => api(`/interviews/my/${inviteId}/messages`), [inviteId])
  const msgs = useLiveMessages({ ack: ackMessage, load: loadMessages })

  useEffect(() => {
    api(`/interviews/my/${inviteId}`)
      .then((d) => {
        if (d.mode === 'live') { navigate(`/interview/${inviteId}/room`, { replace: true }); return }
        if (d.window === 'unbooked') { navigate(`/my/interviews/${inviteId}/book`, { replace: true }); return }
        if (d.disqualified) { setDq(d.disqualified); setData(d); return }
        if (d.server_now) offset.current = new Date(d.server_now).getTime() - Date.now()
        setData(d)
        setStrikes(d.face_strikes || 0)
        // resume at the first unanswered question (second chance, reload)
        const firstOpen = (d.questions || []).findIndex((qq) => !qq.has_audio && !qq.text_answer)
        if (firstOpen > 0) setIdx(firstOpen)
        if (d.started_at) setStarted(true)
      })
      .catch((e) => setError(e.message))
  }, [inviteId])

  const serverNow = now + offset.current
  const timed = !!data?.timed && !!data?.started_at
  const requireCamera = data ? data.require_camera !== false : true
  const deadlines = useMemo(() => {
    if (!timed) return []
    const t0 = new Date(data.started_at).getTime(); let acc = 0
    return data.questions.map((q) => { acc += (q.time_limit_sec || 120) * 1000; return t0 + acc })
  }, [timed, data?.started_at, data?.questions])

  useEffect(() => {
    if (done != null || !data) return
    if (started && !timed) return
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [timed, started, done, data])

  useEffect(() => {
    if (!timed || !started || done != null) return
    const first = deadlines.findIndex((d) => d > serverNow)
    if (first === -1) { autoFired.current = data.questions.length; submit(true); return }
    if (first > idx) setIdx(first)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timed, started])

  const patchAnswer = (patch) => setData((d) => ({ ...d, questions: d.questions.map((qq, i) => (i === idx ? { ...qq, ...patch } : qq)) }))
  const q = data?.questions[idx]
  qRef.current = q
  // Each question starts in its default answer mode (audio unless text-only)
  useEffect(() => { if (q) setMode(q.answer_type === 'text' ? 'text' : 'audio') }, [q?.id, q?.answer_type])
  const isLast = data && idx === data.questions.length - 1
  const remainingMs = timed ? deadlines[idx] - serverNow : null
  const closesIn = data?.closes_at ? new Date(data.closes_at).getTime() - serverNow : null

  // ---------- camera (presence only, never recorded) ----------
  const stopCamera = () => {
    try { pcRef.current?.close() } catch { /* closed */ }
    pcRef.current = null
    camStream.current?.getTracks().forEach((t) => t.stop())
    camStream.current = null
    setCamOn(false)
  }
  const startCamera = async () => {
    setCamError('')
    if (!navigator.mediaDevices?.getUserMedia) { setCamError('This browser cannot use the camera.'); return false }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
      camStream.current = stream
      const v = document.createElement('video'); v.srcObject = stream; v.muted = true; await v.play().catch(() => {})
      camVideo.current = v
      if (selfView.current) { selfView.current.srcObject = stream; selfView.current.play?.().catch(() => {}) }
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        camStream.current = null
        setCamOn(false); setFaceLost(true)
        logEvent('camera_off', 'Camera turned off during the interview')
      })
      setCamOn(true)
      return true
    } catch {
      setCamError('Camera permission is needed. Allow the camera in your browser, then try again.')
      logEvent('camera_denied', 'Camera permission denied')
      return false
    }
  }
  const captureFrame = () => {
    const v = camVideo.current
    if (!v || !camStream.current?.active || !v.videoWidth) return null
    try {
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, 480 / v.videoWidth)
      canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale)
      canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.6)
    } catch { return null }
  }
  const logEvent = (type, detail, withSnapshot = false) => api.post(`/interviews/my/${inviteId}/event`, { type, detail, ...(withSnapshot ? { snapshot: captureFrame() } : {}) })
    .then((r) => {
      if (r?.face_strikes != null) setStrikes(r.face_strikes)
      if (r?.disqualified) { setDq(r.disqualified); stopCamera() }
      return r
    })
    .catch(() => null)
  // ---------- face check (on device; nothing is uploaded for it) ----------
  const getDetector = async () => {
    if (detectorRef.current) return detectorRef.current
    detectorRef.current = await loadFaceDetector()
    return detectorRef.current
  }
  // Intro: Start unlocks only once one clear, centred face has been seen steadily
  useEffect(() => {
    if (!camOn || started || done != null) return
    let stop = false; let timer = null
    faceRun.current = { good: 0, bad: 0 }
    setFace('loading'); setFaceOk(false)
    getDetector().then((det) => {
      if (stop) return
      const tick = () => {
        if (stop) return
        const t0 = performance.now()
        let r
        try { r = assessFrame(det, camVideo.current) } catch { r = { status: 'none' } }
        setFace(r.status)
        const s = faceRun.current
        if (r.status === 'ok') { s.good++; s.bad = 0; if (s.good >= 4) setFaceOk(true) }
        else { s.bad++; s.good = 0; if (s.bad >= 3) setFaceOk(false) }
        timer = setTimeout(tick, paceAfter(performance.now() - t0))
      }
      timer = setTimeout(tick, 0)
    }).catch(() => { if (!stop) { setFace('unavailable'); setFaceOk(false) } })
    return () => { stop = true; if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camOn, started, done, faceAttempt])
  // During questions: keep checking. The moment the face is no longer
  // identified (gone, turned away, too far, someone else in view) or the
  // camera drops, the interview locks until the face is identified again.
  useEffect(() => {
    if (!started || done != null || dq || !camOn) return
    let stop = false; let timer = null; let good = 0; let bad = 0
    faceSeen.current = Date.now()
    getDetector().then((det) => {
      if (stop) return
      const tick = () => {
        if (stop) return
        const t0 = performance.now()
        let r
        try { r = assessFrame(det, camVideo.current) } catch { r = { status: 'none' } }
        timer = setTimeout(tick, paceAfter(performance.now() - t0))
        const now = Date.now()
        // One event per episode: the check that locks the interview reports it (the
        // server counts the strike and may disqualify); the same episode never
        // reports twice, a new one can only start after the face was identified again.
        const fire = (type, detail) => {
          if (episode.current[type]) return
          episode.current[type] = true
          faceEventAt.current[type] = now
          logEvent(type, detail, true)
        }
        if (r.status === 'ok') {
          faceSeen.current = now; bad = 0
          if (++good >= FACE_BACK_CHECKS) { setFaceLost(false); setFaceWarn(''); episode.current = {} }
          return
        }
        good = 0
        if (++bad < FACE_LOST_CHECKS) return
        setFaceWarn(r.status === 'multiple' ? FACE_HINT.multiple : r.status === 'none' ? 'Face not visible' : FACE_HINT[r.status])
        setFaceIssue(r.status); setFaceLost(true)
        if (r.status === 'multiple') fire('multiple_faces', `${r.faces} faces in view`)
        else fire('face_missing', `Face not identified (${r.status}) after ${Math.round((now - faceSeen.current) / 1000)} s`)
      }
      timer = setTimeout(tick, 0)
    }).catch(() => { /* detector unavailable: heartbeat stills still give the staff evidence */ })
    return () => { stop = true; if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, done, camOn, dq])
  // Locked = the candidate must fix the camera before going on (only when the camera is required)
  const locked = requireCamera && started && done == null && (!camOn || faceLost)

  // Keep the self-view attached whenever it (re)mounts
  useEffect(() => { if (selfView.current && camStream.current) { selfView.current.srcObject = camStream.current; selfView.current.play?.().catch(() => {}) } }, [started, camOn, idx, locked])

  // Staff wall tiles / spotlight: answer each viewer's WebRTC offer with the camera track
  const answerWatchOffer = async (offer) => {
    const peers = peersRef.current
    const vid = offer.viewer_id
    try { peers.get(vid)?.close() } catch { /* closed */ }
    peers.delete(vid)
    if (peers.size >= MAX_WATCHERS) { await api.post(`/interviews/my/${inviteId}/rtc-answer`, { viewer_id: vid, busy: true }); return }
    const pc = new RTCPeerConnection({ iceServers: await iceServers() })
    peers.set(vid, pc)
    pcRef.current = pc
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) { try { pc.close() } catch { /* closed */ } if (peers.get(vid) === pc) peers.delete(vid) }
    }
    const sdp = await answerOffer({ pc, offerSdp: offer.sdp, mode: 'tile', camera: camStream.current?.active ? camStream.current.getVideoTracks()[0] : null })
    await api.post(`/interviews/my/${inviteId}/rtc-answer`, { viewer_id: vid, sdp })
  }

  // Heartbeat while answering: frame + current question; picks up watch offers
  useEffect(() => {
    if (!started || done != null || !data) return
    const send = async () => {
      try {
        const r = await api.post(`/interviews/my/${inviteId}/frames`, { camera: captureFrame(), question_id: qRef.current?.id || null })
        for (const o of r.watch_offers || []) answerWatchOffer(o).catch(() => {})
        if (r.messages?.length) msgs.push(r.messages)
      } catch (e) {
        if (e?.status === 409) api(`/interviews/my/${inviteId}`).then((d) => { if (d?.disqualified) { setDq(d.disqualified); stopCamera() } }).catch(() => {})
      }
    }
    send()
    const t = setInterval(send, HEARTBEAT_MS)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, done, data?.id, dq])

  // Integrity events: leaving the tab / window
  useEffect(() => {
    if (!started || done != null || dq) return
    const onVis = () => { if (document.visibilityState === 'hidden') logEvent('tab_switch', 'Left the interview tab', true) }
    const onBlur = () => logEvent('focus_lost', 'Interview window lost focus')
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('blur', onBlur)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('blur', onBlur) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, done, dq])

  useEffect(() => () => stopCamera(), [])

  const submit = async (timeOver = false) => {
    setBusy(true); setError('')
    try { const r = await api.post(`/interviews/my/${inviteId}/submit`); setDone(r.thanks_message || 'Your interview has been submitted.'); stopCamera() }
    catch (e) {
      if (timeOver || e.status === 410) { setDone('Time is over. Your answers have been submitted.'); stopCamera() }
      else { setError(e.message); setBusy(false) }
    }
  }

  const advance = async (force = false) => {
    if (busy || (locked && !force)) return
    setBusy(true); setError('')
    try {
      const hasAnswer = await capture.current.flush()
      if (!force && q.required && !hasAnswer) { setError('This question is required. Please record or type your answer first.'); setBusy(false); return }
      if (!isLast) { setIdx(idx + 1); setBusy(false); return }
      await submit(force)
    } catch (e) { setError(e.message); setBusy(false) }
  }

  useEffect(() => {
    if (!timed || !started || done != null || busy) return
    if (remainingMs != null && remainingMs <= 0 && autoFired.current !== idx) { autoFired.current = idx; advance(true) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remainingMs, timed, started, done, busy, idx])

  useEffect(() => {
    if (!started || done != null || busy || closesIn == null || closesIn > 0) return
    if (autoFired.current !== 'closed') { autoFired.current = 'closed'; capture.current.flush().finally(() => submit(true)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closesIn, started, done, busy])

  const start = async () => {
    if (requireCamera && !camOn) { setCamError('Allow the camera to start the interview.'); return }
    if (requireCamera && !faceOk) { setCamError('Your face must be clearly visible to start the interview.'); return }
    setBusy(true); setError('')
    try {
      const r = await api.post(`/interviews/my/${inviteId}/start`)
      const full = await api(`/interviews/my/${inviteId}`)
      if (full.server_now) offset.current = new Date(full.server_now).getTime() - Date.now()
      setData({ ...full, started_at: full.started_at || r.started_at })
      setFaceLost(false) // the face was just identified on this screen
      setStarted(true)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  // Questions cannot be copied out of the interview (typing an answer still works)
  const blockCopy = (e) => { const tag = e.target?.tagName; if (tag === 'TEXTAREA' || tag === 'INPUT') return; e.preventDefault() }
  const totalSec = data ? data.questions.reduce((s, qq) => s + (qq.time_limit_sec || 120), 0) : 0

  return (
    <div className="iv-wrap" onCopy={blockCopy} onCut={blockCopy} onContextMenu={blockCopy} onDragStart={blockCopy}>
      <style>{ORB_CSS}</style>

      {dq ? (
        <DisqualifiedScreen dq={dq} onBack={() => navigate('/my')} />
      ) : done != null ? (
        <div className="iv-center">
          <div className="iv-done-orb" />
          <h1>All done</h1>
          <p className="iv-sub" style={{ maxWidth: 460 }}>{done}</p>
          <button className="iv-btn" onClick={() => navigate('/my')}>Return to dashboard</button>
        </div>
      ) : error && !data ? (
        <div className="iv-center">
          <p className="iv-err">{error}</p>
          <button className="iv-btn ghost" onClick={() => navigate('/my')}>Back to dashboard</button>
        </div>
      ) : !data ? (
        <div className="iv-center"><div className="iv-orb idle"><span className="iv-orb-core" /></div></div>
      ) : !started ? (
        <div className="iv-center">
          <div className="iv-orb idle"><span className="iv-orb-core" /></div>
          <h1 style={{ margin: 0 }}>{data.title}</h1>
          {data.intro && <p className="iv-sub" style={{ maxWidth: 540, whiteSpace: 'pre-wrap', fontSize: 15 }}>{data.intro}</p>}
          <p className="iv-sub" style={{ maxWidth: 540 }}>
            {data.questions.length} question{data.questions.length === 1 ? '' : 's'}, one at a time. Tap the orb to record your answer, then click Done to move on. You cannot go back, and once you finish your answers cannot be changed.
          </p>
          {data.timed && (
            <p className="iv-sub" style={{ maxWidth: 540 }}>
              <strong>This interview is timed.</strong> Each question has its own time limit ({fmtMin(totalSec)} in total) and your clock starts the moment you press Start. When a question's time runs out it moves on automatically.
              {data.closes_at && <> The interview closes at <strong>{when(data.closes_at)}</strong>.</>}
            </p>
          )}
          <div className="iv-cam-gate">
            <div className="iv-cam-preview">
              {camOn ? <video ref={selfView} autoPlay muted playsInline /> : <div className="iv-cam-off"><Icon name="camera-off" size={28} /></div>}
            </div>
            <div style={{ textAlign: 'left', maxWidth: 380 }}>
              <strong>{requireCamera ? 'Your camera is required' : 'Camera (optional)'}</strong>
              <p className="iv-sub" style={{ margin: '4px 0 8px' }}>
                Your camera stays on during the interview so the organisation can confirm it is you. <strong>This interview will be proctored by the organisation.</strong>
              </p>
              {!camOn && <button className="iv-btn ghost" onClick={startCamera}>Allow camera</button>}
              {camOn && (
                <div className="iv-face-status" data-state={faceOk ? 'ok' : face === 'loading' ? 'loading' : 'wait'}>
                  {faceOk ? '✓ Face identified' : face === 'ok' ? 'Hold still…' : (FACE_HINT[face] || FACE_HINT.none)}
                  {face === 'unavailable' && <button className="iv-btn ghost" style={{ marginLeft: 8, padding: '3px 10px', fontSize: 12 }} onClick={() => setFaceAttempt((n) => n + 1)}>Retry</button>}
                </div>
              )}
              {camError && <div className="iv-err" style={{ marginTop: 6 }}>{camError}</div>}
            </div>
          </div>
          <RulesNote rules={data.rules} />
          {error && <p className="iv-err">{error}</p>}
          {(() => {
            const opensIn = data.opens_at ? new Date(data.opens_at).getTime() - serverNow : 0
            const locked = opensIn > 0
            const needCam = requireCamera && !camOn
            const needFace = requireCamera && camOn && !faceOk
            return (
              <>
                {locked && (
                  <p className="iv-sub" style={{ margin: 0 }}>
                    Opens at <strong>{when(data.opens_at)}</strong> · in {opensIn >= 3600e3 ? `${Math.floor(opensIn / 3600e3)} h ${Math.floor((opensIn % 3600e3) / 60e3)} min` : fmt(Math.ceil(opensIn / 1000))}. The Start button will unlock by itself.
                  </p>
                )}
                <button className="iv-btn" disabled={busy || locked || needCam || needFace} onClick={start} title={locked ? 'Available at the opening time' : needCam ? 'Allow the camera first' : needFace ? 'Your face must be identified first' : ''}>
                  {busy ? 'Starting…' : locked ? 'Start (not yet)' : needCam ? 'Start (allow camera first)' : needFace ? 'Start (face check)' : 'Start'}
                </button>
              </>
            )
          })()}
        </div>
      ) : (
        <>
          <header className="iv-head">
            <div className="iv-title">{data.title}</div>
            <div className="iv-progress">
              <span className="iv-count">Question {idx + 1} of {data.questions.length}</span>
              <div className="iv-bar"><div style={{ width: `${((idx + 1) / data.questions.length) * 100}%` }} /></div>
              {timed && remainingMs != null && (
                <span className={`iv-timer${remainingMs < 10000 ? ' urgent' : ''}`} title="Time left for this question">
                  <Icon name="timer" size={14} /> {fmt(Math.max(0, Math.ceil(remainingMs / 1000)))}
                </span>
              )}
            </div>
          </header>

          <div className="iv-grid">
            <section className="iv-q">
              <div className="iv-qnum">Q{idx + 1}{!q.required ? ' · optional' : ''}{timed ? ` · ${fmtMin(q.time_limit_sec || 120)}` : ''}</div>
              <h1 className={`iv-prompt${q.prompt.length > 260 ? ' long' : q.prompt.length > 120 ? ' medium' : ''}`}>{q.prompt}</h1>
              {q.help && <p className="iv-hint">{q.help}</p>}
              {mode === 'text' && <TextBox key={q.id} inviteId={inviteId} q={q} apiRef={capture} onSaved={patchAnswer} setError={setError} />}
            </section>

            {/* Right: the candidate's camera, large. The recording orb sits in the bottom-right dock. */}
            <section className="iv-capture">
              <div className={`iv-camstage${camOn ? '' : ' off'}`} title="Your camera">
                {camOn && faceWarn && <div className="iv-face-warn"><Icon name="alert" size={14} /> {faceWarn}</div>}
                {camOn ? <video ref={selfView} autoPlay muted playsInline /> : (
                  <div className="iv-selfview-off">
                    <Icon name="camera" size={34} />
                    <span>Camera off</span>
                    {requireCamera && <button className="iv-btn ghost" style={{ padding: '6px 14px', fontSize: 13, color: '#fff' }} onClick={startCamera}>Turn on</button>}
                  </div>
                )}
              </div>
              <IntegrityStrip rules={data.rules} strikes={strikes} />
              <div className="iv-dock">
                {mode === 'audio' && <AudioOrb key={q.id} inviteId={inviteId} q={q} apiRef={capture} onSaved={patchAnswer} setError={setError} />}
                {q.answer_type === 'either' && (
                  <button className="iv-switch" onClick={() => setMode(mode === 'audio' ? 'text' : 'audio')}>
                    {mode === 'audio' ? 'Type your answer instead' : 'Record audio instead'}
                  </button>
                )}
              </div>
            </section>
          </div>

          <footer className="iv-foot">
            {error && <span className="iv-err">{error}</span>}
            <div className="iv-foot-right">
              <button className="iv-btn" disabled={busy} onClick={() => advance(false)}>
                {busy ? 'Saving…' : 'Done'}
              </button>
            </div>
          </footer>

          {msgs.element}

          {/* Camera lock: the interview cannot go on until the camera is back and the face identified again */}
          {locked && (
            <div className="iv-lock">
              <div className="iv-lock-card">
                <div className="iv-cam-preview">
                  {camOn ? <video ref={selfView} autoPlay muted playsInline /> : <div className="iv-cam-off"><Icon name="camera-off" size={28} /></div>}
                </div>
                <h2 style={{ margin: '14px 0 6px' }}>{!camOn ? 'Your camera is off' : faceIssue === 'multiple' ? 'Someone else is in view' : 'We cannot see your face'}</h2>
                <p className="iv-sub" style={{ fontSize: 14, margin: 0 }}>
                  {!camOn ? 'This interview is proctored. Turn your camera back on to continue.'
                    : faceIssue === 'multiple' ? 'This interview is proctored: only you may be in front of the camera. It continues as soon as you are alone in view.'
                      : (faceWarn || FACE_HINT.none)}
                </p>
                {camError && <div className="iv-err" style={{ marginTop: 6 }}>{camError}</div>}
                {data.rules?.face_missing_limit && camOn && faceIssue !== 'multiple' && (
                  <div className="iv-strike-note">Warning {Math.min(strikes, data.rules.face_missing_limit)} of {data.rules.face_missing_limit}{strikes < data.rules.face_missing_limit ? ` · ${data.rules.face_missing_limit - strikes} left before disqualification` : ''}</div>
                )}
                {!camOn
                  ? <button className="iv-btn" style={{ marginTop: 14 }} onClick={startCamera}>Turn on camera</button>
                  : <div className="iv-face-status" data-state="wait" style={{ marginTop: 12 }}>{faceIssue === 'multiple' ? 'Waiting until only you are in view…' : 'Looking for your face…'}</div>}
                {timed && <p className="iv-sub" style={{ marginTop: 12 }}>The clock does not stop while the interview is locked.</p>}
              </div>
            </div>
          )}

        </>
      )}
    </div>
  )
}

function AudioOrb({ inviteId, q, apiRef, onSaved, setError }) {
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [saved, setSaved] = useState(q.has_audio)
  const [saving, setSaving] = useState(false)
  const rec = useRef(null)
  const chunks = useRef([])
  const stream = useRef(null)
  const tick = useRef(null)
  const startedAt = useRef(0)
  const resolveStop = useRef(null)

  // The microphone feeds ONLY the recorder. Nothing is analysed or played
  // back, so the orb never reacts to what the candidate says.
  useEffect(() => () => cleanup(), [])
  const cleanup = () => {
    if (tick.current) clearInterval(tick.current)
    if (stream.current) { stream.current.getTracks().forEach((t) => t.stop()); stream.current = null }
  }

  const start = async () => {
    if (recording || saving) return
    setError('')
    if (!navigator.mediaDevices?.getUserMedia) { setError('This browser cannot record audio. Try typing instead.'); return }
    try { stream.current = await navigator.mediaDevices.getUserMedia({ audio: true }) }
    catch { setError('Microphone permission is needed. Allow it, then tap the orb.'); return }
    chunks.current = []
    const mime = pickMime()
    const mr = new MediaRecorder(stream.current, { audioBitsPerSecond: AUDIO_BITRATE, ...(mime ? { mimeType: mime } : {}) })
    rec.current = mr
    mr.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data) }
    mr.onstop = () => save()
    mr.start()
    startedAt.current = Date.now()
    setRecording(true); setSaved(false); setSeconds(0)
    tick.current = setInterval(() => {
      const el = Math.floor((Date.now() - startedAt.current) / 1000)
      setSeconds(el)
      if (el >= MAX_SECONDS) stopRecorder()
    }, 500)
  }

  const stopRecorder = () => {
    if (tick.current) { clearInterval(tick.current); tick.current = null }
    setRecording(false)
    if (rec.current && rec.current.state !== 'inactive') rec.current.stop()
    else finishResolve(saved)
  }

  const save = async () => {
    const blob = new Blob(chunks.current, { type: rec.current?.mimeType || 'audio/webm' })
    const dur = Math.max(1, Math.round((Date.now() - startedAt.current) / 1000))
    cleanup()
    setSaving(true); setError('')
    let ok = false
    try {
      const dataUrl = await blobToDataUrl(blob)
      if (dataUrl.length > 7_000_000) { setError('That recording is too long. Keep it under two minutes.') }
      else { await api.put(`/interviews/my/${inviteId}/answer/${q.id}`, { audio: dataUrl, mime: blob.type, duration_sec: dur }); setSaved(true); onSaved({ has_audio: true, text_answer: '', duration_sec: dur }); ok = true }
    } catch (e) { setError(e.message) } finally { setSaving(false) }
    finishResolve(ok)
  }

  const finishResolve = (val) => { if (resolveStop.current) { resolveStop.current(val); resolveStop.current = null } }

  apiRef.current.flush = () => new Promise((resolve) => {
    if (recording) { resolveStop.current = resolve; stopRecorder() }
    else resolve(saved)
  })

  return (
    <div className="iv-orb-zone">
      <button className={`iv-orb${recording ? ' rec' : saved ? ' saved' : ' idle'}`} onClick={start} disabled={recording || saving} aria-label="Start recording">
        <span className="iv-orb-core" />
        <span className="iv-orb-glyph">{recording ? <span className="iv-eq"><i /><i /><i /><i /></span> : saved ? '✓' : '●'}</span>
      </button>
      <div className="iv-orb-label">
        {saving ? 'Saving…'
          : recording ? <><span className="iv-rec-dot" /> Recording · {fmt(seconds)}</>
            : saved ? <>Recorded <span className="iv-sub">· click Done to continue</span></>
              : <>Tap to record <span className="iv-sub">· then click Done</span></>}
      </div>
    </div>
  )
}

function TextBox({ inviteId, q, apiRef, onSaved, setError }) {
  const [text, setText] = useState(q.text_answer || '')
  const [state, setState] = useState('')
  const timer = useRef(null)
  const latest = useRef(q.text_answer || '')
  const save = async (v) => {
    setState('saving'); setError('')
    try { await api.put(`/interviews/my/${inviteId}/answer/${q.id}`, { text: v }); setState('saved'); onSaved({ text_answer: v, has_audio: false }); return !!v.trim() }
    catch (e) { setState(''); setError(e.message); return false }
  }
  const onChange = (v) => { setText(v); latest.current = v; if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => save(v), 700) }
  apiRef.current.flush = async () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } return save(latest.current) }
  return (
    <div className="iv-textbox">
      <textarea autoFocus rows="8" value={text} placeholder="Type your answer…" onChange={(e) => onChange(e.target.value)} />
      <div className="iv-sub">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : ' '}</div>
    </div>
  )
}

const ORB_CSS = `
.iv-wrap{position:fixed;inset:0;background:radial-gradient(1200px 800px at 70% -10%,#eef2ff 0%,#f7f8fb 45%,#f4f5f8 100%);color:#1f2430;display:flex;flex-direction:column;overflow:auto;font-family:inherit}
:root[data-theme=dark] .iv-wrap{background:radial-gradient(1200px 800px at 70% -10%,#1a2036 0%,#0f1220 55%,#0b0e18 100%);color:#e8ebf2}
.iv-head{padding:22px 32px 6px;display:flex;flex-direction:column;gap:12px}
.iv-title{font-size:20px;font-weight:700;text-align:center}
.iv-progress{display:flex;align-items:center;gap:12px}
.iv-count{font-size:12px;opacity:.6;white-space:nowrap;font-variant-numeric:tabular-nums}
.iv-bar{flex:1;height:6px;border-radius:999px;background:rgba(120,130,160,.2);overflow:hidden}
.iv-bar>div{height:100%;border-radius:999px;background:var(--accent);transition:width .35s ease}
.iv-timer{font-variant-numeric:tabular-nums;font-weight:700;font-size:14px;padding:4px 10px;border-radius:999px;background:rgba(120,130,160,.15);white-space:nowrap}
.iv-timer.urgent{background:rgba(244,63,94,.15);color:#e11d48;animation:iv-blink 1s step-start infinite}
.iv-grid{flex:1;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px;align-items:center;padding:8px 40px;max-width:1200px;width:100%;margin:0 auto}
.iv-q{max-width:560px;min-width:0;max-height:calc(100vh - 230px);overflow:auto;padding-right:6px}
.iv-qnum{font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.5;margin-bottom:10px}
.iv-prompt{font-size:30px;line-height:1.25;margin:0 0 12px;font-weight:700;overflow-wrap:anywhere;word-break:break-word;hyphens:auto;white-space:pre-wrap}
.iv-prompt.medium{font-size:24px;line-height:1.3}
.iv-prompt.long{font-size:19px;line-height:1.4;font-weight:600}
.iv-hint{opacity:.6;font-size:15px;margin:0}
.iv-capture{display:flex;flex-direction:column;align-items:center;gap:14px}
.iv-camstage{position:relative;width:100%;max-width:440px;aspect-ratio:4/3;border-radius:18px;overflow:hidden;background:#0f1220;box-shadow:0 18px 44px rgba(0,0,0,.22);border:2px solid rgba(255,255,255,.75)}
.iv-camstage video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1);display:block}
.iv-camstage.off{border-color:#f43f5e}
.iv-dock{display:flex;flex-direction:column;align-items:center;gap:6px}
.iv-dock .iv-orb{width:112px;height:112px}
.iv-dock .iv-orb::after{inset:9px}
.iv-dock .iv-orb-glyph{font-size:22px}
.iv-dock .iv-eq{height:24px}
.iv-dock .iv-orb-zone{gap:10px}
.iv-dock .iv-orb-label{font-size:13px}
.iv-q .iv-textbox{margin-top:16px;max-width:520px}
.iv-cap-inner{display:flex;flex-direction:column;align-items:center;gap:14px;width:100%;max-width:360px}
.iv-orb-zone{display:flex;flex-direction:column;align-items:center;gap:18px}
.iv-orb{position:relative;width:200px;height:200px;border-radius:50%;border:0;cursor:pointer;background:transparent;padding:0;display:grid;place-items:center}
.iv-orb:disabled{cursor:default}
.iv-orb-core{position:absolute;inset:0;border-radius:50%;background:conic-gradient(from 0deg,#6366f1,#22d3ee,#a855f7,#6366f1);filter:blur(2px);box-shadow:0 0 28px rgba(99,102,241,.55),inset 0 0 40px rgba(255,255,255,.35);animation:iv-spin 8s linear infinite}
.iv-orb::after{content:"";position:absolute;inset:14px;border-radius:50%;background:radial-gradient(circle at 35% 30%,rgba(255,255,255,.9),rgba(255,255,255,.25) 40%,rgba(255,255,255,0) 70%)}
.iv-orb.idle{animation:iv-breathe 3.4s ease-in-out infinite}
.iv-orb.rec{animation:iv-pulse 1.8s ease-in-out infinite}
.iv-orb.rec .iv-orb-core{background:conic-gradient(from 0deg,#f43f5e,#fb7185,#a855f7,#f43f5e);box-shadow:0 0 40px rgba(244,63,94,.6),inset 0 0 40px rgba(255,255,255,.3)}
.iv-orb.saved .iv-orb-core{background:conic-gradient(from 0deg,#10b981,#22d3ee,#34d399,#10b981)}
.iv-orb-glyph{position:relative;z-index:1;font-size:30px;color:#fff;text-shadow:0 1px 4px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center}
.iv-eq{display:flex;align-items:flex-end;gap:4px;height:34px}
.iv-eq i{width:6px;height:12px;background:#fff;border-radius:3px;box-shadow:0 1px 3px rgba(0,0,0,.2);animation:iv-eq 1s ease-in-out infinite}
.iv-eq i:nth-child(2){animation-delay:.15s}
.iv-eq i:nth-child(3){animation-delay:.3s}
.iv-eq i:nth-child(4){animation-delay:.45s}
.iv-orb-label{font-size:15px;min-height:22px;display:flex;align-items:center;gap:8px;opacity:.9}
.iv-rec-dot{width:9px;height:9px;border-radius:50%;background:#f43f5e;animation:iv-blink 1s step-start infinite;display:inline-block}
.iv-sub{opacity:.55;font-size:13px}
.iv-switch{background:none;border:0;color:var(--accent);cursor:pointer;font-size:13px;text-decoration:underline;padding:4px}
.iv-textbox{width:100%}
.iv-textbox textarea{width:100%;border-radius:14px;border:1px solid rgba(120,130,160,.3);background:rgba(255,255,255,.7);padding:14px;font:inherit;resize:vertical}
:root[data-theme=dark] .iv-textbox textarea{background:rgba(255,255,255,.06);color:inherit;border-color:rgba(160,170,200,.25)}
.iv-foot{padding:14px 40px 30px;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:10px;max-width:1200px;width:100%;margin:0 auto}
.iv-foot-right{display:flex;align-items:center;gap:14px}
.iv-btn{background:var(--accent);color:#fff;border:0;border-radius:12px;padding:12px 30px;font-size:15px;font-weight:700;cursor:pointer;box-shadow:0 6px 18px rgba(157,18,24,.28)}
.iv-btn:hover:not(:disabled){background:var(--accent-dim)}
.iv-btn:disabled{opacity:.55;cursor:not-allowed;box-shadow:none}
.iv-btn.ghost{background:transparent;color:inherit;border:1px solid rgba(120,130,160,.4);box-shadow:none}
.iv-err{color:#e11d48;font-size:14px}
.iv-center{margin:auto;display:flex;flex-direction:column;align-items:center;gap:16px;text-align:center;padding:40px}
.iv-done-orb{width:120px;height:120px;border-radius:50%;background:conic-gradient(from 0deg,#10b981,#22d3ee,#34d399,#10b981);box-shadow:0 0 50px rgba(16,185,129,.5);animation:iv-spin 8s linear infinite}
.iv-cam-gate{display:flex;gap:18px;align-items:center;padding:14px 16px;border:1px solid rgba(120,130,160,.25);border-radius:14px;background:rgba(255,255,255,.55);max-width:640px}
:root[data-theme=dark] .iv-cam-gate{background:rgba(255,255,255,.05)}
.iv-cam-preview{width:180px;height:135px;border-radius:12px;overflow:hidden;background:#0f1220;display:grid;place-items:center;flex-shrink:0}
.iv-cam-preview video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}
.iv-cam-off{font-size:34px;opacity:.6}
.iv-face-status{font-size:13px;font-weight:600;color:#b45309}
.iv-face-status[data-state=ok]{color:var(--success,#15803d)}
.iv-face-status[data-state=loading]{color:inherit;opacity:.6;font-weight:400}
.iv-lock{position:fixed;inset:0;z-index:50;background:rgba(15,18,32,.72);backdrop-filter:blur(6px);display:grid;place-items:center;padding:20px}
.iv-lock-card{background:#fff;color:#1f2430;border-radius:18px;padding:26px 30px;max-width:460px;width:100%;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.35);display:flex;flex-direction:column;align-items:center}
:root[data-theme=dark] .iv-lock-card{background:#161a2b;color:#e8ebf2}
.iv-lock-card .iv-cam-preview{width:240px;height:180px}
.iv-face-warn{position:absolute;left:0;right:0;top:0;z-index:1;background:rgba(244,63,94,.92);color:#fff;font-size:12px;font-weight:600;padding:4px 6px;text-align:center}
.iv-selfview-off{width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:#fff;font-size:13px}
@keyframes iv-spin{to{transform:rotate(360deg)}}
@keyframes iv-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.04)}}
@keyframes iv-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.03)}}
@keyframes iv-blink{50%{opacity:.2}}
@keyframes iv-eq{0%,100%{height:10px}50%{height:30px}}
.iv-wrap{user-select:none;-webkit-user-select:none}.iv-wrap textarea,.iv-wrap input{user-select:text;-webkit-user-select:text}
.iv-rules{max-width:640px;text-align:left;font-size:13px;padding:10px 14px;border-radius:12px;background:rgba(220,47,54,.06);border:1px solid rgba(220,47,54,.25)}
.iv-rules strong{display:block;margin-bottom:4px;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#b42318}.iv-rules ul{margin:0;padding-left:18px}.iv-rules li{margin:2px 0}
.iv-strip{display:flex;flex-wrap:wrap;gap:6px 14px;justify-content:center;font-size:12px;color:#6b7280;margin:8px 0 2px}.iv-strip span{display:inline-flex;align-items:center;gap:4px}.iv-strip .danger{color:#dc2626;font-weight:700}
.iv-strike-note{margin-top:10px;font-size:13px;font-weight:600;color:#b45309}
.iv-dq-orb{width:120px;height:120px;border-radius:50%;background:radial-gradient(circle at 30% 30%,#fca5a5,#dc2626 60%,#7f1d1d);box-shadow:0 20px 50px rgba(220,38,38,.35);margin-bottom:18px}
@media (max-width:820px){.iv-grid{grid-template-columns:1fr;gap:18px;padding:12px 20px}.iv-prompt{font-size:23px}.iv-orb{width:160px;height:160px}.iv-head,.iv-foot{padding-left:20px;padding-right:20px}.iv-cam-gate{flex-direction:column}.iv-foot{padding-bottom:20px}}
`


// ---- Integrity rules shown to the candidate ----
const DQ_TEXT = {
  tab_switch: 'you left the interview tab',
  multiple_faces: 'another person was in view of your camera',
  face_missing: 'your face could not be identified too many times',
}
function DisqualifiedScreen({ dq, onBack }) {
  return (
    <div className="iv-center">
      <div className="iv-dq-orb" />
      <h1>Interview ended</h1>
      <p className="iv-sub" style={{ maxWidth: 480 }}>
        You have been disqualified because {DQ_TEXT[dq.reason] || dq.label || 'an integrity rule was broken'}.
        {dq.at ? ' ' + new Date(dq.at).toLocaleString() : ''}
      </p>
      <button className="iv-btn" onClick={onBack}>Return to dashboard</button>
    </div>
  )
}
function RulesNote({ rules }) {
  const items = []
  if (rules?.tab_switch) items.push('Leaving this tab or window ends the interview immediately.')
  if (rules?.multiple_faces) items.push('Only you may be in front of the camera: a second person ends the interview immediately.')
  if (rules?.face_missing_limit) items.push(`If your face cannot be identified ${rules.face_missing_limit} times, the interview ends. You will see how many warnings remain.`)
  if (!items.length) return null
  return <div className="iv-rules"><strong>Integrity rules</strong><ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
}
function IntegrityStrip({ rules, strikes }) {
  if (!rules?.face_missing_limit && !rules?.tab_switch && !rules?.multiple_faces) return null
  const left = rules.face_missing_limit ? Math.max(0, rules.face_missing_limit - (strikes || 0)) : null
  return (
    <div className="iv-strip">
      {left != null && <span className={left <= 1 ? 'danger' : ''}><Icon name="face" size={14} /> {left} face warning{left === 1 ? '' : 's'} left</span>}
      {rules.tab_switch && <span><Icon name="monitor" size={14} /> Stay on this tab</span>}
      {rules.multiple_faces && <span><Icon name="users" size={14} /> Only you in view</span>}
    </div>
  )
}
