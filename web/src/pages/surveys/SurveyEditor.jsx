import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { SurveyStatus } from './Surveys.jsx'
import SurveyResults from './SurveyResults.jsx'

export const TYPE_KEYS = { single: 'sv_type_single', multi: 'sv_type_multi', scale: 'sv_type_scale', yesno: 'sv_type_yesno', text: 'sv_type_text', longtext: 'sv_type_longtext', section: 'sv_type_section' }

// One survey: questions, settings, the invitation email, the recipients and
// the results. Questions freeze once anyone has started answering.
export default function SurveyEditor({ platform = false }) {
  const { id } = useParams()
  const { t } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const base = platform ? '/super/surveys' : '/surveys'
  const [s, setS] = useState(null)
  const [invites, setInvites] = useState([])
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [menu, setMenu] = useState(false)
  const tab = params.get('tab') || 'questions'
  const setTab = (x) => setParams({ tab: x })

  const load = async () => {
    try {
      const [ss, vv] = await Promise.all([api(`/surveys/${id}`), api(`/surveys/${id}/invites`)])
      setS(ss); setInvites(vv)
    } catch (e) { setError(e.message) }
  }
  useEffect(() => { load() }, [id])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menu])

  const flash = (m) => { setMsg(m); setError(''); setTimeout(() => setMsg(''), 3500) }
  const run = async (fn, okMsg) => {
    setError('')
    try { const r = await fn(); if (okMsg) flash(okMsg); await load(); return r } catch (e) { setError(e.message) }
  }
  const setStatus = (status) => run(() => api.put(`/surveys/${id}`, { status }))

  if (error && !s) return <div className="error-text">{error}</div>
  if (!s) return <div className="dim">{t('loading')}</div>

  const canManage = !!s.can_manage
  const canEdit = canManage && !s.locked
  const qCount = s.questions.filter((q) => q.type !== 'section').length

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small dim" style={{ marginBottom: 4 }}><Link to={platform ? '/super?tab=Surveys' : '/surveys'}>← {t('surveys')}</Link></div>
          <h1 className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {s.title} {s.is_template ? <span className="badge blue">{t('sv_template')}</span> : <SurveyStatus s={s} t={t} />}
            {s.is_template && <span className="badge gray">{t(`sv_scope_${s.scope}`)}</span>}
            {s.anonymous ? <span className="badge blue">{t('sv_anonymous')}</span> : <span className="badge gray">{t('sv_identified')}</span>}
          </h1>
          <div className="dim small">
            {s.is_template
              ? <>{qCount} {t('sv_questions_word')} · {t('sv_template_editor_hint')}</>
              : <>{qCount} {t('sv_questions_word')} · {s.invite_count} {t('sv_sent_word')} · {s.submitted_count} {t('sv_answered_word')}
                {s.closes_at && <> · {t('sv_closes_on')} {new Date(s.closes_at).toLocaleDateString()}</>}</>}
          </div>
        </div>
        {canManage && (
          <div className="row" style={{ gap: 8 }}>
            {!s.is_template && s.status !== 'archived' && !(s.status === 'closed') && <button className="btn" onClick={() => setTab('recipients')}><Icon name="mail" size={14} /> {t('sv_send')}</button>}
            <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
              <button className="kebab" title={t('actions')} onClick={() => setMenu((m) => !m)}>⋮</button>
              {menu && (
                <div className="kebab-menu" style={{ minWidth: 230 }}>
                  {!s.is_template && s.status === 'draft' && <button disabled={!qCount} onClick={() => { setMenu(false); setStatus('open') }}><Icon name="check" size={14} /> {t('sv_open_survey')}</button>}
                  {!s.is_template && s.status === 'open' && <button onClick={() => { setMenu(false); setStatus('closed') }}><Icon name="lock" size={14} /> {t('sv_close')}</button>}
                  {!s.is_template && s.status === 'closed' && <button onClick={() => { setMenu(false); setStatus('open') }}><Icon name="check" size={14} /> {t('sv_reopen')}</button>}
                  <button onClick={() => { setMenu(false); run(async () => { const r = await api.post(`/surveys/${id}/duplicate`); navigate(`${base}/${r.id}`) }) }}><Icon name="copy" size={14} /> {t('sv_duplicate')}</button>
                  {s.submitted_count > 0 && <button onClick={() => { setMenu(false); downloadFile(`/surveys/${id}/results.xlsx`, `survey-${id}-results.xlsx`).catch((e) => setError(e.message)) }}><Icon name="download" size={14} /> {t('sv_export_xlsx')}</button>}
                  {!s.is_template && (s.status !== 'archived'
                    ? <button onClick={() => { setMenu(false); setStatus('archived') }}><Icon name="folder" size={14} /> {t('archive')}</button>
                    : <button onClick={() => { setMenu(false); setStatus(s.sent_at ? 'closed' : 'draft') }}><Icon name="folder" size={14} /> {t('restore_draft')}</button>)}
                  <div className="sep" />
                  <button className="danger" onClick={async () => { setMenu(false); if (await confirm(s.is_template ? t('sv_delete_template_confirm') : t('sv_delete_confirm'), { danger: true })) { try { await api.delete(`/surveys/${id}`); navigate(platform ? '/super?tab=Surveys' : '/surveys') } catch (e) { setError(e.message) } } }}>
                    <Icon name="trash" size={14} /> {t('delete')}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {msg && <div className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>{msg}</div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="tabs">
        <button className={tab === 'questions' ? 'active' : ''} onClick={() => setTab('questions')}>{t('sv_questions')} ({qCount})</button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>{t('settings')}</button>
        {!s.is_template && <button className={tab === 'email' ? 'active' : ''} onClick={() => setTab('email')}>{t('sv_email')}</button>}
        {!s.is_template && <button className={tab === 'recipients' ? 'active' : ''} onClick={() => setTab('recipients')}>{t('sv_recipients')} ({invites.length})</button>}
        {!s.is_template && <button className={tab === 'results' ? 'active' : ''} onClick={() => setTab('results')}>{t('sv_results')} ({s.submitted_count})</button>}
      </div>

      {tab === 'questions' && <QuestionsTab t={t} s={s} canEdit={canEdit} canManage={canManage} run={run} platform={platform} />}
      {tab === 'settings' && <SettingsTab t={t} s={s} canManage={canManage} run={run} platform={platform} />}
      {tab === 'email' && !s.is_template && <EmailTab t={t} s={s} canManage={canManage} run={run} />}
      {tab === 'recipients' && !s.is_template && <RecipientsTab t={t} s={s} invites={invites} canManage={canManage} run={run} confirm={confirm} platform={platform} />}
      {tab === 'results' && !s.is_template && <SurveyResults t={t} surveyId={s.id} anonymous={s.anonymous} />}
    </>
  )
}

// ---------------- Questions ----------------
function QuestionsTab({ t, s, canEdit, canManage, run, platform }) {
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(null) // question object or {} for new
  const [aiOpen, setAiOpen] = useState(false)
  const [aiOn, setAiOn] = useState(false)

  useEffect(() => {
    if (platform) { setAiOn(true); return }
    api('/ai/status').then((x) => setAiOn(!!(x?.configured && x?.enabled))).catch(() => {})
  }, [platform])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menu])

  // Ordering: drag a card and drop it on another one (desktop); the arrow
  // buttons remain for touch screens. The new order shows at once and is
  // saved in the background.
  const [items, setItems] = useState(s.questions)
  const [dragId, setDragId] = useState(null)
  const [over, setOver] = useState(null) // { id, after }
  useEffect(() => { setItems(s.questions) }, [s.questions])

  const saveOrder = async (list) => {
    setItems(list)
    await run(() => api.put(`/surveys/${s.id}/order`, { ids: list.map((q) => q.id) }))
  }
  const move = (idx, dir) => {
    const j = idx + dir
    if (j < 0 || j >= items.length) return
    const list = [...items]
    ;[list[idx], list[j]] = [list[j], list[idx]]
    saveOrder(list)
  }
  const onDragOver = (e, q) => {
    if (dragId == null || dragId === q.id) return
    e.preventDefault()
    const box = e.currentTarget.getBoundingClientRect()
    setOver({ id: q.id, after: e.clientY > box.top + box.height / 2 })
  }
  const onDrop = (e, q) => {
    e.preventDefault()
    if (dragId == null || dragId === q.id) { setDragId(null); setOver(null); return }
    const list = items.filter((x) => x.id !== dragId)
    const dragged = items.find((x) => x.id === dragId)
    const at = list.findIndex((x) => x.id === q.id) + (over?.after ? 1 : 0)
    list.splice(at, 0, dragged)
    setDragId(null); setOver(null)
    saveOrder(list)
  }

  let n = 0
  return (
    <>
      {s.locked && <div className="card muted-note" style={{ marginBottom: 14 }}>{t('sv_locked_note')}</div>}
      {s.intro && <div className="card" style={{ marginBottom: 14, whiteSpace: 'pre-wrap' }}><div className="stat-label" style={{ marginBottom: 6 }}>{t('sv_intro')}</div>{s.intro}</div>}

      {canEdit && (
        <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 10 }}>
          <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="btn sm" onClick={() => setMenu((m) => !m)}>+ {t('sv_add_question')} <span style={{ marginLeft: 4 }}>▾</span></button>
            {menu && (
              <div className="kebab-menu" style={{ minWidth: 240 }}>
                {Object.keys(TYPE_KEYS).map((type) => (
                  <button key={type} onClick={() => { setMenu(false); setEditing({ type, prompt: '', help: '', required: type !== 'longtext', options: ['', ''], scale_min: 1, scale_max: 5, scale_low: 'Strongly disagree', scale_high: 'Strongly agree' }) }}>
                    <Icon name={type === 'section' ? 'list' : 'question'} size={14} /> {t(TYPE_KEYS[type])}
                  </button>
                ))}
                {aiOn && <><div className="sep" /><button onClick={() => { setMenu(false); setAiOpen(true) }}><Icon name="sparkles" size={14} /> {t('sv_ai_draft')}</button></>}
              </div>
            )}
          </div>
        </div>
      )}

      {s.questions.length === 0 && <div className="card muted-note">{t('sv_no_questions')}</div>}
      {items.map((q, idx) => {
        if (q.type !== 'section') n++
        const cls = `card sv-q${q.type === 'section' ? ' section' : ''}${dragId === q.id ? ' dragging' : ''}${over?.id === q.id ? (over.after ? ' drop-after' : ' drop-before') : ''}`
        return (
          <div className={cls} key={q.id} draggable={canEdit}
            onDragStart={(e) => { setDragId(q.id); e.dataTransfer.effectAllowed = 'move' }}
            onDragEnd={() => { setDragId(null); setOver(null) }}
            onDragOver={(e) => onDragOver(e, q)}
            onDragLeave={() => setOver((o) => (o?.id === q.id ? null : o))}
            onDrop={(e) => onDrop(e, q)}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              {canEdit && <span className="sv-grip" title={t('sv_drag_hint')} aria-hidden="true">⋮⋮</span>}
              <div style={{ flex: 1, minWidth: 0 }}>
                {q.type === 'section'
                  ? <><div className="stat-label">{t('sv_type_section')}</div><h2 style={{ margin: '2px 0' }}>{q.prompt}</h2></>
                  : <div className="sv-q-text"><span className="dim mono" style={{ marginRight: 8 }}>{n}.</span>{q.prompt}{q.required ? <span className="sv-req">*</span> : null}</div>}
                {q.help && <div className="small dim" style={{ marginTop: 2 }}>{q.help}</div>}
                <div className="row small dim" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  {q.type !== 'section' && <span className="badge gray">{t(TYPE_KEYS[q.type])}</span>}
                  {(q.type === 'single' || q.type === 'multi') && q.options.map((o) => <span key={o.id} className="sv-chip">{o.label}</span>)}
                  {q.type === 'scale' && <span>{q.scale_min} ({q.scale_low || ''}) → {q.scale_max} ({q.scale_high || ''})</span>}
                </div>
              </div>
              {canManage && (
                <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                  {canEdit && <button className="btn ghost sm sv-arrow" title={t('sv_move_up')} disabled={idx === 0} onClick={() => move(idx, -1)}>↑</button>}
                  {canEdit && <button className="btn ghost sm sv-arrow" title={t('sv_move_down')} disabled={idx === items.length - 1} onClick={() => move(idx, 1)}>↓</button>}
                  {canEdit && <button className="btn ghost sm" title={t('edit')} onClick={() => setEditing({ ...q, options: q.options.length ? q.options.map((o) => o.label) : ['', ''] })}><Icon name="edit" size={14} /></button>}
                  {canEdit && <button className="btn ghost sm" title={t('delete')} onClick={() => run(() => api.delete(`/surveys/${s.id}/questions/${q.id}`))}><Icon name="trash" size={14} /></button>}
                </div>
              )}
            </div>
          </div>
        )
      })}

      {editing && (
        <QuestionModal t={t} value={editing} onClose={() => setEditing(null)}
          onSave={async (v) => {
            await run(() => editing.id ? api.put(`/surveys/${s.id}/questions/${editing.id}`, v) : api.post(`/surveys/${s.id}/questions`, v), t('saved'))
            setEditing(null)
          }} />
      )}
      {aiOpen && <AIDraftModal t={t} s={s} onClose={() => setAiOpen(false)} run={run} />}
    </>
  )
}

