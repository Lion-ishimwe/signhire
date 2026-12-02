import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import Logo from '../../components/Logo.jsx'

// Where the buttons of the "payment to approve" email lead. The link is private
// to one request for a paid psychometric assessment, so no sign-in is asked.
//   ?do=approve  approves at once and says so
//   ?do=decline  asks for an optional reason, then declines
//   ?do=view     shows the request, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/psychometric-request`
const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
const money = (n, c) => `${c} ${Number(n || 0).toLocaleString('en-US')}`
const STATE = { approved: ['ok', 'Approved'], declined: ['bad', 'Declined'], pending: ['wait', 'Waiting for your approval'] }

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Something went wrong')
  return data
}

export default function PsychApprove() {
  const { token } = useParams()
  const [params] = useSearchParams()
  const want = params.get('do')
  const [r, setR] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState('')
  const [declining, setDeclining] = useState(want === 'decline')
  const [reason, setReason] = useState('')
  const started = useRef(false)
  const act = async (action) => {
    setBusy(action); setError('')
    try { setR(await call(token, { action, reason })); setDone(action); setDeclining(false) } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    call(token).then((x) => {
      setR(x)
      // the Approve button of the email: one click is the decision
      if (want === 'approve' && x.status === 'pending' && !started.current) { started.current = true; act('approve') }
    }).catch((e) => setError(e.message))
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  const s = r ? STATE[r.status] || STATE.pending : null
  const pending = r?.status === 'pending'
  return (
    <div className="ld">
      <div className="ld-top"><Logo /></div>
      <div className="card ld-card">
        {!r && !error && <div className="dim">Loading…</div>}
        {!r && error && <><h1>This link cannot be used</h1><p className="dim">{error}</p></>}
        {r && (
          <>
            <div className="small dim">{r.company} · paid psychometric assessment</div>
            <h1>{r.test_title}</h1>
            {done && <div className={`ld-result ${done === 'approve' ? 'ok' : 'bad'}`}>{done === 'approve' ? `Approved. ${r.invited ?? r.takers} taker${(r.invited ?? r.takers) === 1 ? ' has' : 's have'} been invited, and ${r.company} has been told.` : `Declined. Nobody was invited, and ${r.company} has been told.`}</div>}
            <div className="ld-kv">
              <span>Amount</span><strong>{money(r.amount, r.currency)}</strong>
              <span>Price</span><strong style={{ fontWeight: 500 }}>{r.takers} taker{r.takers === 1 ? '' : 's'} x {money(r.unit_price, r.currency)}</strong>
              <span>From</span><strong>{day(r.starts_on)}</strong>
              <span>To</span><strong>{day(r.ends_on)}</strong>
              <span>Requested by</span><strong style={{ fontWeight: 500 }}>{r.requester}</strong>
              <span>Payment</span><strong style={{ fontWeight: 500 }}>{r.paid_confirmed ? 'They confirm it is paid' : 'Not confirmed'}{r.payment_ref ? ` · ref ${r.payment_ref}` : ''}</strong>
              <span>Takers</span><strong style={{ fontWeight: 500 }}>{r.takers_list.join(', ')}</strong>
              <span>Status</span><strong className={`ld-state ${s[0]}`}>{s[1]}{!pending && r.decided_by_name ? ` by ${r.decided_by_name}` : ''}</strong>
              {r.status === 'declined' && r.decline_reason && <><span>Reason given</span><strong style={{ fontWeight: 500 }}>{r.decline_reason}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {pending && !declining && (
              <div className="ld-actions">
                <button className="btn ld-approve" disabled={!!busy} onClick={() => act('approve')}>{busy === 'approve' ? 'Approving…' : 'Approve'}</button>
                <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => setDeclining(true)}>Decline</button>
              </div>
            )}
            {pending && declining && (
              <div style={{ marginTop: 16 }}>
                <div className="field"><label>Why are you declining? (optional, the organisation sees it)</label><textarea rows="3" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
                <div className="ld-actions">
                  <button className="btn ld-decline-go" disabled={!!busy} onClick={() => act('decline')}>{busy === 'decline' ? 'Declining…' : 'Decline this request'}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => setDeclining(false)}>Back</button>
                </div>
              </div>
            )}
            <p className="small dim" style={{ marginTop: 16 }}>Check that the payment arrived before approving. <Link to="/login">Sign in to Signhire</Link> to see every request.</p>
          </>
        )}
      </div>
    </div>
  )
}
