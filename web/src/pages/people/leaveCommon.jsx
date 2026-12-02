import { useEffect, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'
import { readFile, when } from './common.jsx'

// Shared by My leave and the HR leave pages: balance cards, the request form,
// a request line with its approve / decline / cancel buttons, and who is out.
export const REQ_STATUS = { pending: ['amber', 'Awaiting sign-off'], approved: ['green', 'Signed off'], declined: ['red', 'Turned down'], cancelled: ['gray', 'Withdrawn'] }
const d = (n) => (Number.isInteger(n) ? n : Number(n).toFixed(1))
export const days = (n) => `${d(n)} day${n === 1 ? '' : 's'}`
export const period = (r) => (r.start_date === r.end_date ? when(r.start_date) : `${when(r.start_date)} → ${when(r.end_date)}`)

// One card per leave type: what is left, and where it comes from
export function BalanceCards({ balances, onRequest }) {
  if (!balances.length) return <div className="card muted-note">No leave policy applies yet. HR sets them in Settings → Leave settings.</div>
  return (
    <div className="lv-cards">
      {balances.map((b) => (
        <div className="lv-card" key={b.type_id} style={{ '--lv': b.color || 'var(--accent)' }}>
          <div className="lv-card-head"><span className="lv-dot" style={{ background: b.color || 'var(--accent)' }}><Icon name={b.icon || 'calendar'} size={13} /></span><span className="stat-label">{b.type}</span></div>
          <div className={`lv-left${b.remaining < 0 ? ' neg' : ''}`}>{d(b.remaining)}<span> day{b.remaining === 1 ? '' : 's'} left</span></div>
          <div className="lv-break">
            <span title="Granted for the year so far">Allowance <strong>{d(b.entitlement)}</strong></span>
            {b.loyalty > 0 && <span title="Service bonus days, included in the allowance">incl. bonus <strong>{d(b.loyalty)}</strong></span>}
            {b.carried > 0 && <span title="Rolled over from last year">Rolled over <strong>{d(b.carried)}</strong></span>}
            {b.adjustments !== 0 && <span title="Credited or debited by HR">Adjusted <strong>{b.adjustments > 0 ? '+' : ''}{d(b.adjustments)}</strong></span>}
            <span>Taken <strong>{d(b.used)}</strong></span>
            {b.pending > 0 && <span>On hold <strong>{d(b.pending)}</strong></span>}
          </div>
          {onRequest && <button className="btn sm" onClick={() => onRequest(b)}>Take leave</button>}
        </div>
      ))}
    </div>
  )
}

// Ask for leave. forEmployee: HR asking for someone else (may be in the past, may be approved at once).
export function RequestModal({ balances, type, people = [], forEmployee = null, rules = {}, onClose, onDone }) {
  const [f, setF] = useState({ type_id: type?.type_id || balances[0]?.type_id || '', start_date: '', end_date: '', half_day: false, backup_id: '', reason: '', approved: false })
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
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{forEmployee ? `File leave for ${forEmployee.name}` : 'Take leave'}</h2><button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="field" style={{ marginTop: 14 }}><label>Policy</label>
          <select value={f.type_id} onChange={(e) => setF({ ...f, type_id: e.target.value })} required>{balances.map((x) => <option key={x.type_id} value={x.type_id}>{x.type} · {d(x.remaining - x.pending)} left</option>)}</select>
        </div>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="field"><label>First day</label><input type="date" required min={canPast ? undefined : today} value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value, end_date: f.end_date && f.end_date >= e.target.value ? f.end_date : e.target.value })} /></div>
          <div className="field"><label>Last day away</label><input type="date" required min={f.start_date || (canPast ? undefined : today)} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></div>
        </div>
        {f.start_date && f.start_date === f.end_date && <label className="doc-check" style={{ marginBottom: 10 }}><input type="checkbox" checked={f.half_day} onChange={(e) => setF({ ...f, half_day: e.target.checked })} /> Half a day only</label>}
        {count != null && <div className={`lv-count${!forEmployee && left - count < floor ? ' over' : ''}`}>{count === 0 ? 'No working day between these dates.' : <>That is <strong>{days(count)}</strong> off work (weekends and public holidays are not counted).{b && ` You would have ${d(left - count)} left${left - count < 0 && left - count >= floor ? ', as an advance on future days' : ''}.`}</>}</div>}
        {!forEmployee && people.length > 0 && <div className="field"><label>Who covers for you (optional)</label><select value={f.backup_id} onChange={(e) => setF({ ...f, backup_id: e.target.value })}><option value="">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
        <div className="field"><label>Note (optional)</label><textarea rows="2" maxLength={1000} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
        <div className="field"><label>Proof{b?.needs_attachment && !forEmployee ? ' *' : ' (optional)'}</label><input type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" onChange={(e) => setFile(e.target.files?.[0] || null)} /></div>
        {forEmployee && <label className="doc-check"><input type="checkbox" checked={f.approved} onChange={(e) => setF({ ...f, approved: e.target.checked })} /> Record it as already signed off (leave that was agreed or already taken)</label>}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !f.type_id || !count}>{busy ? 'Sending…' : forEmployee ? 'File leave' : 'Send request'}</button>
        </div>
      </form>
    </div>
  )
}

