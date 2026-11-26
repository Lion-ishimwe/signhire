import { useEffect, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'

// AI screening of an applicant: the match score badge (red below 50, amber
// 50 to 69, green from 70), the review block (basics from the CV, strengths,
// gaps), the quick Details modal and the email composer.

export const scoreClass = (n) => (n == null ? 'none' : n < 50 ? 'red' : n < 70 ? 'amber' : 'green')

export function ScoreBadge({ score, status, size = 'sm', title }) {
  if (status === 'pending') return <span className={`score-badge pending ${size}`} title="AI is evaluating the CV">AI…</span>
  if (score == null) return null
  return <span className={`score-badge ${scoreClass(score)} ${size}`} title={title || `AI match with the position: ${score}%`}>{score}%</span>
}

const fmtWhen = (d) => (d ? new Date(d).toLocaleString() : '')

// Re-evaluate button with its busy state; onDone receives the API payload
export function RescreenButton({ id, onDone, setError, className = 'btn ghost sm', label = 'Re-evaluate with AI' }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true); setError?.('')
    try { const r = await api.post(`/careers/applicants/${id}/screen`); onDone?.(r) } catch (e) { setError?.(e.message) } finally { setBusy(false) }
  }
  return <button className={className} disabled={busy} onClick={run}><Icon name="sparkles" size={14} /> {busy ? 'Evaluating…' : label}</button>
}

export function AiReview({ a, onChanged, setError, compact = false }) {
  const r = a.ai_review
  const b = r?.basics || {}
  const head = (
    <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
      <div className="row" style={{ gap: 10, alignItems: 'center' }}>
        <ScoreBadge score={a.ai_score} status={a.ai_status} size="lg" />
        <div>
          <div className="stat-label" style={{ margin: 0 }}>AI match with the position</div>
          <div className="small dim">{a.ai_status === 'pending' ? 'Evaluating the CV…' : a.ai_scored_at ? `Evaluated ${fmtWhen(a.ai_scored_at)}${r?.model ? ` · ${r.model}` : ''}` : a.ai_status === 'failed' ? (r?.error || 'The last evaluation failed') : 'Not evaluated yet'}</div>
        </div>
      </div>
      <RescreenButton id={a.id} setError={setError} label={a.ai_scored_at ? 'Re-evaluate with AI' : 'Evaluate with AI'} onDone={() => onChanged?.()} />
    </div>
  )
  return (
    <div className={`card ai-review${compact ? ' compact' : ''}`} style={{ background: 'var(--bg)' }}>
      {head}
      {r && !r.error && (
        <>
          {r.summary && <p className="ai-summary">{r.summary}</p>}
          <div className="ai-basics">
            {b.headline && <div><span className="dim">Profile</span><span>{b.headline}</span></div>}
            {b.years_experience != null && <div><span className="dim">Experience</span><span>{b.years_experience} year{b.years_experience === 1 ? '' : 's'}</span></div>}
            {(b.current_role || b.current_company) && <div><span className="dim">Current role</span><span>{[b.current_role, b.current_company].filter(Boolean).join(' at ')}</span></div>}
            {b.education && <div><span className="dim">Education</span><span>{b.education}</span></div>}
            {b.location && <div><span className="dim">Location</span><span>{b.location}</span></div>}
            {b.languages?.length > 0 && <div><span className="dim">Languages</span><span>{b.languages.join(', ')}</span></div>}
            {b.skills?.length > 0 && <div><span className="dim">Skills</span><span className="chips">{b.skills.map((s) => <span key={s} className="chip">{s}</span>)}</span></div>}
          </div>
          {(r.strengths?.length > 0 || r.gaps?.length > 0) && (
            <div className="grid-2 ai-points">
              {r.strengths?.length > 0 && <div><div className="stat-label">Strengths</div><ul>{r.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
              {r.gaps?.length > 0 && <div><div className="stat-label">Gaps</div><ul>{r.gaps.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
            </div>
          )}
          <div className="small dim" style={{ marginTop: 6 }}>A proposal from the AI based on the CV and the job description. You decide.</div>
        </>
      )}
    </div>
  )
}

// Quick look at one candidate: the basics from the CV, the score and the review
export function DetailsModal({ id, onClose, onOpenFull, onEmail, setError }) {
  const [a, setA] = useState(null)
  const reload = () => api(`/careers/applicants/${id}`).then(setA).catch((e) => setError(e.message))
  useEffect(() => { reload() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return null
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 'min(680px, 100vw - 32px)' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <div>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}><h2 style={{ margin: 0 }}>{a.name}</h2><ScoreBadge score={a.ai_score} status={a.ai_status} /></div>
            <div className="small dim">{a.email}{a.phone ? ` · ${a.phone}` : ''} · {a.job_title || 'Talent pool'}{a.stage_name ? ` · ${a.stage_name}` : ''}</div>
          </div>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <AiReview a={a} onChanged={reload} setError={setError} />
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <button className="btn sm" onClick={() => downloadFile(`/careers/applicants/${a.id}/cv`, a.cv_name || 'cv')}><Icon name="download" size={14} /> Download CV</button>
          {onEmail && <button className="btn ghost sm" onClick={() => onEmail(a)}><Icon name="mail" size={14} /> Send email</button>}
          {onOpenFull && <button className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={() => onOpenFull(a)}><Icon name="external-link" size={14} /> Full profile</button>}
        </div>
      </div>
    </div>
  )
}

// Email to the applicant, written by the recruiter
export function EmailModal({ applicant, jobTitle, onClose, onSent, setError }) {
  const job = jobTitle || applicant.job_title
  const [subject, setSubject] = useState(job ? `Your application for ${job}` : 'Your application')
  const [body, setBody] = useState(`Hello ${applicant.name.split(' ')[0]},\n\n`)
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true); setError?.('')
    try { const r = await api.post(`/careers/applicants/${applicant.id}/email`, { subject, body }); onSent?.(r); onClose() } catch (e) { setError?.(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 'min(560px, 100vw - 32px)' }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Email {applicant.name}</h2>
        <div className="small dim" style={{ marginBottom: 10 }}>To {applicant.email}. Sent from the platform address; the candidate cannot reply to it.</div>
        <div className="field"><label>Subject</label><input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} /></div>
        <div className="field"><label>Message</label><textarea rows="8" value={body} onChange={(e) => setBody(e.target.value)} maxLength={10000} autoFocus /></div>
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !subject.trim() || !body.trim()} onClick={send}><Icon name="send" size={14} /> {busy ? 'Sending…' : 'Send'}</button>
        </div>
      </div>
    </div>
  )
}
