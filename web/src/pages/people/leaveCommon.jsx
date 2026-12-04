import { useEffect, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { readFile, when } from './common.jsx'

// Shared by My leave and the HR leave pages: balance cards, the request form,
// a request line with its approve / decline / cancel buttons, and who is out.
// Status -> badge colour. The label is translated when shown: statusLabel(status, t)
export const REQ_STATUS = { pending: 'amber', approved: 'green', declined: 'red', cancelled: 'gray' }
export const statusLabel = (status, t) => (REQ_STATUS[status] ? t(`lv_st_${status}`) : status)
const d = (n) => (Number.isInteger(n) ? n : Number(n).toFixed(1))
export const days = (n, t) => t(n === 1 ? 'lv_days_one' : 'lv_days_many').replace('{n}', d(n))
export const period = (r) => (r.start_date === r.end_date ? when(r.start_date) : `${when(r.start_date)} → ${when(r.end_date)}`)
// The people a request is waiting for: "A or B"
export const waitingOn = (r, t) => r.waiting_on.join(` ${t('lv_or')} `)
// How often a policy grants its days (year, month, week) and who it is for (Local, Expatriate)
export const freqLabel = (f, t) => (['year', 'month', 'week'].includes(f) ? t(`lv_freq_${f}`) : f)
export const groupLabel = (g, t) => (g === 'Local' ? t('lv_group_local') : g === 'Expatriate' ? t('lv_group_expatriate') : g)

// One card per leave type: what is left, and where it comes from
export function BalanceCards({ balances, onRequest }) {
  const { t } = useI18n()
  if (!balances.length) return <div className="card muted-note">{t('lv_no_policy')}</div>
  return (
    <div className="lv-cards">
      {balances.map((b) => (
        <div className="lv-card" key={b.type_id} style={{ '--lv': b.color || 'var(--accent)' }}>
          <div className="lv-card-head"><span className="lv-dot" style={{ background: b.color || 'var(--accent)' }}><Icon name={b.icon || 'calendar'} size={13} /></span><span className="stat-label">{b.type}</span></div>
          <div className={`lv-left${b.remaining < 0 ? ' neg' : ''}`}>{d(b.remaining)}<span> {t(b.remaining === 1 ? 'lv_left_one' : 'lv_left_many')}</span></div>
          <div className="lv-break">
            {/* the allowance is everything the person may take this year: entitlement, days carried over and adjustments */}
            <span title={[t('lv_allowance_tip'), b.carried > 0 ? `${t('lv_rolled')} ${d(b.carried)}` : '', b.adjustments !== 0 ? `${t('lv_adjusted')} ${b.adjustments > 0 ? '+' : ''}${d(b.adjustments)}` : ''].filter(Boolean).join(' · ')}>{t('lv_allowance')} <strong>{d(b.entitlement + b.carried + b.adjustments)}</strong></span>
            <span>{t('lv_taken')} <strong>{d(b.used)}</strong></span>
          </div>
          {onRequest && <button className="btn sm lv-take" onClick={() => onRequest(b)}>{t('lv_take')}</button>}
        </div>
      ))}
    </div>
  )
}

// Ask for leave. forEmployee: HR asking for someone else (may be in the past, may be approved at once).
// initial: dates (and type) to start from, for example from a leave plan
export function RequestModal({ balances, type, people = [], forEmployee = null, rules = {}, initial = null, onClose, onDone }) {
  const { t } = useI18n()
  const [f, setF] = useState({ type_id: type?.type_id || (balances.some((x) => x.type_id === initial?.type_id) ? initial.type_id : '') || balances[0]?.type_id || '', start_date: initial?.start_date || '', end_date: initial?.end_date || '', half_day: false, backup_id: '', reason: '', approved: false })
  const [file, setFile] = useState(null)
  const [count, setCount] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const b = balances.find((x) => x.type_id === Number(f.type_id))
  const today = new Date().toISOString().slice(0, 10)
  useEffect(() => {
    if (!f.start_date || !f.end_date || f.end_date < f.start_date) { setCount(null); return }
    let on = true
    api(`/people/leave/days?from=${f.start_date}&to=${f.end_date}${f.half_day ? '&half=1' : ''}`).then((r) => { if (on) setCount(r.days) }).catch(() => {})
    return () => { on = false }
  }, [f.start_date, f.end_date, f.half_day])
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const body = { ...f, type_id: Number(f.type_id), backup_id: f.backup_id || null, employee_id: forEmployee?.id }
      if (file) body.attachment = { data: await readFile(file), name: file.name }
      await api.post('/people/leave/requests', body)
      onDone(); onClose()
    } catch (err) { setError(err.message); setBusy(false) }
  }
  const left = b ? b.remaining - b.pending : 0
  const canPast = !!forEmployee || !!rules.past_requests
  const floor = rules.negative ? -(Number(rules.borrow_days) || 0) : 0
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{forEmployee ? t('lv_file_for').replace('{name}', forEmployee.name) : t('lv_take')}</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        <div className="field" style={{ marginTop: 14 }}><label>{t('lv_policy')}</label>
          <select value={f.type_id} onChange={(e) => setF({ ...f, type_id: e.target.value })} required>{balances.map((x) => <option key={x.type_id} value={x.type_id}>{x.type} · {t('lv_n_left').replace('{n}', d(x.remaining - x.pending))}</option>)}</select>
        </div>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field"><label>{t('lv_first_day')}</label><input type="date" required min={canPast ? undefined : today} value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value, end_date: f.end_date && f.end_date >= e.target.value ? f.end_date : e.target.value })} /></div>
          <div className="field"><label>{t('lv_last_day')}</label><input type="date" required min={f.start_date || (canPast ? undefined : today)} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></div>
        </div>
        {f.start_date && f.start_date === f.end_date && <label className="doc-check" style={{ marginBottom: 10 }}><input type="checkbox" checked={f.half_day} onChange={(e) => setF({ ...f, half_day: e.target.checked })} /> {t('lv_half_day')}</label>}
        {count != null && <div className={`lv-count${!forEmployee && left - count < floor ? ' over' : ''}`}>{count === 0 ? t('lv_no_working_day') : <>{t('lv_count_pre')} <strong>{days(count, t)}</strong> {t('lv_count_post')}{b && ` ${t(left - count < 0 && left - count >= floor ? 'lv_would_have_adv' : 'lv_would_have').replace('{n}', d(left - count))}`}</>}</div>}
        {!forEmployee && people.length > 0 && <div className="field"><label>{t('lv_cover_who')}</label><select value={f.backup_id} onChange={(e) => setF({ ...f, backup_id: e.target.value })}><option value="">{t('lv_nobody')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
        <div className="field"><label>{t('lv_note_opt')}</label><textarea rows="2" maxLength={1000} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
        <div className="field"><label>{b?.needs_attachment && !forEmployee ? `${t('lv_proof')} *` : t('lv_proof_opt')}</label><input type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" onChange={(e) => setFile(e.target.files?.[0] || null)} /></div>
        {forEmployee && <label className="doc-check"><input type="checkbox" checked={f.approved} onChange={(e) => setF({ ...f, approved: e.target.checked })} /> {t('lv_as_approved')}</label>}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy || !f.type_id || !count}>{busy ? t('lv_sending') : forEmployee ? t('lv_file') : t('lv_send')}</button>
        </div>
      </form>
    </div>
  )
}

