import { useEffect, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import DOMPurify from 'dompurify'
import { api } from '../../api.js'
import { TYPE_KEYS } from '../admin/ItemBank.jsx'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { qText } from '../../lib/qno.js'

// A code answer: the program as written, and the automatic test results it earned
function CodeAnswer({ q, t }) {
  const cfg = typeof q.code_config === 'string' ? JSON.parse(q.code_config || 'null') : q.code_config
  const res = typeof q.code_results === 'string' ? JSON.parse(q.code_results || 'null') : q.code_results
  const lang = { python: 'Python 3', javascript: 'JavaScript', sql: 'SQL' }[cfg?.language] || cfg?.language || 'Code'
  return (
    <div style={{ marginBottom: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <span className="badge gray">{lang}</span>
        {res
          ? <span className={`badge ${res.passed === res.total ? 'green' : res.passed > 0 ? 'amber' : 'red'}`}>{res.passed}/{res.total} tests passed · auto mark {res.score}/{q.marks}</span>
          : <span className="badge gray">Tests never run · auto mark 0</span>}
      </div>
      <pre className="code-answer">{q.body || <span className="dim">{t('no_answer_given')}</span>}</pre>
      {res?.results?.length > 0 && (
        <div className="small" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {res.results.map((r) => (
            <span key={r.index} className={`badge ${r.passed ? 'green' : 'red'}`} title={r.error || ''}>{r.passed ? '✓' : '✕'} {r.name}{r.hidden ? ' (hidden)' : ''}</span>
          ))}
        </div>
      )}
    </div>
  )
}

export default function MarkAttempt() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t } = useI18n()
  const [data, setData] = useState(null)
  const [scores, setScores] = useState({})
  const [overall, setOverall] = useState('')
  const [objComments, setObjComments] = useState({})
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [viewing, setViewing] = useState(null) // violation whose snapshot is open in the modal
  const [aiOn, setAiOn] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)

  useEffect(() => {
    api('/ai/status').then((s) => setAiOn(s.configured && s.enabled)).catch(() => {})
  }, [])

  async function aiSuggest() {
    setError(''); setAiBusy(true)
    try { await api.post(`/ai/mark/${id}`); await load() }
    catch (err) { setError(err.message) }
    finally { setAiBusy(false) }
  }

  const load = () => api(`/marking/attempts/${id}`).then((d) => {
    setData(d)
    const s = {}
    d.questions.filter((q) => q.type === 'essay' || q.type === 'code').forEach((q) => {
      s[q.id] = { score: q.score ?? '', feedback: q.feedback ?? '' }
    })
    setScores(s)
    setOverall(d.attempt.overall_feedback || '')
    setNotes(d.attempt.reviewer_notes || '')
    const oc = {}
    d.questions.filter((q) => q.type !== 'essay' && q.type !== 'code').forEach((q) => { oc[q.id] = q.feedback ?? '' })
    setObjComments(oc)
  }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [id])

  if (error && !data) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">{t('loading')}</div>
  const { attempt, questions, violations } = data
  // Code answers are marked automatically (tests passed) but, like essays, an assessor can override the mark
  const essays = questions.filter((q) => q.type === 'essay' || q.type === 'code')
  const objective = questions.filter((q) => q.type !== 'essay' && q.type !== 'code')
  const selectedIds = (q) => Array.isArray(q.selected) ? q.selected : []

  async function saveScore(qid) {
    const s = scores[qid]
    if (!s || s.score === '') return
    await api.put(`/marking/attempts/${id}/answers/${qid}`, { score: Number(s.score), feedback: s.feedback })
  }

  async function saveObjComment(qid) {
    await api.put(`/marking/attempts/${id}/answers/${qid}`, { feedback: objComments[qid] ?? '' })
  }

  async function saveOverall() {
    await api.put(`/marking/attempts/${id}/feedback`, { feedback: overall })
  }

  async function saveNotes() {
    await api.put(`/marking/attempts/${id}/notes`, { notes })
  }

  // Approve: scores a person typed are saved first, every other written answer takes the AI's mark
  async function approveAi() {
    setError('')
    try {
      for (const q of essays) if (scores[q.id]?.score !== '' && scores[q.id]?.score != null) await saveScore(q.id)
      await saveOverall(); await saveNotes()
      await api.post(`/marking/attempts/${id}/approve-ai`)
      navigate('/monitor/marking')
    } catch (e) { setError(e.message) }
  }

  async function finalize() {
    for (const q of essays) await saveScore(q.id)
    for (const q of objective) if ((objComments[q.id] ?? '') !== (q.feedback ?? '')) await saveObjComment(q.id)
    await saveOverall()
    await saveNotes()
    await api.post(`/marking/attempts/${id}/finalize`)
    navigate('/monitor/marking')
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('marking')} {attempt.candidate_name}</h1>
          <div className="dim small mono">
            {attempt.exam_code} · {attempt.exam_title} · {t('attempt_word')} #{attempt.id}
            {attempt.auto_score != null && <> · {t('auto_score')} {attempt.auto_score}</>}
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {attempt.status !== 'marked' && essays.length > 0 && essays.every((q) => q.type !== 'essay' || q.ai_score != null) && (
            <button className="btn" title="Every written answer takes the AI's mark unless you typed one; results are released" onClick={approveAi}>
              <Icon name="sparkles" size={14} /> Approve AI marks & release
            </button>
          )}
          <button className="btn success" onClick={finalize}>
            {attempt.status === 'marked' ? t('save_refinalize') : t('save_all_finalize')}
          </button>
        </div>
      </div>
      {(attempt.ai_marked_at || attempt.ai_auto_error || attempt.marks_approved_at) && (
        <div className="small dim" style={{ marginBottom: 10 }}>
          {attempt.ai_marked_at && <><Icon name="sparkles" size={14} /> AI marked automatically on {new Date(attempt.ai_marked_at).toLocaleString()}. </>}
          {attempt.ai_auto_error && <span style={{ color: 'var(--error)' }}>Automatic AI marking failed: {attempt.ai_auto_error}. </span>}
          {attempt.marks_approved_at && <>✓ Marks approved by {attempt.marks_approved_by_name || 'an assessor'} on {new Date(attempt.marks_approved_at).toLocaleString()}.</>}
        </div>
      )}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {data.messages?.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h2 style={{ marginBottom: 8 }}>✉ Messages from staff ({data.messages.length})</h2>
          {data.messages.map((m) => (
            <div key={m.id} className="row" style={{ justifyContent: 'space-between', gap: 10, borderBottom: '1px solid var(--border)', padding: '6px 0' }}>
              <span className="small">{m.body} <span className="dim">· {m.from}{m.to_all ? ' · to everyone' : ''}</span></span>
              <span className="row small" style={{ gap: 8, whiteSpace: 'nowrap' }}>
                <span className={`badge ${m.state === 'ok' ? 'green' : m.state === 'shown' || m.state === 'dismissed' ? 'amber' : 'gray'}`}>{m.state === 'ok' ? '✓ OK pressed' : m.state === 'dismissed' ? 'Closed by itself' : m.state === 'shown' ? 'Shown' : 'Not delivered'}</span>
                <span className="dim mono">{new Date(m.at).toLocaleString()}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {violations.length > 0 && (
        <div className="card" style={{ marginBottom: 16, borderColor: 'var(--error)' }}>
          <h2 style={{ color: 'var(--error)', marginBottom: 8 }}><Icon name="alert" size={16} /> {t('n_violations').replace('{n}', violations.length)}</h2>
          {violations.map((v, i) => (
            <div key={i} style={{ borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small"><span className="badge red">{t('violation_' + v.type) === 'violation_' + v.type ? v.type : t('violation_' + v.type)}</span> {v.detail}</span>
                <span className="dim mono small">{new Date(v.occurred_at).toLocaleString()}</span>
              </div>
              {v.snapshot || v.snapshot_camera
                ? (
                  <div className="row" style={{ alignItems: 'flex-start', gap: 8 }}>
                    {v.snapshot && (
                      <img
                        className="snap" src={v.snapshot} alt={t('snapshot_alt')}
                        style={{ cursor: 'zoom-in' }}
                        title={t('inspect_snapshot')}
                        onClick={() => setViewing(v)}
                      />
                    )}
                    {v.snapshot_camera && (
                      <img
                        className="snap" src={v.snapshot_camera} alt={t('camera_word')}
                        style={{ cursor: 'zoom-in', maxWidth: 160 }}
                        title={`${t('camera_word')}`}
                        onClick={() => setViewing({ ...v, snapshot: v.snapshot_camera })}
                      />
                    )}
                  </div>
                )
                : <div className="small dim" style={{ marginTop: 4 }}>{t('no_snapshot')}</div>}
            </div>
          ))}
        </div>
      )}

      {essays.length > 0 && (
        <div className="row" style={{ justifyContent: 'space-between', margin: '4px 0 10px' }}>
          <h2>{t('written_answers')}</h2>
          {aiOn && attempt.status !== 'marked' && (
            <button className="btn ghost sm" disabled={aiBusy} onClick={aiSuggest}>
              {aiBusy ? t('ai_thinking') : `${t('ai_suggest_marks')}`}
            </button>
          )}
        </div>
      )}
      {essays.map((q) => (
        <div className="card" key={q.id} style={{ marginBottom: 14 }}>
          {q.section_prompt && (
            <div className="section-stem" style={{ marginBottom: 10 }}>
              <div className="stat-label">{t(q.section_kind === 'essay' ? 'question_stem' : 'type_section')}</div>
              <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{q.section_prompt}</p>
            </div>
          )}
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <strong>Q{q.q_label ?? q.position}. {qText(q)}</strong>
            <span className="badge blue">{t('n_marks').replace('{n}', q.marks)}</span>
          </div>
          {q.type === 'code' ? <CodeAnswer q={q} t={t} /> : (
            <div className="card answer-html" style={{ background: 'var(--bg)', marginBottom: 10 }}
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(q.body || `<span class="dim">${t('no_answer_given')}</span>`) }} />
          )}
          {q.ai_score != null && (
            <div className="ai-suggestion">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small">
                  <Icon name="sparkles" size={14} /> <strong>{t('ai_suggestion')}: {q.ai_score} / {q.marks}</strong>
                  <span className="dim" style={{ marginLeft: 8 }}>{q.ai_feedback}</span>
                </span>
                <button className="btn ghost sm" onClick={() =>
                  setScores({ ...scores, [q.id]: { score: q.ai_score, feedback: q.ai_feedback || '' } })}>
                  {t('use_suggestion')}
                </button>
              </div>
              <div className="small dim" style={{ marginTop: 4 }}>{t('ai_approval_note')}</div>
            </div>
          )}
          <div className="row">
            <input
              type="number" min="0" max={q.marks} style={{ width: 90 }}
              placeholder={t('score')}
              value={scores[q.id]?.score ?? ''}
              onChange={(e) => setScores({ ...scores, [q.id]: { ...scores[q.id], score: e.target.value } })}
            />
            <span className="dim mono">/ {q.marks}</span>
            <input
              placeholder={t('feedback_optional')}
              value={scores[q.id]?.feedback ?? ''}
              onChange={(e) => setScores({ ...scores, [q.id]: { ...scores[q.id], feedback: e.target.value } })}
            />
            <button className="btn ghost sm" onClick={() => saveScore(q.id)}>{t('save')}</button>
          </div>
        </div>
      ))}

      <h2 style={{ margin: '18px 0 10px' }}>{t('auto_scored')}</h2>
      {objective.map((q) => (
        <div className="card" key={q.id} style={{ marginBottom: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <span><span className="mono dim">Q{q.q_label ?? q.position}.</span> {qText(q)} <span className="badge blue">{t(TYPE_KEYS[q.type])}</span></span>
            <span className={`badge ${q.score == null ? 'gray' : q.score >= q.marks ? 'green' : q.score > 0 ? 'blue' : 'red'}`}>
              {q.score == null ? t('not_scored') : `${q.score} / ${q.marks}`}
            </span>
          </div>
          {q.type === 'fib'
            ? (
              <div className="small dim">
                {t('answer_label')} <span className="mono" style={{ color: 'var(--text)' }}>{q.body || t('no_answer')}</span>
                {' '}· {t('accepted')} {q.options.filter((o) => o.is_correct).map((o) => o.label).join(' · ')}
              </div>
            )
            : (
              <div className="small dim">
                {q.options.map((o) => {
                  const chosen = selectedIds(q).includes(o.id)
                  return (
                    <span key={o.id} style={{
                      marginRight: 12,
                      color: o.is_correct ? 'var(--success)' : chosen ? 'var(--error)' : undefined,
                      fontWeight: chosen ? 600 : 400,
                    }}>
                      {chosen ? '●' : '○'} {o.label}{o.is_correct ? ' ✓' : ''}
                    </span>
                  )
                })}
              </div>
            )}
          <div className="row" style={{ marginTop: 8 }}>
            <input
              placeholder={t('comment_optional')}
              value={objComments[q.id] ?? ''}
              onChange={(e) => setObjComments({ ...objComments, [q.id]: e.target.value })}
            />
            <button className="btn ghost sm" onClick={() => saveObjComment(q.id)}>{t('save')}</button>
          </div>
        </div>
      ))}

      <div className="card" style={{ marginTop: 16 }}>
        <h2 style={{ marginBottom: 8 }}>{t('overall_comment')}</h2>
        <div className="muted-note" style={{ marginBottom: 8 }}>
          {t('overall_comment_note')}
        </div>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <textarea rows="2" value={overall} placeholder={t('overall_placeholder')}
            onChange={(e) => setOverall(e.target.value)} />
          <button className="btn ghost sm" onClick={saveOverall}>{t('save')}</button>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h2 style={{ marginBottom: 8 }}>{t('internal_notes')}</h2>
        <div className="muted-note" style={{ marginBottom: 8 }}>
          {t('internal_notes_note')} <strong>{t('never_shown_candidate')}</strong>.
        </div>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <textarea rows="2" value={notes} placeholder={t('notes_placeholder')}
            onChange={(e) => setNotes(e.target.value)} />
          <button className="btn ghost sm" onClick={saveNotes}>{t('save')}</button>
        </div>
      </div>

      {viewing && (
        <div className="modal-backdrop" onClick={() => setViewing(null)}>
          <div
            className="card"
            style={{ maxWidth: '88vw', maxHeight: '92vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <div>
                <h2>
                  <span className="badge red">{t('violation_' + viewing.type) === 'violation_' + viewing.type ? viewing.type : t('violation_' + viewing.type)}</span>{' '}
                  {t('screen_at_violation')}
                </h2>
                <div className="small dim" style={{ marginTop: 4 }}>
                  {viewing.detail} · {new Date(viewing.occurred_at).toLocaleString()} · {t('candidate_lc')} {attempt.candidate_name}
                </div>
              </div>
              <button className="btn ghost sm" onClick={() => setViewing(null)}>✕ {t('close')}</button>
            </div>
            <img
              src={viewing.snapshot}
              alt={t('snapshot_alt')}
              style={{ maxWidth: '84vw', maxHeight: '74vh', display: 'block', borderRadius: 10, border: '1px solid var(--border)' }}
            />
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              <a className="btn ghost sm" href={viewing.snapshot} download={`violation-${attempt.id}-${viewing.id || ''}.jpg`}>
                <Icon name="download" size={14} /> {t('download_image')}
              </a>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
