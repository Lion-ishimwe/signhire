import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../../api.js'
import { qText } from '../../lib/qno.js'

// Candidate side of appeals: the list, the form for one result, and one
// appeal's thread (with a single follow-up after the reply).
const DECISION = { upheld: ['green', 'Upheld'], partly: ['amber', 'Partly upheld'], rejected: ['red', 'Not upheld'] }
const STATUS = { open: ['amber', 'Waiting for a reply'], answered: ['blue', 'Replied'], closed: ['gray', 'Closed'] }
const when = (d) => (d ? new Date(d).toLocaleString() : '')

export function MyAppeals() {
  const [rows, setRows] = useState(null)
  const [eligible, setEligible] = useState([])
  const [error, setError] = useState('')
  useEffect(() => {
    api('/appeals/my').then(setRows).catch((e) => setError(e.message))
    api('/appeals/my/eligible').then(setEligible).catch(() => {})
  }, [])
  return (
    <>
      <div className="page-head"><h1>My appeals</h1></div>
      {error && <div className="error-text">{error}</div>}
      {eligible.length > 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h2 style={{ marginTop: 0 }}>Results you can appeal</h2>
          {eligible.map((e) => (
            <div key={e.attempt_id} className="row" style={{ justifyContent: 'space-between', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
              <span><strong>{e.code}</strong> <span className="dim">{e.title}</span>{e.deadline && <div className="small dim">Appeals close {new Date(e.deadline).toLocaleDateString()}</div>}</span>
              <Link className="btn sm" to={`/my/appeals/new/${e.attempt_id}`}>Appeal</Link>
            </div>
          ))}
        </div>
      )}
      {rows && rows.length === 0 && eligible.length === 0 && (
        <div className="card muted-note">You have not appealed any result. When an exam allows appeals, it is listed here and on its result page while the appeal window is open.</div>
      )}
      {rows?.map((a) => (
        <Link key={a.id} to={`/my/appeals/${a.id}`} className="card" style={{ display: 'block', marginBottom: 10, textDecoration: 'none', color: 'inherit' }}>
          <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <strong>{a.code}</strong> <span className="dim">{a.title}</span>
              <div className="small dim">Filed {when(a.created_at)}{a.last_reply_at ? ` · replied ${when(a.last_reply_at)}` : ''}</div>
            </div>
            <div className="row" style={{ gap: 6 }}>
              {a.decision && <span className={`badge ${DECISION[a.decision][0]}`}>{DECISION[a.decision][1]}</span>}
              <span className={`badge ${STATUS[a.status][0]}`}>{STATUS[a.status][1]}</span>
            </div>
          </div>
        </Link>
      ))}
    </>
  )
}

export function NewAppeal() {
  const { attemptId } = useParams()
  const navigate = useNavigate()
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [answers, setAnswers] = useState({})
  const [picked, setPicked] = useState([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { api(`/appeals/my/eligibility/${attemptId}`).then(setInfo).catch((e) => setError(e.message)) }, [attemptId])
  if (error && !info) return <div className="error-text">{error}</div>
  if (!info) return <div className="dim" style={{ padding: 24 }}>…</div>
  if (!info.allowed) {
    return (
      <>
        <div className="page-head"><h1>Appeal · {info.exam.code}</h1></div>
        <div className="card muted-note">{info.reason}{info.appeal_id ? <> · <Link to={`/my/appeals/${info.appeal_id}`}>Open your appeal</Link></> : null}</div>
      </>
    )
  }
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const r = await api.post('/appeals/my', { attempt_id: Number(attemptId), answers, question_ids: picked })
      navigate(`/my/appeals/${r.id}`)
    } catch (err) { setError(err.message); setBusy(false) }
  }
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  return (
    <>
      <div className="page-head">
        <div>
          <Link className="btn ghost sm" to={`/my/exams`}>← My exams</Link>
          <h1 style={{ marginTop: 6 }}>Appeal · {info.exam.code}</h1>
          <div className="small dim">{info.exam.title}{info.attempt.total_score != null ? ` · your result: ${info.attempt.total_score}` : ''}{info.deadline ? ` · appeals close ${new Date(info.deadline).toLocaleDateString()}` : ''}</div>
        </div>
      </div>
      <form className="card" onSubmit={submit} style={{ maxWidth: 820 }}>
        <div className="small dim" style={{ marginBottom: 12 }}>An assessor will review your appeal against your answers and the marking guide, and reply here and by email. You can appeal each result once.</div>
        {info.fields.map((f) => (
          <div className="field" key={f.key} style={{ marginBottom: 14 }}>
            <label>{f.label}{f.required && ' *'}</label>
            {f.help && <div className="small dim" style={{ marginBottom: 6 }}>{f.help}</div>}
            {f.type === 'questions' && (
              <div style={{ display: 'grid', gap: 6 }}>
                {info.questions.map((q) => (
                  <label key={q.id} className="row" style={{ gap: 10, alignItems: 'flex-start', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: picked.includes(q.id) ? 'rgba(220,47,54,0.08)' : 'var(--bg)', cursor: 'pointer', fontWeight: 400 }}>
                    <input type="checkbox" style={{ width: 16, marginTop: 3 }} checked={picked.includes(q.id)} onChange={() => toggle(q.id)} />
                    <span><strong>Q{q.q_label ?? q.position}.</strong> {qText(q)}{info.show_marks && <span className="dim"> · {q.score ?? 0}/{q.marks}</span>}{info.show_marks && q.feedback && <div className="small dim">Feedback: {q.feedback}</div>}</span>
                  </label>
                ))}
              </div>
            )}
            {f.type === 'choice' && (
              <select value={answers[f.key] || ''} onChange={(e) => setAnswers({ ...answers, [f.key]: e.target.value })} required={f.required}>
                <option value="">— choose —</option>
                {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            )}
            {f.type === 'text' && <input value={answers[f.key] || ''} onChange={(e) => setAnswers({ ...answers, [f.key]: e.target.value })} required={f.required} maxLength={500} />}
            {f.type === 'longtext' && <textarea rows="6" value={answers[f.key] || ''} onChange={(e) => setAnswers({ ...answers, [f.key]: e.target.value })} required={f.required} maxLength={8000} />}
          </div>
        ))}
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <Link className="btn ghost" to={`/my/exams`}>Cancel</Link>
          <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send appeal'}</button>
        </div>
      </form>
    </>
  )
}

export function MyAppealDetail() {
  const { id } = useParams()
  const [a, setA] = useState(null)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => api(`/appeals/my/${id}`).then(setA).catch((e) => setError(e.message))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !a) return <div className="error-text">{error}</div>
  if (!a) return <div className="dim" style={{ padding: 24 }}>…</div>
  const send = async () => {
    setBusy(true); setError('')
    try { await api.post(`/appeals/my/${id}/message`, { body: msg }); setMsg(''); await load() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <>
      <div className="page-head">
        <div>
          <Link className="btn ghost sm" to="/my/appeals">← My appeals</Link>
          <h1 style={{ marginTop: 6 }}>Appeal · {a.exam.code}</h1>
          <div className="small dim">{a.exam.title} · filed {when(a.created_at)}</div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {a.decision && <span className={`badge ${DECISION[a.decision][0]}`}>{DECISION[a.decision][1]}</span>}
          <span className={`badge ${STATUS[a.status][0]}`}>{STATUS[a.status][1]}</span>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      <div className="grid grid-2" style={{ gap: 16, alignItems: 'start' }}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Your appeal</h2>
          {a.form.map((f) => (
            <div key={f.key} style={{ marginBottom: 10 }}>
              <div className="small dim">{f.label}</div>
              {f.type === 'questions'
                ? <div>{a.questions.map((q) => <span key={q.id} className="badge gray" style={{ marginRight: 6 }}>Q{q.q_label ?? q.position} · {q.marks} marks</span>)}</div>
                : <div style={{ whiteSpace: 'pre-wrap' }}>{a.answers[f.key] || <span className="dim">—</span>}</div>}
            </div>
          ))}
        </div>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Replies</h2>
          {a.messages.length === 0 && <div className="muted-note">No reply yet. You will be notified by email when an assessor replies.</div>}
          {a.messages.map((m) => (
            <div key={m.id} style={{ padding: '10px 12px', borderRadius: 10, marginBottom: 8, background: m.author_role === 'staff' ? 'rgba(220,47,54,0.06)' : 'var(--bg-soft,#f6f7f9)', border: '1px solid var(--border)' }}>
              <div className="small dim">{m.author_role === 'staff' ? m.author_name || 'Assessor' : 'You'} · {when(m.created_at)}</div>
              <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{m.body}</div>
            </div>
          ))}
          {a.can_follow_up && (
            <div style={{ marginTop: 10 }}>
              <label className="small">Add one follow-up to the reply</label>
              <textarea rows="4" value={msg} onChange={(e) => setMsg(e.target.value)} maxLength={4000} />
              <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6 }}><button className="btn" disabled={busy || !msg.trim()} onClick={send}>Send</button></div>
            </div>
          )}
          {a.status === 'closed' && <div className="small dim" style={{ marginTop: 8 }}>This appeal is closed{a.closed_at ? ` (${when(a.closed_at)})` : ''}.</div>}
        </div>
      </div>
    </>
  )
}