// One request, with the buttons this viewer may use. showEmployee: on lists of several people.
export function RequestRow({ r, showEmployee = false, reload, setError }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const act = async (what, body) => { setError(''); try { await api.post(`/people/leave/requests/${r.id}/${what}`, body || {}); reload() } catch (e) { setError(e.message) } }
  const decline = () => { const reason = window.prompt(t('lv_decline_why'), ''); if (reason != null) act('decline', { reason }) }
  return (
    <div className="lv-row">
      <div className="lv-row-main">
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>{showEmployee ? r.employee : r.type}</strong>
            {showEmployee && <span className="dim">{r.type}</span>}
            <span className={`badge ${REQ_STATUS[r.status] || 'gray'}`}>{statusLabel(r.status, t)}</span>
            {r.status === 'pending' && <span className="small dim">{t('lv_with').replace('{who}', waitingOn(r, t))}</span>}
          </div>
          <div className="small dim">{period(r)} · {days(r.days, t)}{r.backup ? ` · ${t('lv_cover_x').replace('{name}', r.backup)}` : ''}{r.source === 'import' ? ` · ${t('lv_imported')}` : r.source === 'hr' ? ` · ${t('lv_recorded_by').replace('{name}', r.requested_by_name)}` : ''}</div>
          {r.status === 'declined' && r.decline_reason && <div className="small" style={{ color: 'var(--error)' }}>{t('lv_reason_colon')} {r.decline_reason}</div>}
        </div>
        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
          {r.can_decide && <button className="btn sm" onClick={() => act('approve')}>{t('lv_approve')}</button>}
          {r.can_decide && <button className="btn ghost sm" onClick={decline}>{t('lv_decline')}</button>}
          {r.can_cancel && !r.can_decide && <button className="btn ghost sm" onClick={() => { if (window.confirm(t('lv_cancel_confirm'))) act('cancel') }}>{t('lv_cancel')}</button>}
          <button className="doc-icon-btn" title={t('lv_details')} aria-label={t('lv_details')} aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="chevron-down" size={15} /></button>
        </div>
      </div>
      {open && <RequestDetail r={r} setError={setError} />}
    </div>
  )
}

