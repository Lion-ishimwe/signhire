import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import RichEditor from '../../components/RichEditor.jsx'
import Calculator from '../../components/Calculator.jsx'
import { useLiveMessages } from '../../components/LiveMessages.jsx'
import CodeTerminal from '../../components/CodeTerminal.jsx'
import { LANGUAGE_LABEL } from '../../lib/codeRunner.js'
import Icon from '../../components/icons.jsx'
import Logo from '../../components/Logo.jsx'
import { loadFaceDetector, assessFrame } from '../../lib/faceCheck.js'
import { iceServers, answerOffer, MAX_WATCHERS } from '../../lib/rtc.js'
import { mainCount, qText } from '../../lib/qno.js'

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = String(Math.floor(s / 3600)).padStart(2, '0')
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${h}:${m}:${ss}`
}

const PENDING_KEY = (id) => `signhire_pending_${id}`

export default function TakeExam() {
  const { attemptId } = useParams()
  const navigate = useNavigate()
  const { t } = useI18n()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [idx, setIdx] = useState(0)
  const [answers, setAnswers] = useState({})
  const [showDraft, setShowDraft] = useState(false)
  const [showCalc, setShowCalc] = useState(false)
  // Entire-screen sharing is mandatory: the gate blocks the questions until an
  // entire-screen share is active, and re-engages if sharing stops mid-exam.
  const [gated, setGated] = useState(true)
  const [gateError, setGateError] = useState('')
  // Messages from the invigilator arrive on the heartbeat and pop up with an OK button
  const ackMessage = useCallback((id, ok) => api.post(`/attempts/${attemptId}/messages/${id}/ack`, { ok }), [attemptId])
  const loadMessages = useCallback(() => api(`/attempts/${attemptId}/messages`), [attemptId])
  const msgs = useLiveMessages({ ack: ackMessage, load: loadMessages })
  const [reviewOpen, setReviewOpen] = useState(false)
  const [savedAt, setSavedAt] = useState(null)
  const [offline, setOffline] = useState(false)
  const [remaining, setRemaining] = useState(null)
  const [violationCount, setViolationCount] = useState(0)
  const [shareActive, setShareActive] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [graceLeft, setGraceLeft] = useState(null)
  const [savingWindow, setSavingWindow] = useState(null) // seconds left in the +1min save buffer
  const [cameraOn, setCameraOn] = useState(false)
  const [dq, setDq] = useState(null) // disqualified by a company access rule: { reason, label }
  const [strikes, setStrikes] = useState(0) // face warnings used so far (server-counted)
  const [faceLock, setFaceLock] = useState(false) // camera mandatory: no face identified → the exam waits
  const faceLockRef = useRef(false)
  const faceEpisode = useRef({}) // one report per face-loss episode
  const detectorRef = useRef(null)
  const peersRef = useRef(new Map()) // viewer id -> RTCPeerConnection (wall tiles, spotlights)
  const offsetRef = useRef(0)
  const saveTimers = useRef({})
  const graceTimer = useRef(null)
  const submittedRef = useRef(false)
  const shareVideoRef = useRef(null)
  const shareStreamRef = useRef(null)
  const cameraVideoRef = useRef(null)
  const cameraStreamRef = useRef(null)
  const pcRef = useRef(null) // live-spotlight peer connection (P2P, never recorded)

  // ---------- load ----------
  useEffect(() => {
    api(`/attempts/${attemptId}`).then((d) => {
      if (d.disqualified) { setDq(d.disqualified); setData({ ...d, questions: d.questions || [], answers: [] }); return }
      if (['submitted', 'marked'].includes(d.attempt.status)) {
        navigate(`/results/${attemptId}`, { replace: true })
        return
      }
      offsetRef.current = new Date(d.server_now).getTime() - Date.now()
      const a = {}
      d.answers.forEach((x) => {
        a[x.question_id] = {
          body: x.body || '', draft: x.draft || '',
          selected: Array.isArray(x.selected) ? x.selected : [],
          flagged: !!x.flagged,
          code_results: x.code_results ? (typeof x.code_results === 'string' ? JSON.parse(x.code_results) : x.code_results) : null,
        }
      })
      setAnswers(a)
      setStrikes(d.attempt.face_strikes || 0)
      setData(d)
    }).catch((e) => setError(e.message))
  }, [attemptId])

  const rules = data?.rules || {}
  const cameraRequired = rules.camera_required !== false
  const question = data?.questions[idx]
  const current = (qid) => answers[qid] || { body: '', draft: '', selected: [], flagged: false, code_results: null }
  const [terminal, setTerminal] = useState(null) // question id whose code terminal is open
  // Code questions: send the outputs of a test run to the server, which grades them
  const runCode = async (qid, code, outputs) => {
    const r = await api.post(`/attempts/${attemptId}/code/${qid}`, { code, outputs })
    setAnswers((a) => ({ ...a, [qid]: { ...current(qid), body: code, code_results: r } }))
    return r
  }

  // ---------- disqualification (company access rules) ----------
  function endByDisqualification(info) {
    setDq(info)
    submittedRef.current = true // nothing more is reported or saved
    try { cameraStreamRef.current?.getTracks().forEach((tr) => tr.stop()) } catch { /* already stopped */ }
    try { shareStreamRef.current?.getTracks().forEach((tr) => tr.stop()) } catch { /* already stopped */ }
    closePeer()
    if (document.fullscreenElement) document.exitFullscreen?.().catch?.(() => {})
  }

  // ---------- mandatory entire-screen sharing + camera ----------
  function onShareEnded() {
    setShareActive(false)
    setGated(true)
    setGateError(t('share_stopped'))
    if (!submittedRef.current) {
      api.post(`/attempts/${attemptId}/violations`, {
        type: 'other', detail: 'Screen sharing stopped during exam',
        snapshot_camera: captureCameraFrame(),
      }).then((r) => setViolationCount(r.violation_count)).catch(() => {})
    }
    closePeer()
  }

  function onCameraEnded() {
    setCameraOn(false)
    if (cameraRequired) { setGated(true); setGateError(t('camera_stopped')) }
    if (!submittedRef.current) {
      api.post(`/attempts/${attemptId}/violations`, {
        type: 'camera_off', detail: 'Camera turned off during exam',
        snapshot: captureSnapshot(),
      }).then((r) => setViolationCount(r.violation_count)).catch(() => {})
    }
    closePeer()
  }

  // The camera is mandatory on every device; it is streamed live to the
  // invigilator on demand and NEVER recorded — only violation-moment
  // snapshots are stored.
  async function startCamera() {
    if (cameraStreamRef.current?.active) return
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
    })
    cameraStreamRef.current = stream
    const video = document.createElement('video')
    video.srcObject = stream
    video.muted = true
    await video.play()
    cameraVideoRef.current = video
    setCameraOn(true)
    stream.getVideoTracks()[0].addEventListener('ended', onCameraEnded)
  }

  // Entire-screen sharing is a hard requirement. Phones/tablets cannot share
  // their screen, so devices without getDisplayMedia are BLOCKED from taking
  // the exam — candidates must use a laptop/desktop with Chrome or Edge.
  const canShareScreen = !!navigator.mediaDevices?.getDisplayMedia

  async function beginExam() {
    setGateError('')
    if (!canShareScreen) {
      setGateError(t('browser_cannot_share'))
      return
    }
    try { await startCamera() } catch { if (cameraRequired) { setGateError(t('camera_required_error')); return } }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor' }, audio: false,
      })
      const track = stream.getVideoTracks()[0]
      const surface = track.getSettings?.().displaySurface
      if (surface && surface !== 'monitor') {
        stream.getTracks().forEach((tr) => tr.stop())
        setGateError(t('shared_tab_only'))
        return
      }
      shareStreamRef.current = stream
      const video = document.createElement('video')
      video.srcObject = stream
      video.muted = true
      await video.play()
      shareVideoRef.current = video
      setShareActive(true)
      track.addEventListener('ended', onShareEnded)
      setGated(false)
      try { await document.documentElement.requestFullscreen() } catch { /* gesture may be blocked */ }
    } catch {
      setGateError(t('share_required_error'))
    }
  }

  function frameFrom(video, active, maxWidth, quality) {
    if (!video || !active || !video.videoWidth) return null
    try {
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, maxWidth / video.videoWidth)
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', quality)
    } catch { return null }
  }

  function captureSnapshot() {
    return frameFrom(shareVideoRef.current, !!shareStreamRef.current?.active, 1280, 0.55)
  }

  function captureCameraFrame() {
    return frameFrom(cameraVideoRef.current, !!cameraStreamRef.current?.active, 480, 0.6)
  }

  // ---------- live wall / spotlight (P2P WebRTC — monitoring only, no recording) ----------
  // One connection per viewer: the wall tile of each invigilator and any
  // spotlight. Closing a viewer's tab ends its connection; the rest continue.
  function closePeer(viewerId) {
    const peers = peersRef.current
    const ids = viewerId != null ? [viewerId] : [...peers.keys()]
    for (const id of ids) { try { peers.get(id)?.close() } catch { /* already closed */ } peers.delete(id) }
    pcRef.current = null
  }

  async function answerWatchOffer(offer) {
    const peers = peersRef.current
    const vid = offer.viewer_id
    closePeer(vid)
    if (peers.size >= MAX_WATCHERS) { await api.post(`/attempts/${attemptId}/rtc-answer`, { viewer_id: vid, busy: true }); return }
    const pc = new RTCPeerConnection({ iceServers: await iceServers() })
    peers.set(vid, pc)
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        try { pc.close() } catch { /* already closed */ }
        if (peers.get(vid) === pc) peers.delete(vid)
      }
    }
    const sdp = await answerOffer({
      pc, offerSdp: offer.sdp, mode: offer.mode,
      camera: cameraStreamRef.current?.active ? cameraStreamRef.current.getVideoTracks()[0] : null,
      screen: shareStreamRef.current?.active ? shareStreamRef.current.getVideoTracks()[0] : null,
    })
    await api.post(`/attempts/${attemptId}/rtc-answer`, { viewer_id: vid, sdp })
  }

  // Frames heartbeat: near-live thumbnails for the invigilator wall. The
  // response piggybacks a pending live-watch offer, which we answer.
  useEffect(() => {
    if (!data || gated || dq) return
    const send = async () => {
      if (submittedRef.current) return
      try {
        const r = await api.post(`/attempts/${attemptId}/frames`, {
          camera: captureCameraFrame(),
          screen: captureSnapshot(),
        })
        for (const o of r.watch_offers || []) answerWatchOffer(o).catch(() => {})
        if (r.messages?.length) msgs.push(r.messages)
        // A live time change by the admin lands here: refresh the countdown
        if (r.ends_at) {
          setData((d) => d && d.attempt.ends_at !== r.ends_at
            ? { ...d, attempt: { ...d.attempt, ends_at: r.ends_at } }
            : d)
        }
      } catch (e) {
        if (e?.status === 409) api(`/attempts/${attemptId}`).then((d) => { if (d.disqualified) endByDisqualification(d.disqualified) }).catch(() => {})
      }
    }
    send()
    const timer = setInterval(send, 6000)
    return () => { clearInterval(timer); closePeer() }
  }, [data, gated, attemptId])

  useEffect(() => () => {
    shareStreamRef.current?.getTracks().forEach((tr) => tr.stop())
    cameraStreamRef.current?.getTracks().forEach((tr) => tr.stop())
    closePeer()
  }, [])

  // ---------- clipboard lockdown ----------
  const lastClipLog = useRef(0)
  useEffect(() => {
    if (!data || gated || dq) return
    // Block AND log copy/cut/paste attempts, at most once per 10s to avoid spam
    const logClip = (detail) => {
      const now = Date.now()
      if (now - lastClipLog.current > 10_000 && !submittedRef.current) {
        lastClipLog.current = now
        api.post(`/attempts/${attemptId}/violations`, { type: 'copy_attempt', detail })
          .then((r) => setViolationCount(r.violation_count)).catch(() => {})
      }
    }
    const block = (e) => { e.preventDefault(); logClip(`${e.type === 'cut' ? 'Cut' : 'Copy'} attempt blocked`) }
    const blockPaste = (e) => { e.preventDefault(); logClip('Paste attempt blocked') }
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && ['c', 'x', 'v'].includes(e.key?.toLowerCase())) e.preventDefault()
    }
    const onContext = (e) => e.preventDefault()
    document.addEventListener('copy', block)
    document.addEventListener('cut', block)
    document.addEventListener('paste', blockPaste)
    document.addEventListener('keydown', onKey)
    document.addEventListener('contextmenu', onContext)
    return () => {
      document.removeEventListener('copy', block)
      document.removeEventListener('cut', block)
      document.removeEventListener('paste', blockPaste)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('contextmenu', onContext)
    }
  }, [data, gated, attemptId])

  // ---------- share-status heartbeat for the live session view ----------
  useEffect(() => {
    if (!data) return
    const send = () => {
      if (submittedRef.current) return
      const active = !!shareStreamRef.current?.active
      api.post(`/attempts/${attemptId}/share`, { active }).catch(() => {})
    }
    send()
    const timer = setInterval(send, 10000)
    return () => clearInterval(timer)
  }, [data, shareActive, attemptId])

  // ---------- countdown with +1 minute saving window ----------
  useEffect(() => {
    if (!data) return
    const endsAt = new Date(data.attempt.ends_at).getTime()
    const tick = () => {
      const left = endsAt - (Date.now() + offsetRef.current)
      setRemaining(left)
      if (left <= 0 && !submittedRef.current) {
        const over = -left
        if (over < 60_000) {
          setSavingWindow(Math.ceil((60_000 - over) / 1000))
        } else {
          submittedRef.current = true
          flushPending().finally(() =>
            api.post(`/attempts/${attemptId}/submit`).catch(() => {})
              .then(() => api.post(`/attempts/${attemptId}/finalize`).catch(() => {}))
              .finally(() => navigate(`/results/${attemptId}`, { replace: true, state: { justSubmitted: true } })))
        }
      }
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [data, attemptId, navigate])

  // ---------- face checks (company access rules) ----------
  // A second person, or a face that cannot be identified, is reported once per
  // episode with both snapshots; the server counts the strikes and decides.
  useEffect(() => {
    if (!data || gated || dq || !cameraOn || !cameraRequired) return
    const lock = (on) => { faceLockRef.current = on; setFaceLock(on) }
    let stop = false, timer = null, bad = 0, good = 0
    const run = async () => {
      try { if (!detectorRef.current) detectorRef.current = await loadFaceDetector() } catch { return }
      const tick = () => {
        if (stop) return
        let r
        try { r = assessFrame(detectorRef.current, cameraVideoRef.current) } catch { r = { status: 'none' } }
        timer = setTimeout(tick, 1000)
        if (r.status === 'ok') { bad = 0; if (++good >= 2) { faceEpisode.current = {}; if (faceLockRef.current) lock(false) } return }
        good = 0
        if (++bad < 3) return // about three seconds of trouble, not a blink
        const type = r.status === 'multiple' ? 'multiple_faces' : 'face_missing'
        // The camera is mandatory: the exam waits until the candidate is identified again
        if (type === 'face_missing' && !faceLockRef.current) lock(true)
        if (type === 'multiple_faces' && !rules.dq_multiple_faces) return
        if (type === 'face_missing' && !rules.dq_face_missing_limit) return
        if (faceEpisode.current[type]) return
        faceEpisode.current[type] = true
        api.post(`/attempts/${attemptId}/violations`, {
          type, detail: type === 'multiple_faces' ? `${r.faces || 2} faces in view` : `Face not identified (${r.status})`,
          snapshot: captureSnapshot(), snapshot_camera: captureCameraFrame(),
        }).then((r2) => { setViolationCount(r2.violation_count); if (r2.face_strikes != null) setStrikes(r2.face_strikes); if (r2.disqualified) endByDisqualification(r2.disqualified) }).catch(() => {})
      }
      tick()
    }
    run()
    return () => { stop = true; if (timer) clearTimeout(timer); lock(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, gated, dq, cameraOn])

  // ---------- violations ----------
  // Monitoring is active only once the candidate has passed the screen-share
  // gate — the exam is "locked" from that exact moment.
  useEffect(() => {
    if (!data || gated || dq) return
    // The snapshot must show what the candidate SWITCHED TO, not the exam page
    // they left. The shared screen stream keeps updating while our tab is
    // hidden, so we wait for the new tab/window to render, then grab a frame.
    const report = (type, detail) => {
      if (submittedRef.current) return
      const delay = type === 'tab_switch' ? 1200 : 600
      setTimeout(() => {
        api.post(`/attempts/${attemptId}/violations`, {
          type, detail,
          snapshot: captureSnapshot(),           // what their screen showed
          snapshot_camera: captureCameraFrame(), // who was at the keyboard
        }).then((r) => { setViolationCount(r.violation_count); if (r.face_strikes != null) setStrikes(r.face_strikes); if (r.disqualified) endByDisqualification(r.disqualified) }).catch(() => {})
      }, delay)
    }

    // Switching tab / minimizing hides the page — always a real violation.
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(blurTimer); blurTimer = null
        report('tab_switch', 'Window or tab lost focus')
      }
    }
    const onFullscreen = () => { if (!document.fullscreenElement) report('fullscreen_exit', 'Exited full-screen mode') }

    // An OS popup (antivirus, system notification) can steal keyboard focus
    // for a moment while the exam stays fully visible on screen. That is NOT
    // a violation — only a SUSTAINED focus loss (the candidate actually went
    // somewhere else) counts. We wait 4s; if focus comes back, nothing is
    // logged.
    let blurTimer = null
    const onBlur = () => {
      if (document.hidden || blurTimer) return
      blurTimer = setTimeout(() => {
        blurTimer = null
        if (!document.hasFocus() && !document.hidden && !submittedRef.current) {
          report('focus_lost', 'Window lost focus for more than a few seconds')
        }
      }, 4000)
    }
    const onFocus = () => { clearTimeout(blurTimer); blurTimer = null }

    document.addEventListener('visibilitychange', onVisibility)
    document.addEventListener('fullscreenchange', onFullscreen)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      clearTimeout(blurTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('fullscreenchange', onFullscreen)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [data, gated, attemptId])

  // ---------- offline-tolerant autosave ----------
  const flushPending = useCallback(async () => {
    let pending
    try { pending = JSON.parse(localStorage.getItem(PENDING_KEY(attemptId)) || '{}') } catch { pending = {} }
    const qids = Object.keys(pending)
    if (!qids.length) return
    for (const qid of qids) {
      try {
        await api.put(`/attempts/${attemptId}/answers/${qid}`, pending[qid])
        delete pending[qid]
      } catch (e) {
        if (e.status === 409) delete pending[qid] // attempt sealed, nothing more to save
      }
    }
    localStorage.setItem(PENDING_KEY(attemptId), JSON.stringify(pending))
    setOffline(Object.keys(pending).length > 0)
  }, [attemptId])

  useEffect(() => {
    const timer = setInterval(flushPending, 5000)
    window.addEventListener('online', flushPending)
    return () => { clearInterval(timer); window.removeEventListener('online', flushPending) }
  }, [flushPending])

  const persist = useCallback((qid, patch, debounceMs = 0) => {
    if (faceLockRef.current) return // locked: the answer is not taken until the face is back
    clearTimeout(saveTimers.current[qid])
    const doSave = async () => {
      try {
        const r = await api.put(`/attempts/${attemptId}/answers/${qid}`, patch)
        setSavedAt(r.saved_at); setOffline(false)
      } catch (e) {
        if (e.status === 409) return
        // network failure, queue for retry so nothing is lost
        let pending
        try { pending = JSON.parse(localStorage.getItem(PENDING_KEY(attemptId)) || '{}') } catch { pending = {} }
        pending[qid] = { ...(pending[qid] || {}), ...patch }
        localStorage.setItem(PENDING_KEY(attemptId), JSON.stringify(pending))
        setOffline(true)
      }
    }
    if (debounceMs) saveTimers.current[qid] = setTimeout(doSave, debounceMs)
    else doSave()
  }, [attemptId])

  function patchAnswer(qid, patch, debounceMs) {
    setAnswers((a) => ({ ...a, [qid]: { ...current(qid), ...patch } }))
    persist(qid, patch, debounceMs)
  }

  function toggleOption(q, optionId) {
    const cur = current(q.id).selected
    const selected = q.type === 'multi'
      ? (cur.includes(optionId) ? cur.filter((x) => x !== optionId) : [...cur, optionId])
      : [optionId]
    patchAnswer(q.id, { selected })
  }

  function isAnswered(q) {
    const a = current(q.id)
    if (['mcq', 'multi', 'truefalse'].includes(q.type)) return a.selected.length > 0
    return !!a.body?.replace(/<[^>]+>/g, '').trim()
  }

  async function submit() {
    await flushPending()
    await api.post(`/attempts/${attemptId}/submit`)
    setConfirmOpen(false); setReviewOpen(false)
    setGraceLeft(30)
    graceTimer.current = setInterval(() => {
      setGraceLeft((g) => {
        if (g <= 1) {
          clearInterval(graceTimer.current)
          submittedRef.current = true
          api.post(`/attempts/${attemptId}/finalize`).catch(() => {})
            .finally(() => navigate(`/results/${attemptId}`, { replace: true, state: { justSubmitted: true } }))
          return 0
        }
        return g - 1
      })
    }, 1000)
  }

  async function undo() {
    try {
      await api.post(`/attempts/${attemptId}/undo`)
      clearInterval(graceTimer.current)
      setGraceLeft(null)
    } catch (e) { setError(e.message) }
  }

  if (error && !data) return <div className="exam-shell error-text">{error}</div>
  if (!data) return <div className="exam-shell dim">{t('loading_exam')}</div>

  // Always-visible self view so the candidate knows exactly what the
  // invigilator can see. Shown on the gate too, once the camera is granted.
  const camPreview = cameraOn && (
    <div className="cam-preview">
      <video autoPlay muted playsInline ref={(el) => {
        if (el && cameraStreamRef.current && el.srcObject !== cameraStreamRef.current) {
          el.srcObject = cameraStreamRef.current
        }
      }} />
      <span><Icon name="camera" size={14} /> {t('on_camera')}</span>
    </div>
  )

  if (dq) return <DisqualifiedExam dq={dq} exam={data?.exam} onBack={() => navigate('/my/exams')} />

  if (gated) {
    return (
      <div className="exam-shell">
        {camPreview}
        <div className="exam-topbar">
          <div><Logo style={{ fontSize: 17, verticalAlign: 'middle' }} />
            <span className="dim small" style={{ marginLeft: 12 }}>{data.exam.code} · {data.exam.title}</span></div>
          <span className="timer"><Icon name="timer" size={14} /> {remaining != null ? fmt(remaining) : '--:--:--'}</span>
        </div>
        <div className="card">
          {data.exam.instructions && (
            <>
              <h2 style={{ marginBottom: 10 }}>{t('instructions')}</h2>
              <p style={{ whiteSpace: 'pre-wrap', marginBottom: 16 }}>{data.exam.instructions}</p>
            </>
          )}
          <div className="muted-note" style={{ marginBottom: 16 }}>
            {t('exam_gate_meta')
              .replace('{q}', mainCount(data.questions))
              .replace('{m}', data.questions.reduce((s, q) => s + q.marks, 0))
              .replace('{d}', data.exam.duration_minutes)}
          </div>
          <div className="card" style={{ background: 'var(--bg)', marginBottom: 16 }}>
            <strong><Icon name="monitor" size={14} /> {t('share_required_title')}</strong>
            <div className="small dim" style={{ marginTop: 6 }}>
              {t('share_required_body')}
              <br /><br />
              <Icon name="lightbulb" size={14} /> {t('share_tip')}
            </div>
          </div>
          {cameraRequired ? (
            <div className="card" style={{ background: 'var(--bg)', marginBottom: 16 }}>
              <strong><Icon name="camera" size={14} /> {t('camera_required_title')}</strong>
              <div className="small dim" style={{ marginTop: 6 }}>
                {t('camera_required_body')}
              </div>
            </div>
          ) : (
            <div className="card" style={{ background: 'var(--bg)', marginBottom: 16 }}>
              <strong><Icon name="camera" size={14} /> Camera (optional)</strong>
              <div className="small dim" style={{ marginTop: 6 }}>Your organisation does not require the camera for this exam. If you allow it, invigilators can see you live; nothing is recorded.</div>
            </div>
          )}
          <ExamRulesNote rules={rules} cameraRequired={cameraRequired} />
          {gateError && <div className="error-text" style={{ marginBottom: 12 }}>{gateError}</div>}
          {canShareScreen ? (
            <button className="btn" onClick={beginExam}>{t('share_and_begin')}</button>
          ) : (
            <div className="card" style={{ background: 'rgba(229,72,77,0.08)', border: '1px solid var(--error)', marginBottom: 12 }}>
              <strong style={{ color: 'var(--error)' }}><Icon name="ban" size={14} /> {t('device_cannot_share_title')}</strong>
              <div className="small dim" style={{ marginTop: 6 }}>
                {t('device_cannot_share_body')}
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  const a = current(question.id)
  const timerClass = remaining < 5 * 60 * 1000 ? 'crit' : remaining < 15 * 60 * 1000 ? 'warn' : ''
  const answeredCount = data.questions.filter(isAnswered).length
  const flaggedCount = data.questions.filter((q) => current(q.id).flagged).length
  const locked = graceLeft != null || savingWindow != null

  return (
    <div className="exam-shell">
      {camPreview}
      {msgs.element}
      {faceLock && <FaceLock t={t} left={rules.dq_face_missing_limit ? Math.max(0, rules.dq_face_missing_limit - strikes) : null} />}
      <div className="exam-topbar">
        <div>
          <Logo style={{ fontSize: 17, verticalAlign: 'middle' }} />
          <span className="dim small" style={{ marginLeft: 12 }}>{data.exam.code} · {data.exam.title}</span>
        </div>
        <div className="row">
          {offline && <span className="badge amber">{t('offline_saving')}</span>}
          {shareActive && <span className="badge green" title={t('screen_shared_title')}><Icon name="monitor" size={14} /> {t('monitored')}</span>}
          {violationCount > 0 && <span className="badge red"><Icon name="alert" size={14} /> {violationCount}</span>}
          {cameraRequired && rules.dq_face_missing_limit && (() => { const left = Math.max(0, rules.dq_face_missing_limit - strikes); return <span className={`badge ${left <= 1 ? 'red' : 'gray'}`} title="Face warnings left before disqualification"><Icon name="face" size={14} /> {left} left</span> })()}
          <button className="btn ghost sm" onClick={() => setShowCalc((s) => !s)}><Icon name="calculator" size={14} /> {t('calculator')}</button>
          <span className={`timer ${timerClass}`}><Icon name="timer" size={14} /> {remaining != null ? fmt(remaining) : '--:--:--'}</span>
        </div>
      </div>

      {savingWindow != null && (
        <div className="card" style={{ borderColor: 'var(--warn)', marginBottom: 14, textAlign: 'center' }}>
          <strong style={{ color: 'var(--warn)' }}><Icon name="timer" size={14} /> {t('time_up')}</strong>{' '}
          {t('auto_submit_in').replace('{s}', savingWindow)}
        </div>
      )}

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <h2>{t('question_x_of_y').replace('{a}', question.q_label ?? question.position).replace('{b}', mainCount(data.questions))}</h2>
          <div className="row">
            <span className="badge blue">{t('n_marks').replace('{n}', question.marks)}</span>
            <button
              className={`btn sm ${a.flagged ? '' : 'ghost'}`}
              style={a.flagged ? { background: 'var(--warn)' } : {}}
              onClick={() => patchAnswer(question.id, { flagged: !a.flagged })}
            >
              <Icon name="flag" size={14} /> {a.flagged ? t('flagged') : t('flag')}
            </button>
          </div>
        </div>
        {question.section_prompt && (
          <div className="section-stem" style={{ marginBottom: 14 }}>
            <div className="stat-label">{t(question.section_kind === 'essay' ? 'question_stem' : 'type_section')}</div>
            <p style={{ whiteSpace: 'pre-wrap' }}>{question.section_prompt}</p>
          </div>
        )}
        <p style={{ marginBottom: 16, fontSize: 16 }}>{question.prompt}</p>

        {['mcq', 'truefalse', 'multi'].includes(question.type) && (
          <div>
            {question.type === 'multi' && <div className="muted-note" style={{ marginBottom: 8 }}>{t('select_all_apply')}</div>}
            {question.options.map((o) => (
              <label key={o.id} className="row" style={{
                padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8, marginBottom: 8,
                cursor: 'pointer', fontWeight: 400,
                background: a.selected.includes(o.id) ? 'var(--accent-soft)' : 'var(--bg)',
                borderColor: a.selected.includes(o.id) ? 'var(--accent)' : 'var(--border)',
              }}>
                <input
                  type={question.type === 'multi' ? 'checkbox' : 'radio'}
                  name={`q${question.id}`}
                  style={{ width: 16 }}
                  checked={a.selected.includes(o.id)}
                  onChange={() => toggleOption(question, o.id)}
                  disabled={locked}
                />
                <span style={{ color: 'var(--text)' }}>{o.label}</span>
              </label>
            ))}
          </div>
        )}

        {question.type === 'fib' && (
          <input
            value={a.body}
            placeholder={t('type_answer_placeholder')}
            onChange={(e) => patchAnswer(question.id, { body: e.target.value }, 800)}
            disabled={locked}
          />
        )}

        {question.type === 'code' && question.code_config && (
          <div className="code-q">
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <span className="badge gray">{LANGUAGE_LABEL[question.code_config.language] || question.code_config.language}</span>
                <span className="small dim" style={{ marginLeft: 8 }}>{question.code_config.tests.length} test{question.code_config.tests.length === 1 ? '' : 's'}</span>
                {a.code_results
                  ? <span className={`badge ${a.code_results.passed === a.code_results.total ? 'green' : 'amber'}`} style={{ marginLeft: 8 }}>{a.code_results.passed}/{a.code_results.total} tests passed · {a.code_results.score}/{question.marks} marks</span>
                  : <span className="badge amber" style={{ marginLeft: 8 }}>Tests not run yet · 0 marks</span>}
              </div>
              <button className="btn" onClick={() => setTerminal(question.id)}><Icon name="keyboard" size={14} /> Open terminal</button>
            </div>
            <div className="small dim" style={{ marginTop: 8 }}>Write your program in the terminal and run the tests. The share of tests passed in your last run is your mark for this question.</div>
            {a.body && <pre className="code-answer" style={{ marginTop: 10, maxHeight: 160 }}>{a.body}</pre>}
          </div>
        )}
        {terminal === question.id && question.type === 'code' && (
          <CodeTerminal
            question={question} config={question.code_config} code={a.body || question.code_config.starter || ''}
            locked={locked} lastResults={a.code_results}
            onCode={(code) => patchAnswer(question.id, { body: code }, 1200)}
            onRun={(code, outputs) => runCode(question.id, code, outputs)}
            onClose={() => setTerminal(null)}
          />
        )}

        {question.type === 'essay' && (
          <>
            <RichEditor
              key={question.id}
              value={a.body}
              disabled={locked}
              onChange={(html) => patchAnswer(question.id, { body: html }, 1000)}
            />
            <div style={{ marginTop: 8 }}>
              <button className="btn ghost sm" onClick={() => setShowDraft((s) => !s)}>
                {showDraft ? t('hide_draft') : t('draft')}
              </button>
            </div>
            {showDraft && (
              <textarea
                style={{ marginTop: 10, minHeight: 110 }}
                value={a.draft}
                onChange={(e) => patchAnswer(question.id, { draft: e.target.value }, 1200)}
                placeholder={t('rough_work_placeholder')}
                disabled={locked}
              />
            )}
          </>
        )}

        <div style={{ textAlign: 'right', marginTop: 8 }}>
          <span className="small dim">
            {offline ? t('offline_note')
              : savedAt ? `✓ ${t('saved_time').replace('{time}', new Date(savedAt).toLocaleTimeString())}` : t('autosaves_note')}
          </span>
        </div>
      </div>

      <div className="exam-nav">
        <button className="btn ghost" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>◀ {t('prev')}</button>
        <div className="qdots">
          {data.questions.map((q, i) => {
            const flagged = current(q.id).flagged
            return (
              <button
                key={q.id}
                className={`qdot${i === idx ? ' current' : isAnswered(q) ? ' answered' : ''}`}
                style={flagged && i !== idx ? { borderColor: 'var(--warn)', color: 'var(--warn)' } : {}}
                onClick={() => setIdx(i)}
              >
                {flagged ? <Icon name="flag" size={12} /> : (q.q_short ?? q.position)}
              </button>
            )
          })}
        </div>
        {idx < data.questions.length - 1
          ? <button className="btn ghost" onClick={() => setIdx(idx + 1)}>{t('next')} ▶</button>
          : <button className="btn" onClick={() => setReviewOpen(true)}>{t('review_submit')}</button>}
      </div>
      {idx < data.questions.length - 1 && (
        <div style={{ textAlign: 'right', marginTop: 10 }}>
          <button className="btn ghost sm" onClick={() => setReviewOpen(true)}>{t('review_submit')}</button>
        </div>
      )}

      {showCalc && <Calculator onClose={() => setShowCalc(false)} />}

      {reviewOpen && (
        <div className="modal-backdrop">
          <div className="card modal modal-scroll" style={{ width: 520 }}>
            <div className="modal-head">
              <h2 style={{ marginBottom: 6 }}>{t('review_answers')}</h2>
              <div className="muted-note" style={{ marginBottom: 12 }}>
                {t(mainCount(data.questions) !== data.questions.length ? 'x_of_y_answered_parts' : 'x_of_y_answered').replace('{a}', answeredCount).replace('{b}', data.questions.length)}
                {flaggedCount > 0 && <> · <span style={{ color: 'var(--warn)' }}>{flaggedCount} {t('flagged').toLowerCase()}</span></>}
              </div>
            </div>
            <div className="modal-body">
              {data.questions.map((q, i) => (
                <div className="list-item small" key={q.id}>
                  <span><span className="mono dim">Q{q.q_label ?? q.position}</span> {qText(q).slice(0, 60)}{qText(q).length > 60 ? '…' : ''}</span>
                  <span style={{ whiteSpace: 'nowrap' }}>
                    {current(q.id).flagged && <span className="badge amber"><Icon name="flag" size={14} /></span>}{' '}
                    {isAnswered(q) ? <span className="badge green">{t('answered')}</span> : <span className="badge red">{t('blank')}</span>}{' '}
                    <button className="btn ghost sm" onClick={() => { setIdx(i); setReviewOpen(false) }}>{t('go')}</button>
                  </span>
                </div>
              ))}
            </div>
            <div className="row modal-foot" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn ghost" onClick={() => setReviewOpen(false)}>{t('keep_working')}</button>
              <button className="btn danger" onClick={() => { setReviewOpen(false); setConfirmOpen(true) }}>{t('submit_exam')}</button>
            </div>
          </div>
        </div>
      )}

      {confirmOpen && (
        <div className="modal-backdrop">
          <div className="card modal">
            <h2 style={{ marginBottom: 8 }}>{t('submit_exam')}?</h2>
            <p className="dim small" style={{ marginBottom: 16 }}>
              {t('submit_confirm_body')}
              {answeredCount < data.questions.length &&
                ` ${t(mainCount(data.questions) !== data.questions.length ? 'unanswered_left_parts' : 'unanswered_left').replace('{n}', data.questions.length - answeredCount)}`}
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={() => setConfirmOpen(false)}>{t('cancel')}</button>
              <button className="btn" onClick={submit}>{t('submit')}</button>
            </div>
          </div>
        </div>
      )}

      {graceLeft != null && (
        <div className="modal-backdrop">
          <div className="card modal" style={{ textAlign: 'center' }}>
            <h2 style={{ marginBottom: 6, color: 'var(--success)' }}>✓ {t('exam_submitted')}</h2>
            <p className="dim small" style={{ marginBottom: 18 }}>
              {t('answers_sent')}
            </p>
            <div className="row" style={{ justifyContent: 'center' }}>
              <button className="btn ghost" onClick={undo}>
                ↩ {t('undo')} ({graceLeft}s)
              </button>
              <button
                className="btn"
                onClick={() => {
                  clearInterval(graceTimer.current)
                  submittedRef.current = true
                  api.post(`/attempts/${attemptId}/finalize`).catch(() => {})
                    .finally(() => navigate(`/results/${attemptId}`, { replace: true, state: { justSubmitted: true } }))
                }}
              >
                {t('view_results')} →
              </button>
            </div>
            <p className="dim small" style={{ marginTop: 14 }}>
              {t('undo_disappears').replace('{s}', graceLeft)}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}


// ---- Company access rules shown to the candidate ----
const EXAM_DQ_TEXT = {
  tab_switch: 'you left the exam tab',
  multiple_faces: 'another person was in view of your camera',
  face_missing: 'your face could not be identified too many times',
}
function ExamRulesNote({ rules, cameraRequired }) {
  const items = []
  if (rules?.tab_switch) items.push('Leaving this tab or window ends the exam immediately. A snapshot is kept as proof.')
  if (cameraRequired && rules?.dq_multiple_faces) items.push('Only you may be in front of the camera: a second person ends the exam immediately.')
  if (cameraRequired && rules?.dq_face_missing_limit) items.push(`If your face cannot be identified ${rules.dq_face_missing_limit} times, the exam ends. The counter is shown at the top of the page.`)
  if (!items.length) return null
  return (
    <div className="card" style={{ background: 'rgba(220,47,54,.06)', border: '1px solid rgba(220,47,54,.3)', marginBottom: 16 }}>
      <strong style={{ color: 'var(--error)' }}><Icon name="shield-alert" size={14} /> Integrity rules</strong>
      <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  )
}
function DisqualifiedExam({ dq, exam, onBack }) {
  return (
    <div className="exam-shell">
      <div className="card" style={{ maxWidth: 560, margin: '60px auto', textAlign: 'center', padding: 32 }}>
        <div style={{ width: 72, height: 72, borderRadius: '50%', margin: '0 auto 16px', background: 'radial-gradient(circle at 30% 30%, #fca5a5, #dc2626 60%, #7f1d1d)' }} />
        <h2 style={{ marginBottom: 6 }}>Exam ended</h2>
        {exam && <div className="small dim" style={{ marginBottom: 10 }}>{exam.code} · {exam.title}</div>}
        <p className="dim" style={{ marginBottom: 18 }}>You have been disqualified because {EXAM_DQ_TEXT[dq.reason] || dq.label || 'an integrity rule was broken'}.{dq.at ? ' ' + new Date(dq.at).toLocaleString() : ''}</p>
        <button className="btn" onClick={onBack}>Back to my exams</button>
      </div>
    </div>
  )
}

// The camera is mandatory and no face is identified: the exam waits. The
// timer keeps running; the self view stays visible so the candidate can fix
// the camera. Each episode costs one warning when the company counts them.
function FaceLock({ t, left }) {
  return (
    <div className="exam-lock" role="alertdialog" aria-live="assertive">
      <div className="exam-lock-card">
        <div className="exam-lock-icon"><Icon name="face" size={34} /></div>
        <h2 style={{ margin: '8px 0 6px' }}>{t('face_lock_title')}</h2>
        <p className="dim" style={{ margin: '0 0 12px' }}>{t('face_lock_body')}</p>
        {left != null && (
          <div className={`badge ${left <= 1 ? 'red' : 'amber'}`} style={{ fontSize: 14, padding: '6px 12px' }}>
            {t('face_lock_left').replace('{n}', left)}
          </div>
        )}
        <div className="small dim" style={{ marginTop: 12 }}>{t('face_lock_timer')}</div>
      </div>
    </div>
  )
}
