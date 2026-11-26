import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import DOMPurify from 'dompurify'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'

// The questionnaire runner. One statement at a time; each answer saves on
// click and moves to the next statement, so closing the browser loses
// nothing. No timer, no camera, no right answers.
const PAGE_SIZE = 1
const ADVANCE_MS = 350

export default function TakeAssessment() {
  const { inviteId } = useParams()
  const { t } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [q, setQ] = useState(null)
  const [answers, setAnswers] = useState({})
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [endMessage, setEndMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const topRef = useRef(null)

  useEffect(() => {
    api(`/psychometric/my/${inviteId}`).then((d) => {
      setQ(d); setAnswers(d.responses || {})
      // resume on the first page with an unanswered statement
      const firstMissing = d.items.findIndex((it) => d.responses?.[it.id] == null)
      setPage(firstMissing === -1 ? Math.max(0, Math.ceil(d.items.length / PAGE_SIZE) - 1) : Math.floor(firstMissing / PAGE_SIZE))
    }).catch((e) => {
      if (e.status === 409) setDone(true); else setError(e.message)
    })
  }, [inviteId])

  useEffect(() => { topRef.current?.scrollIntoView({ block: 'start' }) }, [page])

  async function answer(itemId, value) {
    setAnswers((a) => ({ ...a, [itemId]: value }))
    // move on after a short beat so the selection is seen
    const idx = q.items.findIndex((it) => it.id === itemId)
    if (idx !== -1 && idx < q.items.length - 1) setTimeout(() => setPage(idx + 1), ADVANCE_MS)
    try { await api.put(`/psychometric/my/${inviteId}/answer/${itemId}`, { value }) }
    catch (e) { setError(e.message) }
  }

  async function submit() {
    if (q.items.some((it) => answers[it.id] == null)) return setError(t('answer_all_first'))
    if (!(await confirm(t('submit_assessment_confirm'), { danger: false, confirmText: t('submit') }))) return
    setBusy(true); setError('')
    try {
      await api.post(`/psychometric/my/${inviteId}/submit`)
      try { setEndMessage((await api('/company/end-message')).talent_end_message || '') } catch { /* optional */ }
      setDone(true)
    } catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }

  if (done) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 40, maxWidth: 560, margin: '40px auto' }}>
        <h2 style={{ marginBottom: 8, color: 'var(--success)' }}>✓ {t('assessment_done_title')}</h2>
        {endMessage
          ? <div className="end-message-body" style={{ textAlign: 'left' }} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(endMessage, { FORBID_ATTR: ['style', 'class', 'color', 'face', 'size'], FORBID_TAGS: ['font'] }) }} />
          : <p className="dim">{t('assessment_done_body')}</p>}
        <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
          <button className="btn" onClick={() => navigate('/my', { replace: true })}>{t('go_home')}</button>
        </div>
      </div>
    )
  }
  if (error && !q) return <div className="error-text">{error}</div>
  if (!q) return <div className="dim">{t('loading')}</div>

  const total = q.items.length
  const answered = q.items.filter((it) => answers[it.id] != null).length
  const pages = Math.ceil(total / PAGE_SIZE)
  const slice = q.items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const pageComplete = slice.every((it) => answers[it.id] != null)
  const last = page === pages - 1

  return (
    <div className="psych-runner" ref={topRef}>
      <div className="page-head">
        <div>
          <div className="small dim" style={{ marginBottom: 4 }}><Link to="/my/assessments">← {t('my_assessments')}</Link></div>
          <h1>{q.title}</h1>
          <div className="dim small">{t('psych_candidate_hint')}</div>
        </div>
        <div className="psych-progress">
          <div className="small dim mono">{t('answered_of').replace('{a}', answered).replace('{n}', total)}</div>
          <div className="psych-progress-bar"><div style={{ width: `${total ? (answered / total) * 100 : 0}%` }} /></div>
        </div>
      </div>

      {page === 0 && q.intro && <div className="card" style={{ marginBottom: 14, whiteSpace: 'pre-wrap' }}>{q.intro}</div>}

      {slice.map((it, i) => {
        const n = page * PAGE_SIZE + i + 1
        return (
          <div className={`card psych-item${answers[it.id] != null ? ' answered' : ''}`} key={it.id}>
            <div className="psych-item-text"><span className="dim mono" style={{ marginRight: 10 }}>{n}.</span>{it.prompt}</div>
            <div className="likert" role="radiogroup" aria-label={it.prompt}>
              {q.scale_labels.map((label, k) => {
                const v = k + 1
                const on = answers[it.id] === v
                return (
                  <button type="button" key={v} className={`likert-opt${on ? ' on' : ''}`} role="radio" aria-checked={on}
                    onClick={() => answer(it.id, v)}>
                    <span className="likert-dot" />
                    <span className="likert-label">{label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}

      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {last && answered < total && (
        <div className="muted-note" style={{ marginBottom: 10 }}>
          {t('answer_all_first')}{' '}
          <button className="btn ghost sm" onClick={() => setPage(q.items.findIndex((it) => answers[it.id] == null))}>
            {t('go_to_unanswered')}
          </button>
        </div>
      )}

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <button className="btn ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>← {t('prev')}</button>
        <span className="small dim mono">{page + 1} / {pages}</span>
        {last
          ? <button className="btn" disabled={busy || answered < total} onClick={submit}>{t('submit_assessment')}</button>
          : <button className="btn ghost" disabled={!pageComplete} onClick={() => setPage((p) => p + 1)}>{t('next')} →</button>}
      </div>
    </div>
  )
}
