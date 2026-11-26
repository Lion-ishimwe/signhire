import { useEffect, useRef, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { iceServers, waitIceComplete } from '../../lib/rtc.js'

const VIOLATION_KEY = {
  tab_switch: 'violation_tab_switch', fullscreen_exit: 'violation_fullscreen_exit',
  copy_attempt: 'violation_copy_attempt', focus_lost: 'violation_focus_lost',
  camera_off: 'violation_camera_off',
}
// Interview integrity events that have no exam equivalent
const EVENT_LABEL = { camera_denied: 'Camera denied', camera_off: 'Camera off', face_missing: 'Face not visible', multiple_faces: 'Several faces', tab_switch: 'Left the tab', focus_lost: 'Focus lost', fullscreen_exit: 'Left full screen', other: 'Event' }

// One id per browser tab; each purpose gets its own mailbox at the candidate
// (a tile and a spotlight of the same candidate can run side by side).
const VIEWER = Math.random().toString(36).slice(2, 10)
const PAGE_SIZE = 24 // live tiles per page: what one browser decodes comfortably

// Ask one candidate for video. Returns the peer; `onState` gets
// connecting | live | busy | failed. mode 'tile' = camera only, small;
// 'full' = camera (+ screen for exams).
function openWatch({ base, id, viewerId, mode, slots, onTrack, onState, cancelled }) {
  const pc = new RTCPeerConnection({ iceServers: [] })
  if (import.meta.env.DEV) (window.__rtcViewers ||= []).push({ id, mode, pc }) // dev-only: proof scripts read getStats()
  // Slot order is the contract with the candidate (camera, then screen). Match
  // incoming tracks by transceiver object: mids only exist after the offer is made.
  const trs = []
  for (let i = 0; i < slots; i++) trs.push(pc.addTransceiver('video', { direction: 'recvonly' }))
  pc.ontrack = (ev) => { onTrack(trs.indexOf(ev.transceiver), ev.track); onState('live') }
  pc.onconnectionstatechange = () => {
    if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) onState('failed')
  }
  let poll = null
  ;(async () => {
    pc.setConfiguration({ iceServers: await iceServers() })
    await pc.setLocalDescription(await pc.createOffer())
    await waitIceComplete(pc)
    if (cancelled()) return
    await api.post(`${base}/${id}/watch`, { sdp: pc.localDescription.sdp, viewer_id: viewerId, mode })
    // The candidate picks the offer up on its next heartbeat (≤ ~6 s) and answers
    const started = Date.now()
    poll = setInterval(async () => {
      if (cancelled()) return clearInterval(poll)
      try {
        const r = await api(`${base}/${id}/answer?viewer_id=${viewerId}`)
        if (r.busy) { clearInterval(poll); onState('busy') }
        else if (r.sdp) { clearInterval(poll); await pc.setRemoteDescription({ type: 'answer', sdp: r.sdp }) }
        else if (Date.now() - started > 40_000) { clearInterval(poll); onState('failed') }
      } catch { /* transient — keep polling until timeout */ }
    }, 2000)
  })().catch(() => onState('failed'))
  return {
    close() {
      clearInterval(poll)
      try { pc.close() } catch { /* already closed */ }
      api.delete(`${base}/${id}/watch?viewer_id=${viewerId}`).catch(() => {})
    },
  }
}