function QuestionModal({ t, value, onClose, onSave }) {
  const [f, setF] = useState(value)
  const choice = f.type === 'single' || f.type === 'multi'
  const setOpt = (i, v) => setF((x) => { const options = [...x.options]; options[i] = v; return { ...x, options } })
  const valid = f.prompt.trim() && (!choice || f.options.filter((o) => o.trim()).length >= 2)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ width: 600 }} onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); onSave({ ...f, options: choice ? f.options.filter((o) => o.trim()) : [] }) }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2>{value.id ? t('edit') : t('sv_add_question')}</h2>
          <button type="button" className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <div className="field"><label>{t('sv_question_type')}</label>
          <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            {Object.keys(TYPE_KEYS).map((k) => <option key={k} value={k}>{t(TYPE_KEYS[k])}</option>)}
          </select></div>
        <div className="field"><label>{f.type === 'section' ? t('sv_section_title') : t('sv_question_text')} *</label>
          <textarea autoFocus required rows="2" value={f.prompt} onChange={(e) => setF({ ...f, prompt: e.target.value })} /></div>
        <div className="field"><label>{t('sv_help_text')} <span className="dim">({t('optional_word')})</span></label>
          <input value={f.help || ''} onChange={(e) => setF({ ...f, help: e.target.value })} /></div>
        {choice && (
          <div className="field"><label>{t('sv_options')}</label>
            {f.options.map((o, i) => (
              <div className="row" key={i} style={{ gap: 6, marginBottom: 6 }}>
                <input value={o} placeholder={`${t('sv_option')} ${i + 1}`} onChange={(e) => setOpt(i, e.target.value)} />
                <button type="button" className="btn ghost sm" disabled={f.options.length <= 2} onClick={() => setF({ ...f, options: f.options.filter((_, j) => j !== i) })}>✕</button>
              </div>
            ))}
            <button type="button" className="btn ghost sm" onClick={() => setF({ ...f, options: [...f.options, ''] })}>+ {t('sv_add_option')}</button>
          </div>
        )}
        {f.type === 'scale' && (
          <>
            <div className="grid grid-2">
              <div className="field"><label>{t('sv_scale_from')}</label><input type="number" min="0" max="9" value={f.scale_min} onChange={(e) => setF({ ...f, scale_min: Number(e.target.value) })} /></div>
              <div className="field"><label>{t('sv_scale_to')}</label><input type="number" min="1" max="10" value={f.scale_max} onChange={(e) => setF({ ...f, scale_max: Number(e.target.value) })} /></div>
            </div>
            <div className="grid grid-2">
              <div className="field"><label>{t('sv_scale_low_label')}</label><input value={f.scale_low || ''} onChange={(e) => setF({ ...f, scale_low: e.target.value })} /></div>
              <div className="field"><label>{t('sv_scale_high_label')}</label><input value={f.scale_high || ''} onChange={(e) => setF({ ...f, scale_high: e.target.value })} /></div>
            </div>
          </>
        )}
        {f.type !== 'section' && (
          <label className="row small" style={{ gap: 8, fontWeight: 400, marginBottom: 14 }}>
            <input type="checkbox" style={{ width: 16 }} checked={!!f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} />
            {t('sv_required')}
          </label>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={!valid}>{t('save')}</button>
        </div>
      </form>
    </div>
  )
}

