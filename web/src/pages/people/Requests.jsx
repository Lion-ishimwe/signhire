import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { readFile } from './common.jsx'

// Requests: the things staff ask for day to day that are not leave (fuel, a
// purchase, a trip, an advance, an item from the store). One page for everyone:
// what I asked for, what waits for me, and for HR every request and the types.
const BADGE = { pending: 'amber', approved: 'green', declined: 'red', cancelled: 'gray', issued: 'blue' }
const STATUSES = ['pending', 'approved', 'declined', 'cancelled', 'issued']
const when = (d) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const num = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })
const shown = (v) => (v.type === 'amount' || v.type === 'number' ? num(v.value) : v.type === 'date' ? when(`${v.value}T00:00:00`) : v.value)

export default function Requests() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const [me, setMe] = useState(null)
  const [types, setTypes] = useState([])
  const [mine, setMine] = useState([])
  const [inbox, setInbox] = useState({ to_approve: [], to_issue: [] })
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)
  const load = () => Promise.all([api('/people/requests/types'), api('/people/requests/mine'), api('/people/requests/inbox')])
    .then(([ty, m, i]) => { setTypes(ty); setMine(m); setInbox(i) }).catch((e) => setError(e.message))
  useEffect(() => { api('/people/requests/status').then(setMe).catch((e) => setError(e.message)); load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !me) return <div className="card muted-note">{error}</div>
  if (!me) return <div className="dim">{t('loading')}</div>
  const waiting = inbox.to_approve.length + inbox.to_issue.length
  const TABS = [...(me.is_employee ? [['mine', t('rq_tab_mine')], ['inbox', t('rq_tab_inbox'), waiting]] : []), ...(me.hr ? [['all', t('rq_tab_all')]] : [])]
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : TABS[0]?.[0]
  return (
    <>
      <div className="page-head">
        <div><h1>{t('requests')}</h1><div className="small dim">{t('rq_intro')}{me.hr && <> <Link to="/settings?tab=requests">{t('settings')} → {t('set_requests')}</Link></>}</div></div>
        {me.is_employee && types.length > 0 && <button className="btn" onClick={() => setAsking(true)}><Icon name="plus" size={15} /> {t('rq_new')}</button>}
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {!TABS.length && <div className="card muted-note">{t('rq_no_profile')}</div>}
      {TABS.length > 1 && <div className="tabs">{TABS.map(([k, l, n]) => <button key={k} className={`tab${tab === k ? ' active' : ''}`} onClick={() => setParams({ tab: k })}>{l}{n ? <span className="badge amber" style={{ marginLeft: 6 }}>{n}</span> : null}</button>)}</div>}
      {tab === 'mine' && (
        <div className="card">
          {mine.length === 0 ? <div className="dim">{t('rq_none_mine')}</div> : mine.map((r) => <RequestRow key={r.id} r={r} onChange={load} />)}
        </div>
      )}
      {tab === 'inbox' && (
        <>
          <div className="card">
            <h2 className="cp-h">{t('rq_to_approve')} {inbox.to_approve.length > 0 && <span className="badge amber">{inbox.to_approve.length}</span>}</h2>
            {inbox.to_approve.length === 0 ? <div className="dim">{t('rq_none_waiting')}</div> : inbox.to_approve.map((r) => <RequestRow key={r.id} r={r} showEmployee open onChange={load} />)}
          </div>
          {inbox.to_issue.length > 0 && (
            <div className="card" style={{ marginTop: 14 }}>
              <h2 className="cp-h">{t('rq_to_issue')} <span className="badge blue">{inbox.to_issue.length}</span></h2>
              {inbox.to_issue.map((r) => <RequestRow key={r.id} r={r} showEmployee open onChange={load} />)}
            </div>
          )}
        </>
      )}
      {tab === 'all' && <AllRequests types={types} onChange={load} />}
      {asking && <NewRequest types={types} attachments={me.attachments} amountRules={me.amount_rules} onClose={() => setAsking(false)} onDone={() => { setAsking(false); setParams({ tab: 'mine' }); load() }} />}
    </>
  )
}

function statusText(r, t) {
  return t(`rq_st_${r.status}`)
}

