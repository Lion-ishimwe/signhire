import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import VideoTile from '../../components/VideoTile.jsx'
import { useInterviewRoom, useElapsed } from '../../lib/useInterviewRoom.js'
import { useAssist, weighted } from '../../lib/useAssist.js'
import { ScorecardForm, ScoreView } from './InterviewReview.jsx'
import { PanelModal } from './Panel.jsx'

// The interviewer's side of a live interview. The candidate is on the main
// stage with the other interviewers beside. Under the video the AI assistant
// shows what is being said and its provisional score per competency; the side
// panel holds its suggestions, the transcript, the questions to ask and the
// interviewer's own scorecard. The AI suggests, the interviewer decides.
// "End interview" closes the room for everyone, hands the candidate over to
// review and has the AI write its report.
const fmtWhen = (d) => (d ? new Date(d).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null)
const ago = (d, now) => { const s = Math.max(0, Math.round((now - new Date(d).getTime()) / 1000)); return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago` }

export default function InterviewRoom() {
  const { id, inviteId } = useParams()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const room = useInterviewRoom(`/interviews/invites/${inviteId}/room`)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState(null)
  const [ending, setEnding] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [draft, setDraft] = useState(null) // the interviewer's scores as they tick them
  const elapsed = useElapsed(room.startedAt)

  const load = () => api(`/interviews/invites/${inviteId}`).then(setData).catch((e) => setError(e.message))
  useEffect(() => { load(); room.getMedia() }, [inviteId]) // eslint-disable-line react-hooks/exhaustive-deps
  // This full-screen page is outside the app layout: on a direct load (or a refresh) it applies the chosen theme itself
  useEffect(() => { try { document.documentElement.dataset.theme = localStorage.getItem('signhire_theme') || 'light' } catch { /* no storage */ } }, [])

  const live = room.phase === 'live'
  const assistOn = !!data?.assist?.enabled
  const ai = useAssist(inviteId, live && assistOn)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!live) return; const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t) }, [live])

  const candidate = room.participants.find((p) => p.role === 'candidate')
  const interviewers = room.participants.filter((p) => p.role === 'interviewer')
  const endInterview = async () => {
    const text = assistOn
      ? 'End the interview for everyone? The candidate leaves the room, the interview moves to review and the AI assistant writes its report. You can still fill in your scorecard afterwards.'
      : 'End the interview for everyone? The candidate leaves the room and the interview moves to review. You can still fill in your scorecard afterwards.'
    if (!(await confirm(text, { title: 'End the interview', confirmText: 'End interview' }))) return
    setEnding(true)
    try { await room.end(); room.leave(); navigate(`/interviews/${id}/review/${inviteId}`) } catch (e) { setError(e.message); setEnding(false) }
  }
  const back = () => { room.leave(); navigate(`/interviews/${id}/review/${inviteId}`) }

  const competencies = data?.competencies || []
  const suggest = ai.live?.scores || null
  const aiScores = useMemo(() => Object.fromEntries(Object.entries(suggest || {}).filter(([, v]) => v?.score).map(([k, v]) => [k, v.score])), [suggest])

  if (error && !data) return <div className="room"><div className="room-center"><div className="error-text">{error}</div><button className="btn ghost sm" onClick={() => navigate(`/interviews/${id}?tab=candidates`)}>← Back</button></div></div>
  if (!data) return <div className="room"><div className="room-center dim">…</div></div>
  const { invite, interview, questions, scorecards, my_reviewer_id } = data
  const mine = scorecards.find((s) => s.source === 'human' && s.reviewer_id === my_reviewer_id)
  const others = scorecards.filter((s) => s.source === 'human' && s.reviewer_id !== my_reviewer_id)
  const myScores = draft || mine?.scores || {}
  const aiW = weighted(competencies, aiScores), myW = weighted(competencies, myScores)
  const current = (questions || []).find((q) => q.id === room.currentQuestionId) || null
  const lastTurn = ai.turns[ai.turns.length - 1] || null
  const shown = tab || (assistOn ? 'assistant' : 'candidate')
  const tabs = [...(assistOn ? [['assistant', 'Assistant'], ['transcript', 'Transcript']] : []), ['questions', assistOn ? 'Questions' : `Questions${questions?.length ? ` (${questions.length})` : ''}`], ['evaluation', 'Scorecard'], ['candidate', 'Candidate']]

  return (
    <div className="room room-staff">
      <header className="room-head">
        <div className="room-title">
          <button className="btn ghost sm room-back" onClick={back}>← Back</button>
          <div>
            <div className="room-h1">{interview.title}</div>
            <div className="room-sub">{invite.name || invite.email}{invite.candidate_no ? ` · ${invite.candidate_no}` : ''}{invite.scheduled_at ? ` · ${fmtWhen(invite.scheduled_at)}` : ''}</div>
          </div>
        </div>
        <div className="room-status">
          {live ? <span className="room-live"><span className="dot" /> Live</span> : <span className="room-live off">{room.phase === 'ended' ? 'Ended' : 'Not joined'}</span>}
          <span className="room-timer mono">{elapsed}</span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {data.can_manage && <button className="btn ghost sm room-back" onClick={() => setPanelOpen(true)} title="Invite another interviewer to this interview's panel"><Icon name="users" size={14} /> Invite interviewer</button>}
          {live && <button className="btn danger sm" disabled={ending} onClick={endInterview}>{ending ? 'Ending…' : 'End interview'}</button>}
        </div>
      </header>
      {panelOpen && <PanelModal interviewId={id} onClose={() => setPanelOpen(false)} />}

      <div className="rs-body">
        <div className="rs-main">
          <section className="rs-stage">
            {room.phase !== 'live' && room.phase !== 'ended' && (
              <div className="room-prejoin">
                <VideoTile stream={room.localStream} name="You" muted mirror cam={room.cam} mic={room.mic} big placeholder={room.phase === 'media' ? 'Starting your camera…' : 'Camera off'} />
                <div className="room-prejoin-text">
                  <h2>Ready to interview {invite.name || invite.email}?</h2>
                  <p className="dim">Check your camera and microphone, then join. The candidate can enter the room from 30 minutes before the scheduled time, or as soon as you are in.</p>
                  {assistOn && <p className="dim"><Icon name="sparkles" size={14} /> The AI assistant will write down what is said, suggest scores and follow-up questions while the candidate answers, and write a report when you end the interview.</p>}
                  {room.error && <div className="error-text">{room.error}</div>}
                  <div className="row" style={{ gap: 8 }}>
                    <button className="btn" disabled={room.phase === 'joining' || room.phase === 'media'} onClick={room.join}>{room.phase === 'joining' ? 'Joining…' : 'Join the room'}</button>
                    {room.phase === 'error' && <button className="btn ghost" onClick={room.getMedia}>Try the camera again</button>}
                  </div>
                </div>
              </div>
            )}
            {room.phase === 'ended' && (
              <div className="room-prejoin"><div className="room-prejoin-text"><h2>The interview has ended.</h2><button className="btn" onClick={back}>Go to the review</button></div></div>
            )}
            {live && (
              <>
                {candidate
                  ? <VideoTile stream={room.streams[candidate.peer_id]} name={candidate.name} label="Candidate" cam={candidate.cam} mic={candidate.mic} big />
                  : <div className="vtile big"><div className="vtile-off"><span className="vtile-wait">Waiting for {invite.name || 'the candidate'} to join…</span></div></div>}
                {assistOn && <div className="rs-rec" title="What is said is written down for the AI assistant. The audio and the video are not recorded."><span className={`dot${room.assist && room.startedAt ? ' on' : ''}`} /> {room.assist && room.startedAt ? 'Transcribing' : 'AI assistant waiting'}</div>}
                <aside className="rs-thumbs">
                  <VideoTile stream={room.localStream} name="You" muted mirror cam={room.cam} mic={room.mic} placeholder="Camera off" />
                  {interviewers.map((p) => <VideoTile key={p.peer_id} stream={room.streams[p.peer_id]} name={p.name} cam={p.cam} mic={p.mic} />)}
                </aside>
                <div className="rs-controls">
                  <button className={`room-ctl${room.mic ? '' : ' off'}`} onClick={room.toggleMic} title={room.mic ? 'Mute microphone' : 'Unmute microphone'}><Icon name="interview" size={15} /> {room.mic ? 'Mic on' : 'Mic off'}</button>
                  <button className={`room-ctl${room.cam ? '' : ' off'}`} onClick={room.toggleCam} title={room.cam ? 'Turn camera off' : 'Turn camera on'}><Icon name="camera" size={15} /> {room.cam ? 'Camera on' : 'Camera off'}</button>
                  <button className="room-ctl leave" onClick={back} title="Leave the room; the interview goes on without you"><Icon name="phone" size={15} /> Leave</button>
                </div>
              </>
            )}
          </section>

          {assistOn && (
            <>
              <div className="rs-card rs-now">
                <div className={`rs-wave${ai.hearing || (lastTurn && now - lastTurn.end < 9000) ? ' on' : ''}`}><i /><i /><i /><i /><i /><i /><i /></div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="small dim">Conversation now{current ? <> · asking: <span className="rs-asking">{current.prompt}</span></> : ''}</div>
                  <div className="rs-now-text">{lastTurn ? <><strong>{lastTurn.role === 'candidate' ? (invite.name || 'Candidate') : lastTurn.speaker || 'Interviewer'}:</strong> {lastTurn.body.length > 260 ? '…' + lastTurn.body.slice(-260) : lastTurn.body}</> : <span className="dim">{live ? (room.startedAt ? 'Listening. What is said appears here a few seconds later.' : 'The assistant starts listening when the candidate is in the room.') : 'Join the room to start.'}</span>}</div>
                </div>
              </div>
              <div className="rs-insights">
                <div className="rs-card">
                  <div className="rs-card-head"><div><h3>AI score</h3><div className="small dim">Provisional, from what the candidate has said</div></div><span className="rs-info" title="A suggestion only. The AI reads the transcript: it does not judge the video, the voice or the appearance of the candidate."><Icon name="question" size={16} /></span></div>
                  <Radar comps={competencies} series={[{ scores: aiScores, color: 'var(--accent)', label: 'AI' }, { scores: myScores, color: '#2563eb', label: 'You' }]} />
                </div>
                <div className="rs-card">
                  <div className="rs-card-head"><div><h3>Competencies</h3><div className="small dim">The AI's suggestion and its evidence</div></div><span className="small dim">{ai.thinking ? 'AI is reading…' : ai.live_at ? `updated ${ago(ai.live_at, now)}` : ''}</span></div>
                  <Bars comps={competencies} suggest={suggest} showWeights={interview.show_weights} />
                </div>
              </div>
            </>
          )}
        </div>

        <aside className="rs-side">
          {assistOn && (
            <div className="rs-card rs-donuts">
              <Donut pct={aiW.pct} color="var(--accent)" icon="sparkles" label="AI suggestion" sub={aiW.score != null ? `${aiW.score} / 5 · ${aiW.rated} of ${aiW.of}` : 'not enough said yet'} />
              <Donut pct={myW.pct} color="#2563eb" icon="check-circle" label="Your scorecard" sub={myW.score != null ? `${myW.score} / 5 · ${myW.rated} of ${myW.of}${draft && !mine ? ' · not saved' : ''}` : 'not scored yet'} />
            </div>
          )}
          <div className="rs-card rs-panel">
            <div className="tabs room-tabs">
              {tabs.map(([k, label]) => <button key={k} className={`tab${shown === k ? ' active' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
            </div>
            {error && <div className="error-text" style={{ margin: '0 14px 8px' }}>{error}</div>}
            <div className="room-panel-body">
              {shown === 'assistant' && <AssistantTab ai={ai} live={live} started={!!room.startedAt} current={current} now={now} onAsk={() => setTab('questions')} />}
              {shown === 'transcript' && <Transcript turns={ai.turns} candidateName={invite.name || 'Candidate'} live={live} />}
              {shown === 'candidate' && (
                <div className="grid" style={{ gap: 10 }}>
                  <div><div className="stat-label">Name</div><div>{invite.name || '—'}</div></div>
                  <div><div className="stat-label">Email</div><div className="small">{invite.email}</div></div>
                  {invite.candidate_no && <div><div className="stat-label">Candidate number</div><div>{invite.candidate_no}</div></div>}
                  <div><div className="stat-label">Interview</div><div>{interview.title}{interview.job_title ? ` · ${interview.job_title}` : ''}{interview.department ? ` · ${interview.department}` : ''}</div></div>
                  {invite.scheduled_at && <div><div className="stat-label">Scheduled</div><div>{fmtWhen(invite.scheduled_at)}{invite.slot?.label ? ` · ${invite.slot.label}` : ''}</div></div>}
                  <div><div className="stat-label">In the room</div><div className="small">{room.participants.length === 0 && !live ? <span className="dim">—</span> : [...(live ? ['You'] : []), ...room.participants.map((p) => `${p.name} (${p.role === 'candidate' ? 'candidate' : 'interviewer'})`)].join(', ') || <span className="dim">Only you</span>}</div></div>
                  {competencies?.length > 0 && <div><div className="stat-label">Competencies</div><div className="small">{competencies.map((c) => `${c.name}${c.weight != null ? ` ${c.weight}%` : ''}`).join(' · ')}</div></div>}
                  {others.length > 0 && <div><div className="stat-label">Other reviewers</div>{others.map((s) => <details key={s.id} className="small"><summary>{s.reviewer_name}</summary><ScoreView card={s} competencies={competencies} showWeights={interview.show_weights} /></details>)}</div>}
                  {!assistOn && data.assist?.message && <div className="muted-note"><Icon name="sparkles" size={14} /> {data.assist.message}</div>}
                </div>
              )}
              {shown === 'questions' && (
                <>
                  {assistOn && live && <div className="small dim" style={{ marginBottom: 10 }}>Press “Ask now” on the question you are asking: everyone on the panel sees it, and the AI knows which answer it is reading.</div>}
                  <ol className="room-questions">
                    {(questions || []).map((q) => {
                      const on = q.id === room.currentQuestionId
                      return (
                        <li key={q.id} className={on ? 'asking' : ''}>
                          <div>{q.prompt}</div>
                          <div className="small dim">{[q.competency_id ? competencies.find((c) => c.id === q.competency_id)?.name : null, q.help].filter(Boolean).join(' · ')}</div>
                          {live && assistOn && <button className={`btn sm ${on ? '' : 'ghost'}`} style={{ marginTop: 6 }} onClick={() => room.setQuestion(on ? null : q.id)}>{on ? '● Asking now (press to clear)' : 'Ask now'}</button>}
                        </li>
                      )
                    })}
                    {(!questions || questions.length === 0) && <div className="muted-note">No question prepared for this interview.</div>}
                  </ol>
                </>
              )}
              {shown === 'evaluation' && (
                <ScorecardForm key={mine?.id || 'new'} inviteId={inviteId} interview={interview} competencies={competencies} aiCard={null} mine={mine} onDone={load} setError={setError} suggest={assistOn ? suggest : null} onScores={setDraft} />
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}

// ---------------- the assistant's suggestions on the answer in progress ----------------
function AssistantTab({ ai, live, started, current, now, onAsk }) {
  const l = ai.live
  if (!live) return <div className="muted-note">Join the room: the assistant starts when the candidate is in.</div>
  return (
    <div className="rs-assist">
      {ai.error && <div className="error-text small">{ai.error}</div>}
      <div className="rs-ask">
        <div className="stat-label">Asking now</div>
        {current ? <div>{current.prompt}</div> : <div className="small dim">No question selected. <button className="linklike" onClick={onAsk}>Choose it in Questions</button> so the AI knows which answer it is reading.</div>}
      </div>
      {!l && <div className="muted-note">{started ? (ai.lines.length ? 'The AI is reading the first answer…' : 'Listening. Suggestions appear once the candidate has started answering.') : 'Waiting for the candidate to join.'}</div>}
      {l && (
        <>
          {l.now && <div className="rs-block"><div className="stat-label">The answer so far</div><div>{l.now}</div></div>}
          {l.strong_points?.length > 0 && <div className="rs-block"><div className="stat-label">Shown by the answer</div><ul className="rs-list good">{l.strong_points.map((x, k) => <li key={k}>{x}</li>)}</ul></div>}
          {l.gaps?.length > 0 && <div className="rs-block"><div className="stat-label">Missing or unclear</div><ul className="rs-list warn">{l.gaps.map((x, k) => <li key={k}>{x}</li>)}</ul></div>}
          {l.follow_ups?.length > 0 && <div className="rs-block"><div className="stat-label">You could ask next</div><ul className="rs-list ask">{l.follow_ups.map((x, k) => <li key={k}>{x}</li>)}</ul></div>}
          <div className="small dim">{ai.thinking ? 'The AI is reading what was just said…' : ai.live_at ? `Updated ${ago(ai.live_at, now)}.` : ''} Suggestions only: you decide the scores.</div>
        </>
      )}
    </div>
  )
}

// The conversation as it is written down: the candidate on the left, the interviewers on the right
function Transcript({ turns, candidateName, live }) {
  const box = useRef(null)
  const stick = useRef(true)
  useEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [turns.length, turns[turns.length - 1]?.body])
  if (!turns.length) return <div className="muted-note">{live ? 'Nothing written down yet. What is said appears here a few seconds after it is spoken.' : 'Join the room to start.'}</div>
  return (
    <div className="rs-chat" ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }}>
      {turns.map((t) => (
        <div key={t.first} className={`rs-turn ${t.role}`}>
          <div className="rs-who">{t.role === 'candidate' ? candidateName : t.speaker || 'Interviewer'} · {new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
          <div className="rs-bubble">{t.body}</div>
        </div>
      ))}
      <div className="small dim" style={{ textAlign: 'center', marginTop: 6 }}>Written automatically: small errors are possible.</div>
    </div>
  )
}

// ---------------- small charts ----------------
const val = (scores, c) => { const n = Number(scores?.[c.id] ?? scores?.[String(c.id)]); return Number.isFinite(n) && n > 0 ? n : 0 }

function Radar({ comps, series }) {
  const n = comps.length
  if (n < 3) return <div className="muted-note" style={{ padding: '18px 0' }}>{n === 0 ? 'This interview has no competencies to score.' : 'The chart needs at least three competencies. See the scores on the right.'}</div>
  const R = 78, cx = 170, cy = 112
  const ang = (i) => -Math.PI / 2 + (2 * Math.PI * i) / n
  const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r]
  const poly = (f) => comps.map((c, i) => pt(i, f(c, i)).map((x) => x.toFixed(1)).join(',')).join(' ')
  const short = (s) => (s.length > 20 ? s.slice(0, 19) + '…' : s)
  return (
    <div>
      <svg viewBox="0 0 340 224" className="rs-radar" role="img" aria-label="Scores per competency">
        {[1, 2, 3, 4, 5].map((k) => <polygon key={k} points={poly(() => (R * k) / 5)} className={k === 5 ? 'ring outer' : 'ring'} />)}
        {comps.map((c, i) => { const [x, y] = pt(i, R); return <line key={c.id} x1={cx} y1={cy} x2={x} y2={y} className="ring" /> })}
        {series.map((s) => (comps.some((c) => val(s.scores, c)) ? (
          <g key={s.label}>
            <polygon points={poly((c) => (R * val(s.scores, c)) / 5)} fill={s.color} fillOpacity="0.16" stroke={s.color} strokeWidth="1.6" strokeLinejoin="round" />
            {comps.map((c, i) => { const v = val(s.scores, c); if (!v) return null; const [x, y] = pt(i, (R * v) / 5); return <circle key={c.id} cx={x} cy={y} r="2.6" fill={s.color} /> })}
          </g>
        ) : null))}
        {comps.map((c, i) => { const [x, y] = pt(i, R + 12); const cos = Math.cos(ang(i)); return <text key={c.id} x={x} y={y} textAnchor={cos > 0.2 ? 'start' : cos < -0.2 ? 'end' : 'middle'} dominantBaseline={Math.sin(ang(i)) < -0.2 ? 'auto' : Math.sin(ang(i)) > 0.2 ? 'hanging' : 'middle'} className="lab"><title>{c.name}</title>{short(c.name)}</text> })}
      </svg>
      <div className="rs-legend">{series.map((s) => <span key={s.label}><i style={{ background: s.color }} /> {s.label}</span>)}</div>
    </div>
  )
}