// AI proposes questions; the admin unticks what to reject and adds the rest
function AIDraftModal({ t, s, onClose, run }) {
  const [form, setForm] = useState({ goal: '', audience: '', count: 8, language: 'English' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState(null)
  const [off, setOff] = useState(new Set())
  const [added, setAdded] = useState(null)

  async function generate(e) {
    e.preventDefault(); setError(''); setBusy(true); setDraft(null); setAdded(null)
    try { const r = await api.post(`/surveys/${s.id}/ai-draft`, form); setDraft(r.questions); setOff(new Set()) }
    catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const kept = (draft || []).filter((_, i) => !off.has(i))
  async function add() {
    setBusy(true); setError('')
    try { await run(() => api.post(`/surveys/${s.id}/questions`, { questions: kept }), t('sv_n_added').replace('{n}', kept.length)); setAdded(kept.length) }
    catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 720, maxHeight: '88vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h2><Icon name="sparkles" size={16} /> {t('sv_ai_draft')}</h2>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        {!draft && (
          <form onSubmit={generate}>
            <div className="field"><label>{t('sv_ai_goal')} *</label>
              <textarea autoFocus rows="3" value={form.goal} placeholder={t('sv_ai_goal_ph')} onChange={(e) => setForm({ ...form, goal: e.target.value })} /></div>
            <div className="grid grid-2">
              <div className="field"><label>{t('sv_ai_audience')}</label>
                <input value={form.audience} placeholder={t('sv_ai_audience_ph')} onChange={(e) => setForm({ ...form, audience: e.target.value })} /></div>
              <div className="field"><label>{t('exam_language')}</label>
                <select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
                  <option>English</option><option>French</option><option>Kinyarwanda</option>
                </select></div>
            </div>
            <div className="field"><label>{t('sv_ai_count')}</label>
              <input type="number" min="3" max="25" value={form.count} onChange={(e) => setForm({ ...form, count: Number(e.target.value) })} style={{ width: 120 }} /></div>
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <button className="btn" disabled={busy || !form.goal.trim()}>{busy ? t('ai_thinking') : t('generate')}</button>
          </form>
        )}
        {draft && (
          <>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap' }}>
              <span className="small dim">{t('ai_psych_review_note')}</span>
              <button className="btn ghost sm" onClick={() => { setDraft(null); setAdded(null) }}>← {t('generate')}</button>
            </div>
            {draft.map((q, i) => (
              <label key={i} className="row small" style={{ gap: 8, alignItems: 'flex-start', padding: '6px 0', borderTop: '1px solid var(--border)', cursor: 'pointer', fontWeight: 400, opacity: off.has(i) ? 0.45 : 1 }}>
                <input type="checkbox" style={{ width: 16, marginTop: 3 }} checked={!off.has(i)} onChange={() => setOff((x) => { const n = new Set(x); n.has(i) ? n.delete(i) : n.add(i); return n })} />
                <span>
                  <span className="badge gray" style={{ marginRight: 6 }}>{t(TYPE_KEYS[q.type])}</span>{q.prompt}
                  {q.options?.length > 0 && <div className="dim" style={{ marginTop: 2 }}>{q.options.join(' · ')}</div>}
                  {q.type === 'scale' && <div className="dim" style={{ marginTop: 2 }}>{q.scale_min} ({q.scale_low}) → {q.scale_max} ({q.scale_high})</div>}
                </span>
              </label>
            ))}
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              {added != null
                ? <><span className="small" style={{ color: 'var(--success)' }}>{t('sv_n_added').replace('{n}', added)}</span><button className="btn" onClick={onClose}>{t('close')}</button></>
                : <button className="btn" disabled={busy || !kept.length} onClick={add}>{t('sv_add_n').replace('{n}', kept.length)}</button>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ---------------- Settings ----------------
function SettingsTab({ t, s, canManage, run, platform }) {
  const toDateInput = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '')
  const [f, setF] = useState({ title: s.title, intro: s.intro || '', thanks_message: s.thanks_message || '', anonymous: s.anonymous, keep_visible: s.keep_visible, closes_at: toDateInput(s.closes_at), scope: s.scope, target_companies: s.target_companies || [] })
  const [companies, setCompanies] = useState([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (platform) api('/super/companies').then(setCompanies).catch(() => {}) }, [platform])

  async function save() {
    setBusy(true)
    await run(() => api.put(`/surveys/${s.id}`, { ...f, closes_at: f.closes_at || null, target_companies: platform ? f.target_companies : undefined }), t('saved'))
    setBusy(false)
  }
  const dis = !canManage

  return (
    <div className="grid grid-2">
      <div className="card">
        <h2 style={{ marginBottom: 10 }}>{t('sv_general')}</h2>
        <div className="field"><label>{t('sv_title')}</label><input disabled={dis} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <div className="field"><label>{t('sv_intro')}</label><textarea disabled={dis} rows="3" value={f.intro} onChange={(e) => setF({ ...f, intro: e.target.value })} placeholder={t('sv_intro_ph')} /></div>
        <div className="field"><label>{t('sv_thanks')}</label><textarea disabled={dis} rows="3" value={f.thanks_message} onChange={(e) => setF({ ...f, thanks_message: e.target.value })} /></div>
        {!s.is_template && <div className="field"><label>{t('sv_closing_date')} <span className="dim">({t('optional_word')})</span></label>
          <input type="date" disabled={dis} value={f.closes_at} onChange={(e) => setF({ ...f, closes_at: e.target.value })} /></div>}
      </div>
      <div className="card">
        <h2 style={{ marginBottom: 10 }}>{t('sv_privacy_visibility')}</h2>
        <div className="field"><label>{t('sv_responses')}</label>
          <select disabled={dis || !!s.sent_at} value={f.anonymous ? 'anon' : 'ident'} onChange={(e) => setF({ ...f, anonymous: e.target.value === 'anon' })}>
            <option value="ident">{t('sv_identified_opt')}</option>
            <option value="anon">{t('sv_anonymous_opt')}</option>
          </select>
          <div className="small dim" style={{ marginTop: 4 }}>{s.sent_at ? t('sv_anon_locked') : (f.anonymous ? t('sv_anonymous_note') : t('sv_identified_note'))}</div>
        </div>
        <label className="row small" style={{ gap: 8, fontWeight: 400, marginBottom: 6 }}>
          <input type="checkbox" style={{ width: 16 }} disabled={dis || s.feedback_for > 0} checked={s.feedback_for > 0 ? false : f.keep_visible} onChange={(e) => setF({ ...f, keep_visible: e.target.checked })} />
          {t('sv_keep_visible')}
        </label>
        <div className="small dim" style={{ marginBottom: 14 }}>{s.feedback_for > 0 ? t('sv_feedback_locked') : t('sv_keep_visible_hint')}</div>
        {platform && (
          <>
            <div className="field"><label>{t('sv_audience')}</label>
              <select disabled={dis || !!s.sent_at} value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>
                {s.is_template && <option value="candidates">{t('sv_scope_candidates')}</option>}
                <option value="admins">{t('sv_scope_admins')}</option>
                <option value="assessors">{t('sv_scope_assessors')}</option>
              </select></div>
            {!s.is_template && <div className="field"><label>{t('sv_target_companies')}</label>
              <div className="small dim" style={{ marginBottom: 6 }}>{t('sv_target_companies_hint')}</div>
              <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: 6 }}>
                {companies.map((c) => (
                  <label key={c.id} className="row small" style={{ gap: 8, fontWeight: 400, padding: '3px 4px' }}>
                    <input type="checkbox" style={{ width: 16 }} disabled={dis} checked={f.target_companies.includes(c.id)}
                      onChange={(e) => setF({ ...f, target_companies: e.target.checked ? [...f.target_companies, c.id] : f.target_companies.filter((x) => x !== c.id) })} />
                    {c.name}
                  </label>
                ))}
              </div>
            </div>}
          </>
        )}
        {canManage && <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" disabled={busy || !f.title.trim()} onClick={save}>{t('save')}</button></div>}
      </div>
    </div>
  )
}

// ---------------- Email ----------------
function EmailTab({ t, s, canManage, run }) {
  const [f, setF] = useState({ email_subject: s.email_subject || '', email_body: s.email_body || '' })
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const loadPreview = () => api(`/surveys/${s.id}/email-preview`).then(setPreview).catch(() => {})
  useEffect(() => { loadPreview() }, [s.id])
  async function save() { setBusy(true); await run(() => api.put(`/surveys/${s.id}`, f), t('saved')); await loadPreview(); setBusy(false) }
  return (
    <div className="grid grid-2">
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{t('sv_email_title')}</h2>
        <p className="small dim" style={{ marginBottom: 12 }}>{t('sv_email_hint')}</p>
        <div className="field"><label>{t('sv_email_subject')}</label><input disabled={!canManage} value={f.email_subject} onChange={(e) => setF({ ...f, email_subject: e.target.value })} /></div>
        <div className="field"><label>{t('sv_email_body')}</label><textarea disabled={!canManage} rows="14" value={f.email_body} onChange={(e) => setF({ ...f, email_body: e.target.value })} /></div>
        <div className="small dim" style={{ marginBottom: 10 }}>{t('sv_placeholders')}: <span className="mono">{'{name} {survey} {organization} {closing_date} {closing_line} {link}'}</span></div>
        {canManage && <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" disabled={busy} onClick={save}>{t('save')}</button></div>}
      </div>
      <div className="card">
        <div className="stat-label" style={{ marginBottom: 8 }}>{t('preview')}</div>
        {preview && (
          <div className="sv-mail">
            <div className="sv-mail-subject">{preview.subject}</div>
            <pre className="sv-mail-body">{preview.body}</pre>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------- Recipients ----------------
function RecipientsTab({ t, s, invites, canManage, run, confirm, platform }) {
  const [sending, setSending] = useState(false)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [menuFor, setMenuFor] = useState(null)
  useEffect(() => {
    if (menuFor == null) return
    const close = () => setMenuFor(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuFor])

  const q = search.trim().toLowerCase()
  const shown = invites
    .filter((v) => !status || v.status === status)
    .filter((v) => !q || (v.name || '').toLowerCase().includes(q) || v.email.toLowerCase().includes(q) || (v.candidate_no || '').toLowerCase().includes(q) || (v.company || '').toLowerCase().includes(q))
  const pending = invites.filter((v) => v.status !== 'submitted').length
  const initials = (v) => (v.name || v.email).split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()
  const canSend = canManage && s.status !== 'archived' && s.status !== 'closed'

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input placeholder={t('sv_search_recipients')} value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 220 }} />
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 'auto' }}>
            <option value="">{t('all_statuses')}</option>
            <option value="submitted">{t('submitted')}</option>
            <option value="in_progress">{t('in_progress')}</option>
            <option value="sent">{t('sv_not_started')}</option>
          </select>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {canManage && pending > 0 && s.open_now && (
            <button className="btn ghost sm" onClick={async () => { if (await confirm(t('sv_remind_all_confirm').replace('{n}', pending), { danger: false, confirmText: t('send_reminder') })) run(() => api.post(`/surveys/${s.id}/remind`), t('reminder_sent')) }}>
              <Icon name="mail" size={14} /> {t('sv_remind_all')} ({pending})
            </button>
          )}
          {canSend && <button className="btn sm" onClick={() => setSending(true)}>+ {t('sv_send_to')}</button>}
        </div>
      </div>
      {s.status === 'draft' && <div className="muted-note" style={{ marginBottom: 12 }}>{t('sv_draft_send_note')}</div>}
      {invites.length === 0 && <div className="card muted-note">{t('sv_no_recipients')}</div>}
      {invites.length > 0 && shown.length === 0 && <div className="card muted-note">{t('no_participants_match')}</div>}

      <div className="psych-cards">
        {shown.map((v) => (
          <div className="card psych-card" key={v.id}>
            <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
              <div className="psych-avatar">{initials(v)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.name || v.email}</strong>
                  {canManage && (
                    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                      <button className="kebab" title={t('actions')} onClick={() => setMenuFor(menuFor === v.id ? null : v.id)}>⋮</button>
                      {menuFor === v.id && (
                        <div className="kebab-menu" style={{ minWidth: 220 }}>
                          {v.status !== 'submitted' && s.open_now && <button onClick={() => { setMenuFor(null); run(() => api.post(`/surveys/invites/${v.id}/remind`), t('reminder_sent')) }}><Icon name="mail" size={14} /> {t('send_reminder')}</button>}
                          <button className="danger" onClick={async () => { setMenuFor(null); if (await confirm(v.status === 'submitted' ? t('sv_remove_response_confirm') : t('sv_remove_recipient_confirm'), { danger: true })) run(() => api.delete(`/surveys/invites/${v.id}`)) }}>
                            <Icon name="trash" size={14} /> {t('delete')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div style={{ margin: '6px 0' }}>
                  {v.status === 'submitted' ? <span className="badge green">{t('submitted')}</span>
                    : v.status === 'in_progress' ? <span className="badge amber">{t('in_progress')} · {v.answered}</span>
                      : <span className="badge gray">{t('sv_not_started')}</span>}
                </div>
                <div className="small dim mono">{new Date(v.submitted_at || v.invited_at).toLocaleDateString()}</div>
                <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 4 }}>
                  {v.email}{v.candidate_no ? ` · ${v.candidate_no}` : ''}{platform && v.company ? ` · ${v.company}` : ''}
                </div>
                {v.reminded_at && v.status !== 'submitted' && <div className="small dim" style={{ marginTop: 4 }}>{t('reminded_on').replace('{dt}', new Date(v.reminded_at).toLocaleString())}</div>}
              </div>
            </div>
          </div>
        ))}
      </div>

      {sending && <SendModal t={t} s={s} platform={platform} onClose={() => setSending(false)} run={run} />}
    </>
  )
}

function SendModal({ t, s, platform, onClose, run }) {
  const [audience, setAudience] = useState(null)
  const [mode, setMode] = useState('all')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState(new Set())
  const [busy, setBusy] = useState(false)
  const [exams, setExams] = useState([])
  const [examId, setExamId] = useState('')
  const canExam = !platform
  const loadAudience = (ex) => { setAudience(null); api(`/surveys/${s.id}/audience${ex ? `?exam_id=${ex}` : ''}`).then(setAudience).catch(() => setAudience([])) }
  useEffect(() => { loadAudience(mode === 'exam' ? examId : '') }, [s.id, mode, examId])
  useEffect(() => { if (canExam) api(`/surveys/${s.id}/exams`).then(setExams).catch(() => setExams([])) }, [s.id, canExam])

  const notYet = (audience || []).filter((u) => !u.invited)
  const needle = q.trim().toLowerCase()
  const matches = notYet.filter((u) => !needle || (u.name || '').toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle) || (u.candidate_no || '').toLowerCase().includes(needle) || (u.company || '').toLowerCase().includes(needle))
  const pickable = mode === 'some'
  const count = pickable ? picked.size : notYet.length

  async function send() {
    setBusy(true)
    const body = pickable ? { user_ids: [...picked] } : { all: true, ...(mode === 'exam' ? { exam_id: examId } : {}) }
    const r = await run(() => api.post(`/surveys/${s.id}/send`, body), null)
    setBusy(false)
    if (r) { onClose() }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal modal-scroll" style={{ width: 580, maxHeight: '84vh' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <h2>{t('sv_send_to')}</h2>
            <button className="btn ghost sm" onClick={onClose}>✕</button>
          </div>
          <div className="seg" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
            <button className={mode === 'all' ? 'active' : ''} onClick={() => setMode('all')}>{platform ? t(`sv_all_${s.scope}`) : t('sv_all_candidates')}</button>
            <button className={mode === 'some' ? 'active' : ''} onClick={() => setMode('some')}>{t('sv_selected')}</button>
            {canExam && <button className={mode === 'exam' ? 'active' : ''} onClick={() => setMode('exam')}>{t('sv_took_exam')}</button>}
          </div>
          {mode === 'exam' && (
            <div className="field" style={{ marginBottom: 8 }}>
              <select value={examId} onChange={(e) => { setExamId(e.target.value); setPicked(new Set()) }}>
                <option value="">{t('sv_pick_exam')}</option>
                {exams.map((e) => <option key={e.id} value={e.id}>{e.code} - {e.title} ({e.finished})</option>)}
              </select>
              {exams.length === 0 && <div className="small dim" style={{ marginTop: 4 }}>{t('sv_no_finished_exams')}</div>}
            </div>
          )}
          <div className="small dim" style={{ marginBottom: 8 }}>{t('sv_send_note')}</div>
          {mode === 'some' && <input autoFocus placeholder={t('sv_search_recipients')} value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />}
        </div>
        <div className="modal-body">
          {audience == null && <div className="dim small">{t('loading')}</div>}
          {mode === 'some' && matches.slice(0, 300).map((u) => (
            <label key={u.id} className="list-item small" style={{ cursor: 'pointer', alignItems: 'center', gap: 10, justifyContent: 'flex-start' }}>
              <input type="checkbox" style={{ width: 16 }} checked={picked.has(u.id)} onChange={() => setPicked((p) => { const n = new Set(p); n.has(u.id) ? n.delete(u.id) : n.add(u.id); return n })} />
              <span><strong>{u.name || u.email}</strong> <span className="dim">{u.email}{u.candidate_no ? ` · ${u.candidate_no}` : ''}{u.company ? ` · ${u.company}` : ''}</span></span>
            </label>
          ))}
          {mode === 'exam' && examId && notYet.slice(0, 300).map((u) => (
            <div key={u.id} className="list-item small" style={{ alignItems: 'center', gap: 10, justifyContent: 'flex-start' }}>
              <span><strong>{u.name || u.email}</strong> <span className="dim">{u.email}{u.candidate_no ? ` · ${u.candidate_no}` : ''}</span></span>
            </div>
          ))}
          {mode === 'some' && audience && matches.length === 0 && <div className="small dim" style={{ padding: 10 }}>{t('no_match_found')}</div>}
          {mode === 'exam' && !examId && <div className="muted-note">{t('sv_pick_exam_first')}</div>}
          {(mode === 'all' || (mode === 'exam' && examId)) && audience && notYet.length === 0 && <div className="muted-note">{mode === 'exam' ? t('sv_none_took_exam') : t('sv_everyone_invited')}</div>}
        </div>
        <div className="modal-foot row" style={{ justifyContent: 'space-between' }}>
          <span className="small dim">{count} {t('sv_recipients').toLowerCase()}</span>
          <span className="row">
            <button className="btn ghost" onClick={onClose}>{t('cancel')}</button>
            <button className="btn" disabled={busy || !count} onClick={send}>{t('sv_send_n').replace('{n}', count)}</button>
          </span>
        </div>
      </div>
    </div>
  )
}