// A wall tile: live camera video of one candidate, falling back to the
// 6-second still when the candidate is busy or the connection fails
// (retried every 30 s while the tile stays on screen).
function LiveTile({ row, base, stale }) {
  const { t } = useI18n()
  const elRef = useRef(null)
  const [state, setState] = useState('connecting')
  const [gen, setGen] = useState(0)
  useEffect(() => {
    let dead = false
    setState('connecting')
    const w = openWatch({
      base, id: row.id, viewerId: `${VIEWER}-t`, mode: 'tile', slots: 1,
      onTrack: (i, track) => { if (i === 0 && elRef.current) { elRef.current.srcObject = new MediaStream([track]); elRef.current.play?.().catch(() => {}) } },
      onState: (st) => { if (!dead) setState((prev) => (prev === 'live' && st === 'failed') || prev !== 'live' ? st : prev) },
      cancelled: () => dead,
    })
    return () => { dead = true; w.close() }
  }, [row.id, base, gen])
  // Fallback states retry after a while; a candidate that comes back gets a new try
  useEffect(() => {
    if (state !== 'failed' && state !== 'busy') return
    const timer = setTimeout(() => setGen((g) => g + 1), 30_000)
    return () => clearTimeout(timer)
  }, [state])
  const showVideo = state === 'live'
  return (
    <>
      <video ref={elRef} className="cam-video" autoPlay muted playsInline style={{ display: showVideo ? 'block' : 'none' }} />
      {!showVideo && (row.camera && !stale
        ? <img className="cam-img" src={row.camera} alt="" />
        : <div className="cam-missing"><Icon name="camera" size={14} /> {stale ? t('camera_stale') : t('camera_waiting')}</div>)}
      <span className={`tile-live ${state}`} title={state === 'live' ? 'Live video' : state === 'connecting' ? 'Connecting live video…' : 'Live video unavailable, showing stills'}>
        {state === 'live' ? '● LIVE' : state === 'connecting' ? '● …' : '○ stills'}
      </span>
    </>
  )
}

const violationRecent = (r) =>
  r.last_violation_at && Date.now() - new Date(r.last_violation_at).getTime() < 60_000

// Problem cases first: not sharing, then fresh violations, then the rest
const bySeverity = (a, b) =>
  ((a.sharing ? 1 : 0) - (b.sharing ? 1 : 0)) ||
  ((violationRecent(b) ? 1 : 0) - (violationRecent(a) ? 1 : 0)) ||
  (a.candidate_name || '').localeCompare(b.candidate_name || '')

