import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import DOMPurify from 'dompurify'
import { api, downloadFile } from '../api.js'
import { OptionsEditor } from './admin/ItemBank.jsx'
import { useI18n } from '../i18n.jsx'
import Icon from '../components/icons.jsx'
import { mainCount, qText } from '../lib/qno.js'

// Pre-delivery exam review for guests: read the paper (answers visible),
// comment per question or in general, and — with edit rights — fix questions.
function ExamReview({ exam, t, onError }) {
  const [data, setData] = useState(null)
  const [comments, setComments] = useState([])
  const [draft, setDraft] = useState({}) // question_id|'general' → text
  const [editQ, setEditQ] = useState(null) // { id, type, prompt, marks, options }

  const load = async () => {
    try {
      setData(await api(`/guest/exams/${exam.id}/questions`))
      setComments(await api(`/guest/exams/${exam.id}/comments`))
    } catch (err) { onError(err.message) }
  }
  useEffect(() => { load() }, [exam.id])

  async function postComment(questionId) {
    const key = questionId || 'general'
    const body = (draft[key] || '').trim()
    if (!body) return
    try {
      await api.post(`/guest/exams/${exam.id}/comments`, { question_id: questionId || null, body })
      setDraft((d) => ({ ...d, [key]: '' }))
      setComments(await api(`/guest/exams/${exam.id}/comments`))
    } catch (err) { onError(err.message) }
  }

  async function saveEdit(e) {
    e.preventDefault()
    try {
      await api.put(`/guest/exams/${exam.id}/questions/${editQ.id}`, {
        prompt: editQ.prompt, marks: Number(editQ.marks), options: editQ.options,
      })
      setEditQ(null); load()
    } catch (err) { onError(err.message) }
  }

  if (!data) return null
  const commentsFor = (qid) => comments.filter((c) => (c.question_id || null) === (qid || null))

  const CommentBlock = ({ qid }) => (
    <div style={{ marginTop: 8 }}>
      {commentsFor(qid).map((c) => (
        <div className="small" key={c.id} style={{ marginBottom: 4 }}>
          <strong>{c.user_name || c.role}</strong>
          <span className="dim mono" style={{ marginLeft: 6 }}>{new Date(c.created_at).toLocaleString()}</span>
          <div style={{ whiteSpace: 'pre-wrap' }}>{c.body}</div>
        </div>
      ))}
      {data.can_comment && (
        <div className="row" style={{ alignItems: 'flex-start', marginTop: 4 }}>
          <textarea rows="1" placeholder={t('review_comment_ph')} value={draft[qid || 'general'] || ''}
            onChange={(e) => setDraft((d) => ({ ...d, [qid || 'general']: e.target.value }))} />
          <button className="btn ghost sm" onClick={() => postComment(qid)}>{t('send')}</button>
        </div>
      )}
    </div>
  )

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <h2 style={{ marginBottom: 4 }}>
        <span className="mono">{data.exam.code}</span> · {t('review_questions')}
      </h2>
      <div className="small dim" style={{ marginBottom: 10 }}>
        {data.exam.title} · {mainCount(data.questions)} {t('questions_word')} · {data.exam.duration_minutes} {t('min_abbr')}
        {data.locked && <span className="badge amber" style={{ marginLeft: 8 }}>{t('review_locked_note')}</span>}
      </div>

      {data.questions.map((q, i) => (
        <div key={q.id} style={{ borderBottom: '1px solid var(--border)', padding: '10px 0' }}>
          {q.section_prompt && (i === 0 || data.questions[i - 1].section_prompt !== q.section_prompt) && (
            <div className="section-stem" style={{ marginBottom: 8 }}>
              <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{q.section_prompt}</p>
            </div>
          )}
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>Q{q.q_label ?? i + 1}. {qText(q)}</strong>
            <span style={{ whiteSpace: 'nowrap' }}>
              <span className="badge blue">{q.marks} {t('marks_word')}</span>{' '}
              {data.can_edit && q.type !== 'section' && (
                <button className="btn ghost sm" onClick={() => setEditQ({
                  id: q.id, type: q.type, prompt: q.prompt, marks: q.marks,
                  options: q.options.map((o) => ({ label: o.label, is_correct: !!o.is_correct })),
                })}>{t('edit')}</button>
              )}
            </span>
          </div>
          {q.options.length > 0 && (
            <div className="small dim" style={{ marginTop: 6 }}>
              {q.options.map((o) => (
                <span key={o.id} style={{ marginRight: 12, color: o.is_correct ? 'var(--success)' : undefined }}>
                  {o.is_correct ? '✓' : '○'} {o.label}
                </span>
              ))}
            </div>
          )}
          <CommentBlock qid={q.id} />
        </div>
      ))}

      <div style={{ marginTop: 12 }}>
        <div className="stat-label">{t('general_comments')}</div>
        <CommentBlock qid={null} />
      </div>

      {editQ && (
        <div className="modal-backdrop" onClick={() => setEditQ(null)}>
          <form className="card modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={saveEdit}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{t('edit_question_n').replace('{n}', editQ.id)}</h2>
              <button type="button" className="btn ghost sm" onClick={() => setEditQ(null)}>✕</button>
            </div>
            <div className="field"><label>{t('prompt')}</label>
              <textarea rows="3" value={editQ.prompt} required
                onChange={(e) => setEditQ({ ...editQ, prompt: e.target.value })} /></div>
            <div className="field"><label>{t('marks_label')}</label>
              <input type="number" min="1" style={{ width: 100 }} value={editQ.marks}
                onChange={(e) => setEditQ({ ...editQ, marks: e.target.value })} /></div>
            <OptionsEditor type={editQ.type} options={editQ.options}
              onChange={(options) => setEditQ({ ...editQ, options })} t={t} />
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
              <button type="button" className="btn ghost" onClick={() => setEditQ(null)}>{t('cancel')}</button>
              <button className="btn">{t('save_changes')}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}

export default function GuestPortal() {
  const { t } = useI18n()
  const [data, setData] = useState(null)
  const [results, setResults] = useState(null)
  const [attempt, setAttempt] = useState(null)
  const [report, setReport] = useState(null)
  const [reviewing, setReviewing] = useState(null) // exam being content-reviewed
  const [notes, setNotes] = useState('')
  const [noteMsg, setNoteMsg] = useState('')
  const [error, setError] = useState('')

  const [positions, setPositions] = useState(null) // client positions followed (careers add-on)
  const [talent, setTalent] = useState(null) // talent pool people shared with the guest's clients
  useEffect(() => {
    api('/guest/exams').then(setData).catch((e) => setError(e.message))
    api('/guest/positions').then(setPositions).catch(() => {})
    api('/guest/talent').then(setTalent).catch(() => {})
  }, [])

  if (error && !data) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">{t('loading')}</div>
  const perms = data.permissions

  async function openExam(x) {
    setAttempt(null); setReport(null); setError('')
    try { setResults(await api(`/guest/exams/${x.id}/results`)) }
    catch (err) { setError(err.message) }
  }
  async function openAttempt(r) {
    setError(''); setNoteMsg('')
    try {
      const a = await api(`/guest/attempts/${r.attempt_id}`)
      setAttempt(a)
      setNotes(a.attempt.reviewer_notes || '')
    } catch (err) { setError(err.message) }
  }
  async function saveNotes() {
    try {
      await api.put(`/guest/attempts/${attempt.attempt.id}/notes`, { notes })
      setNoteMsg(t('comment_saved')); setTimeout(() => setNoteMsg(''), 2500)
    } catch (err) { setError(err.message) }
  }
  async function openReport(x) {
    setError('')
    try { setReport(await api(`/guest/exams/${x.id}/report`)) }
    catch (err) { setError(err.message) }
  }

  const selectedIds = (q) => Array.isArray(q.selected) ? q.selected : []

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('guest_portal')} <span className="badge amber">{t('view_only')}</span></h1>
          {perms.expires_at && <div className="small dim">{t('access_expires')} {new Date(perms.expires_at).toLocaleString()}</div>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="card" style={{ marginBottom: 14 }}>
        <h2 style={{ marginBottom: 8 }}>{t('exams_shared')}</h2>
        {data.exams.map((x) => (
          <div className="list-item" key={x.id}>
            <span><span className="mono">{x.code}</span> {x.title}</span>
            <span style={{ whiteSpace: 'nowrap' }}>
              {!!x.review && (
                <button className="btn sm" onClick={() => { setResults(null); setReport(null); setAttempt(null); setReviewing(x) }}>
                  <Icon name="file-text" size={14} /> {t('review_questions')}
                </button>
              )}{' '}
              {perms.view_marks && <button className="btn sm" onClick={() => { setReviewing(null); openExam(x) }}>{t('marks')}</button>}{' '}
              {perms.view_report && <button className="btn ghost sm" onClick={() => { setReviewing(null); openReport(x) }}>{t('report')}</button>}
            </span>
          </div>
        ))}
        {data.exams.length === 0 && <div className="muted-note">{t('no_exams_shared')}</div>}
      </div>

      {positions?.clients?.length > 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h2 style={{ marginBottom: 8 }}>{t('gp_positions')}</h2>
          {positions.clients.map((cl) => (
            <div key={cl.client_id} style={{ marginBottom: 10 }}>
              <div className="stat-label">{cl.client_name}</div>
              {cl.positions.map((p) => (
                <div className="list-item" key={p.id}>
                  <span>{p.title}<span className="small dim"> · {[p.department, p.location].filter(Boolean).join(' · ')}{p.department || p.location ? ' · ' : ''}{p.candidate_count} {t('gp_candidates')}{p.hired_count ? ` · ${p.hired_count} ${t('gp_hired').toLowerCase()}` : ''}</span></span>
                  <Link className="btn sm" to={`/guest/positions/${p.id}`}>{t('gp_open')}</Link>
                </div>
              ))}
              {cl.positions.length === 0 && <div className="muted-note">{t('gp_none')}</div>}
            </div>
          ))}
        </div>
      )}

      {talent?.clients?.some((cl) => cl.people.length > 0) && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h2 style={{ marginBottom: 4 }}>{t('gp_talent')}</h2>
          <div className="small dim" style={{ marginBottom: 8 }}>{t('gp_talent_hint')}</div>
          {talent.clients.filter((cl) => cl.people.length > 0).map((cl) => (
            <div key={cl.client_id} style={{ marginBottom: 10 }}>
              {talent.clients.length > 1 && <div className="stat-label">{cl.client_name}</div>}
              {cl.people.map((p) => (
                <div className="list-item" key={p.id} style={{ alignItems: 'flex-start' }}>
                  <span><strong>{p.name}</strong><span className="small dim"> · {t('gp_joined')} {new Date(p.joined_at).toLocaleDateString()}{p.email ? ` · ${p.email}` : ''}{p.phone ? ` · ${p.phone}` : ''}</span></span>
                  <span className="row" style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {p.files.map((x) => <button key={x.key} className="btn ghost sm" title={x.name} onClick={() => downloadFile(`/guest/talent/${p.id}/files/${x.key}`, x.name)}><Icon name="download" size={14} /> {x.label}</button>)}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {reviewing && <ExamReview exam={reviewing} t={t} onError={setError} />}

      {results && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h2 style={{ marginBottom: 8 }}>{results.exam.code} · {t('candidate_marks')}</h2>
          <table>
            <thead><tr><th>{t('candidate')}</th><th>№</th><th>{t('status')}</th><th>{t('score')}</th>{perms.view_answers && <th></th>}</tr></thead>
            <tbody>
              {results.results.map((r) => (
                <tr key={r.attempt_id}>
                  <td>{r.candidate_name}</td>
                  <td className="mono small">{r.candidate_no}</td>
                  <td><span className={`badge ${r.status === 'marked' ? 'green' : 'amber'}`}>{t('status_' + r.status)}</span></td>
                  <td className="mono">{r.total_score != null ? `${r.total_score}/${results.max_score}` : t('pending')}</td>
                  {perms.view_answers && (
                    <td style={{ textAlign: 'right' }}>
                      <button className="btn ghost sm" onClick={() => openAttempt(r)}>{t('answers')}</button>
                    </td>
                  )}
                </tr>
              ))}
              {results.results.length === 0 && <tr><td colSpan="5" className="dim">{t('no_submissions_yet')}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {report && (
        <div className="card" style={{ marginBottom: 14 }}>
          <h2 style={{ marginBottom: 8 }}>{report.exam.code} · {t('report')}</h2>
          <div className="grid grid-4" style={{ marginBottom: 10 }}>
            <div><div className="stat-label">{t('marked')}</div><div className="stat-value">{report.marked}</div></div>
            <div><div className="stat-label">{t('average')}</div><div className="stat-value">{report.avg_percent != null ? `${report.avg_percent}%` : t('pending')}</div></div>
            <div><div className="stat-label">{t('pass_rate')}</div><div className="stat-value">{report.pass_rate != null ? `${report.pass_rate}%` : t('pending')}</div></div>
            <div><div className="stat-label">{t('pass_mark')}</div><div className="stat-value">{report.exam.pass_mark}%</div></div>
          </div>
          {['0–19%', '20–39%', '40–59%', '60–79%', '80–100%'].map((label, i) => (
            <div className="bar-row" key={label}>
              <span className="mono small" style={{ width: 70 }}>{label}</span>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${(report.distribution[i] / Math.max(1, ...report.distribution)) * 100}%` }} />
              </div>
              <span className="mono small">{report.distribution[i]}</span>
            </div>
          ))}
        </div>
      )}

      {attempt && (
        <div className="card">
          <h2 style={{ marginBottom: 8 }}>
            {attempt.attempt.candidate_name} — {attempt.attempt.exam_code}
            <span className="mono dim small" style={{ marginLeft: 8 }}>
              {attempt.attempt.total_score != null ? `${t('score_word')} ${attempt.attempt.total_score}` : t('pending_marking')}
            </span>
          </h2>
          {attempt.attempt.overall_feedback && (
            <div className="small" style={{ color: 'var(--warn)', marginBottom: 10 }}>
              <Icon name="pencil" size={14} /> {t('assessor')}: {attempt.attempt.overall_feedback}
            </div>
          )}
          {attempt.can_comment ? (
            <div className="card" style={{ background: 'var(--bg)', marginBottom: 12 }}>
              <div className="stat-label" style={{ marginBottom: 6 }}>{t('internal_comment_label')}</div>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <textarea rows="2" value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder={t('add_note_placeholder')} />
                <button className="btn ghost sm" onClick={saveNotes}>{t('save')}</button>
              </div>
              {noteMsg && <div className="small" style={{ color: 'var(--success)', marginTop: 6 }}>{noteMsg}</div>}
            </div>
          ) : attempt.attempt.reviewer_notes ? (
            <div className="small" style={{ color: 'var(--accent)', marginBottom: 10 }}>
              <Icon name="notebook" size={14} /> {t('reviewer_note')}: {attempt.attempt.reviewer_notes}
            </div>
          ) : null}
          {attempt.questions.map((q) => (
            <div key={q.id} style={{ borderBottom: '1px solid var(--border)', padding: '10px 0' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>Q{q.q_label ?? q.position}. {qText(q)}</strong>
                <span className="badge blue">{q.score != null ? `${q.score}/${q.marks}` : `—/${q.marks}`}</span>
              </div>
              {q.options.length > 0 && q.type !== 'fib' ? (
                <div className="small dim" style={{ marginTop: 6 }}>
                  {q.options.map((o) => {
                    const chosen = selectedIds(q).includes(o.id)
                    return (
                      <span key={o.id} style={{ marginRight: 12, color: o.is_correct ? 'var(--success)' : chosen ? 'var(--error)' : undefined, fontWeight: chosen ? 600 : 400 }}>
                        {chosen ? '●' : '○'} {o.label}{o.is_correct ? ' ✓' : ''}
                      </span>
                    )
                  })}
                </div>
              ) : (
                <div className="card small answer-html" style={{ background: 'var(--bg)', marginTop: 6 }}
                  dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(q.body || `<span class="dim">${t('no_answer_given')}</span>`) }} />
              )}
              {q.feedback && <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}><Icon name="pencil" size={14} /> {q.feedback}</div>}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
