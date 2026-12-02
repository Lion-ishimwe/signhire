import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'
import { when } from './common.jsx'
import { RequestModal, RequestRow, RequestDetail, WhoIsOut, ImportModal, REQ_STATUS, days } from './leaveCommon.jsx'

// People -> Leave, for HR: Overview, All requests, All balances, Add / Deduct, Carried days.
const TABS = [['overview', 'At a glance'], ['requests', 'Requests'], ['balances', 'Balances'], ['adjust', 'Adjustments'], ['carried', 'Carry-over']]
const YEAR = new Date().getFullYear()
const n = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1))

export default function Leave() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'overview'
  const [error, setError] = useState('')
  return (
    <>
      <div className="page-head"><div><h1>Leave</h1><div className="small dim">Requests, balances and adjustments for everyone. Policies, the approval flow and your rules are in <Link to="/settings?tab=leave">Settings → Leave settings</Link>.</div></div></div>
      <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={`tab${tab === k ? ' active' : ''}`} onClick={() => { setError(''); setParams(k === 'overview' ? {} : { tab: k }) }}>{l}</button>)}</div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {tab === 'overview' && <Overview setError={setError} />}
      {tab === 'requests' && <Requests setError={setError} />}
      {tab === 'balances' && <Balances setError={setError} />}
      {tab === 'adjust' && <Adjust setError={setError} />}
      {tab === 'carried' && <Carried setError={setError} />}
    </>
  )
}

function Overview({ setError }) {
  const [d, setD] = useState(null)
  const load = () => api('/people/leave/overview').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">Loading…</div>
  return (
    <>
      <div className="lv-stats">
        <div><span>Awaiting sign-off</span><strong>{d.pending.length}</strong></div>
        <div><span>Away today</span><strong>{d.out.today.length}</strong></div>
        <div><span>Approved this year</span><strong>{d.stats.approved}</strong></div>
        <div><span>Days taken this year</span><strong>{n(d.stats.days)}</strong></div>
      </div>
      <div className="lv-two">
        <div className="card">
          <h2 className="cp-h">Awaiting sign-off {d.pending.length > 0 && <span className="badge amber">{d.pending.length}</span>}</h2>
          {d.pending.length === 0 ? <div className="small dim">Nothing is waiting.</div> : d.pending.map((r) => <RequestRow key={r.id} r={r} showEmployee reload={load} setError={setError} />)}
        </div>
        <WhoIsOut out={d.out} />
      </div>
    </>
  )
}

const initials = (name) => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?'
const NO_FILTER = { from: '', to: '', type_id: '', status: '', department_id: '' }

