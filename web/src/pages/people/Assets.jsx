import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import SignaturePad from '../../components/SignaturePad.jsx'

// Assets: what the organisation handed to an employee (a laptop, a phone, keys)
// and the employee's own confirmation that they received it. One page for
// everyone: my items, and for the people who assign, every item.
const BADGE = { pending: 'amber', accepted: 'green', disputed: 'red', returned: 'gray' }
const STATUSES = ['pending', 'accepted', 'disputed', 'returned']
const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const stamp = (d) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const num = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })

export default function Assets() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const [me, setMe] = useState(null)
  const [mine, setMine] = useState([])
  const [error, setError] = useState('')
  const load = () => api('/people/assets/mine').then(setMine).catch((e) => setError(e.message))
  useEffect(() => { api('/people/assets/status').then(setMe).catch((e) => setError(e.message)); load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !me) return <div className="card muted-note">{error}</div>
  if (!me) return <div className="dim">{t('loading')}</div>
  const waiting = mine.filter((a) => a.can_answer).length
  const TABS = [...(me.is_employee ? [['mine', t('as_tab_mine'), waiting]] : []), ...(me.can_assign ? [['all', t('as_tab_all')]] : [])]
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : TABS[0]?.[0]
  return (
    <>
      <div className="page-head">
        <div><h1>{t('assets')}</h1><div className="small dim">{t('as_intro')}{me.hr && <> <Link to="/settings?tab=assets">{t('settings')} → {t('set_assets')}</Link></>}</div></div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {!TABS.length && <div className="card muted-note">{t('as_no_profile')}</div>}
      {TABS.length > 1 && <div className="tabs">{TABS.map(([k, l, n]) => <button key={k} className={`tab${tab === k ? ' active' : ''}`} onClick={() => setParams({ tab: k })}>{l}{n ? <span className="badge amber" style={{ marginLeft: 6 }}>{n}</span> : null}</button>)}</div>}
      {tab === 'mine' && (
        <div className="card">
          {mine.length === 0 ? <div className="dim">{t('as_none_mine')}</div> : mine.map((a) => <AssetRow key={a.id} a={a} me={me} onChange={load} />)}
        </div>
      )}
      {tab === 'all' && <AllAssets me={me} onChange={load} />}
    </>
  )
}

