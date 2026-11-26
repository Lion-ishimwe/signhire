import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, auth, homeFor } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'

// The survey runner: one question per screen, answers saved as they are
// given, Previous and Next always available, submit at the end. With
// `view` the same layout shows a completed survey read-only.
const ADVANCE_MS = 320

export default function TakeSurvey({ view = false }) {
  const { inviteId } = useParams()
  const { t } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [q, setQ] = useState(null)
  const [answers, setAnswers] = useState({})
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null) // { thanks_message }
  const [busy, setBusy] = useState(false)
  const topRef = useRef(null)
  const home = homeFor(auth.user)

  useEffect(() => {
    api(view ? `/surveys/my/${inviteId}/view` : `/surveys/my/${inviteId}`).then((d) => {
      setQ(d); setAnswers(d.answers || {})
      if (!view) {
        // First open starts at the beginning (intro and section titles);
        // a resume jumps to the first unanswered question
        const started = Object.keys(d.answers || {}).length > 0
        const firstMissing = d.questions.findIndex((it) => it.type !== 'section' && d.answers?.[it.id] == null)
        setPage(!started || firstMissing === -1 ? 0 : firstMissing)
      }
    }).catch((e) => {
      if (e.status === 409 && !view) setDone({ already: true }); else setError(e.message)
    })
  }, [inviteId, view])
  useEffect(() => { topRef.current?.scrollIntoView({ block: 'start' }) }, [page])

  async function save(item, value, advance) {
    setAnswers((a) => ({ ...a, [item.id]: value }))
    if (advance && page < q.questions.length - 1) setTimeout(() => setPage((p) => p + 1), ADVANCE_MS)
    try { await api.put(`/surveys/my/${inviteId}/answer/${item.id}`, { value }) }
    catch (e) { setError(e.message) }
  }

  const answered = (it) => { const v = answers[it.id]; return !(v == null || v === '' || (Array.isArray(v) && !v.length)) }
  const items = q ? q.questions.filter((it) => it.type !== 'section') : []
  const missing = items.filter((it) => it.required && !answered(it))

  async function submit() {
    if (missing.length) { setPage(q.questions.findIndex((it) => it.id === missing[0].id)); return setError(t('sv_required_left').replace('{n}', missing.length)) }
    if (!(await confirm(t('sv_submit_confirm'), { danger: false, confirmText: t('submit') }))) return
    setBusy(true); setError('')
    try { const r = await api.post(`/surveys/my/${inviteId}/submit`); setDone(r) }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  if (done) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 40, maxWidth: 560, margin: '40px auto' }}>
        <h2 style={{ marginBottom: 8, color: 'var(--success)' }}>✓ {t('assessment_done_title')}</h2>
        <p className="dim" style={{ whiteSpace: 'pre-wrap' }}>{done.already ? t('sv_already_done') : (done.thanks_message || t('sv_thanks_default'))}</p>
        <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
          <button className="btn" onClick={() => navigate(home, { replace: true })}>{t('go_home')}</button>
        </div>
      </div>
    )
  }
  if (error && !q) return <div className="error-text">{error}</div>
  if (!q) return <div className="dim">{t('loading')}</div>

  // ----- read-only view of a completed survey -----
  if (view) {
    let n = 0
    return (
      <div className="psych-runner">
        <div className="page-head">
          <div>
            <div className="small dim" style={{ marginBottom: 4 }}><Link to="/my/surveys">← {t('my_surveys')}</Link></div>
            <h1>{q.title}</h1>
            <div className="dim small">{t('submitted')} {new Date(q.submitted_at).toLocaleString()}</div>
          </div>
        </div>
        {q.anonymous && <div className="card muted-note" style={{ marginBottom: 12 }}>{t('sv_anonymous_view_note')}</div>}
        {q.questions.map((it) => {
          if (it.type === 'section') return <h2 key={it.id} style={{ margin: '16px 0 8px' }}>{it.prompt}</h2>
          n++
          return (
            <div className="card sv-q" key={it.id}>
              <div className="sv-q-text"><span className="dim mono" style={{ marginRight: 8 }}>{n}.</span>{it.prompt}</div>
              {!q.anonymous && <div className="sv-answer-view">{formatAnswer(it, answers[it.id], t)}</div>}
            </div>
          )
        })}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}><Link className="btn ghost" to="/my/surveys">{t('close')}</Link></div>
      </div>
    )
  }

  // ----- runner -----
  const total = items.length
  const doneCount = items.filter(answered).length
  const it = q.questions[page]
  const last = page === q.questions.length - 1
  const number = it.type === 'section' ? null : items.indexOf(it) + 1

  return (
    <div className="psych-runner" ref={topRef}>
      <div className="page-head">
        <div>
          <div className="small dim" style={{ marginBottom: 4 }}><Link to="/my/surveys">← {t('my_surveys')}</Link></div>
          <h1>{q.title}</h1>
          <div className="dim small">{q.anonymous ? t('sv_runner_anon') : t('sv_runner_ident')}</div>
        </div>
        <div className="psych-progress">
          <div className="small dim mono">{t('answered_of').replace('{a}', doneCount).replace('{n}', total)}</div>
          <div className="psych-progress-bar"><div style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} /></div>
        </div>
      </div>

      {page === 0 && q.intro && <div className="card" style={{ marginBottom: 14, whiteSpace: 'pre-wrap' }}>{q.intro}</div>}

      <div className={`card psych-item${it.type !== 'section' && answered(it) ? ' answered' : ''}`} key={it.id}>
        {it.type === 'section' ? (
          <>
            <div className="stat-label" style={{ marginBottom: 6 }}>{t('sv_type_section')}</div>
            <div className="psych-item-text" style={{ marginBottom: 6 }}>{it.prompt}</div>
            {it.help && <div className="dim" style={{ whiteSpace: 'pre-wrap' }}>{it.help}</div>}
          </>
        ) : (
          <>
            <div className="psych-item-text"><span className="dim mono" style={{ marginRight: 10 }}>{number}.</span>{it.prompt}{it.required && <span className="sv-req">*</span>}</div>
            {it.help && <div className="small dim" style={{ marginTop: -10, marginBottom: 14 }}>{it.help}</div>}
            <Answer it={it} value={answers[it.id]} t={t} onChange={(v, advance) => save(it, v, advance)} />
          </>
        )}
      </div>

      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {last && missing.length > 0 && (
        <div className="muted-note" style={{ marginBottom: 10 }}>
          {t('sv_required_left').replace('{n}', missing.length)}{' '}
          <button className="btn ghost sm" onClick={() => setPage(q.questions.findIndex((x) => x.id === missing[0].id))}>{t('sv_go_to_missing')}</button>
        </div>
      )}
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <button className="btn ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>← {t('prev')}</button>
        <span className="small dim mono">{page + 1} / {q.questions.length}</span>
        {last
          ? <button className="btn" disabled={busy} onClick={submit}>{t('sv_submit')}</button>
          : <button className="btn ghost" disabled={it.type !== 'section' && it.required && !answered(it)} onClick={() => setPage((p) => p + 1)}>{it.type !== 'section' && !it.required && !answered(it) ? t('sv_skip') : t('next')} →</button>}
      </div>
    </div>
  )
}