// Every request in one table: who, which leave, the dates, the days, what is left, the status.
function Requests({ setError }) {
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [opts, setOpts] = useState({ types: [], departments: [] })
  const [f, setF] = useState(NO_FILTER)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(null) // id of the request whose details are shown
  const [menu, setMenu] = useState(null) // { id, top, right }: the actions of one row, placed next to its button
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('click', close); window.addEventListener('scroll', close, true); window.addEventListener('resize', close); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('click', close); window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); document.removeEventListener('keydown', key) }
  }, [menu])
  const openMenu = (e, r) => {
    e.stopPropagation()
    if (menu?.id === r.id) return setMenu(null)
    const b = e.currentTarget.getBoundingClientRect()
    const below = window.innerHeight - b.bottom > 190
    setMenu({ id: r.id, right: Math.max(8, window.innerWidth - b.right), ...(below ? { top: b.bottom + 4 } : { bottom: window.innerHeight - b.top + 4 }) })
  }
  const [importing, setImporting] = useState(false)
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).toString()
  const load = () => api(`/people/leave/requests?${qs}`).then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load() }, [qs]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api('/people/leave/requests/filters').then(setOpts).catch(() => {}) }, [])
  const set = (patch) => setF((x) => ({ ...x, ...patch }))
  const filtered = Object.values(f).some(Boolean) || !!q
  const needle = q.trim().toLowerCase()
  const shown = (rows || []).filter((r) => !needle || `${r.employee} ${r.employee_no || ''} ${r.requested_by_name || ''}`.toLowerCase().includes(needle))
  const act = async (r, what, body) => { setError(''); try { await api.post(`/people/leave/requests/${r.id}/${what}`, body || {}); load() } catch (e) { setError(e.message) } }
  const decline = (r) => { const reason = window.prompt('Why are you turning it down? (the employee sees this)', ''); if (reason != null) act(r, 'decline', { reason }) }
  return (
    <>
      <div className="card lv-filters">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <strong>Filters</strong>
          {filtered && <button className="btn ghost sm" onClick={() => { setF(NO_FILTER); setQ('') }}>Clear filters</button>}
        </div>
        <div className="lv-filter-grid">
          <div className="field"><label htmlFor="lvf-from">From date</label><input id="lvf-from" type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} /></div>
          <div className="field"><label htmlFor="lvf-to">To date</label><input id="lvf-to" type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></div>
          <div className="field"><label htmlFor="lvf-type">Leave type</label><select id="lvf-type" value={f.type_id} onChange={(e) => set({ type_id: e.target.value })}><option value="">All leave types</option>{opts.types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.active ? '' : ' (not in use)'}</option>)}</select></div>
          <div className="field"><label htmlFor="lvf-status">Status</label><select id="lvf-status" value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="">Any status</option>{Object.entries(REQ_STATUS).map(([k, s]) => <option key={k} value={k}>{s[1]}</option>)}</select></div>
          <div className="field"><label htmlFor="lvf-dept">Department</label><select id="lvf-dept" value={f.department_id} onChange={(e) => set({ department_id: e.target.value })}><option value="">All departments</option>{opts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
          <div className="field"><label htmlFor="lvf-q">Employee</label><input id="lvf-q" placeholder="Name or employee number" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </div>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
        {rows && <span className="small dim">{shown.length} request{shown.length === 1 ? '' : 's'}</span>}
        <span style={{ marginLeft: 'auto' }} className="row">
          <Link className="btn ghost" to="/people/leave?tab=balances"><Icon name="plus" size={15} /> File for someone</Link>
          <button className="btn ghost" onClick={() => setImporting(true)}><Icon name="upload" size={15} /> Import from Excel</button>
          <button className="btn ghost" onClick={() => downloadFile(`/people/leave/requests/export?${qs}`, `leave-requests-${new Date().toISOString().slice(0, 10)}.xlsx`).catch((e) => setError(e.message))}><Icon name="download" size={15} /> Export</button>
        </span>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        {!rows ? <div className="dim" style={{ padding: 16 }}>Loading…</div> : shown.length === 0 ? <div className="small dim" style={{ padding: 16 }}>No leave request matches.</div> : (
          <table className="table lv-table lv-req-table">
            <thead><tr><th>Employee name</th><th>Employee No</th><th>Requested by</th><th>Leave type</th><th>Start date</th><th>End date</th><th className="num">Days</th><th className="num wrap">Remaining<br />balance</th><th>Status</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => {
                const s = REQ_STATUS[r.status] || ['gray', r.status]
                return [
                  <tr key={r.id} className={open === r.id ? 'open' : ''}>
                    <td><span className="lv-who"><span className="lv-initials" aria-hidden="true">{initials(r.employee)}</span><span><Link to={`/people/employees/${r.employee_id}?tab=leave`}><strong>{r.employee}</strong></Link>{r.department && <small>{r.department}</small>}</span></span></td>
                    <td className="nowrap">{r.employee_no || <span className="dim">—</span>}</td>
                    <td>{r.requested_by_name || <span className="dim">—</span>}{r.source === 'import' && <small className="dim"> (imported)</small>}</td>
                    <td className="nowrap">{r.type}</td>
                    <td className="nowrap">{when(r.start_date)}</td>
                    <td className="nowrap">{when(r.end_date)}</td>
                    <td className="num">{n(r.days)}</td>
                    <td className="num">{r.remaining == null ? <span className="dim">—</span> : <strong className={r.remaining < 0 ? 'lv-neg' : ''} title={`Left of ${r.type} in ${r.balance_year}`}>{n(r.remaining)}</strong>}</td>
                    <td><span className={`badge ${s[0]}`}>{s[1]}</span>{r.status === 'pending' && <small className="dim lv-with">with {r.waiting_on.join(' or ')}</small>}</td>
                    <td className="nowrap" style={{ textAlign: 'right' }}>
                      <button className="kebab" title="Actions" aria-label={`Actions for the request of ${r.employee}`} aria-haspopup="menu" aria-expanded={menu?.id === r.id} onClick={(e) => openMenu(e, r)}>⋮</button>
                      {menu?.id === r.id && (
                        <div className="kebab-menu lv-menu" role="menu" style={{ top: menu.top, bottom: menu.bottom, right: menu.right }}>
                          <button role="menuitem" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide details' : 'View details'}</button>
                          {r.can_decide && <button role="menuitem" onClick={() => act(r, 'approve')}>Sign off</button>}
                          {r.can_decide && <button role="menuitem" className="danger" onClick={() => decline(r)}>Turn down</button>}
                          {r.can_cancel && <button role="menuitem" className="danger" onClick={() => { if (window.confirm('Withdraw this leave?')) act(r, 'cancel') }}>Withdraw</button>}
                          <button role="menuitem" onClick={() => navigate(`/people/employees/${r.employee_id}?tab=leave`)}>Open employee</button>
                        </div>
                      )}
                    </td>
                  </tr>,
                  open === r.id && <tr key={`${r.id}-d`} className="lv-req-detail"><td colSpan="10"><RequestDetail r={r} setError={setError} /></td></tr>,
                ]
              })}
            </tbody>
          </table>
        )}
      </div>
      {importing && <ImportModal title="Import past leave" intro="Every line of the file is recorded as leave already signed off. Use it to bring in leave taken before you started with Signhire." template="/people/leave/requests/template" templateName="leave-history-template.xlsx" endpoint="/people/leave/requests/import" onClose={() => setImporting(false)} onDone={load} />}
    </>
  )
}

