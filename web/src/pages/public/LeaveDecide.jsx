import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import Logo from '../../components/Logo.jsx'

// Where the buttons of the leave approval email lead. The link in the email is
// personal to one approver and one request, so no sign-in is asked.
//   ?do=approve  approves at once and says so
//   ?do=decline  asks for an optional reason, then declines
//   ?do=view     shows the request, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/leave`
const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
const STATE = { approved: ['ok', 'Approved'], declined: ['bad', 'Declined'], cancelled: ['dim', 'Cancelled by the employee'], pending: ['wait', 'Waiting for a decision'] }

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Something went wrong')
  return data
}

export default function LeaveDecide() {
  const { token } = useParams()
  const [params] = useSearchParams()
  const want = params.get('do')
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState('') // what this visit did: 'approve' or 'decline'
  const [declining, setDeclining] = useState(want === 'decline')
  const [reason, setReason] = useState('')
  const started = useRef(false)
  const act = async (action) => {
    setBusy(action); setError('')
    try { setD(await call(token, { action, reason })); setDone(action); setDeclining(false) } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    call(token).then((x) => {
      setD(x)
      // the Approve button of the email: one click is the decision
      if (want === 'approve' && x.can_decide && !started.current) { started.current = true; act('approve') }
    }).catch((e) => setError(e.message))
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  const r = d?.request
  const s = r ? STATE[r.status] || STATE.pending : null
  return (
    <div className="ld">
      <div className="ld-top"><Logo /></div>
      <div className="card ld-card">
        {!d && !error && <div className="dim">Loading…</div>}
        {!d && error && <><h1>This link cannot be used</h1><p className="dim">{error}</p></>}
        {d && (
          <>
            <div className="small dim">{d.organization} · leave request</div>
            <h1>{r.employee}</h1>
            {r.job_title && <div className="dim" style={{ marginTop: -6, marginBottom: 12 }}>{r.job_title}</div>}
            {done && <div className={`ld-result ${done === 'approve' ? 'ok' : 'bad'}`}>{done === 'approve' ? (r.status === 'approved' ? 'You approved this leave. The employee has been told.' : `You approved this leave. It now goes to ${r.waiting_on.join(' or ')}.`) : 'You declined this leave. The employee has been told.'}</div>}
            <div className="ld-kv">
              <span>Leave</span><strong>{r.type}</strong>
              <span>From</span><strong>{day(r.start_date)}</strong>
              <span>To</span><strong>{day(r.end_date)}</strong>
              <span>Working days</span><strong>{r.days}{r.half_day ? ' (half a day)' : ''}</strong>
              {r.backup && <><span>Covered by</span><strong>{r.backup}</strong></>}
              {r.reason && <><span>Their note</span><strong style={{ fontWeight: 500 }}>{r.reason}</strong></>}
              <span>Status</span><strong className={`ld-state ${s[0]}`}>{s[1]}{r.status !== 'pending' && r.decided_by_name ? ` by ${r.decided_by_name}` : r.status === 'pending' ? ` (${r.waiting_on.join(' or ')})` : ''}</strong>
              {r.status === 'declined' && r.decline_reason && <><span>Reason given</span><strong style={{ fontWeight: 500 }}>{r.decline_reason}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {d.can_decide && !declining && (
              <div className="ld-actions">
                <button className="btn ld-approve" disabled={!!busy} onClick={() => act('approve')}>{busy === 'approve' ? 'Approving…' : 'Approve'}</button>
                <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => setDeclining(true)}>Decline</button>
              </div>
            )}
            {d.can_decide && declining && (
              <div style={{ marginTop: 16 }}>
                <div className="field"><label>Why are you declining? (optional, the employee sees it)</label><textarea rows="3" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
                <div className="ld-actions">
                  <button className="btn ld-decline-go" disabled={!!busy} onClick={() => act('decline')}>{busy === 'decline' ? 'Declining…' : 'Decline this leave'}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => setDeclining(false)}>Back</button>
                </div>
              </div>
            )}
            {!d.can_decide && !done && r.status === 'pending' && <p className="small dim" style={{ marginTop: 14 }}>{d.expired ? 'This link has expired.' : 'It is not your turn to decide this request any more.'} Sign in to Signhire to see where it stands.</p>}
            <p className="small dim" style={{ marginTop: 16 }}>Deciding as {d.approver}. <Link to="/login?next=/my/leave">Open My leave in Signhire</Link> for every request and balance.</p>
          </>
        )}
      </div>
    </div>
  )
}
