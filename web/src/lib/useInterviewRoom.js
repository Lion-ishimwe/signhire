import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { waitIceComplete } from './rtc.js'
import { startSpeechClips } from './roomAudio.js'

// One live interview room, from either side (candidate or interviewer).
// `base` is the API prefix of the room: /interviews/my/:inviteId/room for the
// candidate, /interviews/invites/:inviteId/room for staff. Everyone in the room
// is connected to everyone else (a small mesh): the newcomer offers to each
// person already there, the others answer. Signalling goes through the API
// mailbox polled every 1.5 s; media flows directly between browsers.
// When the interview's AI assistant is on, what each person says is also sent
// to the server as short audio clips, to be written down (text only is kept).
const POLL_MS = 1500
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }]

export function useInterviewRoom(base) {
  const [phase, setPhase] = useState('idle') // idle | media | ready | joining | live | ended | error
  const [error, setError] = useState('')
  const [info, setInfo] = useState(null)     // the join payload (interview, candidate, scheduled_at, meeting_url…)
  const [participants, setParticipants] = useState([])
  const [streams, setStreams] = useState({})
  const [startedAt, setStartedAt] = useState(null)
  const [endedAt, setEndedAt] = useState(null)
  const [localStream, setLocalStream] = useState(null)
  const [cam, setCam] = useState(true)
  const [mic, setMic] = useState(true)
  const [assist, setAssist] = useState(false)                 // the AI assistant is listening
  const [currentQuestionId, setCurrentQuestionId] = useState(null) // the question being asked now
  const clips = useRef(null)
  const flushing = useRef(Promise.resolve())
  const local = useRef(null)
  const peerId = useRef(null)
  const joinedAt = useRef(0)
  const pcs = useRef(new Map()) // peer_id -> { pc }
  const ice = useRef(STUN)
  const flags = useRef({ cam: true, mic: true })
  const phaseRef = useRef('idle')
  useEffect(() => { phaseRef.current = phase }, [phase])

  const getMedia = useCallback(async () => {
    if (local.current) return local.current
    setPhase('media'); setError('')
    if (!navigator.mediaDevices?.getUserMedia) { setError('This browser cannot use the camera and microphone.'); setPhase('error'); return null }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: { echoCancellation: true, noiseSuppression: true } })
      local.current = s; setLocalStream(s); setPhase('ready'); return s
    } catch {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true })
        local.current = s; setLocalStream(s); setCam(false); flags.current.cam = false; setPhase('ready'); return s
      } catch {
        // No devices or permission refused: one can still join to watch and listen
        setError('No camera or microphone available. You can still join, but the others will not see or hear you.'); setCam(false); setMic(false); flags.current = { cam: false, mic: false }; setPhase('ready'); return null
      }
    }
  }, [])

  const send = (to, type, payload) => api.post(`${base}/signal`, { peer_id: peerId.current, to, type, payload })

  const dropPeer = (id) => {
    const e = pcs.current.get(id)
    if (e) { try { e.pc?.close() } catch { /* already closed */ } pcs.current.delete(id) }
    setStreams((m) => { if (!(id in m)) return m; const n = { ...m }; delete n[id]; return n })
  }
  const newPc = (remoteId) => {
    const pc = new RTCPeerConnection({ iceServers: ice.current })
    const tracks = local.current?.getTracks() || []
    for (const t of tracks) pc.addTrack(t, local.current)
    if (!tracks.some((t) => t.kind === 'video')) pc.addTransceiver('video', { direction: 'recvonly' })
    if (!tracks.some((t) => t.kind === 'audio')) pc.addTransceiver('audio', { direction: 'recvonly' })
    pc.ontrack = (e) => { const stream = e.streams[0] || new MediaStream([e.track]); setStreams((m) => ({ ...m, [remoteId]: stream })) }
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropPeer(remoteId) }
    pcs.current.set(remoteId, { pc })
    return pc
  }
  const offerTo = async (remoteId) => {
    const pc = newPc(remoteId)
    await pc.setLocalDescription(await pc.createOffer())
    await waitIceComplete(pc)
    await send(remoteId, 'offer', { sdp: pc.localDescription.sdp })
  }
  const onMessage = async (m) => {
    if (m.type === 'offer') {
      dropPeer(m.from) // a fresh offer replaces whatever we had with them
      const pc = newPc(m.from)
      await pc.setRemoteDescription({ type: 'offer', sdp: m.payload.sdp })
      await pc.setLocalDescription(await pc.createAnswer())
      await waitIceComplete(pc)
      await send(m.from, 'answer', { sdp: pc.localDescription.sdp })
    } else if (m.type === 'answer') {
      const e = pcs.current.get(m.from)
      if (e?.pc && e.pc.signalingState === 'have-local-offer') await e.pc.setRemoteDescription({ type: 'answer', sdp: m.payload.sdp })
    } else if (m.type === 'bye') dropPeer(m.from)
  }

  const join = useCallback(async () => {
    if (phaseRef.current === 'idle' || phaseRef.current === 'media') await getMedia()
    setPhase('joining'); setError('')
    try {
      const r = await api.post(`${base}/join`, {})
      peerId.current = r.peer_id; joinedAt.current = r.joined_at
      if (Array.isArray(r.ice_servers) && r.ice_servers.length) ice.current = r.ice_servers
      setInfo(r); setStartedAt(r.room?.started_at || null); setEndedAt(null); setAssist(!!r.assist?.enabled)
      setPhase('live')
    } catch (e) { setError(e.message); setPhase(e.payload ? 'error' : 'error'); setInfo((i) => ({ ...(i || {}), ...(e.payload || {}) })) }
  }, [base, getMedia])

  // Heartbeat: presence, new peers to call, and the signalling mailbox
  useEffect(() => {
    if (phase !== 'live') return
    let stop = false, busy = false
    const tick = async () => {
      if (busy || stop) return
      busy = true
      try {
        const r = await api.post(`${base}/poll`, { peer_id: peerId.current, cam: flags.current.cam, mic: flags.current.mic })
        if (stop) return
        if (r.ended_at) { setEndedAt(r.ended_at); setPhase('ended'); return }
        setStartedAt(r.started_at || null)
        setCurrentQuestionId(r.current_question_id || null)
        const others = r.participants.filter((p) => p.peer_id !== peerId.current)
        setParticipants(others)
        const ids = new Set(others.map((p) => p.peer_id))
        for (const id of [...pcs.current.keys()]) if (!ids.has(id)) dropPeer(id)
        for (const p of others) {
          if (pcs.current.has(p.peer_id)) continue
          const iCall = joinedAt.current > p.joined_at || (joinedAt.current === p.joined_at && peerId.current > p.peer_id)
          if (iCall) { pcs.current.set(p.peer_id, { pc: null }); offerTo(p.peer_id).catch(() => dropPeer(p.peer_id)) }
        }
        for (const m of r.messages || []) await onMessage(m).catch(() => {})
      } catch (e) {
        if (e.status === 403) { setError('You were disconnected from the room. Join again.'); setPhase('ready') }
      } finally { busy = false }
    }
    tick()
    const t = setInterval(tick, POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [phase, base]) // eslint-disable-line react-hooks/exhaustive-deps

  // AI assistant: while the interview runs, what this person says goes to the
  // server as short clips cut at pauses (see lib/roomAudio.js)
  const running = !!startedAt
  useEffect(() => {
    if (phase !== 'live' || !assist || !running || !local.current) return
    const pid = peerId.current
    let off = false
    const c = startSpeechClips(local.current, async (blob, ms) => {
      if (off) return
      const r = await api(`${base}/audio?peer_id=${encodeURIComponent(pid)}&ms=${ms}`, { method: 'POST', body: blob, headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0] } })
      if (r?.off) { off = true; setAssist(false) }
    })
    clips.current = c
    return () => { if (clips.current === c) { clips.current = null; flushing.current = c ? c.stop() : Promise.resolve() } }
  }, [phase, assist, running, localStream, base])
  // Stop listening and hand over what was being said; resolves once it is sent
  const flushClips = () => {
    const c = clips.current
    if (c) { clips.current = null; flushing.current = c.stop() }
    return flushing.current.catch(() => {})
  }

  const hangUp = useCallback(() => {
    for (const id of [...pcs.current.keys()]) { if (peerId.current) send(id, 'bye', {}).catch(() => {}); dropPeer(id) }
    const pid = peerId.current
    // the last words are sent before this person leaves the room
    if (pid) { peerId.current = null; flushClips().finally(() => api.post(`${base}/leave`, { peer_id: pid }).catch(() => {})) }
    setParticipants([])
  }, [base]) // eslint-disable-line react-hooks/exhaustive-deps
  const stopMedia = useCallback(() => { local.current?.getTracks().forEach((t) => t.stop()); local.current = null; setLocalStream(null) }, [])
  const leave = useCallback(() => { hangUp(); stopMedia(); setPhase('idle') }, [hangUp, stopMedia])
  useEffect(() => () => { hangUp(); stopMedia() }, [hangUp, stopMedia])

  const toggleCam = () => { const t = local.current?.getVideoTracks()[0]; if (!t) return; t.enabled = !t.enabled; flags.current.cam = t.enabled; setCam(t.enabled) }
  const toggleMic = () => { const t = local.current?.getAudioTracks()[0]; if (!t) return; t.enabled = !t.enabled; flags.current.mic = t.enabled; setMic(t.enabled) }
  const end = useCallback(async () => { await flushClips(); return api.post(`${base}/end`, { peer_id: peerId.current }) }, [base]) // eslint-disable-line react-hooks/exhaustive-deps
  // Interviewers: tell the room (and the AI assistant) which question is being asked; null clears it
  const setQuestion = useCallback(async (qid) => {
    setCurrentQuestionId(qid || null)
    try { await api.post(`${base}/question`, { peer_id: peerId.current, question_id: qid || null }) } catch (e) { setError(e.message) }
  }, [base])

  return { phase, error, info, participants, streams, localStream, startedAt, endedAt, cam, mic, assist, currentQuestionId, setQuestion, toggleCam, toggleMic, getMedia, join, leave, end, setError }
}

// hh:mm:ss since `startedAt` (ISO), ticking every second
export function useElapsed(startedAt) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!startedAt) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [startedAt])
  if (!startedAt) return '00:00'
  const s = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  const two = (n) => String(n).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`
}
