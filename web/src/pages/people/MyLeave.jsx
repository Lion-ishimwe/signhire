import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { BalanceCards, RequestModal, RequestRow, WhoIsOut } from './leaveCommon.jsx'
import LeavePlans from './LeavePlans.jsx'
import LeaveHistory, { TeamHistory } from './LeaveHistory.jsx'

// My leave: what I have left, asking for leave, my requests, the requests
// that wait for my approval, and who is out of the office.
export default function MyLeave() {
  const { t } = useI18n()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(null) // the balance card "Request" was clicked on, or true
  const [fromPlan, setFromPlan] = useState(null) // a leave plan being turned into a request
  const [plansKey, setPlansKey] = useState(0)    // the plans are read again once one became a request
  const [params, setParams] = useSearchParams()
  const load = () => api('/people/leave/me').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d) return <div className="dim">{t('loading')}</div>
  const tabs = d.is_employee || d.hr
  const history = tabs && params.get('tab') === 'history'
  return (
    <>
      <div className="page-head">
        <div><h1>{t('my_leave')}</h1><div className="small dim">{t('lv_my_intro').replace('{year}', d.year)}</div></div>
        {d.is_employee && d.balances.length > 0 && <button className="btn" onClick={() => setAsking(true)}>{t('lv_take')}</button>}
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {tabs && (
        <div className="tabs" style={{ marginBottom: 14 }}>
          <button type="button" className={history ? '' : 'active'} onClick={() => setParams({}, { replace: true })}>{t('my_leave')}</button>
          <button type="button" className={history ? 'active' : ''} onClick={() => setParams({ tab: 'history' }, { replace: true })}>{t('lh_title')}</button>
        </div>
      )}
      {!history && <>
      {d.approvals.length > 0 && (
        <div className="card lv-approvals">
          <h2 className="cp-h">{t('lv_to_decide')} <span className="badge amber">{d.approvals.length}</span></h2>
          {d.approvals.map((r) => <RequestRow key={r.id} r={r} showEmployee reload={load} setError={setError} />)}
        </div>
      )}
      {!d.is_employee ? <div className="card muted-note" style={{ marginBottom: 14 }}>{t('lv_no_profile')}</div> : <BalanceCards balances={d.balances} onRequest={setAsking} />}
      <div className="lv-two">
        <div className="card">
          <h2 className="cp-h">{t('lv_my_requests')}</h2>
          {d.requests.length === 0 ? <div className="small dim">{t('lv_no_request')}</div> : d.requests.map((r) => <RequestRow key={r.id} r={r} reload={load} setError={setError} />)}
        </div>
        <WhoIsOut out={d.out} />
      </div>
      {(d.is_employee || d.hr) && <div style={{ marginTop: 14 }}><LeavePlans key={plansKey} setError={setError} onRequest={d.balances.length ? (p) => { setFromPlan(p); setAsking(true) } : null} /></div>}
      </>}
      {history && d.is_employee && (
        <div className="card">
          <h2 className="cp-h" style={{ marginBottom: 2 }}>{t('lh_title')}</h2>
          <div className="small dim" style={{ marginBottom: 10 }}>{t('lh_my_intro')}</div>
          <LeaveHistory employeeId={d.employee_id} refresh={d.requests.length} setError={setError} />
        </div>
      )}
      {history && <TeamHistory setError={setError} />}
      {asking && <RequestModal balances={d.balances} type={asking === true ? null : asking} initial={fromPlan} people={d.people} rules={d.rules} onClose={() => { setAsking(null); setFromPlan(null) }} onDone={async () => { if (fromPlan) { await api.delete(`/people/leave/plans/${fromPlan.id}`).catch(() => {}); setPlansKey((k) => k + 1) } load() }} />}
    </>
  )
}