// What is behind one request: the note, who filed it, the sign-off steps, the proof
export function RequestDetail({ r, setError }) {
  const { t } = useI18n()
  return (
    <div className="lv-detail">
      {r.reason && <div><span>{t('lv_note')}</span>{r.reason}</div>}
      {r.backup && <div><span>{t('lv_cover')}</span>{r.backup}</div>}
      <div><span>{t('lv_filed')}</span>{when(r.created_at)}{r.requested_by_name ? ` ${t('lv_by_x').replace('{name}', r.requested_by_name)}` : ''}</div>
      {r.chain.length > 0 && <div><span>{t('lv_approval')}</span>{r.chain.map((c, i) => <span key={i} className={`lv-step ${c.status}`}>{c.order}. {c.name} · {t(c.status === 'waiting' ? 'lv_step_waiting' : c.status === 'skipped' ? 'lv_step_skipped' : c.status === 'away' ? 'lv_step_away' : c.status === 'approved' ? 'lv_step_approved' : 'lv_step_declined')}</span>)}</div>}
      {r.decided_by_name && r.status !== 'pending' && <div><span>{statusLabel(r.status, t)}</span>{t('lv_by_x').replace('{name}', r.decided_by_name)}{r.decided_at ? ` ${t('lv_on_x').replace('{date}', when(r.decided_at))}` : ''}</div>}
      {r.status === 'declined' && r.decline_reason && <div><span>{t('lv_reason')}</span>{r.decline_reason}</div>}
      {r.has_attachment && <div><span>{t('lv_proof')}</span><button type="button" className="pp-file-name" onClick={() => downloadFile(`/people/leave/requests/${r.id}/attachment`, r.attachment_name).catch((e) => setError(e.message))}>{r.attachment_name}</button></div>}
    </div>
  )
}

export function WhoIsOut({ out }) {
  const { t } = useI18n()
  const line = (x) => <div className="lv-out" key={x.id}><strong>{x.employee}</strong><span className="small dim">{x.type} · {period(x)}{x.backup ? ` · ${t('lv_cover_x').replace('{name}', x.backup)}` : ''}</span></div>
  return (
    <div className="card">
      <h2 className="cp-h">{t('lv_who_away')}</h2>
      <div className="stat-label">{t('lv_today')}</div>
      {out.today.length ? out.today.map(line) : <div className="small dim" style={{ margin: '4px 0 12px' }}>{t('lv_nobody_away')}</div>}
      <div className="stat-label" style={{ marginTop: 12 }}>{t('lv_next_30')}</div>
      {out.upcoming.length ? out.upcoming.map(line) : <div className="small dim" style={{ marginTop: 4 }}>{t('lv_none_upcoming')}</div>}
    </div>
  )
}

// Upload an Excel file made from a template; shows what was imported and what was not
export function ImportModal({ title, intro, template, templateName, endpoint, extra = {}, onClose, onDone }) {
  const { t } = useI18n()
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const run = async () => { setBusy(true); setError(''); try { const r = await api.post(endpoint, { file: await readFile(file), ...extra }); setResult(r); onDone?.() } catch (e) { setError(e.message) } finally { setBusy(false) } }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{title}</h2><button className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        {!result ? (
          <>
            <p className="small dim" style={{ margin: '10px 0' }}>{intro}</p>
            <p style={{ margin: '0 0 12px' }}><button type="button" className="pp-file-name" onClick={() => downloadFile(template, templateName).catch((e) => setError(e.message))}>{t('lv_dl_template')}</button></p>
            <input type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}><button className="btn ghost" onClick={onClose}>{t('cancel')}</button><button className="btn" disabled={!file || busy} onClick={run}>{busy ? t('lv_importing') : t('lv_import')}</button></div>
          </>
        ) : (
          <>
            <p style={{ margin: '12px 0' }}><strong>{result.created}</strong> {t(result.created === 1 ? 'lv_lines_imported_one' : 'lv_lines_imported_many')}</p>
            {result.skipped.length > 0 && <><div className="stat-label">{t('lv_lines_skipped')}</div><div className="pp-skipped">{result.skipped.map((s) => <div key={s.row}><strong>{t('lv_line_n').replace('{n}', s.row)}</strong>{s.name ? ` · ${s.name}` : ''} <span className="dim">· {s.reason}</span></div>)}</div></>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}><button className="btn" onClick={onClose}>{t('lv_done')}</button></div>
          </>
        )}
      </div>
    </div>
  )
}
