import { useEffect, useState } from 'react'
import { useParams, Link, useLocation, useNavigate } from 'react-router-dom'
import DOMPurify from 'dompurify'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { qText } from '../../lib/qno.js'

export default function Result() {
  const { attemptId } = useParams()
  const { t: tr } = useI18n()
  const location = useLocation()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [endMessage, setEndMessage] = useState('') // organization's after-submit message

  useEffect(() => {
    api(`/attempts/${attemptId}/result`).then(setData).catch((e) => setError(e.message))
  }, [attemptId])
  // The modal appears once, right after the submission that led here
  useEffect(() => {
    if (!location.state?.justSubmitted) return
    api('/company/end-message').then((r) => setEndMessage(r.end_message || '')).catch(() => {})
  }, [location.state])

  const endModal = endMessage ? (
    <div className="modal-backdrop" style={{ zIndex: 80 }}>
      <div className="card modal" style={{ width: 520 }}>
        <h2 style={{ marginBottom: 8, color: 'var(--success)' }}>✓ {tr('exam_submitted')}</h2>
        <div className="end-message-body" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(endMessage, { FORBID_ATTR: ['style', 'class', 'color', 'face', 'size'], FORBID_TAGS: ['font'] }) }} />
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button className="btn" onClick={() => navigate('/my', { replace: true })}>{tr('go_home')}</button>
        </div>
      </div>
    </div>
  ) : null

  if (error) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">{tr('loading')}</div>

  if (!data.released) {
    return (
      <>
        {endModal}
        <div className="page-head"><h1>{data.exam.code} — {data.exam.title}</h1></div>
        <div className="card" style={{ textAlign: 'center', padding: 40 }}>
          <h2 style={{ marginBottom: 8 }}>{data.status === 'disqualified' ? 'Exam ended' : tr('submission_received')}</h2>
          <p className="dim">{data.message}</p>
          <div className="row" style={{ justifyContent: 'center', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
            {data.feedback?.pending && <Link className="btn ghost sm" to={`/my/surveys/${data.feedback.invite_id}`}><Icon name="star" size={14} /> Give feedback on this exam</Link>}
            {data.appeal?.appeal_id
              ? <Link className="btn ghost sm" to={`/my/appeals/${data.appeal.appeal_id}`}>Your appeal · {data.appeal.appeal_decision ? { upheld: 'upheld', partly: 'partly upheld', rejected: 'not upheld' }[data.appeal.appeal_decision] : data.appeal.appeal_status === 'answered' ? 'replied' : 'open'}</Link>
              : data.appeal?.allowed
                ? <Link className="btn sm" to={`/my/appeals/new/${attemptId}`}>Appeal this result</Link>
                : null}
            <Link className="btn ghost sm" to="/my/exams">← {tr('back_to_my_exams')}</Link>
          </div>
          {data.appeal?.allowed && data.appeal.deadline && <div className="small dim" style={{ marginTop: 10 }}>You can appeal this result until {new Date(data.appeal.deadline).toLocaleDateString()}.</div>}
        </div>
        <AttemptSummary s={data.summary} released={false} />
      </>
    )
  }

  const selectedIds = (q) => Array.isArray(q.selected) ? q.selected : []

  return (
    <>
      {endModal}
      <div className="page-head">
        <div>
          <h1>{data.exam.code} — {data.exam.title}</h1>
          <div className="dim small">{tr('submitted')} {data.submitted_at ? new Date(data.submitted_at).toLocaleString() : ''}</div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {data.feedback?.pending && <Link className="btn ghost sm" to={`/my/surveys/${data.feedback.invite_id}`}><Icon name="star" size={14} /> Give feedback on this exam</Link>}
          {data.appeal?.appeal_id
            ? <Link className="btn ghost sm" to={`/my/appeals/${data.appeal.appeal_id}`}>Your appeal{data.appeal.appeal_decision ? ` · ${{ upheld: 'upheld', partly: 'partly upheld', rejected: 'not upheld' }[data.appeal.appeal_decision]}` : data.appeal.appeal_status === 'answered' ? ' · replied' : ' · open'}</Link>
            : data.appeal?.allowed
              ? <Link className="btn sm" to={`/my/appeals/new/${attemptId}`} title={data.appeal.deadline ? `Appeals close ${new Date(data.appeal.deadline).toLocaleDateString()}` : ''}>Appeal this result</Link>
              : null}
          <Link className="btn ghost sm" to="/my/exams">← {tr('my_exams')}</Link>
        </div>
      </div>
      {data.appeal?.allowed && data.appeal.deadline && (
        <div className="small dim" style={{ marginTop: -8, marginBottom: 10 }}>You can appeal this result until {new Date(data.appeal.deadline).toLocaleDateString()}.</div>
      )}

      <AttemptSummary s={data.summary} released />
      <div className="grid grid-4" style={{ marginBottom: 14 }}>
        <div className="card">
          <div className="stat-label">{tr('score')}</div>
          <div className="stat-value">{data.score}<span className="dim" style={{ fontSize: 18 }}>/{data.max_score}</span></div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('percentage')}</div>
          <div className="stat-value">{data.percent}%</div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('pass_mark')}</div>
          <div className="stat-value">{data.exam.pass_mark}%</div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('outcome')}</div>
          <div style={{ marginTop: 8 }}>
            {data.pending_marking
              ? <span className="badge amber">{tr('partial_pending')}</span>
              : data.passed
                ? <span className="badge green" style={{ fontSize: 16, padding: '6px 16px' }}>{tr('passed')}</span>
                : <span className="badge red" style={{ fontSize: 16, padding: '6px 16px' }}>{tr('not_passed')}</span>}
          </div>
        </div>
      </div>

      {data.overall_feedback && (
        <div className="card" style={{ marginBottom: 14, borderColor: 'var(--accent)' }}>
          <h2 style={{ marginBottom: 6 }}>{tr('assessor_comment')}</h2>
          <p style={{ whiteSpace: 'pre-wrap' }}>{data.overall_feedback}</p>
        </div>
      )}

      <div className="card" style={{ marginBottom: 14 }}>
        <h2 style={{ marginBottom: 10 }}>{tr('performance_by_topic')}</h2>
        {data.topics.map((t) => {
          const pct = t.max ? Math.round((t.score / t.max) * 100) : 0
          return (
            <div className="bar-row" key={t.topic}>
              <span className="small" style={{ width: 180 }}>{t.topic}{t.pending && <span className="dim"> *</span>}</span>
              <div className="bar-track">
                <div className="bar-fill" style={{
                  width: `${pct}%`,
                  background: pct >= data.exam.pass_mark ? 'var(--success)' : 'var(--error)',
                }} />
              </div>
              <span className="mono small" style={{ width: 70, textAlign: 'right' }}>{t.score}/{t.max}</span>
            </div>
          )
        })}
        {data.topics.some((t) => t.pending) &&
          <div className="muted-note" style={{ marginTop: 6 }}>{tr('pending_topics_note')}</div>}
      </div>

      {data.questions.length > 0 && <h2 style={{ margin: '18px 0 10px' }}>{tr('answer_review')}</h2>}
      {data.questions.length === 0 && (
        <div className="muted-note">{tr('answers_not_shared')}</div>
      )}
      {data.questions.map((q, i) => (
        <div className="card" key={q.id} style={{ marginBottom: 12 }}>
          {q.section_prompt && (i === 0 || data.questions[i - 1].section_prompt !== q.section_prompt) && (
            <div className="section-stem" style={{ marginBottom: 10 }}>
              <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{q.section_prompt}</p>
            </div>
          )}
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <strong>Q{q.q_label ?? i + 1}. {qText(q)}</strong>
            <span className={`badge ${q.score == null ? 'amber' : q.score >= q.marks ? 'green' : q.score > 0 ? 'blue' : 'red'}`}>
              {q.score == null ? tr('pending') : `${q.score} / ${q.marks}`}
            </span>
          </div>
          {q.options.length > 0 && q.type !== 'fib' && (
            <div style={{ marginBottom: 8 }}>
              {q.options.map((o) => {
                const chosen = selectedIds(q).includes(o.id)
                return (
                  <div key={o.id} className="small" style={{
                    padding: '6px 10px', borderRadius: 6, marginBottom: 4,
                    background: 'var(--bg)',
                    border: `1px solid ${o.is_correct ? 'var(--success)' : chosen ? 'var(--error)' : 'var(--border)'}`,
                  }}>
                    {chosen ? '● ' : '○ '}{o.label}
                    {o.is_correct ? <span className="badge green" style={{ marginLeft: 8 }}>{tr('correct')}</span> : null}
                    {chosen && !o.is_correct ? <span className="badge red" style={{ marginLeft: 8 }}>{tr('your_choice')}</span> : null}
                  </div>
                )
              })}
            </div>
          )}
          {(q.type === 'fib' || q.type === 'essay') && (
            <div className="card small answer-html" style={{ background: 'var(--bg)', marginBottom: 8 }}
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(q.body || `<span class="dim">${tr('no_answer_given')}</span>`) }} />
          )}
          {q.type === 'fib' && (
            <div className="small dim" style={{ marginBottom: 6 }}>
              {tr('accepted')} {q.options.filter((o) => o.is_correct).map((o) => o.label).join(' · ')}
            </div>
          )}
          {q.question_feedback && (
            <div className="small" style={{ color: 'var(--accent)' }}>ℹ {q.question_feedback}</div>
          )}
          {q.marker_feedback && (
            <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}><Icon name="pencil" size={14} /> {q.marker_feedback}</div>
          )}
        </div>
      ))}
    </>
  )
}

