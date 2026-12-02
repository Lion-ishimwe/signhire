import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, auth, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import { PaidFields, emptyPaid, paidReady, priceLabel, money } from './PaidRequest.jsx'
import Icon from '../../components/icons.jsx'
import { StatusBadge } from './Psychometric.jsx'
import NormsTab from './NormsTab.jsx'

// One psychometric assessment: its content (dimensions and statements) and
// the participants invited to it. Content edits are admin-only and freeze once
// a participant has started answering.
export default function PsychTest({ platform = false }) {
  const { id } = useParams()
  const { t } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const base = platform ? '/super/talent' : '/psychometric'
  const listPath = platform ? '/super?tab=Talent%20Insights' : '/psychometric'
  const isAdmin = auth.user?.role === 'admin' || platform
  const [test, setTest] = useState(null)
  const [invites, setInvites] = useState([])
  const [tab, setTab] = useState('content')
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')

  const load = async () => {
    try {
      const [tt, vv] = await Promise.all([api(`/psychometric/tests/${id}`), api(`/psychometric/tests/${id}/invites`)])
      setTest(tt); setInvites(vv)
    } catch (e) { setError(e.message) }
  }
  useEffect(() => { load() }, [id])

  // Reports are written in the background after a submit: keep the list live
  useEffect(() => {
    if (!invites.some((v) => v.status === 'submitted' && v.narrative_status === 'pending')) return
    const timer = setInterval(() => api(`/psychometric/tests/${id}/invites`).then(setInvites).catch(() => {}), 5000)
    return () => clearInterval(timer)
  }, [invites, id])

  const flash = (m) => { setMsg(m); setError(''); setTimeout(() => setMsg(''), 3500) }
  const run = async (fn, okMsg) => {
    setError('')
    try { await fn(); if (okMsg) flash(okMsg); await load() } catch (e) { setError(e.message) }
  }

  async function setStatus(status) {
    await run(() => api.put(`/psychometric/tests/${id}`, { status }))
  }

  async function remove() {
    if (!(await confirm(t('delete_assessment_confirm'), { danger: true }))) return
    try { await api.delete(`/psychometric/tests/${id}`); navigate(listPath) } catch (e) { setError(e.message) }
  }

  if (error && !test) return <div className="error-text">{error}</div>
  if (!test) return <div className="dim">{t('loading')}</div>

  const canManage = !!test.can_edit
  const canEdit = canManage && !test.locked
  const itemCount = test.item_count ?? test.dimensions.reduce((s, d) => s + d.items.length, 0)
  const std = !!test.is_standard
  // an organisation sends the platform's assessments; it does not read their questions
  const hidden = !!test.content_hidden
  const shownTab = hidden && tab === 'content' ? 'candidates' : tab

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small dim" style={{ marginBottom: 4 }}><Link to={listPath}>← {t('psychometric')}</Link></div>
          <h1 className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {test.title} <StatusBadge status={test.status} t={t} />
            {std && !test.content_hidden && <span className="badge blue">{t('standard_badge')} v{test.version}</span>}
            {std && !test.content_hidden && test.locked_at && <span className="badge gray">{t('locked_badge')}</span>}
          </h1>
          {test.content_hidden
            ? <div className="dim small">{priceLabel(test, t)}</div>
            : <div className="dim small">{test.dimensions.length} {t('dimensions').toLowerCase()} · {itemCount} {t('statements').toLowerCase()} · {test.scale_points} {t('scale_points').toLowerCase()}{std && !platform ? ` · ${priceLabel(test, t)}` : ''}</div>}
          {std && platform && <PriceEditor test={test} t={t} onSave={(price) => run(() => api.put(`/psychometric/tests/${id}`, { price }), t('toast_saved'))} />}
        </div>
        {canManage && (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {test.status === 'draft' && <button className="btn" disabled={!itemCount} onClick={async () => { if (!std || await confirm(t('publish_standard_confirm'), { danger: false, confirmText: t('publish') })) setStatus('published') }}>{t('publish')}</button>}
            {test.status === 'published' && !std && <button className="btn ghost" onClick={() => setStatus('draft')}>{t('back_to_draft')}</button>}
            {std && test.locked_at && <button className="btn ghost" onClick={() => run(async () => { const r = await api.post(`/psychometric/tests/${id}/new-version`); navigate(`${base}/${r.id}`) })}>{t('new_version')}</button>}
            {test.status !== 'archived'
              ? <button className="btn ghost" onClick={() => setStatus('archived')}>{t('archive')}</button>
              : <button className="btn ghost" onClick={() => setStatus('draft')}>{t('restore_draft')}</button>}
            <button className="btn ghost danger-text" onClick={remove}>{t('delete')}</button>
          </div>
        )}
      </div>

      {msg && <div className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>{msg}</div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="tabs">
        {!hidden && <button className={shownTab === 'content' ? 'active' : ''} onClick={() => setTab('content')}>{t('statements')}</button>}
        <button className={shownTab === 'candidates' ? 'active' : ''} onClick={() => setTab('candidates')}>{t('participants')} ({invites.length})</button>
        {platform && <button className={tab === 'norms' ? 'active' : ''} onClick={() => setTab('norms')}>{t('norms')} ({test.norm_groups?.length || 0})</button>}
      </div>

      {std && !platform && <div className="card muted-note" style={{ marginBottom: 14 }}>{t(hidden ? 'standard_hidden_note' : 'standard_readonly_note')}</div>}
      {shownTab === 'content' && (
        <ContentTab t={t} test={test} canEdit={canEdit} isAdmin={canManage} run={run} />
      )}
      {shownTab === 'candidates' && (
        <CandidatesTab t={t} test={test} invites={invites} run={run} confirm={confirm} isAdmin={isAdmin} platform={platform} base={base} />
      )}
      {tab === 'norms' && platform && <NormsTab t={t} test={test} run={run} />}
    </>
  )
}

