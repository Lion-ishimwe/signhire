import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { when } from './common.jsx'
import { REQ_STATUS, statusLabel } from './leaveCommon.jsx'

const n = (v) => (Number.isInteger(v) ? v : Number(v).toFixed(1))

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