// Live spotlight: true P2P video of one candidate (camera + screen for exams,
// camera only for interviews), with a sidebar of every live candidate — one
// click (or ↑/↓) switches the stream. Nothing is recorded anywhere — closing
// this modal tears the connection down.
// `base` is the API prefix that serves /:id/watch and /:id/answer.
export function Spotlight({ row, rows, onSwitch, onClose, base = '/marking/live', showScreen = true, subtitle, onMessage }) {
  const { t } = useI18n()
  const [state, setState] = useState('connecting') // connecting | live | failed
  const camElRef = useRef(null)
  const scrElRef = useRef(null)
  const pcRef = useRef(null)

  const list = [...rows].sort(bySeverity)

  // ↑/↓ (or ←/→) walk the sidebar, Escape closes
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') return onClose()
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
      e.preventDefault()
      const i = list.findIndex((r) => r.id === row.id)
      const next = ['ArrowUp', 'ArrowLeft'].includes(e.key)
        ? list[(i - 1 + list.length) % list.length]
        : list[(i + 1) % list.length]
      if (next && next.id !== row.id) onSwitch(next.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    let cancelled = false
    setState('connecting')
    // Receive-only slots: camera first, then screen (exams); the candidate
    // attaches its tracks to the slots in that order.
    const w = openWatch({
      base, id: row.id, viewerId: `${VIEWER}-s`, mode: 'full', slots: showScreen ? 2 : 1,
      onTrack: (i, track) => {
        const el = i === 0 ? camElRef.current : scrElRef.current
        if (el) { el.srcObject = new MediaStream([track]); el.play?.().catch(() => {}) }
      },
      onState: (st) => { if (!cancelled) setState((prev) => (st === 'failed' && prev !== 'live') ? 'failed' : st === 'busy' ? 'failed' : st) },
      cancelled: () => cancelled,
    })
    pcRef.current = w
    return () => { cancelled = true; w.close() }
  }, [row.id, base, showScreen])

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal spotlight" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <div>
            <strong>{row.candidate_name}</strong>{' '}
            <span className="mono dim small">{row.candidate_no} · {row.exam_code}</span>
            {subtitle && <span className="dim small" style={{ marginLeft: 8 }}>{subtitle}</span>}
          </div>
          <div className="row">
            {state === 'connecting' && <span className="badge amber">{t('spotlight_connecting')}</span>}
            {state === 'live' && <span className="badge green">● {t('spotlight_live')}</span>}
            {state === 'failed' && <span className="badge red">{t('spotlight_failed')}</span>}
            {onMessage && <button className="btn ghost sm" onClick={() => onMessage(row)}>✉ Message</button>}
            <button className="btn ghost sm" onClick={onClose}>✕</button>
          </div>
        </div>
        <div className="spotlight-body">
          <div className="spot-list">
            <div className="stat-label" style={{ padding: '0 4px 6px' }}>
              {t('live_candidates_list').replace('{n}', rows.length)}
            </div>
            {list.map((r) => (
              <button
                type="button"
                key={r.id}
                className={`spot-item${r.id === row.id ? ' active' : ''}`}
                onClick={() => r.id !== row.id && onSwitch(r.id)}
              >
                {r.camera
                  ? <img src={r.camera} alt="" />
                  : <span className="spot-item-noimg"><Icon name="camera" size={22} /></span>}
                <span className="spot-item-info">
                  <span className="spot-item-name">{r.candidate_name}</span>
                  <span className="mono dim">{r.candidate_no}</span>
                </span>
                <span className="spot-item-flags">
                  {!r.sharing && <span className="dot red" title={showScreen ? t('screen_not_shared') : 'Camera off'} />}
                  {violationRecent(r) && <span className="dot amber" title={t('violation_word')} />}
                </span>
              </button>
            ))}
          </div>
          <div className="spotlight-videos">
            <div className="spot-pane">
              <div className="stat-label"><Icon name="camera" size={14} /> {t('camera_word')}</div>
              <video ref={camElRef} autoPlay muted playsInline poster={row.camera || undefined} />
            </div>
            {showScreen && (
              <div className="spot-pane">
                <div className="stat-label"><Icon name="monitor" size={14} /> {t('screen_word')}</div>
                {row.screen_frame || state === 'live'
                  ? <video ref={scrElRef} autoPlay muted playsInline poster={row.screen_frame || undefined} />
                  : <div className="cam-missing">{t('screen_not_shared')}</div>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const eventLabel = (code, t) => (VIOLATION_KEY[code] ? t(VIOLATION_KEY[code]) : (EVENT_LABEL[code] || t('violation_word')))

function statusOf(row, t, mode) {
  if (row.last_violation && row.violation_count > 0 && violationRecent(row)) {
    return { label: eventLabel(row.last_violation, t), cls: 'red' }
  }
  if (mode === 'interviews') {
    if (row.question_index) return { label: `Question ${row.question_index} of ${row.question_count}`, cls: 'green' }
    return { label: t('active_label'), cls: 'green' }
  }
  if (!row.last_activity) return { label: t('idle'), cls: 'gray' }
  const ageSec = (Date.now() - new Date(row.last_activity).getTime()) / 1000
  return ageSec < 120 ? { label: t('active_label'), cls: 'green' } : { label: t('inactive'), cls: 'amber' }
}

// ---- Messages to candidates ----
const MSG_STATE = { sent: ['gray', 'Sending…'], shown: ['amber', 'Shown'], dismissed: ['amber', 'Closed unread'], ok: ['green', '✓ OK'] }
const CANNED = {
  exams: ['10 minutes left.', 'Please keep your face in view of the camera.', 'Please stay on the exam tab.', 'Please share your screen again.', 'Remember to save your answers before the time ends.'],
  interviews: ['Please keep your face in view of the camera.', 'Please speak a little louder.', 'Take your time, there is no rush.', 'Only you may be in front of the camera.'],
}

// Compose a message to one candidate or to everyone sitting one exam / interview.
// Shows the messages already sent in that exam / interview with receipt counts.
function Composer({ mode, target, contexts, defaultContext, onClose, onSent }) {
  const isExam = mode === 'exams'
  const [body, setBody] = useState('')
  const [ctx, setCtx] = useState(defaultContext || contexts[0]?.id || '')
  const [late, setLate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sent, setSent] = useState([])
  const contextId = target ? (isExam ? target.exam_id : target.interview_id) : Number(ctx)
  const loadSent = () => {
    if (!contextId) return
    api(isExam ? `/marking/live/messages?exam_id=${contextId}` : `/interviews/live/messages?interview_id=${contextId}`).then(setSent).catch(() => {})
  }
  // Receipts change as candidates see and acknowledge messages: keep the list fresh while open
  useEffect(() => { loadSent(); const t = setInterval(loadSent, 5000); return () => clearInterval(t) }, [contextId]) // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    if (!body.trim()) return
    setBusy(true); setErr('')
    try {
      if (target) await api.post(isExam ? `/marking/live/${target.id}/message` : `/interviews/invites/${target.id}/message`, { body })
      else await api.post(isExam ? '/marking/live/message' : `/interviews/${contextId}/message`, isExam ? { exam_id: contextId, body, include_late: late } : { body, include_late: late })
      setBody(''); loadSent(); onSent?.()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>{target ? `Message ${target.candidate_name}` : 'Message everyone sitting now'}</h2>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <div className="small dim" style={{ marginBottom: 10 }}>
          {target ? `${target.candidate_no} · ${target.exam_code}` : 'Reaches every candidate currently on the wall for this ' + (isExam ? 'exam' : 'interview')}. It pops up on their screen with an OK button and closes by itself after 15 seconds; they can reread it from the bell icon.
        </div>
        {!target && contexts.length > 1 && (
          <div className="field"><label>{isExam ? 'Exam' : 'Interview'}</label>
            <select value={ctx} onChange={(e) => setCtx(e.target.value)}>{contexts.map((c) => <option key={c.id} value={c.id}>{c.label} ({c.count})</option>)}</select>
          </div>
        )}
        <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          {CANNED[mode].map((c) => <button key={c} type="button" className="btn ghost sm" onClick={() => setBody(c)}>{c}</button>)}
        </div>
        <textarea rows="3" value={body} maxLength={1000} placeholder="Type the message…" onChange={(e) => setBody(e.target.value)} autoFocus />
        {!target && (
          <label className="row small" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
            <input type="checkbox" style={{ width: 16 }} checked={late} onChange={(e) => setLate(e.target.checked)} /> Also show it to candidates who start later
          </label>
        )}
        {err && <div className="error-text" style={{ marginTop: 6 }}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <button className="btn ghost" onClick={onClose}>Close</button>
          <button className="btn" disabled={busy || !body.trim()} onClick={send}>{busy ? 'Sending…' : 'Send'}</button>
        </div>
        {sent.length > 0 && (
          <div style={{ marginTop: 14, borderTop: '1px solid var(--border,#e5e7eb)', paddingTop: 10 }}>
            <div className="stat-label" style={{ marginBottom: 6 }}>Sent in this {isExam ? 'exam' : 'interview'}</div>
            <div style={{ maxHeight: 200, overflow: 'auto' }}>
              {sent.map((m) => (
                <div key={m.id} className="row small" style={{ justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border,#eee)' }}>
                  <span>{m.body} <span className="dim">· {m.from} · {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{m.to_all ? '' : ' · one candidate'}</span></span>
                  <span className="dim mono" style={{ whiteSpace: 'nowrap' }}>{m.ok}/{m.recipients} OK · {m.shown} shown</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// Interview wall rows take the exam-row shape so the tiles and Spotlight are reused
const fromInterview = (r) => ({
  ...r,
  exam_code: r.interview_title,
  sharing: !!r.camera_ok,
  screen_frame: null,
  violation_count: r.event_count,
  last_violation: r.last_event,
  last_violation_at: r.last_event_at,
  last_activity: r.last_seen_at,
})

export default function Live() {
  const { t } = useI18n()
  const [mode, setMode] = useState('exams') // exams | interviews
  const modeRef = useRef(mode)
  const [allRows, setAllRows] = useState([])
  const [error, setError] = useState('')
  const [spot, setSpot] = useState(null) // attempt / invite id being live-watched
  const [examFilter, setExamFilter] = useState('') // exam_code (or interview title) or '' for all
  const [counts, setCounts] = useState({ exams: 0, interviews: 0 })
  const [compose, setCompose] = useState(null) // { target: row } | { all: true }
  const [view, setView] = useState(() => { try { return localStorage.getItem('signhire_wall_view') || 'live' } catch { return 'live' } }) // live | stills
  const [page, setPage] = useState(0)
  const pickView = (v) => { setView(v); try { localStorage.setItem('signhire_wall_view', v) } catch { /* private mode */ } }

  useEffect(() => {
    modeRef.current = mode
    setAllRows([]); setSpot(null); setExamFilter(''); setError('')
    const load = () => {
      const m = modeRef.current
      Promise.all([api('/marking/live').catch(() => null), api('/interviews/live').catch(() => null)]).then(([ex, iv]) => {
        if (modeRef.current !== m) return
        if (ex == null && iv == null) { setError('Could not load the live wall'); return }
        setError('')
        setCounts({ exams: ex?.length || 0, interviews: iv?.length || 0 })
        setAllRows(m === 'exams' ? (ex || []) : (iv || []).map(fromInterview))
      })
    }
    load()
    const timer = setInterval(load, 5000)
    return () => clearInterval(timer)
  }, [mode])

  // Several exams / interviews can run at once — the wall can focus on one of them
  const examCodes = [...new Set(allRows.map((r) => r.exam_code))].sort()
  const rows = examFilter ? allRows.filter((r) => r.exam_code === examFilter) : allRows

  // Unshared screens (or cameras) are the risk, surface them first
  const sorted = [...rows].sort(bySeverity)
  const unshared = rows.filter((r) => !r.sharing).length
  const isExam = mode === 'exams'
  const spotRow = spot != null ? rows.find((r) => r.id === spot) : null
  // Live video is paged: a browser decodes about two dozen streams comfortably.
  // Candidates not on the current page send nothing to this viewer.
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))
  const pageSafe = Math.min(page, pages - 1)
  const shownRows = view === 'live' ? sorted.slice(pageSafe * PAGE_SIZE, (pageSafe + 1) * PAGE_SIZE) : sorted
  const base = isExam ? '/marking/live' : '/interviews/invites'

  return (
    <>
      <div className="page-head">
        <div className="row" style={{ gap: 14 }}>
          <h1>{t('live')}</h1>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button className={`tab${isExam ? ' active' : ''}`} onClick={() => setMode('exams')}>Exams{counts.exams ? ` (${counts.exams})` : ''}</button>
            <button className={`tab${!isExam ? ' active' : ''}`} onClick={() => setMode('interviews')}>{t('interviews')}{counts.interviews ? ` (${counts.interviews})` : ''}</button>
          </div>
        </div>
        <div className="row">
          {examCodes.length > 1 && (
            <select style={{ width: 'auto' }} value={examFilter} onChange={(e) => { setExamFilter(e.target.value); setSpot(null) }}>
              <option value="">{isExam ? t('all_exams_filter').replace('{n}', allRows.length) : `All interviews (${allRows.length})`}</option>
              {examCodes.map((c) => (
                <option key={c} value={c}>
                  {c} ({allRows.filter((r) => r.exam_code === c).length})
                </option>
              ))}
            </select>
          )}
          {unshared > 0 && (
            <span className="badge red">{isExam ? `${t('n_screens_not_shared').replace('{n}', unshared)}` : `${unshared} camera${unshared === 1 ? '' : 's'} off`}</span>
          )}
          <span className="badge blue">{t('n_active').replace('{n}', rows.length)}</span>
          <div className="tabs wall-view" style={{ marginBottom: 0 }} title="Live: real-time video of every candidate on this page. Stills: a picture every 6 seconds.">
            <button className={`tab${view === 'live' ? ' active' : ''}`} onClick={() => pickView('live')}><Icon name="camera" size={14} /> Live</button>
            <button className={`tab${view === 'stills' ? ' active' : ''}`} onClick={() => pickView('stills')}>Stills</button>
          </div>
          {view === 'live' && pages > 1 && (
            <span className="row wall-pager" style={{ gap: 4 }}>
              <button className="btn ghost sm" disabled={pageSafe === 0} onClick={() => setPage(pageSafe - 1)}>‹</button>
              <span className="small mono">{pageSafe * PAGE_SIZE + 1}–{Math.min(sorted.length, (pageSafe + 1) * PAGE_SIZE)} of {sorted.length}</span>
              <button className="btn ghost sm" disabled={pageSafe >= pages - 1} onClick={() => setPage(pageSafe + 1)}>›</button>
            </span>
          )}
          {rows.length > 0 && <button className="btn sm" onClick={() => setCompose({ all: true })}>✉ Message all</button>}
        </div>
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="proctor-grid">
        {shownRows.map((r) => {
          const s = statusOf(r, t, mode)
          const stale = !r.frames_at || Date.now() - r.frames_at > 30_000
          const flash = violationRecent(r)
          return (
            <div
              className={`proctor-tile${!r.sharing ? ' alert' : ''}${flash ? ' flash' : ''}`}
              key={r.id}
              onClick={() => setSpot(r.id)}
              title={t('spotlight_open_hint')}
            >
              {view === 'live'
                ? <LiveTile row={r} base={base} stale={stale} />
                : r.camera && !stale
                  ? <img className="cam-img" src={r.camera} alt="" />
                  : <div className="cam-missing"><Icon name="camera" size={14} /> {stale ? t('camera_stale') : t('camera_waiting')}</div>}
              {r.screen_frame && !stale && <img className="screen-thumb" src={r.screen_frame} alt="" />}
              <div className="tile-top">
                {!r.sharing && <span className="badge red">{isExam ? `${t('screen_not_shared')}` : 'Camera off'}</span>}
                {flash && <span className="badge amber"><Icon name="alert" size={14} /> {eventLabel(r.last_violation, t)}</span>}
                {r.last_message && Date.now() - new Date(r.last_message.at).getTime() < 10 * 60_000 && (
                  <span className={`badge ${MSG_STATE[r.last_message.state]?.[0] || 'gray'}`} title={r.last_message.body}>✉ {MSG_STATE[r.last_message.state]?.[1] || r.last_message.state}</span>
                )}
                <button type="button" className="btn ghost sm tile-msg" title="Message this candidate" onClick={(e) => { e.stopPropagation(); setCompose({ target: r }) }}>✉</button>
              </div>
              <div className="tile-bar">
                <span>
                  <strong>{r.candidate_name}</strong>{' '}
                  <span className="mono">{r.candidate_no}</span>
                  {!isExam && <span className="dim small" style={{ marginLeft: 6 }}>{r.exam_code}</span>}
                </span>
                <span className={`badge ${s.cls}`}>{s.label}</span>
              </div>
            </div>
          )
        })}
      </div>
      {rows.length === 0 && !error && (
        <div className="card muted-note">{isExam ? t('no_candidates_live') : 'No candidate is answering an interview right now. Candidates appear here from the moment they press Start.'}</div>
      )}
      {spotRow && (
        <Spotlight
          row={spotRow}
          rows={rows}
          onSwitch={setSpot}
          onClose={() => setSpot(null)}
          base={base}
          showScreen={isExam}
          subtitle={!isExam && spotRow.question_index ? `Question ${spotRow.question_index} of ${spotRow.question_count}` : undefined}
          onMessage={(r) => setCompose({ target: r })}
        />
      )}
      {compose && (
        <Composer
          mode={mode}
          target={compose.target || null}
          contexts={[...new Map(rows.map((r) => [isExam ? r.exam_id : r.interview_id, { id: isExam ? r.exam_id : r.interview_id, label: r.exam_code, count: rows.filter((x) => (isExam ? x.exam_id : x.interview_id) === (isExam ? r.exam_id : r.interview_id)).length }])).values()]}
          defaultContext={examFilter ? rows.find((r) => r.exam_code === examFilter) && (isExam ? rows.find((r) => r.exam_code === examFilter).exam_id : rows.find((r) => r.exam_code === examFilter).interview_id) : undefined}
          onClose={() => setCompose(null)}
        />
      )}
    </>
  )
}