// The platform owner's price for one taker. 0 means free: organisations invite without asking.
function PriceEditor({ test, t, onSave }) {
  const [value, setValue] = useState(String(test.price || 0))
  useEffect(() => { setValue(String(test.price || 0)) }, [test.price])
  const n = Math.round(Number(value))
  const valid = value.trim() !== '' && Number.isFinite(n) && n >= 0
  return (
    <div className="row price-edit" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
      <label htmlFor="psych-price" className="small" style={{ margin: 0 }}>{t('psych_price_per_taker')} ({test.currency})</label>
      <input id="psych-price" type="number" min="0" step="1" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 130 }} />
      <button className="btn sm" disabled={!valid || n === (test.price || 0)} onClick={() => onSave(n)}>{t('save')}</button>
      <span className="small dim">{test.price > 0 ? t('psych_price_paid_hint') : t('psych_price_free_hint')}</span>
    </div>
  )
}

function ContentTab({ t, test, canEdit, isAdmin, run }) {
  const fileRef = useRef(null)
  const confirm = useConfirm()
  const [menu, setMenu] = useState(false)
  const [aiOn, setAiOn] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [newDim, setNewDim] = useState(null)   // {name, description, cluster}
  const [newItem, setNewItem] = useState(null) // {dimension_id, prompt, reverse}
  const [editItem, setEditItem] = useState(null) // {id, prompt, reverse}
  const [editDim, setEditDim] = useState(null)   // {id, name, description, cluster}

  useEffect(() => { api('/ai/status').then((s) => setAiOn(!!(s?.configured && s?.enabled))).catch(() => {}) }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menu])

  async function pickFile(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    // With existing content, ask whether the upload replaces it or adds to it
    const replace = test.dimensions.length > 0
      ? await confirm(t('replace_existing'), { danger: false, confirmText: t('confirm') })
      : true
    const body = { name: f.name, replace }
    if (/\.xlsx$/i.test(f.name)) {
      body.data = await new Promise((res, rej) => {
        const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(f)
      })
    } else body.text = await f.text()
    await run(() => api.post(`/psychometric/tests/${test.id}/upload`, body), t('saved'))
  }

  return (
    <>
      {test.locked && canEdit === false && isAdmin && <div className="card muted-note" style={{ marginBottom: 14 }}>{test.is_standard && test.locked_at ? t('standard_locked_note').replace('{v}', test.version) : t('psych_locked_note')}</div>}
      {test.intro && <div className="card" style={{ marginBottom: 14, whiteSpace: 'pre-wrap' }}><div className="stat-label" style={{ marginBottom: 6 }}>{t('assessment_intro')}</div>{test.intro}</div>}

      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap' }}>
        <div className="stat-label">{t('scale_labels')}: <span className="dim" style={{ textTransform: 'none', letterSpacing: 0 }}>{test.scale_labels.join(' · ')}</span></div>
        {canEdit && (
          <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="btn sm" onClick={() => setMenu((m) => !m)}>
              + {t('add_content')} <span style={{ marginLeft: 4 }}>▾</span>
            </button>
            {menu && (
              <div className="kebab-menu" style={{ minWidth: 240 }}>
                <button onClick={() => { setMenu(false); setNewDim({ name: '', description: '', cluster: '' }) }}>
                  <Icon name="list" size={14} /> {t('add_dimension')}
                </button>
                <button onClick={() => { setMenu(false); fileRef.current?.click() }}>
                  <Icon name="upload" size={14} /> {t('upload_statements')}
                </button>
                <button onClick={() => { setMenu(false); downloadFile('/psychometric/tests/template', 'talent-insights-template.csv') }}>
                  <Icon name="download" size={14} /> {t('download_template')}
                </button>
                {aiOn && (
                  <>
                    <div className="sep" />
                    <button onClick={() => { setMenu(false); setAiOpen(true) }}><Icon name="sparkles" size={14} /> {t('ai_draft_assessment')}</button>
                  </>
                )}
              </div>
            )}
            <input ref={fileRef} type="file" accept=".csv,.xlsx,text/csv" style={{ display: 'none' }} onChange={pickFile} />
          </div>
        )}
      </div>
      {aiOpen && <AIDraftModal t={t} test={test} onClose={() => setAiOpen(false)} run={run} />}

      {test.dimensions.length === 0 && <div className="card muted-note">{t('no_dimensions_yet')}</div>}
      {test.dimensions.map((d) => (
        <div className="card" key={d.id} style={{ marginBottom: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <div className="row" style={{ gap: 8 }}>
                <strong>{d.name}</strong>
                {d.cluster && <span className="badge gray">{d.cluster}</span>}
                <span className="small dim mono">{d.items.length}</span>
              </div>
              {d.description && <div className="small dim">{d.description}</div>}
            </div>
            {isAdmin && (
              <div className="row" style={{ gap: 6 }}>
                <button className="btn ghost sm" title={t('edit')} onClick={() => setEditDim({ id: d.id, name: d.name, description: d.description || '', cluster: d.cluster || '' })}><Icon name="edit" size={14} /></button>
                {canEdit && <button className="btn ghost sm" onClick={() => setNewItem({ dimension_id: d.id, prompt: '', reverse: false })}>+ {t('add_statement')}</button>}
                {canEdit && <button className="btn ghost sm" title={t('delete')} onClick={() => run(() => api.delete(`/psychometric/tests/${test.id}/dimensions/${d.id}`))}><Icon name="trash" size={14} /></button>}
              </div>
            )}
          </div>
          <div style={{ marginTop: 8 }}>
            {d.items.length === 0 && <div className="small dim">{t('no_statements_in_dim')}</div>}
            {d.items.map((it, i) => (
              <div className="list-item small" key={it.id} style={{ alignItems: 'center' }}>
                <span><span className="dim mono" style={{ marginRight: 8 }}>{i + 1}.</span>{it.prompt}
                  {!!it.reverse && <span className="badge amber" style={{ marginLeft: 8 }} title={t('reverse_hint')}>{t('reverse_scored')}</span>}</span>
                {canEdit && (
                  <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                    <button className="btn ghost sm" title={t('edit')} onClick={() => setEditItem({ id: it.id, prompt: it.prompt, reverse: !!it.reverse })}><Icon name="edit" size={13} /></button>
                    <button className="btn ghost sm" title={t('delete')} onClick={() => run(() => api.delete(`/psychometric/tests/${test.id}/items/${it.id}`))}><Icon name="trash" size={13} /></button>
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}

      {(newDim || editDim) && (
        <DimModal t={t} value={newDim || editDim} onClose={() => { setNewDim(null); setEditDim(null) }}
          onSave={async (v) => {
            await run(() => editDim
              ? api.put(`/psychometric/tests/${test.id}/dimensions/${editDim.id}`, v)
              : api.post(`/psychometric/tests/${test.id}/dimensions`, v))
            setNewDim(null); setEditDim(null)
          }} />
      )}
      {(newItem || editItem) && (
        <ItemModal t={t} value={newItem || editItem} onClose={() => { setNewItem(null); setEditItem(null) }}
          onSave={async (v) => {
            await run(() => editItem
              ? api.put(`/psychometric/tests/${test.id}/items/${editItem.id}`, v)
              : api.post(`/psychometric/tests/${test.id}/items`, { ...v, dimension_id: newItem.dimension_id }))
            setNewItem(null); setEditItem(null)
          }} />
      )}
    </>
  )
}

// AI drafting: describe the role and what to measure, review the proposed
// dimensions and statements, add the keepers. Nothing is saved unreviewed.
function AIDraftModal({ t, test, onClose, run }) {
  const [form, setForm] = useState({ job_title: '', description: '', focus: '', dimensions_count: 5, items_per_dimension: 4, language: 'English' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState(null)   // dimensions
  const [off, setOff] = useState(new Set())  // "d:i" keys of rejected items, "d" of rejected dimensions
  const [added, setAdded] = useState(null)

  async function generate(e) {
    e.preventDefault(); setError(''); setBusy(true); setDraft(null); setAdded(null)
    try {
      const r = await api.post(`/psychometric/tests/${test.id}/ai-draft`, form)
      setDraft(r.dimensions); setOff(new Set())
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  const toggle = (key) => setOff((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n })
  const kept = (draft || [])
    .map((d, di) => (off.has(`${di}`) ? null : { ...d, items: d.items.filter((_, ii) => !off.has(`${di}:${ii}`)) }))
    .filter((d) => d && d.items.length)
  const keptCount = kept.reduce((s, d) => s + d.items.length, 0)

  async function add() {
    setBusy(true); setError('')
    try {
      await run(() => api.post(`/psychometric/tests/${test.id}/upload`, { dimensions: kept, replace: false }),
        t('n_statements_added').replace('{n}', keptCount))
      setAdded(keptCount)
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 760, maxHeight: '88vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h2><Icon name="sparkles" size={16} /> {t('ai_draft_assessment')}</h2>
          <button className="btn ghost sm" onClick={onClose}>✕</button>
        </div>

        {!draft && (
          <form onSubmit={generate}>
            <div className="grid grid-2">
              <div className="field"><label>{t('role_or_position')}</label>
                <input autoFocus value={form.job_title} onChange={(e) => setForm({ ...form, job_title: e.target.value })} /></div>
              <div className="field"><label>{t('exam_language')}</label>
                <select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
                  <option>English</option><option>French</option><option>Kinyarwanda</option>
                </select></div>
            </div>
            <div className="field"><label>{t('role_desc')}</label>
              <textarea rows="2" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
            <div className="field"><label>{t('what_to_measure')}</label>
              <textarea rows="2" placeholder={t('what_to_measure_ph')} value={form.focus} onChange={(e) => setForm({ ...form, focus: e.target.value })} /></div>
            <div className="grid grid-2">
              <div className="field"><label>{t('num_dimensions')}</label>
                <input type="number" min="1" max="15" value={form.dimensions_count} onChange={(e) => setForm({ ...form, dimensions_count: Number(e.target.value) })} /></div>
              <div className="field"><label>{t('items_per_dimension')}</label>
                <input type="number" min="2" max="10" value={form.items_per_dimension} onChange={(e) => setForm({ ...form, items_per_dimension: Number(e.target.value) })} /></div>
            </div>
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <button className="btn" disabled={busy || (!form.job_title.trim() && !form.focus.trim())}>{busy ? t('ai_thinking') : t('generate')}</button>
          </form>
        )}

        {draft && (
          <>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap' }}>
              <span className="small dim">{t('ai_psych_review_note')}</span>
              <button className="btn ghost sm" onClick={() => { setDraft(null); setAdded(null) }}>← {t('generate')}</button>
            </div>
            {draft.map((d, di) => {
              const dOff = off.has(`${di}`)
              return (
                <div className="sub-q" key={di} style={{ opacity: dOff ? 0.45 : 1 }}>
                  <label className="row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer', fontWeight: 400 }}>
                    <input type="checkbox" style={{ width: 16, marginTop: 3 }} checked={!dOff} onChange={() => toggle(`${di}`)} />
                    <span>
                      <strong>{d.name}</strong>{d.cluster && <span className="badge gray" style={{ marginLeft: 8 }}>{d.cluster}</span>}
                      {d.description && <div className="small dim">{d.description}</div>}
                    </span>
                  </label>
                  <div style={{ marginTop: 6, marginLeft: 24 }}>
                    {d.items.map((it, ii) => {
                      const key = `${di}:${ii}`
                      return (
                        <label className="row small" key={ii} style={{ gap: 8, padding: '3px 0', cursor: 'pointer', fontWeight: 400, opacity: off.has(key) ? 0.45 : 1 }}>
                          <input type="checkbox" style={{ width: 16 }} disabled={dOff} checked={!off.has(key)} onChange={() => toggle(key)} />
                          <span>{it.prompt}{it.reverse && <span className="badge amber" style={{ marginLeft: 8 }}>{t('reverse_scored')}</span>}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              )
            })}
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              {added != null
                ? <><span className="small" style={{ color: 'var(--success)' }}>{t('n_statements_added').replace('{n}', added)}</span><button className="btn" onClick={onClose}>{t('close')}</button></>
                : <button className="btn" disabled={busy || !keptCount} onClick={add}>{t('add_n_statements').replace('{n}', keptCount)}</button>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function DimModal({ t, value, onClose, onSave }) {
  const [form, setForm] = useState(value)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); onSave(form) }}>
        <h2 style={{ marginBottom: 10 }}>{value.id ? t('edit') : t('add_dimension')}</h2>
        <div className="field"><label>{t('dimension_name')} *</label>
          <input autoFocus required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label>{t('dimension_desc')}</label>
          <textarea rows="2" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
        <div className="field"><label>{t('cluster')}</label>
          <input value={form.cluster} onChange={(e) => setForm({ ...form, cluster: e.target.value })} /></div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={!form.name.trim()}>{t('save')}</button>
        </div>
      </form>
    </div>
  )
}

function ItemModal({ t, value, onClose, onSave }) {
  const [form, setForm] = useState(value)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); onSave({ prompt: form.prompt, reverse: form.reverse }) }}>
        <h2 style={{ marginBottom: 10 }}>{value.id ? t('edit') : t('add_statement')}</h2>
        <div className="field"><label>{t('statement_text')} *</label>
          <textarea autoFocus required rows="3" value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} /></div>
        <label className="row small" style={{ gap: 6, fontWeight: 400, marginBottom: 14 }}>
          <input type="checkbox" style={{ width: 16 }} checked={form.reverse} onChange={(e) => setForm({ ...form, reverse: e.target.checked })} />
          {t('reverse_scored')} <span className="dim">· {t('reverse_hint')}</span>
        </label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={!form.prompt.trim()}>{t('save')}</button>
        </div>
      </form>
    </div>
  )
}

function CandidatesTab({ t, test, invites, run, confirm, isAdmin, platform = false, base = '/psychometric' }) {
  const navigate = useNavigate()
  const [candidates, setCandidates] = useState([])
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState(new Set())
  const [inviting, setInviting] = useState(false)
  const groups = test.norm_groups || []
  const [group, setGroup] = useState(groups[0]?.id || '')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState('newest')
  const [menuFor, setMenuFor] = useState(null) // invite id whose kebab is open
  const paidTest = !!test.is_standard && test.price > 0 // invited only after a request is approved
  const [outside, setOutside] = useState([])            // people who are not in the system yet: { name, email }
  const [np, setNp] = useState({ name: '', email: '' })
  const npOk = np.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(np.email.trim()) && !outside.some((o) => o.email === np.email.trim().toLowerCase())
  const addOutside = () => { if (!npOk) return; setOutside([...outside, { name: np.name.trim(), email: np.email.trim().toLowerCase() }]); setNp({ name: '', email: '' }) }
  const total = picked.size + outside.length
  const [paid, setPaid] = useState(emptyPaid)

  useEffect(() => {
    if (platform) return
    api('/users').then((rows) => setCandidates(rows.filter((u) => u.role === 'candidate' && u.is_active))).catch(() => {})
  }, [platform])
  useEffect(() => {
    if (menuFor == null) return
    const close = () => setMenuFor(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuFor])

  const invitedIds = new Set(invites.map((v) => v.candidate_id))
  const needle = q.trim().toLowerCase()
  const matches = candidates.filter((u) => !invitedIds.has(u.id) && (!needle
    || (u.name || '').toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle) || (u.candidate_no || '').toLowerCase().includes(needle)))

  async function invite() {
    const ids = [...picked]
    await run(async () => {
      const r = paidTest
        ? await api.post(`/psychometric/tests/${test.id}/request`, { candidate_ids: ids, people: outside, norm_group_id: group || undefined, ...paid })
        : await api.post(`/psychometric/tests/${test.id}/invite`, { candidate_ids: ids, people: outside, norm_group_id: group || undefined })
      setPicked(new Set()); setOutside([]); setNp({ name: '', email: '' }); setInviting(false); setQ(''); setPaid(emptyPaid())
      if (r.problems?.length) throw new Error(`${t('psych_outside_problems')} ${r.problems.join('. ')}`)
      return r
    }, paidTest ? t('psych_request_sent').replace('{amount}', money(test.price * total, test.currency)) : t('invited_n').replace('{n}', total))
  }

  const s = search.trim().toLowerCase()
  const shown = invites
    .filter((v) => !status || v.status === status)
    .filter((v) => !s || (v.name || '').toLowerCase().includes(s) || v.email.toLowerCase().includes(s) || (v.candidate_no || '').toLowerCase().includes(s))
    .sort((a, b) => {
      if (sort === 'name') return (a.name || a.email).localeCompare(b.name || b.email)
      const da = new Date(a.submitted_at || a.invited_at), db = new Date(b.submitted_at || b.invited_at)
      return sort === 'oldest' ? da - db : db - da
    })

  const initials = (v) => (v.name || v.email).split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()
  const statusBadge = (v) => {
    if (v.status === 'submitted') return <span className="badge green">{t('completed_evaluation')}</span>
    if (v.status === 'in_progress') return <span className="badge amber">{t('in_progress')} · {v.answered}</span>
    return <span className="badge gray">{t('invited')}</span>
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input placeholder={t('search_participants')} value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 220 }} />
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 'auto' }}>
            <option value="">{t('all_statuses')}</option>
            <option value="submitted">{t('completed_evaluation')}</option>
            <option value="in_progress">{t('in_progress')}</option>
            <option value="sent">{t('invited')}</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ width: 'auto' }}>
            <option value="newest">{t('sort_newest')}</option>
            <option value="oldest">{t('sort_oldest')}</option>
            <option value="name">{t('sort_name')}</option>
          </select>
        </div>
        {platform
          ? <span className="small dim">{t('standard_invites_note')}</span>
          : test.status === 'published'
            ? <button className="btn sm" onClick={() => setInviting(true)}>+ {paidTest ? t('psych_request_btn') : t('invite_participants')}</button>
            : <span className="small dim">{t('publish_first')}</span>}
      </div>

      {invites.length === 0 && <div className="card muted-note">{t('no_invites_yet')}</div>}
      {invites.length > 0 && shown.length === 0 && <div className="card muted-note">{t('no_participants_match')}</div>}
      <div className="psych-cards">
        {shown.map((v) => (
          <div className="card psych-card" key={v.id}>
            <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
              <div className="psych-avatar">{initials(v)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.name || v.email}</strong>
                  <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                    <button className="kebab" title={t('actions')} onClick={() => setMenuFor(menuFor === v.id ? null : v.id)}>⋮</button>
                    {menuFor === v.id && (
                      <div className="kebab-menu" style={{ minWidth: 250 }}>
                        <div className="small dim" style={{ padding: '6px 10px' }}>{t('id_label')} <span className="mono">{v.id}</span></div>
                        {v.status === 'submitted' && (
                          <>
                            <button onClick={() => { setMenuFor(null); downloadFile(`/psychometric/invites/${v.id}/report.pdf`, `assessment-${(v.name || 'participant').replace(/\s+/g, '_')}.pdf`) }}>
                              <Icon name="download" size={14} /> {t('participant_report')}
                            </button>
                            <button onClick={() => { setMenuFor(null); run(() => api.post(`/psychometric/invites/${v.id}/share`, { enabled: !v.share_report })) }}>
                              <Icon name={v.share_report ? 'eyeOff' : 'eye'} size={14} /> {v.share_report ? t('disable_participant_report') : t('enable_participant_report')}
                            </button>
                          </>
                        )}
                        {v.status !== 'submitted' && (
                          <button onClick={() => { setMenuFor(null); run(() => api.post(`/psychometric/invites/${v.id}/remind`), t('reminder_sent')) }}>
                            <Icon name="mail" size={14} /> {t('send_reminder')}
                          </button>
                        )}
                        {(v.status !== 'submitted' || isAdmin) && (
                          <>
                            <div className="sep" />
                            <button className="danger" onClick={async () => { setMenuFor(null); if (await confirm(t('remove_invite_confirm'), { danger: true })) run(() => api.delete(`/psychometric/invites/${v.id}`)) }}>
                              <Icon name="trash" size={14} /> {t('delete')}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div style={{ margin: '6px 0' }}>{statusBadge(v)}</div>
                <div className="small dim mono">{new Date(v.submitted_at || v.invited_at).toLocaleDateString()}</div>
                <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 4 }}>{v.email}{v.candidate_no ? ` · ${v.candidate_no}` : ''}{platform && v.company ? ` · ${v.company}` : ''}</div>
                {v.norm_group && <div className="small dim" style={{ marginTop: 2 }}>{t('norm_group')}: {v.norm_group}</div>}
                {!!v.share_report && v.status === 'submitted' && <div className="small" style={{ color: 'var(--success)', marginTop: 4 }}>{t('participant_can_view')}</div>}
                {v.reminded_at && v.status !== 'submitted' && <div className="small dim" style={{ marginTop: 4 }}>{t('reminded_on').replace('{dt}', new Date(v.reminded_at).toLocaleString())}</div>}
              </div>
            </div>
            {v.status === 'submitted' && (
              <button className="btn ghost" style={{ width: '100%', marginTop: 12 }} onClick={() => navigate(`${base}/report/${v.id}`)}>
                {t('view_the_report')}{v.narrative_status === 'pending' ? ' …' : ''}
              </button>
            )}
          </div>
        ))}
      </div>

      {inviting && (
        <div className="modal-backdrop" onClick={() => setInviting(false)}>
          <div className="card modal modal-scroll" style={{ width: 560, maxHeight: '92vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <h2>{paidTest ? t('psych_request_title') : t('invite_participants')}</h2>
              <button className="btn ghost sm" onClick={() => setInviting(false)}>✕</button>
            </div>
            {paidTest && <div className="small dim" style={{ marginBottom: 10 }}>{t('psych_request_intro').replace('{price}', priceLabel(test, t))}</div>}
            {test.is_standard && groups.length > 0 && (
              <div className="field"><label>{t('norm_group_of_participants')}</label>
                <select value={group} onChange={(e) => setGroup(e.target.value)}>
                  {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
                <div className="small dim" style={{ marginTop: 4 }}>{t('norm_group_pick_hint')}</div>
              </div>
            )}
            <input autoFocus placeholder={t('search_participants')} value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 10 }} />
            <div style={{ overflowY: 'auto', flex: 1, minHeight: 110 }}>
              {matches.slice(0, 200).map((u) => (
                <label key={u.id} className="list-item small" style={{ cursor: 'pointer', alignItems: 'center', gap: 10, justifyContent: 'flex-start' }}>
                  <input type="checkbox" style={{ width: 16 }} checked={picked.has(u.id)}
                    onChange={() => setPicked((p) => { const n = new Set(p); n.has(u.id) ? n.delete(u.id) : n.add(u.id); return n })} />
                  <span><strong>{u.name || u.email}</strong> <span className="dim">{u.email}{u.candidate_no ? ` · ${u.candidate_no}` : ''}</span></span>
                </label>
              ))}
              {matches.length === 0 && <div className="small dim" style={{ padding: 10 }}>{t('no_match_found')}</div>}
            </div>
            <div className="psy-outside">
              <div className="small"><strong>{t('psych_outside_title')}</strong> <span className="dim">{t('psych_outside_hint')}</span></div>
              <div className="psy-outside-row">
                <input aria-label={t('psych_outside_name')} placeholder={t('psych_outside_name')} maxLength={190} value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} />
                <input type="email" aria-label={t('psych_outside_email')} placeholder={t('psych_outside_email')} maxLength={190} value={np.email} onChange={(e) => setNp({ ...np, email: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOutside() } }} />
                <button type="button" className="btn ghost sm" disabled={!npOk} onClick={addOutside}>{t('add')}</button>
              </div>
              {outside.length > 0 && (
                <div className="lvs-chips" style={{ marginTop: 8 }}>
                  {outside.map((o) => <span className="lvs-chip" key={o.email}><span>{o.name} <small>{o.email}</small></span><button type="button" aria-label={`${t('remove')} ${o.name}`} title={t('remove')} onClick={() => setOutside(outside.filter((x) => x.email !== o.email))}>✕</button></span>)}
                </div>
              )}
            </div>
            {paidTest && total > 0 && <PaidFields price={test.price} currency={test.currency} count={total} value={paid} onChange={setPaid} />}
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
              <span className="small dim">{total} {t('participants').toLowerCase()}</span>
              <span className="row">
                <button className="btn ghost" onClick={() => setInviting(false)}>{t('cancel')}</button>
                <button className="btn" disabled={!total || (paidTest && !paidReady(paid))} onClick={invite}>{paidTest ? t('psych_request_send') : t('invite')}</button>
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