// One request, with the buttons this viewer may use. showEmployee: on lists of several people.
export function RequestRow({ r, showEmployee = false, reload, setError }) {
  const [open, setOpen] = useState(false)
  const act = async (what, body) => { setError(''); try { await api.post(`/people/leave/requests/${r.id}/${what}`, body || {}); reload() } catch (e) { setError(e.message) } }
  const decline = () => { const reason = window.prompt('Why are you turning it down? (the employee sees this)', ''); if (reason != null) act('decline', { reason }) }
  const s = REQ_STATUS[r.status] || ['gray', r.status]
  return (
    <div className="lv-row">
      <div className="lv-row-main">
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>{showEmployee ? r.employee : r.type}</strong>
            {showEmployee && <span className="dim">{r.type}</span>}
            <span className={`badge ${s[0]}`}>{s[1]}</span>
            {r.status === 'pending' && <span className="small dim">with {r.waiting_on.join(' or ')}</span>}
          </div>
          <div className="small dim">{period(r)} · {days(r.days)}{r.backup ? ` · cover: ${r.backup}` : ''}{r.source === 'import' ? ' · imported' : r.source === 'hr' ? ` · recorded by ${r.requested_by_name}` : ''}</div>
          {r.status === 'declined' && r.decline_reason && <div className="small" style={{ color: 'var(--error)' }}>Reason: {r.decline_reason}</div>}
        </div>
        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
          {r.can_decide && <button className="btn sm" onClick={() => act('approve')}>Sign off</button>}
          {r.can_decide && <button className="btn ghost sm" onClick={decline}>Turn down</button>}
          {r.can_cancel && !r.can_decide && <button className="btn ghost sm" onClick={() => { if (window.confirm('Withdraw this leave?')) act('cancel') }}>Withdraw</button>}
          <button className="doc-icon-btn" title="Details" aria-label="Details" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="chevron-down" size={15} /></button>
        </div>
      </div>
      {open && <RequestDetail r={r} setError={setError} />}
    </div>
  )
}

// What is behind one request: the note, who filed it, the sign-off steps, the proof
export function RequestDetail({ r, setError }) {
  return (
    <div className="lv-detail">
      {r.reason && <div><span>Note</span>{r.reason}</div>}
      {r.backup && <div><span>Cover</span>{r.backup}</div>}
      <div><span>Filed</span>{when(r.created_at)}{r.requested_by_name ? ` by ${r.requested_by_name}` : ''}</div>
      {r.chain.length > 0 && <div><span>Sign-off</span>{r.chain.map((c, i) => <span key={i} className={`lv-step ${c.status}`}>{c.order}. {c.name} · {c.status === 'waiting' ? 'to decide' : c.status === 'skipped' ? 'not needed' : c.status === 'approved' ? 'signed off' : 'turned down'}</span>)}</div>}
      {r.decided_by_name && r.status !== 'pending' && <div><span>{REQ_STATUS[r.status]?.[1]}</span>by {r.decided_by_name}{r.decided_at ? ` on ${when(r.decided_at)}` : ''}</div>}
      {r.status === 'declined' && r.decline_reason && <div><span>Reason</span>{r.decline_reason}</div>}
      {r.has_attachment && <div><span>Proof</span><button type="button" className="pp-file-name" onClick={() => downloadFile(`/people/leave/requests/${r.id}/attachment`, r.attachment_name).catch((e) => setError(e.message))}>{r.attachment_name}</button></div>}
    </div>
  )
}

export function WhoIsOut({ out }) {
  const line = (x) => <div className="lv-out" key={x.id}><strong>{x.employee}</strong><span className="small dim">{x.type} · {period(x)}{x.backup ? ` · cover: ${x.backup}` : ''}</span></div>
  return (
    <div className="card">
      <h2 className="cp-h">Who is away</h2>
      <div className="stat-label">Today</div>
      {out.today.length ? out.today.map(line) : <div className="small dim" style={{ margin: '4px 0 12px' }}>Nobody is away.</div>}
      <div className="stat-label" style={{ marginTop: 12 }}>Next 30 days</div>
      {out.upcoming.length ? out.upcoming.map(line) : <div className="small dim" style={{ marginTop: 4 }}>No leave coming up.</div>}
    </div>
  )
}

// Upload an Excel file made from a template; shows what was imported and what was not
export function ImportModal({ title, intro, template, templateName, endpoint, extra = {}, onClose, onDone }) {
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const run = async () => { setBusy(true); setError(''); try { const r = await api.post(endpoint, { file: await readFile(file), ...extra }); setResult(r); onDone?.() } catch (e) { setError(e.message) } finally { setBusy(false) } }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{title}</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
        {!result ? (
          <>
            <p className="small dim" style={{ margin: '10px 0' }}>{intro}</p>
            <p style={{ margin: '0 0 12px' }}><button type="button" className="pp-file-name" onClick={() => downloadFile(template, templateName).catch((e) => setError(e.message))}>Download the Excel template</button></p>
            <input type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={!file || busy} onClick={run}>{busy ? 'Importing…' : 'Import'}</button></div>
          </>
        ) : (
          <>
            <p style={{ margin: '12px 0' }}><strong>{result.created}</strong> line{result.created === 1 ? '' : 's'} imported.</p>
            {result.skipped.length > 0 && <><div className="stat-label">Lines not imported</div><div className="pp-skipped">{result.skipped.map((s) => <div key={s.row}><strong>Line {s.row}</strong>{s.name ? ` · ${s.name}` : ''} <span className="dim">· {s.reason}</span></div>)}</div></>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}><button className="btn" onClick={onClose}>Done</button></div>
          </>
        )}
      </div>
    </div>
  )
}
