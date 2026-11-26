import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { qText } from '../../lib/qno.js'

// Staff side of appeals: the list across exams, and one appeal next to the
// disputed answers and marks, with the AI hint, the reply box and the decision.
const DECISION = { upheld: ['green', 'Upheld'], partly: ['amber', 'Partly upheld'], rejected: ['red', 'Not upheld'] }
const STATUS = { open: ['amber', 'Open'], answered: ['blue', 'Replied'], closed: ['gray', 'Closed'] }
const MERIT = { yes: ['green', 'Has merit'], partly: ['amber', 'Partly'], no: ['red', 'No merit'] }
const when = (d) => (d ? new Date(d).toLocaleString() : '')
// A written answer is stored as rich text: show its words only
// (parsed in an inert document, so nothing in it can load or run)
const plainText = (html) => {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(String(html).replace(/<(br|\/p|\/li|\/div)\s*\/?>/gi, '$&\n'), 'text/html')
  return (doc.body.textContent || '').trim()
}

export function AppealsList({ base = '/appeals' }) {
  const [sp, setSp] = useSearchParams()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const status = sp.get('status') || ''
  useEffect(() => { api(`/appeals${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(e.message)) }, [status])
  const counts = rows ? { open: rows.filter((r) => r.status === 'open').length, answered: rows.filter((r) => r.status === 'answered').length, closed: rows.filter((r) => r.status === 'closed').length } : null
  return (
    <>
      <div className="page-head">
        <div><h1>Appeals</h1><div className="dim small">Candidates disputing their marks. Reply in the system; the candidate is notified by email.</div></div>
        <div className="tabs" style={{ marginBottom: 0 }}>
          {[['', 'All'], ['open', 'Open'], ['answered', 'Replied'], ['closed', 'Closed']].map(([v, l]) => (
            <button key={v} className={`tab${status === v ? ' active' : ''}`} onClick={() => setSp(v ? { status: v } : {})}>{l}{counts && v ? ` (${counts[v]})` : ''}</button>
          ))}
        </div>
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="card">
        <table>
          <thead><tr><th>Candidate</th><th>Exam</th><th>Result</th><th>Filed</th><th>AI hint</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td>{r.candidate_name}<div className="small dim mono">{r.candidate_no || ''}</div></td>
                <td><strong>{r.code}</strong><div className="small dim">{r.title}</div></td>
                <td className="mono">{r.total_score ?? '—'}</td>
                <td className="small dim">{when(r.created_at)}</td>
                <td>{r.ai_recommendation ? <span className={`badge ${DECISION[r.ai_recommendation]?.[0] || 'gray'}`} title="AI recommendation, for guidance only"><Icon name="sparkles" size={14} /> {DECISION[r.ai_recommendation]?.[1]}</span> : r.ai_error ? <span className="badge red" title={r.ai_error}>AI failed</span> : <span className="dim small">—</span>}</td>
                <td>
                  <span className={`badge ${STATUS[r.status][0]}`}>{STATUS[r.status][1]}</span>
                  {r.decision && <span className={`badge ${DECISION[r.decision][0]}`} style={{ marginLeft: 6 }}>{DECISION[r.decision][1]}</span>}
                  {r.status === 'open' && r.candidate_messages > 0 && <span className="badge amber" style={{ marginLeft: 6 }}>follow-up</span>}
                </td>
                <td style={{ textAlign: 'right' }}><Link className="btn sm" to={`${base}/${r.id}`}>{r.status === 'open' ? 'Review' : 'Open'}</Link></td>
              </tr>
            ))}
            {rows && rows.length === 0 && <tr><td colSpan="7" className="dim">No appeals{status ? ` with status "${status}"` : ''}.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  )
}

export function AppealDetail({ base = '/appeals' }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [a, setA] = useState(null)
  const [error, setError] = useState('')
  const [reply, setReply] = useState('')
  const [decision, setDecision] = useState('')
  const [busy, setBusy] = useState('')
  const load = () => api(`/appeals/${id}`).then((d) => { setA(d); setDecision((x) => x || d.decision || '') }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !a) return <div className="error-text">{error}</div>
  if (!a) return <div className="dim" style={{ padding: 24 }}>…</div>
  const send = async (close) => {
    if (!reply.trim()) { setError('Write the reply first'); return }
    if (close && !(await confirm('Send the reply and close this appeal? The candidate will not be able to add to it afterwards.', { danger: false, confirmText: 'Send & close' }))) return
    setBusy('send'); setError('')
    try { await api.post(`/appeals/${id}/reply`, { body: reply, decision: decision || undefined, close }); setReply(''); await load() } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const closeOnly = async () => {
    if (!(await confirm('Close this appeal without a further reply?', { danger: false, confirmText: 'Close' }))) return
    setBusy('close'); setError('')
    try { await api.post(`/appeals/${id}/close`, { decision: decision || undefined }); await load() } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const reopen = async () => { setBusy('reopen'); try { await api.post(`/appeals/${id}/reopen`); await load() } catch (e) { setError(e.message) } finally { setBusy('') } }
  const aiRun = async () => { setBusy('ai'); setError(''); try { await api.post(`/appeals/${id}/ai`); await load() } catch (e) { setError(e.message) } finally { setBusy('') } }
  const ai = a.ai
  return (
    <>
      <div className="page-head">
        <div>
          <button className="btn ghost sm" onClick={() => navigate(base)}>← Appeals</button>
          <h1 style={{ marginTop: 6 }}>{a.candidate.name} · {a.exam.code}</h1>
          <div className="small dim">{a.exam.title} · result {a.attempt.total_score ?? '—'} / {a.attempt.max_score} · filed {when(a.created_at)}{a.candidate.candidate_no ? ` · ${a.candidate.candidate_no}` : ''}</div>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {a.decision && <span className={`badge ${DECISION[a.decision][0]}`}>{DECISION[a.decision][1]}</span>}
          <span className={`badge ${STATUS[a.status][0]}`}>{STATUS[a.status][1]}</span>
          {a.can_reply && <Link className="btn ghost sm" to={`/monitor/marking/${a.attempt.id}`}>Open marking page</Link>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="grid grid-2" style={{ gap: 16, alignItems: 'start' }}>
        <div className="grid" style={{ gap: 14 }}>
          <div className="card">
            <h2 style={{ marginTop: 0 }}>The appeal</h2>
            {a.form.filter((f) => f.type !== 'questions').map((f) => (
              <div key={f.key} style={{ marginBottom: 10 }}>
                <div className="small dim">{f.label}</div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{a.answers[f.key] || <span className="dim">—</span>}</div>
              </div>
            ))}
          </div>
          {/* What the candidate disputes: the question, their answer, the mark and feedback they were given */}
          <div className="card">
            <h2 style={{ marginTop: 0 }}>Disputed questions <span className="dim small" style={{ fontWeight: 400 }}>({a.questions.length})</span></h2>
            {a.questions.length === 0 && <div className="muted-note">The candidate did not point to a particular question.</div>}
            {a.questions.map((q) => {
              const text = q.selected_labels?.length ? q.selected_labels.join(', ') : plainText(q.body)
              return (
                <div key={q.id} className="appeal-q">
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <strong>Q{q.q_label ?? q.position}</strong>
                    <span className={`badge ${q.score == null ? 'gray' : q.score >= q.marks ? 'green' : q.score > 0 ? 'amber' : 'red'}`}>
                      {q.score == null ? 'Not marked' : `${Number(q.score)} / ${q.marks}`}
                    </span>
                  </div>
                  <div style={{ margin: '4px 0 8px' }}>{qText(q)}</div>
                  <div className="small dim">Candidate's answer</div>
                  <div style={{ whiteSpace: 'pre-wrap', marginBottom: 8 }}>{text || <span className="dim">No answer given</span>}</div>
                  {q.correct_labels?.length > 0 && (<><div className="small dim">Correct answer</div><div style={{ marginBottom: 8 }}>{q.correct_labels.join(', ')}</div></>)}
                  {q.feedback && (<><div className="small dim">Feedback given</div><div style={{ whiteSpace: 'pre-wrap', marginBottom: 8 }}>{q.feedback}</div></>)}
                  {q.marking_guide && (<><div className="small dim">Marking guide</div><div style={{ whiteSpace: 'pre-wrap' }}>{q.marking_guide}</div></>)}
                </div>
              )
            })}
          </div>
          {ai.available && (
            <div className="card" style={{ borderColor: 'color-mix(in srgb, var(--accent) 35%, var(--border))' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}><Icon name="sparkles" size={16} /> AI hint</h2>
                {a.can_reply && <button className="btn ghost sm" disabled={busy === 'ai'} onClick={aiRun}>{busy === 'ai' ? 'Working…' : ai.at ? 'Refresh' : 'Prepare hint'}</button>}
              </div>
              <div className="small dim" style={{ margin: '4px 0 8px' }}>For your guidance only. The candidate sees nothing until you send a reply.</div>
              {ai.error && !ai.at && <div className="small" style={{ color: 'var(--error)' }}>Could not prepare the hint: {ai.error}</div>}
              {ai.at && (
                <>
                  <p style={{ marginTop: 0 }}>{ai.summary?.summary}</p>
                  {ai.recommendation && <div className="small" style={{ marginBottom: 8 }}>Recommendation: <span className={`badge ${DECISION[ai.recommendation][0]}`}>{DECISION[ai.recommendation][1]}</span></div>}
                  {ai.summary?.points?.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      {ai.summary.points.map((p) => { const q = a.questions.find((x) => x.id === p.question_id); return (
                        <div key={p.question_id} className="small" style={{ padding: '6px 0', borderTop: '1px solid var(--border,#eee)' }}>
                          <strong>{q ? `Q${q.q_label ?? q.position}. ${qText(q)}` : `Question ${p.question_id}`}</strong>{q && <span className="badge blue" style={{ marginLeft: 8 }}>{q.score ?? 0} / {q.marks}</span>}
                          <div style={{ marginTop: 4 }}><span className={`badge ${MERIT[p.merit][0]}`}>{MERIT[p.merit][1]}</span> {p.why}{p.suggested_mark != null && q && <span className="dim"> · suggested {p.suggested_mark}/{q.marks}</span>}</div>
                        </div>
                      ) })}
                    </div>
                  )}
                  {ai.reply && (
                    <div className="small" style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: 10, whiteSpace: 'pre-wrap' }}>
                      {ai.reply}
                      {a.can_reply && <div style={{ marginTop: 8 }}><button className="btn ghost sm" onClick={() => { setReply(ai.reply); if (!decision && ai.recommendation) setDecision(ai.recommendation) }}>Use as reply draft</button></div>}
                    </div>
                  )}
                  <div className="dim small" style={{ marginTop: 6 }}>Prepared {when(ai.at)}</div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="grid" style={{ gap: 14 }}>
          <div className="card">
            <h2 style={{ marginTop: 0 }}>Replies</h2>
            {a.messages.length === 0 && <div className="muted-note">No reply yet.</div>}
            {a.messages.map((m) => (
              <div key={m.id} style={{ padding: '10px 12px', borderRadius: 10, marginBottom: 8, background: m.author_role === 'staff' ? 'var(--accent-soft)' : 'var(--bg-soft,#f6f7f9)', border: '1px solid var(--border)' }}>
                <div className="small dim">{m.author_role === 'staff' ? m.author_name || 'Assessor' : `${a.candidate.name} (candidate)`} · {when(m.created_at)}</div>
                <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{m.body}</div>
              </div>
            ))}
            {a.can_reply && a.status !== 'closed' && (
              <div style={{ marginTop: 10 }}>
                <div className="field"><label>Decision</label>
                  <select value={decision} onChange={(e) => setDecision(e.target.value)}>
                    <option value="">— not decided yet —</option>
                    <option value="upheld">Upheld (the candidate is right)</option>
                    <option value="partly">Partly upheld</option>
                    <option value="rejected">Not upheld (marks stand)</option>
                  </select>
                </div>
                <div className="small dim" style={{ marginBottom: 6 }}>If marks change, do it on the marking page and re-finalize; the reply here tells the candidate what was decided.</div>
                <textarea rows="6" value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Your reply to the candidate…" maxLength={8000} />
                <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <button className="btn ghost" disabled={!!busy} onClick={closeOnly}>Close without reply</button>
                  <button className="btn ghost" disabled={!!busy || !reply.trim()} onClick={() => send(false)}>Send reply</button>
                  <button className="btn" disabled={!!busy || !reply.trim()} onClick={() => send(true)}>{busy === 'send' ? 'Sending…' : 'Send reply & close'}</button>
                </div>
              </div>
            )}
            {a.can_reply && a.status === 'closed' && <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}><button className="btn ghost sm" disabled={!!busy} onClick={reopen}>Reopen</button></div>}
          </div>
        </div>
      </div>
    </>
  )
}
