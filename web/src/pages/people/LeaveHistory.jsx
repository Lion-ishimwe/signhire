import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { when } from './common.jsx'
import { REQ_STATUS, statusLabel } from './leaveCommon.jsx'

const n = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1))
const signed = (v) => (v > 0 ? `+${n(v)}` : v < 0 ? `−${n(-v)}` : '—')

// One leave type's year: what it started with, then every month what was added,
// what was taken and what was left. Months still to come are what is already known.
function Statement({ d }) {
  const { t, lang } = useI18n()
  const [typeId, setTypeId] = useState(null)
  const list = d.statement || []
  if (list.length === 0) return null
  const s = list.find((x) => x.type_id === typeId) || list.find((x) => /annual|annuel/i.test(x.type)) || list[0]
  const thisYear = d.year === Number(d.today.slice(0, 4))
  const done = s.months.filter((m) => m.state !== 'expected')
  const added = Math.round(done.reduce((a, m) => a + m.added, 0) * 100) / 100
  const month = (m) => new Date(2024, m - 1, 1).toLocaleDateString(lang, { month: 'long' })
  return (
    <div className="lh-st">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <div><strong>{t('lh_statement')}</strong><div className="small dim">{t('lh_statement_d')}</div></div>
        <label className="lh-year"><span className="small dim">{t('lv_leave_type')}</span>
          <select value={s.type_id} onChange={(e) => setTypeId(Number(e.target.value))} style={{ width: 'auto' }}>{list.map((x) => <option key={x.type_id} value={x.type_id}>{x.type}</option>)}</select>
        </label>
      </div>
      <div className="lh-totals">
        <div><span>{t('lh_opening')}</span><strong>{n(s.opening)}</strong></div>
        <div><span>{thisYear ? t('lh_added') : t('lh_added_year')}</span><strong>{n(added)}</strong></div>
        <div><span>{t('lh_days_taken')}</span><strong>{n(s.taken)}</strong></div>
        <div><span>{t('lh_days_pending')}</span><strong>{n(s.pending)}</strong></div>
        <div className="lh-now"><span>{thisYear ? t('lh_now') : t('lh_closing')}</span><strong>{n(thisYear ? s.remaining : s.closing)}</strong></div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="table lv-table lh-months">
          <thead><tr><th>{t('lh_month')}</th><th className="num">{t('lh_col_added')}</th><th className="num">{t('lh_col_taken')}</th><th className="num">{t('lh_col_pending')}</th><th className="num">{t('lh_col_balance')}</th></tr></thead>
          <tbody>
            <tr className="lh-open"><td>{t('lh_opening')}</td><td className="num" /><td className="num" /><td className="num" /><td className="num">{n(s.opening)}</td></tr>
            {s.months.map((m) => (
              <tr key={m.month} className={m.state === 'expected' ? 'lh-exp' : m.state === 'current' ? 'lh-cur' : ''}>
                <td style={{ textTransform: 'capitalize' }}>{month(m.month)}{m.state === 'current' && <span className="badge blue" style={{ marginLeft: 8, textTransform: 'none' }}>{t('lh_this_month')}</span>}{m.state === 'expected' && <span className="badge gray" style={{ marginLeft: 8, textTransform: 'none' }}>{t('lh_expected')}</span>}</td>
                <td className="num">{signed(m.added)}</td>
                <td className="num">{m.taken ? n(m.taken) : '—'}</td>
                <td className="num">{m.pending ? n(m.pending) : '—'}</td>
                <td className="num"><strong>{n(m.balance)}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// What the balances would be on a later day, up to the end of next year
function Forecast({ employeeId, today }) {
  const { t } = useI18n()
  const [date, setDate] = useState('')
  const [f, setF] = useState(null)
  const [err, setErr] = useState('')
  const max = `${Number(today.slice(0, 4)) + 1}-12-31`
  useEffect(() => {
    setF(null); setErr('')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || date > max) return undefined
    let on = true
    api(`/people/leave/history/${employeeId}/forecast?date=${date}`).then((x) => { if (on) setF(x) }).catch((e) => { if (on) setErr(e.message) })
    return () => { on = false }
  }, [employeeId, date]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="lh-calc">
      <strong>{t('lh_calc')}</strong>
      <div className="small dim" style={{ marginBottom: 8 }}>{t('lh_calc_d')}</div>
      <label className="lh-year"><span className="small dim">{t('lh_calc_date')}</span>
        <input type="date" value={date} min={today} max={max} onChange={(e) => setDate(e.target.value)} style={{ width: 'auto' }} />
      </label>
      {err && <div className="error-text" style={{ marginTop: 8 }}>{err}</div>}
      {f && (
        <>
          <div style={{ overflowX: 'auto', marginTop: 10 }}>
            <table className="table lv-table lh-months">
              <thead><tr><th>{t('lv_leave_type')}</th><th className="num">{t('lh_calc_avail').replace('{date}', when(f.date))}</th><th className="num">{t('lh_col_pending')}</th><th className="num">{t('lh_calc_if')}</th></tr></thead>
              <tbody>
                {f.types.map((x) => (
                  <tr key={x.type_id}>
                    <td>{x.type}{x.carried_in > 0 && <small>{t('lh_calc_carried').replace('{n}', n(x.carried_in))}{x.carry_expires ? ` · ${t('lh_calc_expires').replace('{date}', when(x.carry_expires))}` : ''}</small>}</td>
                    <td className="num"><strong>{n(x.available)}</strong></td>
                    <td className="num">{x.pending ? n(x.pending) : '—'}</td>
                    <td className="num">{x.pending ? n(x.if_pending) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="small dim" style={{ marginTop: 6 }}>{f.estimate ? t('lh_calc_est') : t('lh_calc_note')}</div>
        </>
      )}
    </div>
  )
}

// The leave history of one employee: every leave of a year, whatever became of
// it, with what was taken per leave type. Read-only. Who may open someone
// else's history is decided in Leave settings; HR always may, and everyone
// sees their own.
export default function LeaveHistory({ employeeId, showName = false, refresh = 0, setError }) {
  const { t } = useI18n()
  const [year, setYear] = useState(null)
  const [d, setD] = useState(null)
  useEffect(() => {
    let on = true
    setD(null)
    api(`/people/leave/history/${employeeId}${year ? `?year=${year}` : ''}`).then((x) => { if (on) setD(x) }).catch((e) => { if (on) setError(e.message) })
    return () => { on = false }
  }, [employeeId, year, refresh]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim" style={{ padding: 8 }}>{t('loading')}</div>
  const used = d.balances.filter((b) => b.used > 0 || b.pending > 0)
  return (
    <div className="lh">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <div style={{ minWidth: 0 }}>
          {showName && <strong>{d.employee.name}</strong>}
          {showName && <div className="small dim">{[d.employee.employee_no, d.employee.job_title, d.employee.department].filter(Boolean).join(' · ')}</div>}
        </div>
        <label className="lh-year"><span className="small dim">{t('lh_year')}</span>
          <select value={d.year} onChange={(e) => setYear(Number(e.target.value))} style={{ width: 'auto' }}>{d.years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
        </label>
      </div>
      <div className="lh-totals">
        <div><span>{t('lh_requests')}</span><strong>{d.requests.length}</strong></div>
        <div><span>{t('lh_days_taken')}</span><strong>{n(d.totals.taken)}</strong></div>
        <div><span>{t('lh_days_pending')}</span><strong>{n(d.totals.pending)}</strong></div>
        {used.map((b) => <div key={b.type_id}><span>{b.type}</span><strong>{n(b.used)}<small> / {n(b.entitlement + b.carried + b.adjustments)}</small></strong></div>)}
      </div>
      <Statement d={d} />
      {d.year === Number(d.today.slice(0, 4)) && (d.statement || []).length > 0 && <Forecast employeeId={employeeId} today={d.today} />}
      <div style={{ margin: '16px 0 8px' }}><strong>{t('lh_list')}</strong></div>
      {d.requests.length === 0 ? <div className="small dim" style={{ padding: '10px 2px' }}>{t('lh_none').replace('{year}', d.year)}</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="table lv-table lv-req-table">
            <thead><tr><th>{t('lv_leave_type')}</th><th>{t('lv_col_start')}</th><th>{t('lv_col_end')}</th><th className="num">{t('lv_col_days')}</th><th>{t('status')}</th><th>{t('lv_col_by')}</th><th>{t('lh_decided_by')}</th></tr></thead>
            <tbody>
              {d.requests.map((r) => (
                <tr key={r.id}>
                  <td>{r.type}{r.reason && <small>{r.reason}</small>}</td>
                  <td className="nowrap">{when(r.start_date)}</td>
                  <td className="nowrap">{when(r.end_date)}</td>
                  <td className="num">{n(r.days)}</td>
                  <td><span className={`badge ${REQ_STATUS[r.status] || 'gray'}`}>{statusLabel(r.status, t)}</span>{r.status === 'declined' && r.decline_reason && <small>{r.decline_reason}</small>}</td>
                  <td>{r.requested_by_name || <span className="dim">—</span>}{r.source === 'import' && <small>{t('lh_imported')}</small>}</td>
                  <td>{r.decided_by_name || <span className="dim">—</span>}{r.decided_at && <small>{when(r.decided_at)}</small>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// For supervisors and the people chosen in Leave settings: pick someone, read their history.
export function TeamHistory({ setError }) {
  const { t } = useI18n()
  const [people, setPeople] = useState(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(null)
  useEffect(() => { api('/people/leave/history/people').then((x) => setPeople(x.people)).catch(() => setPeople([])) }, [])
  if (!people || people.length === 0) return null
  const needle = q.trim().toLowerCase()
  const matches = people.filter((p) => !needle || `${p.name} ${p.employee_no || ''} ${p.department || ''}`.toLowerCase().includes(needle))
  const shown = matches.slice(0, 10)
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <h2 className="cp-h" style={{ marginBottom: 2 }}>{t('lh_team_title')}</h2>
      <div className="small dim" style={{ marginBottom: 10 }}>{t('lh_team_intro')}</div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('lvs_pick_ph')} aria-label={t('lvs_pick_ph')} style={{ maxWidth: 420 }} />
      <div className="lh-people">
        {shown.map((p) => (
          <button type="button" key={p.id} className={open === p.id ? 'on' : ''} aria-pressed={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
            <strong>{p.name}</strong><small>{[p.employee_no, p.department].filter(Boolean).join(' · ')}</small>
          </button>
        ))}
        {shown.length === 0 && <span className="small dim">{t('lvs_pick_none')}</span>}
      </div>
      {matches.length > 10 && <div className="small dim" style={{ marginTop: 6 }}>{t('lvs_pick_more').replace('{n}', matches.length - 10)}</div>}
      {open && <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}><LeaveHistory employeeId={open} showName setError={setError} /></div>}
    </div>
  )
}
