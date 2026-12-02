import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'

// Paid psychometric assessments: the platform owner sets a price per taker.
// An organisation sends a request (dates of use, the takers), sees the amount
// and confirms it has paid; the takers are invited once the owner approves.
export const money = (n, currency = 'RWF') => `${currency} ${Number(n || 0).toLocaleString('en-US')}`
export const priceLabel = (x) => (x?.price > 0 ? `${money(x.price, x.currency)} per taker` : 'Free')
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const day = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '')
export const emptyPaid = () => ({ starts_on: today(), ends_on: '', paid_confirmed: false, payment_ref: '' })
export const paidReady = (v) => !!(v.starts_on && v.ends_on && v.ends_on >= v.starts_on && v.paid_confirmed)

// The part of a form that a priced assessment adds: dates, the amount, the payment confirmation
export function PaidFields({ price, currency = 'RWF', count, value, onChange }) {
  const set = (patch) => onChange({ ...value, ...patch })
  return (
    <div className="paid-box">
      <div className="grid grid-2">
        <div className="field"><label>First day of use *</label><input type="date" min={today()} value={value.starts_on} onChange={(e) => set({ starts_on: e.target.value })} /></div>
        <div className="field"><label>Last day of use *</label><input type="date" min={value.starts_on || today()} value={value.ends_on} onChange={(e) => set({ ends_on: e.target.value })} /></div>
      </div>
      <div className="paid-amount">
        <span>Amount to pay</span>
        <strong>{money(price * count, currency)}</strong>
        <small>{count} taker{count === 1 ? '' : 's'} x {money(price, currency)}</small>
      </div>
      <div className="field"><label>Payment reference (optional)</label><input maxLength={190} placeholder="For example the bank or mobile money transaction number" value={value.payment_ref} onChange={(e) => set({ payment_ref: e.target.value })} /></div>
      <label className="paid-confirm"><input type="checkbox" checked={value.paid_confirmed} onChange={(e) => set({ paid_confirmed: e.target.checked })} /> <span>I confirm that we have paid {money(price * count, currency)} for this assessment.</span></label>
      <div className="small dim" style={{ marginTop: 6 }}>The request goes to the platform owner. The takers are invited by email as soon as it is approved, and can take the assessment on these dates.</div>
    </div>
  )
}

const BADGE = { pending: ['amber', 'Waiting for approval'], approved: ['green', 'Approved'], declined: ['red', 'Not approved'] }

// The list of requests: an organisation sees its own, the platform owner sees every one and decides
export function RequestsCard({ platform = false, refresh = 0 }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null) // { id, takers }
  const [declining, setDeclining] = useState(null) // { id, reason }
  const load = () => api('/psychometric/requests').then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load() }, [refresh])
  const act = async (fn) => { setError(''); try { await fn(); await load() } catch (e) { setError(e.message) } }
  const showTakers = async (r) => {
    if (open?.id === r.id) return setOpen(null)
    try { const d = await api(`/psychometric/requests/${r.id}`); setOpen({ id: r.id, takers: d.takers_list }) } catch (e) { setError(e.message) }
  }
  if (!rows || (rows.length === 0 && !error)) return null
  const waiting = rows.filter((r) => r.status === 'pending').length
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="stat-label" style={{ marginBottom: 8 }}>{platform ? 'Requests from organisations' : 'Our requests for paid assessments'}{waiting ? ` · ${waiting} waiting` : ''}</div>
      {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table>
          <thead><tr>{platform && <th>Organisation</th>}<th>Assessment</th><th>Dates of use</th><th>Takers</th><th>Amount</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {platform && <td><strong>{r.company}</strong><div className="small dim">{r.requester}</div></td>}
                <td>{r.test_title}{r.payment_ref && <div className="small dim">Ref: {r.payment_ref}</div>}</td>
                <td className="small">{day(r.starts_on)} – {day(r.ends_on)}</td>
                <td>
                  <button className="btn ghost sm" onClick={() => showTakers(r)}>{r.takers}</button>
                  {open?.id === r.id && <div className="small dim" style={{ marginTop: 4 }}>{open.takers.map((k) => <div key={k.email}>{k.name || k.email}</div>)}</div>}
                </td>
                <td className="mono">{money(r.amount, r.currency)}</td>
                <td>
                  <span className={`badge ${BADGE[r.status][0]}`}>{BADGE[r.status][1]}</span>
                  {r.status !== 'pending' && r.decided_by_name && platform && <div className="small dim">{r.decided_by_name}</div>}
                  {r.status === 'declined' && r.decline_reason && <div className="small dim">{r.decline_reason}</div>}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {r.status === 'pending' && platform && (
                    <>
                      <button className="btn sm" onClick={async () => { if (await confirm(`Approve ${money(r.amount, r.currency)} from ${r.company}? The ${r.takers} taker${r.takers === 1 ? ' is' : 's are'} invited at once.`, { danger: false, confirmText: 'Approve' })) act(() => api.post(`/psychometric/requests/${r.id}/approve`)) }}>Approve</button>{' '}
                      <button className="btn ghost sm" onClick={() => setDeclining({ id: r.id, reason: '' })}>Decline</button>
                    </>
                  )}
                  {r.status === 'pending' && !platform && (
                    <button className="btn ghost sm" onClick={async () => { if (await confirm('Withdraw this request? Nobody will be invited.', { danger: true, confirmText: 'Withdraw' })) act(() => api(`/psychometric/requests/${r.id}`, { method: 'DELETE' })) }}>Withdraw</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {declining && (
        <div className="modal-backdrop" onClick={() => setDeclining(null)}>
          <div className="card modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>Decline this request</h2>
            <div className="field"><label>Reason (optional, the organisation sees it)</label><textarea rows="3" maxLength={500} autoFocus value={declining.reason} onChange={(e) => setDeclining({ ...declining, reason: e.target.value })} /></div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn ghost" onClick={() => setDeclining(null)}>Cancel</button>
              <button className="btn danger" onClick={() => { const d = declining; setDeclining(null); act(() => api.post(`/psychometric/requests/${d.id}/decline`, { reason: d.reason })) }}>Decline</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
