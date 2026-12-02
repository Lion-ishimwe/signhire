import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { when } from './common.jsx'
import { RequestModal, RequestRow, RequestDetail, WhoIsOut, ImportModal, REQ_STATUS, statusLabel, waitingOn, freqLabel, groupLabel, days } from './leaveCommon.jsx'

// People -> Leave, for HR: Overview, All requests, All balances, Add / Deduct, Carried days.
const TABS = [['overview', 'lv_tab_overview'], ['requests', 'lv_tab_requests'], ['balances', 'lv_tab_balances'], ['adjust', 'lv_tab_adjust'], ['carried', 'lv_tab_carried']]
const YEAR = new Date().getFullYear()
const n = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1))

export default function Leave() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'overview'
  const [error, setError] = useState('')
  return (
    <>
      <div className="page-head"><div><h1>{t('leave')}</h1><div className="small dim">{t('lv_intro')} <Link to="/settings?tab=leave">{t('settings')} → {t('set_leave')}</Link>.</div></div></div>
      <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={`tab${tab === k ? ' active' : ''}`} onClick={() => { setError(''); setParams(k === 'overview' ? {} : { tab: k }) }}>{t(l)}</button>)}</div>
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
  const { t } = useI18n()
  const [d, setD] = useState(null)
  const load = () => api('/people/leave/overview').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">{t('loading')}</div>
  return (
    <>
      <div className="lv-stats">
        <div><span>{t('lv_st_pending')}</span><strong>{d.pending.length}</strong></div>
        <div><span>{t('lv_away_today')}</span><strong>{d.out.today.length}</strong></div>
        <div><span>{t('lv_approved_year')}</span><strong>{d.stats.approved}</strong></div>
        <div><span>{t('lv_days_year')}</span><strong>{n(d.stats.days)}</strong></div>
      </div>
      <div className="lv-two">
        <div className="card">
          <h2 className="cp-h">{t('lv_st_pending')} {d.pending.length > 0 && <span className="badge amber">{d.pending.length}</span>}</h2>
          {d.pending.length === 0 ? <div className="small dim">{t('lv_nothing_waiting')}</div> : d.pending.map((r) => <RequestRow key={r.id} r={r} showEmployee reload={load} setError={setError} />)}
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
  const { t } = useI18n()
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
  const active = Object.values(f).filter(Boolean).length + (q ? 1 : 0)
  const [filtersOpen, setFiltersOpen] = useState(false)
  useEffect(() => {
    if (!filtersOpen) return
    const close = () => setFiltersOpen(false)
    const key = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('click', close); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', key) }
  }, [filtersOpen])
  const needle = q.trim().toLowerCase()
  const shown = (rows || []).filter((r) => !needle || `${r.employee} ${r.employee_no || ''} ${r.requested_by_name || ''}`.toLowerCase().includes(needle))
  const act = async (r, what, body) => { setError(''); try { await api.post(`/people/leave/requests/${r.id}/${what}`, body || {}); load() } catch (e) { setError(e.message) } }
  const decline = (r) => { const reason = window.prompt(t('lv_decline_why'), ''); if (reason != null) act(r, 'decline', { reason }) }
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '0 0 12px' }}>
        <span className="lv-filter-wrap" onClick={(e) => e.stopPropagation()}>
          <button className={`btn ghost${active ? ' lv-filter-on' : ''}`} aria-haspopup="dialog" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((o) => !o)}>
            <Icon name="filter" size={15} /> {t('lv_filters')}{active > 0 && <span className="lv-filter-count">{active}</span>} <Icon name="chevron-down" size={14} />
          </button>
          {filtersOpen && (
            <div className="card lv-filter-pop" role="dialog" aria-label={t('lv_filters')} onClick={(e) => e.stopPropagation()}>
              <div className="lv-filter-grid">
                <div className="field"><label htmlFor="lvf-from">{t('lv_from_date')}</label><input id="lvf-from" type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} /></div>
                <div className="field"><label htmlFor="lvf-to">{t('lv_to_date')}</label><input id="lvf-to" type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></div>
                <div className="field"><label htmlFor="lvf-type">{t('lv_leave_type')}</label><select id="lvf-type" value={f.type_id} onChange={(e) => set({ type_id: e.target.value })}><option value="">{t('lv_all_types')}</option>{opts.types.map((ty) => <option key={ty.id} value={ty.id}>{ty.name}{ty.active ? '' : ` ${t('lv_not_in_use')}`}</option>)}</select></div>
                <div className="field"><label htmlFor="lvf-status">{t('status')}</label><select id="lvf-status" value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="">{t('lv_any_status')}</option>{Object.keys(REQ_STATUS).map((k) => <option key={k} value={k}>{statusLabel(k, t)}</option>)}</select></div>
                <div className="field"><label htmlFor="lvf-dept">{t('lv_department')}</label><select id="lvf-dept" value={f.department_id} onChange={(e) => set({ department_id: e.target.value })}><option value="">{t('lv_all_departments')}</option>{opts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
                <div className="field"><label htmlFor="lvf-q">{t('lv_employee')}</label><input id="lvf-q" placeholder={t('lv_q_ph')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
                <button className="btn ghost sm" disabled={!filtered} onClick={() => { setF(NO_FILTER); setQ('') }}>{t('lv_clear_filters')}</button>
                <button className="btn sm" onClick={() => setFiltersOpen(false)}>{t('lv_filters_done')}</button>
              </div>
            </div>
          )}
        </span>
        {filtered && !filtersOpen && <button className="btn ghost sm" onClick={() => { setF(NO_FILTER); setQ('') }}>{t('lv_clear_filters')}</button>}
        {rows && <span className="small dim">{t(shown.length === 1 ? 'lv_n_requests_one' : 'lv_n_requests_many').replace('{n}', shown.length)}</span>}
        <span style={{ marginLeft: 'auto' }} className="row">
          <Link className="btn ghost" to="/people/leave?tab=balances"><Icon name="plus" size={15} /> {t('lv_file_someone')}</Link>
          <button className="btn ghost" onClick={() => setImporting(true)}><Icon name="upload" size={15} /> {t('lv_import_excel')}</button>
          <button className="btn ghost" onClick={() => downloadFile(`/people/leave/requests/export?${qs}`, `leave-requests-${new Date().toISOString().slice(0, 10)}.xlsx`).catch((e) => setError(e.message))}><Icon name="download" size={15} /> {t('lv_export')}</button>
        </span>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        {!rows ? <div className="dim" style={{ padding: 16 }}>{t('loading')}</div> : shown.length === 0 ? <div className="small dim" style={{ padding: 16 }}>{t('lv_no_match')}</div> : (
          <table className="table lv-table lv-req-table">
            <thead><tr><th>{t('lv_col_name')}</th><th>{t('lv_col_no')}</th><th>{t('lv_col_by')}</th><th>{t('lv_leave_type')}</th><th>{t('lv_col_start')}</th><th>{t('lv_col_end')}</th><th className="num">{t('lv_col_days')}</th><th className="num">{t('lv_col_remaining')}</th><th>{t('status')}</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => {
                return [
                  <tr key={r.id} className={open === r.id ? 'open' : ''}>
                    <td><span className="lv-who"><span className="lv-initials" aria-hidden="true">{initials(r.employee)}</span><span><Link to={`/people/employees/${r.employee_id}?tab=leave`}><strong>{r.employee}</strong></Link>{r.department && <small>{r.department}</small>}</span></span></td>
                    <td className="nowrap">{r.employee_no || <span className="dim">—</span>}</td>
                    <td>{r.requested_by_name || <span className="dim">—</span>}{r.source === 'import' && <small className="dim"> ({t('lv_imported')})</small>}</td>
                    <td className="nowrap">{r.type}</td>
                    <td className="nowrap">{when(r.start_date)}</td>
                    <td className="nowrap">{when(r.end_date)}</td>
                    <td className="num">{n(r.days)}</td>
                    <td className="num">{r.remaining == null ? <span className="dim">—</span> : <strong className={r.remaining < 0 ? 'lv-neg' : ''} title={t('lv_left_of').replace('{type}', r.type).replace('{year}', r.balance_year)}>{n(r.remaining)}</strong>}</td>
                    <td><span className={`badge ${REQ_STATUS[r.status] || 'gray'}`}>{statusLabel(r.status, t)}</span>{r.status === 'pending' && <small className="dim lv-with">{t('lv_with').replace('{who}', waitingOn(r, t))}</small>}</td>
                    <td className="nowrap" style={{ textAlign: 'right' }}>
                      <button className="kebab" title={t('actions')} aria-label={t('lv_actions_for').replace('{name}', r.employee)} aria-haspopup="menu" aria-expanded={menu?.id === r.id} onClick={(e) => openMenu(e, r)}>⋮</button>
                      {menu?.id === r.id && (
                        <div className="kebab-menu lv-menu" role="menu" style={{ top: menu.top, bottom: menu.bottom, right: menu.right }}>
                          <button role="menuitem" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? t('lv_hide_details') : t('lv_view_details')}</button>
                          {r.can_decide && <button role="menuitem" onClick={() => act(r, 'approve')}>{t('lv_approve')}</button>}
                          {r.can_decide && <button role="menuitem" className="danger" onClick={() => decline(r)}>{t('lv_decline')}</button>}
                          {r.can_cancel && <button role="menuitem" className="danger" onClick={() => { if (window.confirm(t('lv_cancel_confirm'))) act(r, 'cancel') }}>{t('lv_cancel')}</button>}
                          <button role="menuitem" onClick={() => navigate(`/people/employees/${r.employee_id}?tab=leave`)}>{t('lv_open_employee')}</button>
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
      {importing && <ImportModal title={t('lv_imp_past_title')} intro={t('lv_imp_past_intro')} template="/people/leave/requests/template" templateName="leave-history-template.xlsx" endpoint="/people/leave/requests/import" onClose={() => setImporting(false)} onDone={load} />}
    </>
  )
}

function Balances({ setError }) {
  const { t } = useI18n()
  const [d, setD] = useState(null)
  const [year, setYear] = useState(YEAR)
  const [q, setQ] = useState('')
  const [asking, setAsking] = useState(null)
  const load = () => api(`/people/leave/balances?year=${year}`).then(setD).catch((e) => setError(e.message))
  useEffect(() => { setD(null); load() }, [year]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">{t('loading')}</div>
  const list = d.employees.filter((e) => !q || e.name.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input style={{ width: 240 }} placeholder={t('lv_search_emp')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select style={{ width: 'auto' }} value={year} onChange={(e) => setYear(Number(e.target.value))}>{[YEAR + 1, YEAR, YEAR - 1, YEAR - 2].map((y) => <option key={y}>{y}</option>)}</select>
        <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={() => downloadFile(`/people/leave/balances/export?year=${year}`, `leave-balances-${year}.xlsx`).catch((e) => setError(e.message))}><Icon name="download" size={15} /> {t('lv_export')}</button>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="table lv-table">
          <thead><tr><th>{t('lv_employee')}</th>{d.types.map((ty) => <th key={ty.id} title={t('lv_per').replace('{n}', ty.days).replace('{freq}', freqLabel(ty.frequency, t))}>{ty.name}{ty.employee_group !== 'all' ? ` (${groupLabel(ty.employee_group, t)})` : ''}</th>)}<th /></tr></thead>
          <tbody>
            {list.map((e) => (
              <tr key={e.id}>
                <td><Link to={`/people/employees/${e.id}?tab=leave`}><strong>{e.name}</strong></Link><div className="small dim">{e.department || ''}</div></td>
                {d.types.map((ty) => { const b = e.balances.find((x) => x.type_id === ty.id); return <td key={ty.id}>{b ? <span title={t('lv_bal_tip').replace('{e}', n(b.entitlement)).replace('{c}', n(b.carried)).replace('{a}', n(b.adjustments)).replace('{u}', n(b.used)).replace('{p}', n(b.pending))}><strong className={b.remaining < 0 ? 'lv-neg' : ''}>{n(b.remaining)}</strong> <span className="small dim">/ {n(b.entitlement + b.carried + b.adjustments)}</span></span> : <span className="dim">—</span>}</td> })}
                <td style={{ textAlign: 'right' }}><button className="btn ghost sm" disabled={!e.balances.length} onClick={() => setAsking(e)}>{t('lv_file')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="small dim" style={{ padding: 16 }}>{t('lv_no_employee')}</div>}
      </div>
      {asking && <RequestModal balances={asking.balances} forEmployee={asking} onClose={() => setAsking(null)} onDone={load} />}
    </>
  )
}

function Adjust({ setError }) {
  const { t } = useI18n()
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
        <div className="small dim" style={{ maxWidth: 640 }}>{t('lv_adj_intro')}</div>
        <span className="row"><button className="btn ghost" onClick={() => setImporting(true)}><Icon name="upload" size={15} /> {t('lv_import_excel')}</button><button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> {t('lv_new_adj')}</button></span>
      </div>
      <div className="card" style={{ padding: 0 }}>
        {!rows ? <div className="dim" style={{ padding: 16 }}>{t('loading')}</div> : rows.length === 0 ? <div className="small dim" style={{ padding: 16 }}>{t('lv_no_adj').replace('{year}', YEAR)}</div> : (
          <table className="table lv-table">
            <thead><tr><th>{t('lv_employee')}</th><th>{t('lv_policy')}</th><th>{t('lv_col_days')}</th><th>{t('lv_note')}</th><th>{t('lv_col_author')}</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><strong>{r.employee}</strong></td><td>{r.type}</td>
                <td><strong className={r.kind === 'deduct' ? 'lv-neg' : 'lv-pos'}>{r.kind === 'deduct' ? '−' : '+'}{n(r.days)}</strong>{r.recurring && <span className="small dim"> {t('lv_every_month')}</span>}</td>
                <td className="small">{r.reason || '—'}</td><td className="small dim">{r.created_by_name} · {when(r.created_at)}</td>
                <td style={{ textAlign: 'right' }}><button className="doc-icon-btn" title={t('remove')} aria-label={t('remove')} onClick={async () => { if (window.confirm(t('lv_adj_remove_confirm'))) { try { await api.delete(`/people/leave/adjustments/${r.id}`); load() } catch (e) { setError(e.message) } } }}><Icon name="trash" size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {adding && opts && (
        <div className="modal-backdrop" onClick={() => setAdding(false)}>
          <form className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2 style={{ marginTop: 0 }}>{t('lv_new_adj')}</h2>
            <div className="field"><label>{t('lv_employee')}</label><select required value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">{t('lv_choose')}</option>{opts.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
            <div className="field"><label>{t('lv_policy')}</label><select required value={f.type_id} onChange={(e) => setF({ ...f, type_id: e.target.value })}><option value="">{t('lv_choose')}</option>{opts.types.filter((ty) => ty.active).map((ty) => <option key={ty.id} value={ty.id}>{ty.name}</option>)}</select></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label>{t('lv_col_days')}</label><input type="number" min="0.5" step="0.5" required value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></div>
              <div className="field"><label>{t('lv_direction')}</label><select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="add">{t('lv_credit')}</option><option value="deduct">{t('lv_debit')}</option></select></div>
            </div>
            <label className="doc-check" style={{ marginBottom: 10 }}><input type="checkbox" checked={f.recurring} onChange={(e) => setF({ ...f, recurring: e.target.checked })} /> {t('lv_repeat')}</label>
            <div className="field"><label>{t('lv_note_opt')}</label><input maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button type="button" className="btn ghost" onClick={() => setAdding(false)}>{t('cancel')}</button><button className="btn">{t('save')}</button></div>
          </form>
        </div>
      )}
      {importing && <ImportModal title={t('lv_imp_adj_title')} intro={t('lv_imp_adj_intro')} template="/people/leave/adjustments/template" templateName="leave-adjustments-template.xlsx" endpoint="/people/leave/adjustments/import" extra={{ year: YEAR }} onClose={() => setImporting(false)} onDone={load} />}
    </>
  )
}

function Carried({ setError }) {
  const { t } = useI18n()
  const [d, setD] = useState(null)
  useEffect(() => { api('/people/leave/carried').then(setD).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">{t('loading')}</div>
  const c = d.carry
  return (
    <>
      <div className="muted-note" style={{ marginBottom: 12 }}>
        {c.type === 'none' ? t('lv_carry_none') : `${t('lv_carry_base')}${c.max_days != null ? t('lv_carry_cap').replace('{n}', c.max_days) : ''} ${c.type === 'no_expire' ? t('lv_carry_forever') : c.frequency === 'yearly' ? t(c.years === 1 ? 'lv_carry_years_one' : 'lv_carry_years_many').replace('{n}', c.years) : t('lv_carry_by').replace('{day}', c.day).replace('{month}', c.month)}.`} {t('lv_change_in')} <Link to="/settings?tab=leave&part=carry">{t('settings')} → {t('set_leave')}</Link>.
      </div>
      <div className="card" style={{ padding: 0 }}>
        {d.rows.length === 0 ? <div className="small dim" style={{ padding: 16 }}>{t('lv_nobody_rolled')}</div> : (
          <table className="table lv-table">
            <thead><tr><th>{t('lv_employee')}</th><th>{t('lv_policy')}</th><th>{t('lv_col_from')}</th><th>{t('lv_col_rolled')}</th><th>{t('lv_col_use_by')}</th></tr></thead>
            <tbody>{d.rows.map((r, i) => <tr key={i}><td><strong>{r.employee}</strong></td><td>{r.type}</td><td>{r.from_year}</td><td>{days(r.days, t)}</td><td>{r.expires_on ? <span className={r.expired ? 'lv-neg' : ''}>{when(r.expires_on)}{r.expired ? ` ${t('lv_lapsed')}` : ''}</span> : t('lv_no_deadline')}</td></tr>)}</tbody>
          </table>
        )}
      </div>
    </>
  )
}