// One request: a line, and when opened what was filled in, who approved, and what can be done now
export function RequestRow({ r, showEmployee = false, open: startOpen = false, onChange }) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [open, setOpen] = useState(startOpen)
  const [mode, setMode] = useState('') // 'decline' | 'issue': the note being written
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = async (what, body) => {
    setBusy(true); setError('')
    try { await api.post(`/people/requests/${r.id}/${what}`, body || {}); setMode(''); setNote(''); onChange() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const cancel = async () => { if (await confirm(`${t('rq_cancel_q')}\n${r.title}`, { confirmText: t('rq_cancel'), danger: true })) act('cancel') }
  return (
    <div className="lv-row rq-row">
      <div className="lv-row-main" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>{showEmployee ? r.employee : r.title}</strong>
            <span className="badge">{r.type}</span>
            <span className={`badge ${BADGE[r.status]}`}>{statusText(r, t)}</span>
            {r.status === 'pending' && <span className="small dim">{t('rq_with').replace('{who}', r.waiting_on.map((w) => (w === 'HR' ? t('rq_hr') : w)).join(` ${t('rq_or')} `))}</span>}
            {r.status === 'approved' && r.needs_fulfil && <span className="small dim">{t('rq_wait_issue')}</span>}
          </div>
          <div className="small dim">{showEmployee ? `${r.title} · ` : ''}{when(r.created_at)}{r.amount != null ? ` · ${num(r.amount)}` : ''} · #{r.id}</div>
        </div>
        <span className="dim" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </div>
      {open && (
        <div className="rq-detail">
          {showEmployee && (r.job_title || r.department) && <div className="small dim" style={{ marginBottom: 8 }}>{[r.job_title, r.department].filter(Boolean).join(' · ')}</div>}
          {r.values.length > 0 && <div className="ld-kv rq-kv">{r.values.map((v, i) => <span key={i} style={{ display: 'contents' }}><span>{v.label}</span><strong style={{ fontWeight: 500, whiteSpace: 'pre-wrap' }}>{shown(v)}</strong></span>)}</div>}
          {r.has_attachment && <div className="small" style={{ marginBottom: 10 }}><Icon name="file-text" size={14} /> <button type="button" className="pp-file-name" onClick={() => downloadFile(`/people/requests/${r.id}/attachment`, r.attachment_name).catch((e) => setError(e.message))}>{r.attachment_name}</button></div>}
          <div className="rq-chain">
            {r.chain.length === 0 && <span className="small dim">{t('rq_chain_hr')}</span>}
            {r.chain.map((c, i) => (
              <span key={i} className={`rq-step ${c.status}`} title={c.comment || ''}>
                <b>{c.order}</b> {c.name} · {t(`rq_step_${c.status}`)}{c.status === 'away' && c.away_until ? ` ${t('rq_until').replace('{date}', when(`${c.away_until}T00:00:00`))}` : ''}{c.decided_at && c.status !== 'skipped' ? ` · ${when(c.decided_at)}` : ''}{c.comment && c.status === 'approved' ? ` · “${c.comment}”` : ''}
              </span>
            ))}
          </div>
          {r.status === 'declined' && r.decline_reason && <div className="small" style={{ color: 'var(--error)', marginTop: 8 }}>{t('rq_reason')} {r.decline_reason}</div>}
          {r.status === 'cancelled' && r.decided_by_name && <div className="small dim" style={{ marginTop: 8 }}>{t('rq_cancelled_by').replace('{name}', r.decided_by_name)}</div>}
          {r.status === 'issued' && <div className="small dim" style={{ marginTop: 8 }}>{t('rq_issued_by').replace('{name}', r.fulfilled_by_name || '').replace('{date}', when(r.fulfilled_at))}{r.fulfil_note ? ` · ${r.fulfil_note}` : ''}</div>}
          {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
          {mode && (
            <div className="field" style={{ marginTop: 10 }}>
              <label>{mode === 'decline' ? t('rq_decline_why') : t('rq_issue_note')}</label>
              <textarea rows="2" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
            </div>
          )}
          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            {!mode && r.can_decide && <button className="btn sm" disabled={busy} onClick={() => act('approve')}>{t('rq_approve')}</button>}
            {!mode && r.can_decide && <button className="btn ghost sm" disabled={busy} onClick={() => setMode('decline')}>{t('rq_decline')}</button>}
            {!mode && r.can_fulfil && <button className="btn sm" disabled={busy} onClick={() => setMode('issue')}>{t('rq_mark_issued')}</button>}
            {!mode && r.can_cancel && <button className="btn ghost sm" disabled={busy} onClick={cancel}>{t('rq_cancel')}</button>}
            {mode === 'decline' && <button className="btn danger sm" disabled={busy || !note.trim()} onClick={() => act('decline', { reason: note })}>{t('rq_decline_go')}</button>}
            {mode === 'issue' && <button className="btn sm" disabled={busy} onClick={() => act('issue', { note })}>{t('rq_issue_go')}</button>}
            {mode && <button className="btn ghost sm" disabled={busy} onClick={() => { setMode(''); setNote('') }}>{t('back')}</button>}
          </div>
        </div>
      )}
    </div>
  )
}

function NewRequest({ types, attachments, amountRules, onClose, onDone }) {
  const { t } = useI18n()
  const [typeId, setTypeId] = useState(String(types[0]?.id || ''))
  const [title, setTitle] = useState('')
  const [values, setValues] = useState({})
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const type = types.find((x) => String(x.id) === typeId)
  const set = (k, v) => setValues((x) => ({ ...x, [k]: v }))
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const body = { type_id: Number(typeId), title, values }
      if (attachments && file) body.attachment = { data: await readFile(file), name: file.name }
      await api.post('/people/requests', body); onDone()
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const route = type ? (type.steps.length ? type.steps.map((s) => `${s.kind === 'supervisor' ? t('rq_your_supervisor') : s.name}${amountRules && s.min_amount ? ` (${t('rq_from_amount').replace('{n}', num(s.min_amount))})` : ''}`).join(' → ') : t('rq_hr')) : ''
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal rq-modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{t('rq_new')}</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        <div className="field" style={{ marginTop: 14 }}><label>{t('rq_what')}</label>
          <select value={typeId} onChange={(e) => { setTypeId(e.target.value); setValues({}) }} required>{types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          {type?.description && <div className="small dim" style={{ marginTop: 4 }}>{type.description}</div>}
        </div>
        <div className="field"><label>{t('rq_title')}</label><input required maxLength={190} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('rq_title_ph')} /></div>
        {type?.fields.map((f) => (
          <div className="field" key={f.key}><label>{f.label}{f.required ? '' : ` (${t('rq_optional')})`}</label>
            {f.type === 'longtext' ? <textarea rows="3" maxLength={2000} required={f.required} value={values[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} />
              : f.type === 'choice' ? <select required={f.required} value={values[f.key] || ''} onChange={(e) => set(f.key, e.target.value)}><option value="">{t('rq_choose')}</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
                : <input type={f.type === 'date' ? 'date' : f.type === 'text' ? 'text' : 'number'} min={f.type === 'text' || f.type === 'date' ? undefined : 0} step="any" maxLength={190} required={f.required} value={values[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} />}
          </div>
        ))}
        {attachments && <div className="field"><label>{type?.needs_attachment ? `${t('rq_attach')} *` : `${t('rq_attach')} (${t('rq_optional')})`}</label><input type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" required={!!type?.needs_attachment} onChange={(e) => setFile(e.target.files?.[0] || null)} /><div className="small dim" style={{ marginTop: 4 }}>{t('rq_attach_hint')}</div></div>}
        {type && <div className="small dim">{t('rq_goes_to')} {route}{type.fulfil ? ` · ${t('rq_then_issued')}` : ''}</div>}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy}>{busy ? t('rq_sending') : t('rq_send')}</button>
        </div>
      </form>
    </div>
  )
}

function AllRequests({ types, onChange }) {
  const { t } = useI18n()
  const [f, setF] = useState({ status: '', type_id: '', q: '', from: '', to: '' })
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(), [f])
  const load = () => api(`/people/requests/all?${qs}`).then(setD).catch((e) => setError(e.message))
  useEffect(() => { const id = setTimeout(load, 200); return () => clearTimeout(id) }, [qs]) // eslint-disable-line react-hooks/exhaustive-deps
  const again = () => { load(); onChange() }
  return (
    <>
      {d && (
        <div className="rq-counts">
          {STATUSES.map((s) => (
            <button key={s} className={`card rq-count${f.status === s ? ' on' : ''}`} onClick={() => setF({ ...f, status: f.status === s ? '' : s })}>
              <span className="small dim">{t(`rq_st_${s}`)}</span><strong>{d.counts[s]}</strong>
            </button>
          ))}
        </div>
      )}
      <div className="card">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <input style={{ width: 220 }} placeholder={t('rq_search')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          <select style={{ width: 190 }} value={f.type_id} onChange={(e) => setF({ ...f, type_id: e.target.value })}><option value="">{t('rq_all_types')}</option>{types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <select style={{ width: 160 }} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">{t('rq_all_statuses')}</option>{STATUSES.map((s) => <option key={s} value={s}>{t(`rq_st_${s}`)}</option>)}</select>
          <input type="date" style={{ width: 150 }} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label={t('rq_from')} />
          <input type="date" style={{ width: 150 }} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label={t('rq_to')} />
          <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={() => downloadFile(`/people/requests/export?${qs}`, 'requests.xlsx').catch((e) => setError(e.message))}><Icon name="download" size={15} /> {t('rq_export')}</button>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        {!d ? <div className="dim">{t('loading')}</div> : d.requests.length === 0 ? <div className="dim">{t('rq_none')}</div> : d.requests.map((r) => <RequestRow key={r.id} r={r} showEmployee onChange={again} />)}
      </div>
    </>
  )
}

export function Types({ attachments = false, amountRules = false, skipAway = false, onChange = () => {} }) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [list, setList] = useState(null)
  const [people, setPeople] = useState([])
  const [payroll, setPayroll] = useState(false) // payroll is its own switch: without it a type has nothing to link to
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')
  const load = () => api('/people/requests/types?all=1').then(setList).catch((e) => setError(e.message))
  useEffect(() => { load(); api('/people/requests/people').then(setPeople).catch(() => {}); api('/people/status').then((s) => setPayroll(!!s?.payroll)).catch(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async (x) => {
    if (!(await confirm(`${t('rq_type_remove_q').replace('{name}', x.name)} ${x.used ? t('rq_type_remove_used') : t('rq_type_remove_unused')}`, { confirmText: t('rq_remove'), danger: true }))) return
    try { await api.delete(`/people/requests/types/${x.id}`); load(); onChange() } catch (e) { setError(e.message) }
  }
  const route = (x) => (x.steps.length ? x.steps.map((s) => `${s.kind === 'supervisor' ? t('rq_supervisor') : s.name}${amountRules && s.min_amount ? ` (${t('rq_from_amount').replace('{n}', num(s.min_amount))})` : ''}`).join(' → ') : t('rq_hr'))
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <div className="small dim" style={{ maxWidth: 640 }}>{t('rq_types_intro')}</div>
        <button className="btn" onClick={() => setEditing({ name: '', description: '', fields: [], steps: [{ kind: 'supervisor' }], fulfil: false, fulfil_ids: [], active: true })}><Icon name="plus" size={15} /> {t('rq_type_add')}</button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {!list ? <div className="dim">{t('loading')}</div> : list.map((x) => (
        <div className="lv-row" key={x.id}>
          <div className="lv-row-main">
            <div style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><strong>{x.name}</strong>{!x.active && <span className="badge gray">{t('rq_off')}</span>}{x.fulfil && <span className="badge blue">{t('rq_has_issue')}</span>}{attachments && x.needs_attachment && <span className="badge amber">{t('rq_attach_req')}</span>}{payroll && x.payroll_kind && x.payroll_kind !== 'none' && <span className="badge green">{t(`rq_payroll_badge_${x.payroll_kind}`)}</span>}</div>
              <div className="small dim">{x.description}</div>
              <div className="small dim">{t('rq_fields_n').replace('{n}', x.fields.length)} · {t('rq_approved_by')} {route(x)}{x.fulfil ? ` · ${t('rq_issued_by_who')} ${x.fulfil_names.length ? x.fulfil_names.join(', ') : t('rq_hr')}` : ''}</div>
            </div>
            <div className="row" style={{ gap: 6, flexShrink: 0 }}>
              <button className="btn ghost sm" onClick={() => setEditing(x)}>{t('edit')}</button>
              <button className="btn ghost sm" onClick={() => remove(x)} aria-label={t('rq_remove')}><Icon name="trash" size={14} /></button>
            </div>
          </div>
        </div>
      ))}
      {editing && <TypeModal type={editing} people={people} payroll={payroll} attachments={attachments} amountRules={amountRules} skipAway={skipAway} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load(); onChange() }} />}
    </div>
  )
}

const FIELD_KINDS = ['text', 'longtext', 'number', 'amount', 'date', 'choice']
function TypeModal({ type, people, payroll, attachments, amountRules, skipAway, onClose, onDone }) {
  const { t } = useI18n()
  const [f, setF] = useState({ ...type, fields: type.fields.map((x) => ({ ...x, options: (x.options || []).join(', ') })) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pick, setPick] = useState('')
  const field = (i, patch) => setF((x) => ({ ...x, fields: x.fields.map((y, n) => (n === i ? { ...y, ...patch } : y)) }))
  const move = (i, by) => setF((x) => { const s = [...x.steps]; const j = i + by; if (j < 0 || j >= s.length) return x; [s[i], s[j]] = [s[j], s[i]]; return { ...x, steps: s } })
  const addStep = () => {
    if (!pick) return
    setF((x) => ({ ...x, steps: [...x.steps, pick === 'supervisor' ? { kind: 'supervisor' } : { kind: 'person', employee_id: Number(pick), name: people.find((p) => String(p.id) === pick)?.name }] }))
    setPick('')
  }
  const free = people.filter((p) => !f.steps.some((s) => s.employee_id === p.id))
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    const body = { ...f, fields: f.fields.map((x) => ({ ...x, options: String(x.options || '').split(',').map((o) => o.trim()).filter(Boolean) })) }
    try { if (type.id) await api.put(`/people/requests/types/${type.id}`, body); else await api.post('/people/requests/types', body); onDone() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal rq-modal" style={{ width: 680 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{type.id ? t('rq_type_edit') : t('rq_type_add')}</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 14 }}>
          <div className="field"><label>{t('rq_type_name')}</label><input required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label>{t('rq_type_desc')}</label><input maxLength={300} value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        </div>

        <h3 className="rq-h">{t('rq_fields')}</h3>
        <div className="small dim" style={{ marginBottom: 8 }}>{t('rq_fields_hint')}</div>
        {f.fields.map((x, i) => (
          <div className="rq-field" key={i}>
            <input placeholder={t('rq_field_label')} maxLength={80} value={x.label} onChange={(e) => field(i, { label: e.target.value })} />
            <select value={x.type} onChange={(e) => field(i, { type: e.target.value })}>{FIELD_KINDS.map((k) => <option key={k} value={k}>{t(`rq_ft_${k}`)}</option>)}</select>
            <label className="row small" style={{ gap: 5, margin: 0 }}><input type="checkbox" checked={x.required !== false} onChange={(e) => field(i, { required: e.target.checked })} /> {t('rq_required')}</label>
            <button type="button" className="btn ghost sm" onClick={() => setF({ ...f, fields: f.fields.filter((_, n) => n !== i) })} aria-label={t('rq_remove')}>✕</button>
            {x.type === 'choice' && <input style={{ gridColumn: '1 / -1' }} placeholder={t('rq_choices_ph')} value={x.options} onChange={(e) => field(i, { options: e.target.value })} />}
          </div>
        ))}
        {f.fields.length < 12 && <button type="button" className="btn ghost sm" onClick={() => setF({ ...f, fields: [...f.fields, { label: '', type: 'text', required: true, options: '' }] })}><Icon name="plus" size={14} /> {t('rq_field_add')}</button>}

        <h3 className="rq-h">{t('rq_approvers')}</h3>
        <div className="small dim" style={{ marginBottom: 8 }}>{t('rq_approvers_hint')}{amountRules ? ` ${t('rq_min_hint')}` : ''}{skipAway ? ` ${t('rq_always_hint')}` : ''}</div>
        {f.steps.length === 0 && <div className="small dim" style={{ marginBottom: 8 }}>{t('rq_chain_hr')}</div>}
        {f.steps.map((s, i) => (
          <div className="rq-approver" key={i}>
            <b>{i + 1}</b><span style={{ flex: 1 }}>{s.kind === 'supervisor' ? t('rq_supervisor_of') : s.name}</span>
            {skipAway && <label className="row small" style={{ gap: 5, margin: 0, flex: 'none' }} title={t('rq_always_hint')}><input type="checkbox" checked={!!s.required} onChange={(e) => setF((x) => ({ ...x, steps: x.steps.map((y, n) => (n === i ? { ...y, required: e.target.checked } : y)) }))} /> {t('rq_always')}</label>}
            {amountRules && <label className="rq-minwrap" title={t('rq_min_label')}><span>{t('rq_min_short')}</span><input type="number" min="0" step="any" className="rq-min" placeholder={t('rq_min_ph')} value={s.min_amount || ''} onChange={(e) => setF((x) => ({ ...x, steps: x.steps.map((y, n) => (n === i ? { ...y, min_amount: e.target.value } : y)) }))} /></label>}
            <button type="button" className="btn ghost sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('rq_up')}>↑</button>
            <button type="button" className="btn ghost sm" disabled={i === f.steps.length - 1} onClick={() => move(i, 1)} aria-label={t('rq_down')}>↓</button>
            <button type="button" className="btn ghost sm" onClick={() => setF({ ...f, steps: f.steps.filter((_, n) => n !== i) })} aria-label={t('rq_remove')}>✕</button>
          </div>
        ))}
        {f.steps.length < 8 && (
          <div className="row" style={{ gap: 8 }}>
            <select value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1 }}>
              <option value="">{t('rq_approver_pick')}</option>
              {!f.steps.some((s) => s.kind === 'supervisor') && <option value="supervisor">{t('rq_supervisor_of')}</option>}
              {free.map((p) => <option key={p.id} value={p.id}>{p.name}{p.job_title ? ` · ${p.job_title}` : ''}</option>)}
            </select>
            <button type="button" className="btn ghost" disabled={!pick} onClick={addStep}>{t('rq_approver_add')}</button>
          </div>
        )}

        <h3 className="rq-h">{t('rq_after')}</h3>
        <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}><input type="checkbox" checked={!!f.fulfil} onChange={(e) => setF({ ...f, fulfil: e.target.checked })} style={{ marginTop: 3 }} /><span>{t('rq_fulfil')}<div className="small dim">{t('rq_fulfil_hint')}</div></span></label>
        {f.fulfil && (
          <div className="field" style={{ marginTop: 8 }}><label>{t('rq_fulfil_who')}</label>
            <div className="rq-people">{people.map((p) => (
              <label key={p.id} className="row small" style={{ gap: 6, margin: 0 }}><input type="checkbox" checked={f.fulfil_ids.includes(p.id)} onChange={(e) => setF({ ...f, fulfil_ids: e.target.checked ? [...f.fulfil_ids, p.id] : f.fulfil_ids.filter((id) => id !== p.id) })} /> {p.name}</label>
            ))}</div>
            <div className="small dim" style={{ marginTop: 4 }}>{t('rq_fulfil_none')}</div>
          </div>
        )}
        {attachments && <label className="row" style={{ gap: 8, marginTop: 12 }}><input type="checkbox" checked={!!f.needs_attachment} onChange={(e) => setF({ ...f, needs_attachment: e.target.checked })} /> {t('rq_type_attach')}</label>}
        {payroll && <><h3 className="rq-h">{t('rq_payroll')}</h3>
        <div className="field" style={{ marginBottom: 4 }}>
          <select value={f.payroll_kind || 'none'} aria-label={t('rq_payroll')} onChange={(e) => setF({ ...f, payroll_kind: e.target.value })} style={{ maxWidth: 420 }}>
            {['none', 'advance', 'reimbursement'].map((k) => <option key={k} value={k}>{t(`rq_payroll_${k}`)}</option>)}
          </select>
          {(f.payroll_kind || 'none') !== 'none' && <div className="small dim" style={{ marginTop: 6 }}>{t(`rq_payroll_${f.payroll_kind}_d`)}{!f.fields.some((x) => x.type === 'amount') ? ` ${t('rq_payroll_needs_amount')}` : ''}</div>}
        </div></>}
        {type.id && <label className="row" style={{ gap: 8, marginTop: 12 }}><input type="checkbox" checked={f.active !== false} onChange={(e) => setF({ ...f, active: e.target.checked })} /> {t('rq_type_active')}</label>}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy}>{t('save')}</button>
        </div>
      </form>
    </div>
  )
}