// One item: a line, and when opened its details, the confirmation kept, and what can be done now
function AssetRow({ a, me, showEmployee = false, onChange }) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [open, setOpen] = useState(a.can_answer)
  const [mode, setMode] = useState('') // 'dispute' | 'sign' | 'return' | 'edit' | 'signature'
  const [reason, setReason] = useState('')
  const [sig, setSig] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act = async (what, body) => {
    setBusy(true); setError('')
    try { await api.post(`/people/assets/${a.id}/${what}`, body || {}); setMode(''); setReason(''); onChange() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const accept = () => (me.signature ? setMode('sign') : act('accept'))
  const remove = async () => {
    if (!(await confirm(`${t('as_remove_q')}\n${a.name}`, { confirmText: t('as_remove'), danger: true }))) return
    setBusy(true)
    try { await api.delete(`/people/assets/${a.id}`); onChange() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const showSignature = async () => { try { setSig((await api(`/people/assets/${a.id}`)).signature); setMode('signature') } catch (e) { setError(e.message) } }
  return (
    <div className="lv-row rq-row">
      <div className="lv-row-main" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>{showEmployee ? a.employee : a.name}</strong>
            <span className="badge">{t(`as_cat_${a.category}`)}</span>
            <span className={`badge ${BADGE[a.status]}`}>{t(`as_st_${a.status}`)}</span>
            {a.status === 'accepted' && a.signed && <span className="small dim">{t('as_signed')}</span>}
          </div>
          <div className="small dim">{showEmployee ? `${a.name} · ` : ''}{a.serial ? `${a.serial} · ` : ''}{t('as_given_on').replace('{date}', day(a.given_on))}</div>
        </div>
        <span className="dim" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </div>
      {open && (
        <div className="rq-detail">
          <div className="ld-kv rq-kv">
            {showEmployee && <><span>{t('as_employee')}</span><strong style={{ fontWeight: 500 }}>{a.employee}{a.employee_no ? ` · ${a.employee_no}` : ''}{a.department ? ` · ${a.department}` : ''}</strong></>}
            <span>{t('as_item')}</span><strong style={{ fontWeight: 500 }}>{a.name}</strong>
            {a.serial && <><span>{t('as_serial')}</span><strong style={{ fontWeight: 500 }}>{a.serial}</strong></>}
            <span>{t('as_condition')}</span><strong style={{ fontWeight: 500 }}>{t(`as_cond_${a.condition_out}`)}</strong>
            {a.value != null && <><span>{t('as_value')}</span><strong style={{ fontWeight: 500 }}>{num(a.value)}</strong></>}
            <span>{t('as_given')}</span><strong style={{ fontWeight: 500 }}>{day(a.given_on)} · {t('as_by').replace('{name}', a.assigned_by_name || '')}</strong>
            {a.note && <><span>{t('as_note')}</span><strong style={{ fontWeight: 500, whiteSpace: 'pre-wrap' }}>{a.note}</strong></>}
            {a.ack_at && <><span>{t('as_confirmed')}</span><strong style={{ fontWeight: 500 }}>{a.ack_name} · {stamp(a.ack_at)}{a.signed && <> · <button type="button" className="pp-file-name" onClick={showSignature}>{t('as_see_signature')}</button></>}</strong></>}
            {a.status === 'disputed' && <><span>{t('as_not_received')}</span><strong style={{ fontWeight: 500, color: 'var(--error)' }}>{a.dispute_reason}</strong></>}
            {a.status === 'returned' && <><span>{t('as_returned')}</span><strong style={{ fontWeight: 500 }}>{day(a.returned_on)} · {t(`as_ret_${a.return_condition}`)} · {t('as_by').replace('{name}', a.returned_by_name || '')}{a.return_note ? ` · ${a.return_note}` : ''}</strong></>}
          </div>
          {a.can_answer && !mode && <div className="small" style={{ margin: '4px 0 8px' }}>{me.signature ? t('as_ask_sign') : t('as_ask')}</div>}
          {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
          {mode === 'dispute' && <div className="field" style={{ marginTop: 10 }}><label>{t('as_dispute_why')}</label><textarea rows="2" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>}
          <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            {!mode && a.can_answer && <button className="btn sm" disabled={busy} onClick={accept}>{t('as_received')}</button>}
            {!mode && a.can_answer && <button className="btn ghost sm" disabled={busy} onClick={() => setMode('dispute')}>{t('as_not_received_btn')}</button>}
            {mode === 'dispute' && <button className="btn danger sm" disabled={busy || !reason.trim()} onClick={() => act('dispute', { reason })}>{t('as_dispute_go')}</button>}
            {mode === 'dispute' && <button className="btn ghost sm" disabled={busy} onClick={() => setMode('')}>{t('back')}</button>}
            {!mode && a.can_return && <button className="btn sm" disabled={busy} onClick={() => setMode('return')}>{t('as_take_back')}</button>}
            {!mode && a.can_edit && <button className="btn ghost sm" disabled={busy} onClick={() => setMode('edit')}>{t('edit')}</button>}
            {!mode && a.can_edit && <button className="btn ghost sm" disabled={busy} onClick={remove}>{t('as_remove')}</button>}
          </div>
        </div>
      )}
      {mode === 'sign' && (
        <SignChoice me={me} name={a.employee} busy={busy} onCancel={() => setMode('')} onSaved={() => act('accept', { use_saved: true })} onDrawn={(png) => act('accept', { signature: png })} />
      )}
      {mode === 'return' && <ReturnModal a={a} me={me} onClose={() => setMode('')} onDone={() => { setMode(''); onChange() }} />}
      {mode === 'edit' && <AssignModal me={me} item={a} onClose={() => setMode('')} onDone={() => { setMode(''); onChange() }} />}
      {mode === 'signature' && (
        <div className="modal-backdrop" onClick={() => setMode('')}>
          <div className="card modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{t('as_signature_of').replace('{name}', a.ack_name || a.employee)}</h2><button type="button" className="btn ghost sm" onClick={() => setMode('')} aria-label={t('close')}>✕</button></div>
            <div className="small dim" style={{ margin: '6px 0 12px' }}>{a.name} · {stamp(a.ack_at)}</div>
            {sig ? <img src={sig} alt="" style={{ maxWidth: '100%', background: '#fff', border: '1px solid var(--border)', borderRadius: 10, padding: 10 }} /> : <div className="dim">{t('as_no_signature')}</div>}
          </div>
        </div>
      )}
    </div>
  )
}

// Signing the confirmation: the signature saved on the profile, or a new one drawn now
function SignChoice({ me, name, busy, onCancel, onSaved, onDrawn }) {
  const { t } = useI18n()
  const [drawing, setDrawing] = useState(!me.has_saved_signature)
  if (drawing) return <SignaturePad title={t('as_sign_title')} hint={t('as_sign_hint')} name={name} onCancel={onCancel} onDone={onDrawn} />
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="card modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: 0 }}>{t('as_sign_title')}</h2>
        <div className="small dim" style={{ margin: '8px 0 16px' }}>{t('as_sign_hint')}</div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" disabled={busy} onClick={onSaved}>{t('as_sign_saved')}</button>
          <button className="btn ghost" disabled={busy} onClick={() => setDrawing(true)}>{t('as_sign_draw')}</button>
          <button className="btn ghost" disabled={busy} onClick={onCancel}>{t('cancel')}</button>
        </div>
      </div>
    </div>
  )
}

export function AssignModal({ me, item = null, employee = null, onClose, onDone }) {
  const { t } = useI18n()
  const [people, setPeople] = useState([])
  const [f, setF] = useState(item ? { employee_id: item.employee_id, name: item.name, category: item.category, serial: item.serial || '', condition_out: item.condition_out, value: item.value ?? '', given_on: item.given_on, note: item.note || '' }
    : { employee_id: employee?.id || '', name: '', category: 'laptop', serial: '', condition_out: 'good', value: '', given_on: new Date().toISOString().slice(0, 10), note: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (!item && !employee) api('/people/assets/people').then(setPeople).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try { if (item) await api.put(`/people/assets/${item.id}`, f); else await api.post('/people/assets', { ...f, employee_id: Number(f.employee_id) }); onDone() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal rq-modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{item ? t('as_edit_title') : t('as_assign')}</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        {!item && !employee && <div className="field" style={{ marginTop: 14 }}><label>{t('as_employee')}</label>
          <select required value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">{t('as_choose_employee')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.employee_no ? ` · ${p.employee_no}` : ''}</option>)}</select></div>}
        {(item || employee) && <div className="small dim" style={{ marginTop: 10 }}>{t('as_for').replace('{name}', item?.employee || employee.name)}</div>}
        <div className="field" style={{ marginTop: 12 }}><label>{t('as_item')}</label><input required maxLength={150} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t('as_item_ph')} /></div>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field"><label>{t('as_category')}</label><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{me.categories.map((c) => <option key={c} value={c}>{t(`as_cat_${c}`)}</option>)}</select></div>
          <div className="field"><label>{t('as_serial')}</label><input maxLength={120} value={f.serial} onChange={(e) => setF({ ...f, serial: e.target.value })} /></div>
          <div className="field"><label>{t('as_condition')}</label><select value={f.condition_out} onChange={(e) => setF({ ...f, condition_out: e.target.value })}>{me.conditions.map((c) => <option key={c} value={c}>{t(`as_cond_${c}`)}</option>)}</select></div>
          <div className="field"><label>{t('as_value')} ({t('as_optional')})</label><input type="number" min="0" step="any" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></div>
          <div className="field"><label>{t('as_given')}</label><input type="date" required value={f.given_on} onChange={(e) => setF({ ...f, given_on: e.target.value })} /></div>
        </div>
        <div className="field"><label>{t('as_note')} ({t('as_optional')})</label><textarea rows="2" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder={t('as_note_ph')} /></div>
        <div className="small dim">{me.signature ? t('as_will_sign') : t('as_will_confirm')}</div>
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy}>{item ? t('save') : t('as_assign_go')}</button>
        </div>
      </form>
    </div>
  )
}

function ReturnModal({ a, me, onClose, onDone }) {
  const { t } = useI18n()
  const [f, setF] = useState({ condition: 'good', returned_on: new Date().toISOString().slice(0, 10), note: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try { await api.post(`/people/assets/${a.id}/return`, f); onDone() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{t('as_take_back')}</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        <div className="small dim" style={{ margin: '6px 0 12px' }}>{a.name}{a.serial ? ` · ${a.serial}` : ''} · {a.employee}</div>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field"><label>{t('as_ret_condition')}</label><select value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>{me.return_conditions.map((c) => <option key={c} value={c}>{t(`as_ret_${c}`)}</option>)}</select></div>
          <div className="field"><label>{t('as_ret_date')}</label><input type="date" required min={a.given_on} value={f.returned_on} onChange={(e) => setF({ ...f, returned_on: e.target.value })} /></div>
        </div>
        <div className="field"><label>{t('as_note')} ({t('as_optional')})</label><textarea rows="2" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy}>{t('as_ret_go')}</button>
        </div>
      </form>
    </div>
  )
}

function AllAssets({ me, onChange }) {
  const { t } = useI18n()
  const [f, setF] = useState({ status: '', category: '', q: '', left: '' })
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(), [f])
  const load = () => api(`/people/assets/all?${qs}`).then(setD).catch((e) => setError(e.message))
  useEffect(() => { const id = setTimeout(load, 200); return () => clearTimeout(id) }, [qs]) // eslint-disable-line react-hooks/exhaustive-deps
  const again = () => { load(); onChange() }
  return (
    <>
      {d && (
        <div className="rq-counts" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
          {STATUSES.map((s) => (
            <button key={s} className={`card rq-count${f.status === s ? ' on' : ''}`} onClick={() => setF({ ...f, status: f.status === s ? '' : s, left: '' })}>
              <span className="small dim">{t(`as_st_${s}`)}</span><strong>{d.counts[s]}</strong>
            </button>
          ))}
        </div>
      )}
      {d && d.held_by_leavers > 0 && (
        <div className="card as-warn">
          <span><Icon name="alert" size={16} /> {t('as_leavers').replace('{n}', d.held_by_leavers)}</span>
          <button className="btn ghost sm" onClick={() => setF({ status: '', category: '', q: '', left: f.left ? '' : '1' })}>{f.left ? t('as_show_all') : t('as_show_them')}</button>
        </div>
      )}
      <div className="card">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <input style={{ width: 240 }} placeholder={t('as_search')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          <select style={{ width: 170 }} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">{t('as_all_categories')}</option>{me.categories.map((c) => <option key={c} value={c}>{t(`as_cat_${c}`)}</option>)}</select>
          <select style={{ width: 190 }} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">{t('as_all_statuses')}</option>{STATUSES.map((s) => <option key={s} value={s}>{t(`as_st_${s}`)}</option>)}</select>
          <span style={{ marginLeft: 'auto' }} className="row">
            <button className="btn ghost" onClick={() => downloadFile(`/people/assets/export?${qs}`, 'assets.xlsx').catch((e) => setError(e.message))}><Icon name="download" size={15} /> {t('as_export')}</button>
            <button className="btn" style={{ marginLeft: 8 }} onClick={() => setAdding(true)}><Icon name="plus" size={15} /> {t('as_assign')}</button>
          </span>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        {!d ? <div className="dim">{t('loading')}</div> : d.items.length === 0 ? <div className="dim">{t('as_none')}</div> : d.items.map((a) => <AssetRow key={a.id} a={a} me={me} showEmployee onChange={again} />)}
      </div>
      {adding && <AssignModal me={me} onClose={() => setAdding(false)} onDone={() => { setAdding(false); again() }} />}
    </>
  )
}

// The Assets tab of an employee's profile: what this person holds, held and gave back
export function EmployeeAssets({ employee }) {
  const { t } = useI18n()
  const [me, setMe] = useState(null)
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const load = () => api(`/people/assets/all?employee_id=${employee.id}`).then(setD).catch((e) => setError(e.message))
  useEffect(() => { api('/people/assets/status').then(setMe).catch((e) => setError(e.message)); load() }, [employee.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!me || !d) return <div className="dim">{t('loading')}</div>
  const held = d.items.filter((a) => a.status === 'pending' || a.status === 'accepted').length
  const gone = ['terminated', 'retired', 'deceased', 'suspended'].includes(employee.status)
  return (
    <>
      {gone && held > 0 && <div className="card as-warn"><span><Icon name="alert" size={16} /> {t('as_leaver_one').replace('{n}', held)}</span></div>}
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <div className="small dim">{t('as_profile_intro').replace('{n}', held)}</div>
          <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> {t('as_assign')}</button>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        {d.items.length === 0 ? <div className="dim">{t('as_none_profile')}</div> : d.items.map((a) => <AssetRow key={a.id} a={a} me={me} onChange={load} />)}
      </div>
      {adding && <AssignModal me={me} employee={employee} onClose={() => setAdding(false)} onDone={() => { setAdding(false); load() }} />}
    </>
  )
}
