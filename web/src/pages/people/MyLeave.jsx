import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { BalanceCards, RequestModal, RequestRow, WhoIsOut } from './leaveCommon.jsx'

// My leave: what I have left, asking for leave, my requests, the requests
// that wait for my approval, and who is out of the office.
export default function MyLeave() {
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(null) // the balance card "Request" was clicked on, or true
  const load = () => api('/people/leave/me').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d) return <div className="dim">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>My leave</h1><div className="small dim">What you have left in {d.year}, your requests, and the requests that are with you to decide.</div></div>
        {d.is_employee && d.balances.length > 0 && <button className="btn" onClick={() => setAsking(true)}>Take leave</button>}
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {d.approvals.length > 0 && (
        <div className="card lv-approvals">
          <h2 className="cp-h">With you to decide <span className="badge amber">{d.approvals.length}</span></h2>
          {d.approvals.map((r) => <RequestRow key={r.id} r={r} showEmployee reload={load} setError={setError} />)}
        </div>
      )}
      {!d.is_employee ? <div className="card muted-note" style={{ marginBottom: 14 }}>You have no employee profile, so you have no leave balance of your own.</div> : <BalanceCards balances={d.balances} onRequest={setAsking} />}
      <div className="lv-two">
        <div className="card">
          <h2 className="cp-h">My requests</h2>
          {d.requests.length === 0 ? <div className="small dim">No request yet.</div> : d.requests.map((r) => <RequestRow key={r.id} r={r} reload={load} setError={setError} />)}
        </div>
        <WhoIsOut out={d.out} />
      </div>
      {asking && <RequestModal balances={d.balances} type={asking === true ? null : asking} people={d.people} rules={d.rules} onClose={() => setAsking(null)} onDone={load} />}
    </>
  )
}