function Answer({ it, value, t, onChange }) {
  if (it.type === 'single') {
    return (
      <div className="sv-choices" role="radiogroup">
        {it.options.map((o) => (
          <button type="button" key={o.id} className={`sv-choice${value === o.id ? ' on' : ''}`} role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id, true)}>
            <span className="sv-choice-dot" /> {o.label}
          </button>
        ))}
      </div>
    )
  }
  if (it.type === 'multi') {
    const set = new Set(Array.isArray(value) ? value : [])
    return (
      <div className="sv-choices">
        {it.options.map((o) => (
          <button type="button" key={o.id} className={`sv-choice square${set.has(o.id) ? ' on' : ''}`} role="checkbox" aria-checked={set.has(o.id)}
            onClick={() => { const n = new Set(set); n.has(o.id) ? n.delete(o.id) : n.add(o.id); onChange([...n], false) }}>
            <span className="sv-choice-dot" /> {o.label}
          </button>
        ))}
        <div className="small dim">{t('sv_multi_hint')}</div>
      </div>
    )
  }
  if (it.type === 'yesno') {
    return (
      <div className="likert" role="radiogroup">
        {['yes', 'no'].map((v) => (
          <button type="button" key={v} className={`likert-opt${value === v ? ' on' : ''}`} role="radio" aria-checked={value === v} onClick={() => onChange(v, true)}>
            <span className="likert-dot" /><span className="likert-label">{t(v === 'yes' ? 'sv_yes' : 'sv_no')}</span>
          </button>
        ))}
      </div>
    )
  }
  if (it.type === 'scale') {
    const vals = []
    for (let v = it.scale_min; v <= it.scale_max; v++) vals.push(v)
    return (
      <>
        <div className="likert" role="radiogroup">
          {vals.map((v) => (
            <button type="button" key={v} className={`likert-opt${value === v ? ' on' : ''}`} role="radio" aria-checked={value === v} onClick={() => onChange(v, true)}>
              <span className="likert-label" style={{ fontSize: 15, fontWeight: 700 }}>{v}</span>
            </button>
          ))}
        </div>
        <div className="row small dim" style={{ justifyContent: 'space-between', marginTop: 6 }}><span>{it.scale_low}</span><span>{it.scale_high}</span></div>
      </>
    )
  }
  return <TextAnswer it={it} value={value} t={t} onChange={onChange} />
}

function TextAnswer({ it, value, t, onChange }) {
  const [v, setV] = useState(value || '')
  useEffect(() => { setV(value || '') }, [it.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => { if ((v || '') !== (value || '')) onChange(v.trim() ? v : null, false) }
  return it.type === 'text'
    ? <input value={v} maxLength={500} placeholder={t('sv_your_answer')} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
    : <textarea rows="5" value={v} maxLength={5000} placeholder={t('sv_your_answer')} onChange={(e) => setV(e.target.value)} onBlur={commit} />
}

function formatAnswer(it, v, t) {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return <span className="dim">{t('sv_no_answer')}</span>
  if (it.type === 'single') return it.options.find((o) => o.id === v)?.label || ''
  if (it.type === 'multi') return it.options.filter((o) => v.includes(o.id)).map((o) => o.label).join(', ')
  if (it.type === 'yesno') return t(v === 'yes' ? 'sv_yes' : 'sv_no')
  if (it.type === 'scale') return `${v} / ${it.scale_max}`
  return <span style={{ whiteSpace: 'pre-wrap' }}>{String(v)}</span>
}
