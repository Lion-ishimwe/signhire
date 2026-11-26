import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'

const REC_OPTS = [['strong_yes', 'Strong yes'], ['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]

// One candidate's interview: the job profile they are judged against, their
// answers, the AI's proposed scores (grounded in the job description) and the
// reviewer's own scorecard. AI proposes, a human confirms. Scores are weighted
// by competency and read against the interview's rating scale.
export default function InterviewReview() {
  const { id, inviteId } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const poll = useRef(null)

  const load = () => api(`/interviews/invites/${inviteId}`).then((d) => {
    setData(d)
    if (d.invite.ai_status === 'pending' && !poll.current) poll.current = setInterval(load, 4000)
    if (d.invite.ai_status !== 'pending' && poll.current) { clearInterval(poll.current); poll.current = null }
  }).catch((e) => setError(e.message))
  useEffect(() => { load(); return () => { if (poll.current) clearInterval(poll.current) } }, [inviteId])

  if (error && !data) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim" style={{ padding: 24 }}>…</div>

  const { invite, interview, competencies, questions, scorecards, summary, ai, can_manage, my_reviewer_id } = data
  const canRun = !!(data.can_run ?? can_manage) // panel members score and join the room without managing
  const aiCard = scorecards.find((s) => s.source === 'ai')
  const mine = scorecards.find((s) => s.source === 'human' && s.reviewer_id === my_reviewer_id)

  return (
    <>
      <div className="page-head">
        <div>
          <button className="btn ghost sm" onClick={() => navigate(`/interviews/${id}?tab=candidates`)}>← Back to candidates</button>
          <h1 style={{ marginTop: 6 }}>{invite.name || invite.email}</h1>
          <div className="small dim">{interview.title} · {invite.email}{invite.candidate_no ? ` · ${invite.candidate_no}` : ''}</div>
        </div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <ScoreChip label="Weighted score" s={summary.human} sub={`${summary.reviewers} reviewer${summary.reviewers === 1 ? '' : 's'}`} />
          {(interview.mode === 'ai' || summary.ai) && <ScoreChip label="AI proposal" s={summary.ai} sub="suggestion only" />}
          {interview.mode === 'live' && canRun && !['disqualified', 'submitted', 'reviewed'].includes(invite.status) && <button className="btn" onClick={() => navigate(`/interviews/${id}/room/${inviteId}`)}><Icon name="camera" size={15} /> Open the interview room</button>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <JobProfile interview={interview} />
      {interview.mode === 'live' && can_manage && <ScheduleCard inviteId={inviteId} invite={invite} onDone={load} setError={setError} />}
      {invite.status === 'disqualified' && <DisqualifiedCard invite={invite} canSecondChance={!!data.can_second_chance} inviteId={inviteId} onDone={load} setError={setError} />}
      {invite.status !== 'disqualified' && invite.second_chances > 0 && (
        <div className="muted-note" style={{ marginBottom: 12 }}>Second chance granted by {invite.second_chance_by || 'staff'}{invite.second_chance_at ? ' on ' + new Date(invite.second_chance_at).toLocaleString() : ''}{invite.second_chances > 1 ? ` (${invite.second_chances} in total)` : ''}.</div>
      )}

      <div className="grid grid-2" style={{ gap: 18, alignItems: 'start' }}>
        <div className="grid" style={{ gap: 14 }}>
          {interview.mode === 'live' && <LiveReport inviteId={inviteId} invite={invite} assist={data.assist} competencies={competencies} canRun={canRun} aiConfigured={ai.configured} onDone={load} setError={setError} />}
          {interview.mode === 'ai' && (
            <div className="card">
              <h2 style={{ marginTop: 0 }}>Answers</h2>
              {invite.status === 'sent' && <div className="muted-note">This candidate has not answered yet.</div>}
              {questions.map((q, i) => (
                <div key={q.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border,#eee)' }}>
                  <div style={{ fontWeight: 600 }}>{i + 1}. {q.prompt}{q.retired && <span className="badge gray" style={{ marginLeft: 8 }}>no longer asked</span>}</div>
                  {q.prompt_changed && <div className="small dim" title={`Now reads: ${q.prompt_now}`}>Wording at the time of the answer. The question was edited later.</div>}
                  {q.competency_id && <div className="small dim">{competencies.find((c) => c.id === q.competency_id)?.name}</div>}
                  <Answer a={q.answer} />
                </div>
              ))}
            </div>
          )}
          {(data.frames?.length > 0 || data.events?.length > 0) && <Evidence frames={data.frames || []} events={data.events || []} questions={questions} />}
          {data.messages?.length > 0 && (
            <div className="card">
              <h2 style={{ marginTop: 0 }}>Messages from staff</h2>
              {data.messages.map((m) => (
                <div key={m.id} className="row small" style={{ justifyContent: 'space-between', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border,#eee)' }}>
                  <span>✉ {m.body} <span className="dim">· {m.from}{m.to_all ? ' · to everyone' : ''}</span></span>
                  <span className="row" style={{ gap: 8, whiteSpace: 'nowrap' }}>
                    <span className={`badge ${m.state === 'ok' ? 'green' : m.state === 'sent' ? 'gray' : 'amber'}`}>{m.state === 'ok' ? '✓ OK pressed' : m.state === 'dismissed' ? 'Closed by itself' : m.state === 'shown' ? 'Shown' : 'Not delivered'}</span>
                    <span className="dim mono">{new Date(m.at).toLocaleTimeString()}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
          <ScaleLegend scale={interview.scale_labels} />
        </div>

        <div className="grid" style={{ gap: 14 }}>
          {interview.mode === 'ai' && (
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>AI proposal</h2>
                {can_manage && ai.configured && invite.status !== 'sent' && (
                  <button className="btn ghost sm" disabled={invite.ai_status === 'pending'} onClick={async () => { setError(''); try { await api.post(`/interviews/invites/${inviteId}/ai-review`); load() } catch (e) { setError(e.message) } }}>
                    {invite.ai_status === 'pending' ? 'Working…' : aiCard ? 'Re-run AI' : 'Run AI review'}
                  </button>
                )}
              </div>
              <div className="small dim" style={{ margin: '4px 0 10px' }}>Scored against the job description and the rating scale. A suggestion only: confirm or change it in your scorecard.</div>
              {!ai.configured && <div className="muted-note">AI is not configured, so review the answers and score them yourself.</div>}
              {ai.configured && !ai.can_transcribe && interview.answer_type !== 'text' && <div className="small dim" style={{ marginBottom: 8 }}>Audio transcription needs OpenAI credits; audio answers are scored once transcription is available.</div>}
              {invite.ai_status === 'pending' && <div className="muted-note">The AI is reviewing…</div>}
              {invite.ai_status === 'failed' && <div className="muted-note">The AI review could not be completed. Try again or score manually.</div>}
              {aiCard ? <ScoreView card={aiCard} competencies={competencies} showWeights={interview.show_weights} /> : invite.ai_status !== 'pending' && ai.configured && <div className="muted-note">No AI score yet.</div>}
            </div>
          )}

          {interview.mode === 'live' && aiCard && (
            <div className="card">
              <h2 style={{ margin: 0 }}>AI proposal</h2>
              <div className="small dim" style={{ margin: '4px 0 10px' }}>The AI assistant's scores, from what the candidate said in the interview. A suggestion only: confirm or change it in your scorecard.</div>
              <ScoreView card={{ ...aiCard, strengths: null, concerns: null }} competencies={competencies} showWeights={interview.show_weights} />
            </div>
          )}

          {canRun && <ScorecardForm key={mine?.id || 'new'} inviteId={inviteId} interview={interview} competencies={competencies} aiCard={aiCard} mine={mine} onDone={load} setError={setError} />}

          <PanelView scorecards={scorecards.filter((s) => s.source === 'human')} competencies={competencies} showWeights={interview.show_weights} />
        </div>
      </div>
    </>
  )
}

// A live interview: the AI assistant's report (written from the transcript when
// the interview ended), the transcript itself, and the whole report as a PDF.
function LiveReport({ inviteId, invite, assist, competencies, canRun, aiConfigured, onDone, setError }) {
  const [turns, setTurns] = useState(null)
  const [withTranscript, setWithTranscript] = useState(true)
  const [busy, setBusy] = useState('')
  const r = assist?.report
  const ended = invite.status === 'submitted' || invite.status === 'reviewed'
  const pending = invite.ai_status === 'pending'
  const pdf = async () => {
    setBusy('pdf'); setError('')
    try { await downloadFile(`/interviews/invites/${inviteId}/report.pdf${withTranscript ? '' : '?transcript=0'}`, `interview-report-${String(invite.name || 'candidate').replace(/[^\w.-]+/g, '_')}.pdf`) }
    catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const again = async () => {
    setBusy('ai'); setError('')
    try { await api.post(`/interviews/invites/${inviteId}/live-report`); await onDone() } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const toggleTranscript = async () => {
    if (turns) return setTurns(null)
    try { setTurns((await api(`/interviews/invites/${inviteId}/transcript`)).turns) } catch (e) { setError(e.message) }
  }
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}><Icon name="sparkles" size={18} /> AI interview report</h2>
        <div className="row" style={{ gap: 8 }}>
          {canRun && ended && aiConfigured && assist?.segments > 0 && <button className="btn ghost sm" disabled={pending || busy === 'ai'} onClick={again}>{pending || busy === 'ai' ? 'Writing…' : r ? 'Write it again' : 'Write the report'}</button>}
          {ended && <button className="btn sm" disabled={busy === 'pdf'} onClick={pdf}><Icon name="download" size={14} /> {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}</button>}
        </div>
      </div>
      <div className="small dim" style={{ margin: '4px 0 12px' }}>Written by the AI assistant from what was said in the interview. It is a proposal for the interviewers: the scorecards are the scores of the interview.</div>
      {!ended && <div className="muted-note">{assist?.enabled ? 'The report is written when the interview ends.' : assist?.message || 'The AI assistant is not available for this interview.'}</div>}
      {ended && pending && <div className="muted-note">The AI assistant is writing the report. This takes about a minute…</div>}
      {ended && !pending && !r && <div className="muted-note">{assist?.error || (assist?.segments ? 'No report has been written yet.' : 'Nothing was written down during this interview, so there is no AI report.')} The PDF still holds the interviewers' scorecards.</div>}
      {r && (
        <div className="grid" style={{ gap: 12 }}>
          {r.summary && <div>{r.summary}</div>}
          {r.coverage && <div className="small dim">Evidence available: {r.coverage}</div>}
          {r.recommendation && <div className="small"><strong>AI's proposed recommendation:</strong> <span className={`badge ${r.recommendation === 'no' ? 'amber' : 'green'}`}>{REC_OPTS.find((x) => x[0] === r.recommendation)?.[1]}</span></div>}
          {r.strengths?.length > 0 && <div><div className="stat-label">Strengths</div><ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{r.strengths.map((x, k) => <li key={k}>{x}</li>)}</ul></div>}
          {r.concerns?.length > 0 && <div><div className="stat-label">Concerns</div><ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{r.concerns.map((x, k) => <li key={k}>{x}</li>)}</ul></div>}
          {r.answers?.length > 0 && (
            <details open={r.answers.length <= 4}>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Questions and answers ({r.answers.length})</summary>
              <ol className="ivr-answers" style={{ marginTop: 8 }}>
                {r.answers.map((a, k) => (
                  <li key={k}>
                    <div style={{ fontWeight: 600 }}>{a.question}</div>
                    {a.competency_id && <div className="small dim">{competencies.find((c) => c.id === a.competency_id)?.name}</div>}
                    {a.summary && <div>{a.summary}</div>}
                    {a.assessment && <div className="small dim" style={{ fontStyle: 'italic' }}>{a.assessment}</div>}
                  </li>
                ))}
              </ol>
            </details>
          )}
          {r.follow_up?.length > 0 && <div><div className="stat-label">To verify next</div><ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{r.follow_up.map((x, k) => <li key={k}>{x}</li>)}</ul></div>}
          <div className="small dim">{assist.model ? `${assist.model} · ` : ''}{assist.at ? new Date(assist.at).toLocaleString() : ''}</div>
        </div>
      )}
      {ended && (
        <div className="row" style={{ gap: 14, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          {assist?.segments > 0 && <label className="row small" style={{ gap: 6, alignItems: 'center' }}><input type="checkbox" style={{ width: 15 }} checked={withTranscript} onChange={(e) => setWithTranscript(e.target.checked)} /> Include the transcript in the PDF</label>}
          {assist?.segments > 0 && <button className="btn ghost sm" onClick={toggleTranscript}>{turns ? 'Hide the transcript' : 'Show the transcript'}</button>}
        </div>
      )}
      {turns && (
        <div className="ivr-transcript">
          {turns.length === 0 && <div className="dim small">Nothing was written down.</div>}
          {turns.map((t, k) => (
            <div key={k} className="small"><strong style={{ color: t.role === 'candidate' ? 'var(--accent)' : undefined }}>{t.role === 'candidate' ? (invite.name || 'Candidate') : `${t.speaker || 'Interviewer'} (interviewer)`}</strong> <span className="dim mono">{new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><div>{t.body}</div></div>
          ))}
          <div className="small dim">Written automatically from the conversation: small errors are possible. The audio was not recorded.</div>
        </div>
      )}
    </div>
  )
}

function ScoreChip({ label, s, sub }) {
  return (
    <div className="card" style={{ padding: '8px 14px', minWidth: 150 }}>
      <div className="small dim">{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.1 }}>{s?.score != null ? <>{s.score}<span className="dim" style={{ fontSize: 13 }}> / 5 · {s.pct}%</span></> : <span className="dim">—</span>}</div>
      <div className="small dim">{sub}{s && s.score != null && !s.complete ? ` · ${s.rated}/${s.of} competencies` : ''}</div>
    </div>
  )
}

function JobProfile({ interview }) {
  const [open, setOpen] = useState(false)
  const [showJd, setShowJd] = useState(false)
  const a = interview.jd_analysis
  if (!interview.job_title && !a && !interview.job_description) return null
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div><strong>Job profile:</strong> {interview.job_title || interview.title}{interview.department ? <span className="dim"> · {interview.department}</span> : ''}{a && <span className="badge green" style={{ marginLeft: 8 }}>AI analyzed</span>}</div>
        <button className="btn ghost sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </div>
      {open && (
        <div className="small" style={{ marginTop: 10 }}>
          {a?.summary && <p style={{ marginTop: 0 }}>{a.summary}</p>}
          {a?.responsibilities?.length > 0 && <div><strong>Key responsibilities</strong><ul style={{ margin: '4px 0 8px 18px' }}>{a.responsibilities.map((r, k) => <li key={k}>{r}</li>)}</ul></div>}
          {a?.evaluation_criteria?.length > 0 && <div><strong>Evaluation criteria</strong><ul style={{ margin: '4px 0 8px 18px' }}>{a.evaluation_criteria.map((r, k) => <li key={k}>{r}</li>)}</ul></div>}
          {interview.job_description && <button className="btn ghost sm" onClick={() => setShowJd(!showJd)}>{showJd ? 'Hide full JD' : 'View full JD'}</button>}
          {showJd && <div style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto', marginTop: 8, padding: 8, background: 'var(--bg-soft,#fafafa)', borderRadius: 8 }}>{interview.job_description}</div>}
        </div>
      )}
    </div>
  )
}

// Presence evidence kept from the candidate's camera: one still per question
// (never video) and the integrity events logged while they answered.
const EVENT_LABEL = { disqualified: 'Disqualified', second_chance: 'Second chance granted', camera_denied: 'Camera denied', camera_off: 'Camera turned off', face_missing: 'Face not visible', multiple_faces: 'Several faces in view', tab_switch: 'Left the interview tab', focus_lost: 'Window lost focus', fullscreen_exit: 'Left full screen', other: 'Event' }
function Evidence({ frames, events, questions }) {
  const [open, setOpen] = useState(null)
  const qNo = (qid) => { const i = questions.findIndex((q) => q.id === qid); return i >= 0 ? `Q${i + 1}` : '' }
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>Presence</h2>
      <div className="small dim" style={{ marginBottom: 10 }}>Stills taken from the candidate's camera while answering. The camera was not recorded.</div>
      {frames.length > 0 && (
        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 6 }}>
          {frames.map((f) => (
            <button key={f.id} type="button" onClick={() => setOpen(f)} style={{ flex: '0 0 auto', border: '1px solid var(--border,#e5e7eb)', borderRadius: 8, padding: 0, background: 'none', cursor: 'pointer', overflow: 'hidden' }} title={new Date(f.taken_at).toLocaleString()}>
              <img src={f.image} alt="" style={{ width: 120, height: 90, objectFit: 'cover', display: 'block' }} />
              <div className="small dim" style={{ padding: '2px 6px' }}>{qNo(f.question_id)} {new Date(f.taken_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
            </button>
          ))}
        </div>
      )}
      {events.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Events ({events.length})</div>
          {events.map((e) => (
            <div key={e.id} className="row small" style={{ justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border,#eee)' }}>
              <span><Icon name="alert" size={14} /> {EVENT_LABEL[e.type] || e.type}{e.detail && e.detail !== EVENT_LABEL[e.type] ? <span className="dim"> · {e.detail}</span> : null}</span>
              <span className="row" style={{ gap: 8 }}>
                {e.snapshot && <button className="btn ghost sm" onClick={() => setOpen({ image: e.snapshot, taken_at: e.created_at })}>View</button>}
                <span className="dim mono">{new Date(e.created_at).toLocaleTimeString()}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {events.length === 0 && frames.length > 0 && <div className="small dim" style={{ marginTop: 8 }}>✓ No integrity events were logged.</div>}
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(null)}>
          <div className="card modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><strong>{new Date(open.taken_at).toLocaleString()}</strong><button className="btn ghost sm" onClick={() => setOpen(null)}>✕</button></div>
            <img src={open.image} alt="" style={{ width: '100%', borderRadius: 8 }} />
          </div>
        </div>
      )}
    </div>
  )
}

function ScaleLegend({ scale }) {
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>Rating scale</h2>
      {scale.map((s) => <div key={s.value} className="row small" style={{ gap: 10, padding: '4px 0' }}><span className="mono" style={{ width: 18, fontWeight: 700 }}>{s.value}</span><strong style={{ width: 150 }}>{s.label}</strong><span className="dim">{s.description}</span></div>)}
    </div>
  )
}

function Answer({ a }) {
  if (!a) return <div className="dim small" style={{ marginTop: 6 }}>No answer.</div>
  return (
    <div style={{ marginTop: 6 }}>
      {a.audio_data && <audio controls src={a.audio_data} style={{ width: '100%', marginBottom: 6 }} />}
      {a.text_answer && <div style={{ whiteSpace: 'pre-wrap' }}>{a.text_answer}</div>}
      {a.transcript && <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6, padding: 8, background: 'var(--bg-soft,#fafafa)', borderRadius: 6 }}><span className="dim">Transcript: </span>{a.transcript}</div>}
      {a.audio_data && !a.transcript && <div className="small dim" style={{ marginTop: 4 }}>Audio answer{a.duration_sec ? ` · ${a.duration_sec}s` : ''} — no transcript yet.</div>}
    </div>
  )
}

const val = (card, c) => card.scores?.[c.id] ?? card.scores?.[String(c.id)]
const note = (card, c) => card.competency_notes?.[c.id] ?? card.competency_notes?.[String(c.id)]

export function ScoreView({ card, competencies, showWeights }) {
  return (
    <div>
      {competencies.map((c) => (
        <div key={c.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border,#f0f0f0)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small">{c.name}{showWeights && c.weight != null && <span className="dim"> · {c.weight}%</span>}</span>
            <ScorePips value={val(card, c)} />
          </div>
          {note(card, c) && <div className="small dim" style={{ marginTop: 2 }}>{note(card, c)}</div>}
        </div>
      ))}
      {card.strengths && <div className="small" style={{ marginTop: 8 }}><strong>Strengths:</strong> {card.strengths}</div>}
      {card.concerns && <div className="small" style={{ marginTop: 4 }}><strong>Concerns:</strong> {card.concerns}</div>}
      {card.recommendation && <div className="small" style={{ marginTop: 4 }}><strong>Recommendation:</strong> {REC_OPTS.find((r) => r[0] === card.recommendation)?.[1]}</div>}
      {card.model && <div className="small dim" style={{ marginTop: 6 }}>{card.model}</div>}
    </div>
  )
}

function ScorePips({ value }) {
  const v = Number(value) || 0
  return <span className="mono small">{[1, 2, 3, 4, 5].map((n) => <span key={n} style={{ color: n <= v ? 'var(--accent,#2563eb)' : 'var(--border,#ddd)' }}>●</span>)} {v ? v : '—'}</span>
}

// suggest: {competency id: {score, evidence}} from the AI assistant of a live interview (shown per competency, with "Use")
// onScores: told the scores as they change (the live room draws them)
export function ScorecardForm({ inviteId, interview, competencies, aiCard, mine, onDone, setError, suggest, onScores }) {
  const [scores, setScores] = useState(() => Object.fromEntries(competencies.map((c) => [c.id, Number(val(mine || {}, c)) || 0]).filter(([, v]) => v)))
  const [notes, setNotes] = useState(() => Object.fromEntries(competencies.map((c) => [c.id, note(mine || {}, c) || ''])))
  const [f, setF] = useState({ strengths: mine?.strengths || '', concerns: mine?.concerns || '', notes: mine?.notes || '', recommendation: mine?.recommendation || '' })
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(null)
  const scale = interview.scale_labels
  useEffect(() => { onScores?.(scores) }, [scores]) // eslint-disable-line react-hooks/exhaustive-deps

  const prefill = () => {
    if (!aiCard) return
    const s = {}, n = {}
    competencies.forEach((c) => { const v = Number(val(aiCard, c)); if (v) s[c.id] = v; const t = note(aiCard, c); if (t) n[c.id] = t })
    setScores(s); setNotes(n); setF({ strengths: aiCard.strengths || '', concerns: aiCard.concerns || '', notes: '', recommendation: aiCard.recommendation || '' })
  }
  const save = async () => {
    setBusy(true); setError(''); setSaved(null)
    try { const r = await api.post(`/interviews/invites/${inviteId}/scorecard`, { scores, competency_notes: notes, ...f }); setSaved(r.weighted); onDone() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const unrated = competencies.filter((c) => !scores[c.id]).length

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>{mine ? 'Your scorecard' : 'Your scorecard'}</h2>
        {aiCard && <button className="btn ghost sm" onClick={prefill}>Start from AI</button>}
      </div>
      <div className="small dim" style={{ margin: '4px 0 10px' }}>Rate each competency 1 to 5 on the rating scale{interview.require_competency_feedback ? '; a note per competency is required' : ''}.</div>
      {competencies.length === 0 && <div className="muted-note">Add competencies in the Build tab to score them.</div>}
      {competencies.map((c) => (
        <div key={c.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--border,#f0f0f0)' }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0 }}><div style={{ fontWeight: 500 }}>{c.name}{interview.show_weights && c.weight != null && <span className="badge gray" style={{ marginLeft: 6 }}>{c.weight}%</span>}</div>{c.description && <div className="small dim">{c.description}</div>}</div>
            <div className="row" style={{ gap: 4 }}>
              {[1, 2, 3, 4, 5].map((n) => { const s = scale.find((x) => x.value === n); return <button key={n} className={`btn sm ${scores[c.id] === n ? '' : 'ghost'}`} style={{ minWidth: 34 }} title={s ? `${s.label}: ${s.description}` : ''} onClick={() => setScores({ ...scores, [c.id]: n })}>{n}</button> })}
            </div>
          </div>
          {suggest?.[c.id]?.score && (
            <div className="ai-hint small">
              <span><strong>AI suggests {suggest[c.id].score}</strong>{suggest[c.id].evidence ? `: ${suggest[c.id].evidence}` : ''}</span>
              <span className="row" style={{ gap: 4, flex: 'none' }}>
                {scores[c.id] !== suggest[c.id].score && <button type="button" className="btn ghost sm" onClick={() => setScores({ ...scores, [c.id]: suggest[c.id].score })}>Use</button>}
                {suggest[c.id].evidence && !notes[c.id] && <button type="button" className="btn ghost sm" title="Copy the evidence into your feedback" onClick={() => setNotes({ ...notes, [c.id]: suggest[c.id].evidence })}>Note</button>}
              </span>
            </div>
          )}
          <textarea rows="1" value={notes[c.id] || ''} placeholder={interview.require_competency_feedback ? 'Feedback for this competency (required)' : 'Feedback for this competency (optional)'} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} style={{ marginTop: 6 }} />
        </div>
      ))}
      <div className="field" style={{ marginTop: 10 }}><label>Strengths</label><textarea rows="2" value={f.strengths} onChange={(e) => setF({ ...f, strengths: e.target.value })} /></div>
      <div className="field"><label>Concerns</label><textarea rows="2" value={f.concerns} onChange={(e) => setF({ ...f, concerns: e.target.value })} /></div>
      <div className="field"><label>Private notes</label><textarea rows="2" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      <div className="field"><label>Recommendation</label>
        <select value={f.recommendation} onChange={(e) => setF({ ...f, recommendation: e.target.value })}><option value="">— choose —</option>{REC_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="btn" disabled={busy} onClick={save}>{mine ? 'Update scorecard' : 'Save scorecard'}</button>
        {unrated > 0 && <span className="small dim">{unrated} competenc{unrated === 1 ? 'y' : 'ies'} unrated — the score will be marked partial</span>}
        {saved && <span className="small" style={{ color: 'var(--green,green)' }}>Saved · weighted {saved.score ?? '—'} / 5{saved.pct != null ? ` (${saved.pct}%)` : ''}</span>}
      </div>
    </div>
  )
}

function PanelView({ scorecards, competencies, showWeights }) {
  if (!scorecards.length) return null
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>All reviewers ({scorecards.length})</h2>
      {scorecards.map((s) => (
        <div key={s.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--border,#eee)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>{s.reviewer_name}</strong>
            {s.recommendation && <span className={`badge ${s.recommendation === 'no' ? 'amber' : 'green'}`}>{REC_OPTS.find((r) => r[0] === s.recommendation)?.[1]}</span>}
          </div>
          {competencies.map((c) => (
            <div key={c.id} style={{ marginTop: 4 }}>
              <div className="row small" style={{ justifyContent: 'space-between' }}><span>{c.name}{showWeights && c.weight != null && <span className="dim"> · {c.weight}%</span>}</span><ScorePips value={val(s, c)} /></div>
              {note(s, c) && <div className="small dim">{note(s, c)}</div>}
            </div>
          ))}
          {s.notes && <div className="small dim" style={{ marginTop: 4 }}>{s.notes}</div>}
        </div>
      ))}
    </div>
  )
}

function ScheduleCard({ inviteId, invite, onDone, setError }) {
  const [when, setWhen] = useState(invite.scheduled_at ? invite.scheduled_at.slice(0, 16) : '')
  const save = async () => { setError(''); try { await api.post(`/interviews/invites/${inviteId}/schedule`, { scheduled_at: when || null }); onDone() } catch (e) { setError(e.message) } }
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Schedule</h2>
      <div className="grid grid-2">
        <div className="field"><label>Date & time</label><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
        <div className="small dim" style={{ alignSelf: 'end', marginBottom: 14 }}>The interview takes place in the Signhire room: the candidate joins from their dashboard, you from here.</div>
      </div>
      <button className="btn" onClick={save}>Save schedule</button>
    </div>
  )
}


// Disqualified by an integrity rule: what happened, and the second-chance button for those allowed to grant it.
function DisqualifiedCard({ invite, canSecondChance, inviteId, onDone, setError }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const give = async () => {
    if (!window.confirm('Give this candidate a second chance? Their answers so far are kept and the interview reopens from their dashboard.')) return
    setBusy(true); setError('')
    try { await api.post(`/interviews/invites/${inviteId}/second-chance`, { note }); await onDone() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="card" style={{ marginBottom: 12, borderColor: 'var(--error)' }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <h2 style={{ margin: 0, color: 'var(--error)' }}>Disqualified</h2>
          <div className="small" style={{ marginTop: 4 }}>{invite.disqualify_label || invite.disqualify_reason}{invite.disqualified_at ? ' · ' + new Date(invite.disqualified_at).toLocaleString() : ''}{invite.second_chances > 0 ? ` · already had ${invite.second_chances} second chance${invite.second_chances === 1 ? '' : 's'}` : ''}</div>
          <div className="small dim" style={{ marginTop: 4 }}>The candidate cannot continue. The events below show what the system saw.</div>
        </div>
        {canSecondChance ? (
          <div style={{ minWidth: 280 }}>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (optional), e.g. power cut confirmed" maxLength={180} style={{ marginBottom: 6 }} />
            <button className="btn" disabled={busy} onClick={give}>{busy ? 'Reopening…' : 'Give a second chance'}</button>
          </div>
        ) : <span className="small dim">Only an admin, or an assessor granted the permission, can give a second chance.</span>}
      </div>
    </div>
  )
}