// ---- "Your attempt": a receipt the candidate can keep ----
const STATUS_LABEL = { in_progress: 'In progress', grace: 'Finalising', submitted: 'Submitted', marked: 'Marked', disqualified: 'Disqualified' }
function fmtDuration(sec) {
  if (sec == null) return '—'
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60
  return [h ? `${h} hr${h === 1 ? '' : 's'}` : null, `${m} min${m === 1 ? '' : 's'}`, `${s} sec${s === 1 ? '' : 's'}`].filter(Boolean).join(' ')
}
export function AttemptSummary({ s, released }) {
  if (!s) return null
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return '' } })()
  const when = (d) => (d ? new Date(d).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—')
  const next = s.status === 'disqualified' ? 'This attempt was ended by a disqualification.'
    : released ? 'Results released.'
    : s.release === 'none' ? 'Review not permitted: the results of this exam are communicated by the organisation.'
    : s.release === 'immediate' ? 'Results are released as soon as marking is complete.'
    : 'Results will be released after marking.'
  return (
    <div className="card attempt-receipt" style={{ marginTop: 16, marginBottom: 14, padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>Your attempt{s.attempt_no > 1 ? ` ${s.attempt_no}` : ''}</h3>
        <span className="small dim">Reference #{s.id}{s.attempt_no > 1 ? ' · reopened by staff' : ''}</span>
      </div>
      <table className="receipt-table">
        <tbody>
          <tr><th>Status</th><td><span className={`badge ${s.status === 'disqualified' ? 'red' : s.status === 'marked' ? 'green' : 'blue'}`}>{STATUS_LABEL[s.status] || s.status}</span></td></tr>
          <tr><th>Started</th><td>{when(s.started_at)}</td></tr>
          <tr><th>Completed</th><td>{when(s.completed_at)}{s.auto_submitted && <span className="small dim"> · submitted automatically when the time ended</span>}</td></tr>
          <tr><th>Duration</th><td>{fmtDuration(s.duration_sec)}</td></tr>
          <tr><th>Results</th><td>{next}</td></tr>
        </tbody>
      </table>
      {tz && <div className="small dim" style={{ padding: '8px 18px', borderTop: '1px solid var(--border)' }}>Times are shown in your device's time zone ({tz}).</div>}
    </div>
  )
}