function Balances({ setError }) {
  const [d, setD] = useState(null)
  const [year, setYear] = useState(YEAR)
  const [q, setQ] = useState('')
  const [asking, setAsking] = useState(null)
  const load = () => api(`/people/leave/balances?year=${year}`).then(setD).catch((e) => setError(e.message))
  useEffect(() => { setD(null); load() }, [year]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">Loading…</div>
  const list = d.employees.filter((e) => !q || e.name.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input style={{ width: 240 }} placeholder="Search an employee…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select style={{ width: 'auto' }} value={year} onChange={(e) => setYear(Number(e.target.value))}>{[YEAR + 1, YEAR, YEAR - 1, YEAR - 2].map((y) => <option key={y}>{y}</option>)}</select>
        <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={() => downloadFile(`/people/leave/balances/export?year=${year}`, `leave-balances-${year}.xlsx`).catch((e) => setError(e.message))}><Icon name="download" size={15} /> Export</button>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="table lv-table">
          <thead><tr><th>Employee</th>{d.types.map((t) => <th key={t.id} title={`${t.days} per ${t.frequency}`}>{t.name}{t.employee_group !== 'all' ? ` (${t.employee_group})` : ''}</th>)}<th /></tr></thead>
          <tbody>
            {list.map((e) => (
              <tr key={e.id}>
                <td><Link to={`/people/employees/${e.id}?tab=leave`}><strong>{e.name}</strong></Link><div className="small dim">{e.department || ''}</div></td>
                {d.types.map((t) => { const b = e.balances.find((x) => x.type_id === t.id); return <td key={t.id}>{b ? <span title={`Entitlement ${n(b.entitlement)}, carried ${n(b.carried)}, adjusted ${n(b.adjustments)}, taken ${n(b.used)}, waiting ${n(b.pending)}`}><strong className={b.remaining < 0 ? 'lv-neg' : ''}>{n(b.remaining)}</strong> <span className="small dim">/ {n(b.entitlement + b.carried + b.adjustments)}</span></span> : <span className="dim">—</span>}</td> })}
                <td style={{ textAlign: 'right' }}><button className="btn ghost sm" disabled={!e.balances.length} onClick={() => setAsking(e)}>File leave</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="small dim" style={{ padding: 16 }}>No employee.</div>}
      </div>
      {asking && <RequestModal balances={asking.balances} forEmployee={asking} onClose={() => setAsking(null)} onDone={load} />}
    </>
  )
}

function Adjust({ setError }) {
  const [rows, setRows] = useState(null)
  const [opts, setOpts] = useState(null)
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const [f, setF] = useState({ employee_id: '', type_id: '', days: '', direction: 'add', recurring: false, reason: '' })
  const load = () => api(`/people/leave/adjustments?year=${YEAR}`).then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load(); api('/people/leave/settings').then(setOpts).catch(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (e) => {
    e.preventDefault(); setError('')
    try { await api.post('/people/leave/adjustments', { ...f, year: YEAR }); setAdding(false); setF({ employee_id: '', type_id: '', days: '', direction: 'add', recurring: false, reason: '' }); load() } catch (err) { setError(err.message) }
  }
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="small dim" style={{ maxWidth: 640 }}>Credit or debit days by hand: opening balances from before Signhire, or a correction. Every adjustment is kept with who made it and why.</div>
        <span className="row"><button className="btn ghost" onClick={() => setImporting(true)}><Icon name="upload" size={15} /> Import from Excel</button><button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> New adjustment</button></span>
      </div>
      <div className="card" style={{ padding: 0 }}>
        {!rows ? <div className="dim" style={{ padding: 16 }}>Loading…</div> : rows.length === 0 ? <div className="small dim" style={{ padding: 16 }}>No adjustment in {YEAR}.</div> : (
          <table className="table lv-table">
            <thead><tr><th>Employee</th><th>Policy</th><th>Days</th><th>Note</th><th>By</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><strong>{r.employee}</strong></td><td>{r.type}</td>
                <td><strong className={r.kind === 'deduct' ? 'lv-neg' : 'lv-pos'}>{r.kind === 'deduct' ? '−' : '+'}{n(r.days)}</strong>{r.recurring && <span className="small dim"> every month</span>}</td>
                <td className="small">{r.reason || '—'}</td><td className="small dim">{r.created_by_name} · {when(r.created_at)}</td>
                <td style={{ textAlign: 'right' }}><button className="doc-icon-btn" title="Remove" aria-label="Remove" onClick={async () => { if (window.confirm('Remove this adjustment?')) { try { await api.delete(`/people/leave/adjustments/${r.id}`); load() } catch (e) { setError(e.message) } } }}><Icon name="trash" size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {adding && opts && (
        <div className="modal-backdrop" onClick={() => setAdding(false)}>
          <form className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2 style={{ marginTop: 0 }}>New adjustment</h2>
            <div className="field"><label>Employee</label><select required value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">Choose…</option>{opts.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
            <div className="field"><label>Policy</label><select required value={f.type_id} onChange={(e) => setF({ ...f, type_id: e.target.value })}><option value="">Choose…</option>{opts.types.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label>Days</label><input type="number" min="0.5" step="0.5" required value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></div>
              <div className="field"><label>Direction</label><select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="add">Credit (give days)</option><option value="deduct">Debit (take days back)</option></select></div>
            </div>
            <label className="doc-check" style={{ marginBottom: 10 }}><input type="checkbox" checked={f.recurring} onChange={(e) => setF({ ...f, recurring: e.target.checked })} /> Repeat it every month from now (instead of once)</label>
            <div className="field"><label>Note (optional)</label><input maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button type="button" className="btn ghost" onClick={() => setAdding(false)}>Cancel</button><button className="btn">Save</button></div>
          </form>
        </div>
      )}
      {importing && <ImportModal title="Import adjustments" intro="Credit or debit days for many employees at once." template="/people/leave/adjustments/template" templateName="leave-adjustments-template.xlsx" endpoint="/people/leave/adjustments/import" extra={{ year: YEAR }} onClose={() => setImporting(false)} onDone={load} />}
    </>
  )
}

function Carried({ setError }) {
  const [d, setD] = useState(null)
  useEffect(() => { api('/people/leave/carried').then(setD).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">Loading…</div>
  const c = d.carry
  return (
    <>
      <div className="muted-note" style={{ marginBottom: 12 }}>
        {c.type === 'none' ? 'Unused days lapse with the year: nothing rolls over.' : `Unused days of the policies set to "Roll over" move into the next year${c.max_days != null ? `, capped at ${c.max_days} days` : ''}${c.type === 'no_expire' ? ' and stay for good' : c.frequency === 'yearly' ? ` and must be used within ${c.years} year${c.years === 1 ? '' : 's'}` : ` and must be used by ${c.day}/${c.month} of that year`}.`} Change it in <Link to="/settings?tab=leave&part=carry">Settings → Leave settings</Link>.
      </div>
      <div className="card" style={{ padding: 0 }}>
        {d.rows.length === 0 ? <div className="small dim" style={{ padding: 16 }}>Nobody has days rolled over.</div> : (
          <table className="table lv-table">
            <thead><tr><th>Employee</th><th>Policy</th><th>From</th><th>Days rolled over</th><th>Use by</th></tr></thead>
            <tbody>{d.rows.map((r, i) => <tr key={i}><td><strong>{r.employee}</strong></td><td>{r.type}</td><td>{r.from_year}</td><td>{days(r.days)}</td><td>{r.expires_on ? <span className={r.expired ? 'lv-neg' : ''}>{when(r.expires_on)}{r.expired ? ' (lapsed)' : ''}</span> : 'No deadline'}</td></tr>)}</tbody>
          </table>
        )}
      </div>
    </>
  )
}
