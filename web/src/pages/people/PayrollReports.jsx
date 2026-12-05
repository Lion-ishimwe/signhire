import { useEffect, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { useMoney, useMonth } from './payrollCommon.jsx'

// Reports over the months that were approved: by month, by department and by
// employee, with what is owed to each institution, and the Excel workbook that
// also holds the PAYE and RSSB sheets.
export default function PayrollReports() {
  const { t } = useI18n()
  const money = useMoney()
  const month = useMonth()
  const year = new Date().getFullYear()
  const [span, setSpan] = useState({ from: `${year}-01`, to: `${year}-12` })
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [view, setView] = useState('months') // months | departments | employees
  const valid = /^\d{4}-\d{2}$/.test(span.from) && /^\d{4}-\d{2}$/.test(span.to) && span.from <= span.to
  useEffect(() => {
    if (!valid) return
    setError('')
    api(`/people/payroll/reports?from=${span.from}&to=${span.to}`).then(setD).catch((e) => setError(e.message))
  }, [span.from, span.to]) // eslint-disable-line react-hooks/exhaustive-deps
  const T = d?.total
  const owed = (k) => (T.contributions[k]?.employee || 0) + (T.contributions[k]?.employer || 0)
  const cells = (x) => (<><td className="num">{money(x.gross)}</td><td className="num">{money(x.paye)}</td><td className="num">{money(x.employee_contributions)}</td><td className="num">{money(x.reimbursements - x.deductions)}</td><td className="num"><strong>{money(x.net_pay)}</strong></td><td className="num">{money(x.employer_contributions)}</td><td className="num">{money(x.employer_cost)}</td></>)
  const heads = <><th className="num">{t('py_gross')}</th><th className="num">{t('py_c_paye')}</th><th className="num">{t('rp_contrib')}</th><th className="num">{t('pr_after')}</th><th className="num">{t('py_net_pay')}</th><th className="num">{t('py_employer_total')}</th><th className="num">{t('py_employer_cost')}</th></>
  return (
    <>
      <div className="card row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 14 }}>
        <div className="field" style={{ margin: 0 }}><label htmlFor="rp-from">{t('rp_from')}</label><input id="rp-from" type="month" value={span.from} onChange={(e) => setSpan({ ...span, from: e.target.value })} /></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="rp-to">{t('rp_to')}</label><input id="rp-to" type="month" value={span.to} onChange={(e) => setSpan({ ...span, to: e.target.value })} /></div>
        <button className="btn sm" style={{ marginLeft: 'auto' }} disabled={!valid || !d || d.months.length === 0} onClick={() => downloadFile(`/people/payroll/reports/export?from=${span.from}&to=${span.to}`, `payroll-report-${span.from}-to-${span.to}.xlsx`).catch((e) => setError(e.message))}><Icon name="download" size={14} /> {t('rp_export')}</button>
      </div>
      {!valid && <div className="error-text" style={{ marginBottom: 10 }}>{t('rp_bad_span')}</div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {!d ? <div className="dim">{t('loading')}</div> : d.months.length === 0 ? <div className="card dim">{t('rp_none')}</div> : (
        <>
          <div className="py-stats">
            <div className="card"><div className="stat-label">{t('rp_months_n')}</div><div className="py-stat">{d.months.length}</div></div>
            <div className="card"><div className="stat-label">{t('py_gross')}</div><div className="py-stat">{money(T.gross)} <small>RWF</small></div></div>
            <div className="card"><div className="stat-label">{t('py_net_pay')}</div><div className="py-stat">{money(T.net_pay)} <small>RWF</small></div></div>
            <div className="card"><div className="stat-label">{t('py_employer_cost')}</div><div className="py-stat">{money(T.employer_cost)} <small>RWF</small></div></div>
          </div>
          <div className="card" style={{ marginBottom: 14 }}>
            <h2 className="cp-h" style={{ marginTop: 0 }}>{t('rp_owed')}</h2>
            <div className="small dim" style={{ marginBottom: 8 }}>{t('rp_owed_d')}</div>
            <div className="py-break">
              <div className="py-line"><span>{t('py_c_paye')}<small>RRA</small></span><b>{money(T.paye)}</b></div>
              {d.keys.map((k) => <div className="py-line" key={k}><span>{t(`py_c_${k}`)}<small>{t('rp_split').replace('{a}', money(T.contributions[k].employee)).replace('{b}', money(T.contributions[k].employer))}</small></span><b>{money(owed(k))}</b></div>)}
            </div>
          </div>
          <div className="card">
            <div className="tabs" style={{ marginBottom: 12 }}>
              {['months', 'departments', 'employees'].map((v) => <button key={v} className={`tab${view === v ? ' active' : ''}`} onClick={() => setView(v)}>{t(`rp_by_${v}`)}</button>)}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="py-table">
                {view === 'months' && (<>
                  <thead><tr><th>{t('pr_month')}</th><th className="num">{t('py_st_people')}</th>{heads}</tr></thead>
                  <tbody>{d.months.map((m) => <tr key={m.period}><td><strong>{month(m.period)}</strong></td><td className="num">{m.people}</td>{cells(m)}</tr>)}</tbody>
                </>)}
                {view === 'departments' && (<>
                  <thead><tr><th>{t('rp_department')}</th><th className="num">{t('rp_payslips')}</th>{heads}</tr></thead>
                  <tbody>{d.departments.map((x) => <tr key={x.department}><td><strong>{x.department || t('rp_no_department')}</strong></td><td className="num">{x.payslips}</td>{cells(x)}</tr>)}</tbody>
                </>)}
                {view === 'employees' && (<>
                  <thead><tr><th>{t('py_employee')}</th><th className="num">{t('rp_months_paid')}</th>{heads}</tr></thead>
                  <tbody>{d.employees.map((e) => <tr key={e.employee_id}><td><strong>{e.name}</strong><div className="small dim">{[e.employee_no, e.department].filter(Boolean).join(' · ')}</div></td><td className="num">{e.months}</td>{cells(e)}</tr>)}</tbody>
                </>)}
                <tfoot><tr><td><strong>{t('rp_total')}</strong></td><td />{cells(T)}</tr></tfoot>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  )
}
