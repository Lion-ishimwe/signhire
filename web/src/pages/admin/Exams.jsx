import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { TYPE_KEYS } from './ItemBank.jsx'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

const AI_TYPES = ['mcq', 'multi', 'truefalse', 'fib', 'essay']

// AI exam drafting: describe the position, get draft questions, review them,
// and save the keepers to the Item Bank. Nothing enters the bank unreviewed.
// Also used from the exam builder's Questions kebab menu — there, drafts can
// be attached straight to the exam (they are saved to the bank first, since
// exams reference bank questions).
export function AIDraftModal({ t, onClose, examId = null }) {
  const [form, setForm] = useState({
    job_title: '', description: '', count: 10, total_marks: 100,
    types: ['mcq', 'essay'], proposed: '', language: 'English',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState(null)     // generated questions
  const [keep, setKeep] = useState(new Set())  // indexes to save
  const [topics, setTopics] = useState([])
  const [topicId, setTopicId] = useState('')
  const [saved, setSaved] = useState(null)

  useEffect(() => { api('/bank/topics').then(setTopics).catch(() => {}) }, [])

  async function generate(e) {
    e.preventDefault(); setError(''); setBusy(true); setDraft(null); setSaved(null)
    try {
      const r = await api.post('/ai/generate-exam', { ...form, count: Number(form.count) })
      setDraft(r.questions)
      setKeep(new Set(r.questions.map((_, i) => i)))
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  async function saveSelected(toExam = false) {
    setError(''); setBusy(true)
    let n = 0
    try {
      for (const i of keep) {
        const q = draft[i]
        const r = await api.post('/bank/questions', { ...q, topic_id: topicId || null, tags: ['ai-draft'] })
        if (toExam && examId) await api.post(`/exams/${examId}/questions`, { question_id: r.id })
        n++
      }
      setSaved({ n, toExam })
    } catch (err) { setError(`${err.message} (${n} saved before the error)`) }
    finally { setBusy(false) }
  }

  const toggleType = (ty) => setForm((f) => ({
    ...f, types: f.types.includes(ty) ? f.types.filter((x) => x !== ty) : [...f.types, ty],
  }))

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 720, maxHeight: '88vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h2><Icon name="sparkles" size={16} /> {t('ai_draft_exam')}</h2>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>

        {!draft && (
          <form onSubmit={generate}>
            <div className="grid grid-2">
              <div className="field"><label>{t('job_title')} *</label>
                <input value={form.job_title} required autoFocus
                  onChange={(e) => setForm({ ...form, job_title: e.target.value })} /></div>
              <div className="field"><label>{t('exam_language')}</label>
                <select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
                  <option>English</option><option>French</option><option>Kinyarwanda</option>
                </select></div>
            </div>
            <div className="field"><label>{t('job_desc')}</label>
              <textarea rows="3" value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
            <div className="grid grid-2">
              <div className="field"><label>{t('num_questions')}</label>
                <input type="number" min="1" max="60" value={form.count}
                  onChange={(e) => setForm({ ...form, count: e.target.value })} /></div>
              <div className="field"><label>{t('total_marks')}</label>
                <input type="number" min="1" max="1000" value={form.total_marks}
                  onChange={(e) => setForm({ ...form, total_marks: Number(e.target.value) })} /></div>
            </div>
            <div className="field"><label>{t('type')}</label>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {AI_TYPES.map((ty) => (
                  <label key={ty} className="row small" style={{ margin: 0, fontWeight: 400, gap: 6 }}>
                    <input type="checkbox" style={{ width: 16 }} checked={form.types.includes(ty)}
                      onChange={() => toggleType(ty)} /> {t(TYPE_KEYS[ty])}
                  </label>
                ))}
              </div>
            </div>
            <div className="field"><label>{t('proposed_questions')}</label>
              <textarea rows="3" value={form.proposed} placeholder={t('proposed_questions_ph')}
                onChange={(e) => setForm({ ...form, proposed: e.target.value })} /></div>
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <button className="btn" disabled={busy || !form.types.length}>
              {busy ? t('ai_thinking') : t('generate')}
            </button>
          </form>
        )}

        {draft && (
          <>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap' }}>
              <span className="small dim">{t('ai_review_note')}</span>
              <span style={{ whiteSpace: 'nowrap' }}>
                <span className="badge blue">
                  {t('total_marks')}: {draft.reduce((s, q, i) => s + (keep.has(i) ? q.marks : 0), 0)}
                </span>{' '}
                <button className="btn ghost sm" onClick={() => { setDraft(null); setSaved(null) }}>← {t('generate')}</button>
              </span>
            </div>
            {draft.map((q, i) => (
              <div className="sub-q" key={i} style={{ opacity: keep.has(i) ? 1 : 0.45 }}>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <label className="row small" style={{ margin: 0, gap: 8, cursor: 'pointer' }}>
                    <input type="checkbox" style={{ width: 16 }} checked={keep.has(i)}
                      onChange={() => setKeep((k) => { const s = new Set(k); s.has(i) ? s.delete(i) : s.add(i); return s })} />
                    <strong>Q{i + 1}</strong>
                  </label>
                  <span>
                    <span className="badge blue">{t(TYPE_KEYS[q.type])}</span>{' '}
                    <span className="badge gray">{q.marks} {t('marks_word')}</span>{' '}
                    <span className="badge amber">{q.difficulty}</span>
                  </span>
                </div>
                <div style={{ whiteSpace: 'pre-wrap', marginBottom: 6 }}>{q.prompt}</div>
                {q.options?.length > 0 && (
                  <div className="small dim">
                    {q.options.map((o, j) => (
                      <div key={j}>{o.is_correct ? '✓' : '○'} {o.label}</div>
                    ))}
                  </div>
                )}
                {q.feedback && <div className="small dim" style={{ marginTop: 4 }}><Icon name="pencil" size={14} /> {q.feedback}</div>}
              </div>
            ))}
            <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
              <select style={{ width: 200 }} value={topicId} onChange={(e) => setTopicId(e.target.value)}>
                <option value="">{t('no_topic')}</option>
                {topics.map((tp) => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
              </select>
              {examId && (
                <button className="btn" disabled={busy || keep.size === 0 || saved != null} onClick={() => saveSelected(true)}>
                  {busy ? '…' : t('add_n_to_exam').replace('{n}', keep.size)}
                </button>
              )}
              <button className={`btn ${examId ? 'ghost' : ''}`} disabled={busy || keep.size === 0 || saved != null} onClick={() => saveSelected(false)}>
                {busy ? '…' : t('add_n_to_bank').replace('{n}', keep.size)}
              </button>
              {saved != null && (
                <span className="small" style={{ color: 'var(--success)' }}>
                  ✓ {saved.toExam
                    ? t('n_added_to_exam').replace('{n}', saved.n)
                    : <>{t('n_saved_to_bank').replace('{n}', saved.n)} — <Link to="/bank">{t('item_bank')}</Link></>}
                </span>
              )}
            </div>
            {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
          </>
        )}
      </div>
    </div>
  )
}

const hhmm = (mins) => mins == null ? ''
  : `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`

// Lifecycle derived from the window no manual close/reopen
function lifeBadge(x) {
  if (x.status === 'draft') return { label: 'draft', cls: 'gray' }
  if (x.status === 'closed') return { label: 'closed', cls: 'red' }
  const now = new Date()
  if (x.opens_at && new Date(x.opens_at) > now) return { label: 'scheduled', cls: 'blue' }
  if (x.closes_at && new Date(x.closes_at) < now) return { label: 'closed', cls: 'red' }
  return { label: 'open', cls: 'green' }
}

const shortDt = (dt) => {
  if (!dt) return null
  const d = new Date(dt)
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit' }) + ' ' +
    d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export default function Exams() {
  const { t } = useI18n()
  const [exams, setExams] = useState([])
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [form, setForm] = useState({ code: '', title: '', description: '' })
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'create' ? 'create' : 'all'
  const navigate = useNavigate()
  const [aiOn, setAiOn] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [menu, setMenu] = useState(false) // page-head kebab

  useEffect(() => {
    api('/exams').then(setExams).catch((e) => setError(e.message))
    api('/ai/status').then((s) => setAiOn(s.configured && s.enabled)).catch(() => {})
  }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menu])

  async function create(e) {
    e.preventDefault(); setError('')
    try {
      const r = await api.post('/exams', form)
      navigate(`/exams/${r.id}`) // straight into the builder
    } catch (err) { setError(err.message) }
  }

  const filtered = exams.filter((x) => {
    if (search && !(x.code + ' ' + x.title).toLowerCase().includes(search.toLowerCase())) return false
    if (statusFilter !== 'all' && lifeBadge(x).label !== statusFilter) return false
    return true
  })

  const counts = exams.reduce((acc, x) => {
    const l = lifeBadge(x).label
    acc[l] = (acc[l] || 0) + 1
    return acc
  }, {})

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('exams')}</h1>
          <div className="dim small">
            {exams.length} {exams.length === 1 ? t('exam_one') : t('exam_many')}
            {counts.open ? ` · ${t('n_open').replace('{n}', counts.open)}` : ''}
            {counts.scheduled ? ` · ${t('n_scheduled').replace('{n}', counts.scheduled)}` : ''}
            {counts.draft ? ` · ${t('n_draft').replace('{n}', counts.draft)}` : ''}
          </div>
        </div>
        <div className="row">
          {view === 'create'
            ? <button className="btn ghost sm" onClick={() => setParams({})}>← {t('all_exams')}</button>
            : <button className="btn sm" onClick={() => setParams({ view: 'create' })}>+ {t('create_new_exam')}</button>}
          <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="kebab" aria-label={t('actions')} title={t('actions')} onClick={() => setMenu((m) => !m)}>⋮</button>
            {menu && (
              <div className="kebab-menu" style={{ minWidth: 210 }}>
                {view === 'create'
                  ? <button onClick={() => { setMenu(false); setParams({}) }}><Icon name="exams" size={14} /> {t('all_exams')}</button>
                  : <button onClick={() => { setMenu(false); setParams({ view: 'create' }) }}><Icon name="edit" size={14} /> {t('create_new_exam')}</button>}
                <button onClick={() => { setMenu(false); navigate('/bank') }}><Icon name="bank" size={14} /> {t('item_bank')}</button>
                {aiOn && (
                  <>
                    <div className="sep" />
                    <button onClick={() => { setMenu(false); setAiOpen(true) }}><Icon name="sparkles" size={14} /> {t('ai_draft_exam')}</button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {aiOpen && <AIDraftModal t={t} onClose={() => setAiOpen(false)} />}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {view === 'create' ? (
        <form className="card" style={{ maxWidth: 640 }} onSubmit={create}>
          <div className="sec-head"><span className="secnum">1</span><h2>{t('create_new_exam')}</h2></div>
          <div className="grid grid-2">
            <div className="field"><label>{t('exam_code')} *</label>
              <input className="mono" value={form.code} placeholder={t('eg_code_placeholder')}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} required /></div>
            <div className="field"><label>{t('exam_title_label')} *</label>
              <input value={form.title} placeholder={t('enter_exam_title')}
                onChange={(e) => setForm({ ...form, title: e.target.value })} required /></div>
          </div>
          <div className="field"><label>{t('description_optional')}</label>
            <input value={form.description} placeholder={t('description_placeholder')}
              onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <div className="row">
            <button className="btn">{t('create_open_builder')}</button>
            <button type="button" className="btn ghost" onClick={() => setParams({})}>{t('cancel')}</button>
          </div>
        </form>
      ) : (
        <>
          <div className="card" style={{ marginBottom: 14 }}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <input style={{ flex: 2, minWidth: 200 }} placeholder={t('search_code_title')}
                value={search} onChange={(e) => setSearch(e.target.value)} />
              <select style={{ flex: 1, minWidth: 140 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">{t('all_statuses')}</option>
                <option value="open">{t('status_open')}</option>
                <option value="scheduled">{t('status_scheduled')}</option>
                <option value="draft">{t('status_draft')}</option>
                <option value="closed">{t('status_closed')}</option>
              </select>
            </div>
          </div>

          <div className="card">
            <table>
              <thead>
                <tr>
                  <th>{t('code')}</th><th>{t('exam')}</th><th>{t('window')}</th><th>{t('duration')}</th>
                  <th>{t('questions_word')}</th><th>{t('marks_label')}</th><th>{t('candidates')}</th><th>{t('status')}</th><th></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((x) => {
                  const b = lifeBadge(x)
                  return (
                    <tr key={x.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/exams/${x.id}`)}>
                      <td className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>{x.code}</td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{x.title}</div>
                        {x.description && <div className="small dim">{x.description.slice(0, 60)}{x.description.length > 60 ? '…' : ''}</div>}
                      </td>
                      <td className="small">
                        {x.opens_at
                          ? <>{shortDt(x.opens_at)}<div className="dim">→ {shortDt(x.closes_at) || t('no_close')}</div></>
                          : <span className="dim">{t('no_window')}</span>}
                      </td>
                      <td className="mono">{hhmm(x.duration_minutes)}</td>
                      <td className="mono">{x.question_count}</td>
                      <td className="mono">{x.max_score}</td>
                      <td className="mono">{x.assigned_count}</td>
                      <td><span className={`badge ${b.cls}`}>{t('status_' + b.label)}</span></td>
                      <td style={{ textAlign: 'right' }}>
                        <Link className="btn ghost sm" to={`/exams/${x.id}`} onClick={(e) => e.stopPropagation()}>{t('open')}</Link>
                      </td>
                    </tr>
                  )
                })}
                {filtered.length === 0 && (
                  <tr><td colSpan="9" className="dim">
                    {exams.length === 0 ? t('no_exams_create_hint') : t('no_exams_match')}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}