function Bars({ comps, suggest, showWeights }) {
  if (!comps.length) return <div className="muted-note">This interview has no competencies to score.</div>
  return (
    <div className="rs-bars">
      {comps.map((c) => {
        const s = suggest?.[c.id] ?? suggest?.[String(c.id)]
        const v = Number(s?.score) || 0
        return (
          <div key={c.id} className="rs-bar" title={s?.evidence || ''}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <span className="rs-bar-name">{c.name}{showWeights && c.weight != null && <span className="dim"> · {c.weight}%</span>}</span>
              <strong>{v ? `${v} / 5` : <span className="dim">—</span>}</strong>
            </div>
            <div className="rs-track"><div className={`rs-fill ${v >= 4 ? 'good' : v === 3 ? 'mid' : 'low'}`} style={{ width: `${(v / 5) * 100}%` }} /></div>
            {s?.evidence && <div className="small dim rs-evidence">{s.evidence}</div>}
          </div>
        )
      })}
    </div>
  )
}

function Donut({ pct, color, icon, label, sub }) {
  const r = 26, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, Number(pct) || 0))
  return (
    <div className="rs-donut">
      <div className="rs-ring">
        <svg viewBox="0 0 64 64"><circle cx="32" cy="32" r={r} className="bg" /><circle cx="32" cy="32" r={r} stroke={color} strokeDasharray={`${(c * p) / 100} ${c}`} className="fg" /></svg>
        <span style={{ color }}><Icon name={icon} size={18} /></span>
      </div>
      <div className="rs-donut-pct" style={{ color }}>{pct != null ? `${pct}%` : '—'}</div>
      <div className="rs-donut-label">{label}</div>
      <div className="small dim">{sub}</div>
    </div>
  )
}
