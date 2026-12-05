import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useMoney, useDay } from './payrollCommon.jsx'
import PayrollRuns from './PayrollRuns.jsx'
import PayrollDues from './PayrollDues.jsx'
import PayrollReports from './PayrollReports.jsx'

// Payroll: the months of pay, then everyone at a glance with the pay in force
// today and what it comes to under the rules in force. Setting a pay happens on
// the employee's Pay tab; a month is prepared and approved on its own page.
const PAYABLE = ['active', 'inactive']
const TABS = ['months', 'record', 'dues', 'reports']
export default function Payroll() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'months'
  const money = useMoney()
  const day = useDay()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [only, setOnly] = useState('all') // all | missing
  useEffect(() => { api('/people/payroll/overview').then(setD).catch((e) => setError(e.message)) }, [])
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d) return <div className="dim">{t('loading')}</div>
  const needle = q.trim().toLowerCase()
  const rows = d.employees
    .filter((e) => only === 'all' || (e.gross == null && PAYABLE.includes(e.status)))
    .filter((e) => !needle || `${e.name} ${e.employee_no || ''} ${e.department || ''} ${e.job_title || ''}`.toLowerCase().includes(needle))
  const T = d.totals
  return (
    <>
      <div className="page-head">
        <div><h1>{t('payroll')} <span className="badge amber" title={t('py_dev_d')} style={{ verticalAlign: 'middle', fontSize: 12 }}>{t('py_dev')}</span></h1><div className="small dim">{t('py_intro')} <Link to="/settings?tab=payroll">{t('settings')} → {t('set_payroll')}</Link></div></div>
      </div>
      <div className="tabs" style={{ marginBottom: 16 }}>
        {TABS.map((k) => <button key={k} className={`tab${tab === k ? ' active' : ''}`} onClick={() => setParams(k === 'months' ? {} : { tab: k })}>{{ months: t('pr_months'), record: t('pr_on_record'), dues: t('pd_title'), reports: t('rp_title') }[k]}</button>)}
      </div>
      {tab === 'months' && <PayrollRuns />}
      {tab === 'dues' && <PayrollDues employees={d.employees} />}
      {tab === 'reports' && <PayrollReports />}
      {tab === 'record' && (<>
      <div className="py-stats">
        <div className="card"><div className="stat-label">{t('py_st_people')}</div><div className="py-stat">{T.people}</div></div>
        <div className="card"><div className="stat-label">{t('py_gross')}</div><div className="py-stat">{money(T.gross)} <small>RWF</small></div></div>
        <div className="card"><div className="stat-label">{t('py_net_pay')}</div><div className="py-stat">{money(T.net_pay)} <small>RWF</small></div></div>
        <div className="card"><div className="stat-label">{t('py_employer_cost')}</div><div className="py-stat">{money(T.employer_cost)} <small>RWF</small></div></div>
      </div>
      <div className="small dim" style={{ margin: '0 0 14px' }}>{t('py_month_note').replace('{date}', day(d.rules_from))}</div>
      {T.without_pay > 0 && (
        <div className="card as-warn">
          <span>{t(T.without_pay === 1 ? 'py_missing_one' : 'py_missing').replace('{n}', T.without_pay)}</span>
          <button className="btn ghost sm" onClick={() => setOnly(only === 'missing' ? 'all' : 'missing')}>{only === 'missing' ? t('py_show_all') : t('py_show_missing')}</button>
        </div>
      )}
      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}><input type="search" value={q} placeholder={t('py_search')} aria-label={t('py_search')} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} /></div>
        {rows.length === 0 ? <div className="dim">{d.employees.length === 0 ? t('py_no_employees') : t('py_no_match')}</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="py-table">
              <thead><tr><th>{t('py_employee')}</th><th className="num">{t('py_basic')}</th><th className="num">{t('py_gross')}</th><th className="num">{t('py_withheld')}</th><th className="num">{t('py_net_pay')}</th><th className="num">{t('py_employer_cost')}</th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} style={{ opacity: PAYABLE.includes(e.status) ? 1 : 0.55 }}>
                    <td>
                      <Link to={`/people/employees/${e.id}?tab=pay`}><strong>{e.name}</strong></Link>
                      <div className="small dim">{[e.employee_no, e.job_title, e.department].filter(Boolean).join(' · ')}{!PAYABLE.includes(e.status) ? ` · ${t('py_not_paid_status')}` : ''}</div>
                    </td>
                    {e.gross == null ? <td colSpan={5} className="small"><Link to={`/people/employees/${e.id}?tab=pay`}>{t('py_set_now')}</Link></td> : (
                      <>
                        <td className="num">{money(e.basic)}</td>
                        <td className="num">{money(e.gross)}</td>
                        <td className="num">{money(e.statutory)}</td>
                        <td className="num"><strong style={e.negative ? { color: 'var(--error)' } : undefined}>{money(e.net_pay)}</strong>{e.next_from && <div className="small dim">{t('py_changes_on').replace('{date}', day(e.next_from))}</div>}</td>
                        <td className="num">{money(e.employer_cost)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>)}
    </>
  )
}
