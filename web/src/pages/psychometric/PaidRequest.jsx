import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'

// Paid psychometric assessments: the platform owner sets a price per taker.
// An organisation sends a request (dates of use, the takers), sees the amount
// and confirms it has paid; the takers are invited once the owner approves.
export const money = (n, currency = 'RWF') => `${currency} ${Number(n || 0).toLocaleString('en-US')}`
// t: the translate function of the caller
export const priceLabel = (x, t) => (x?.price > 0 ? t('pr_per_taker').replace('{price}', money(x.price, x.currency)) : t('psych_free'))
export const takersTimes = (count, price, currency, t) => t(count === 1 ? 'pr_takers_one' : 'pr_takers_many').replace('{n}', count).replace('{price}', money(price, currency))
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const emptyPaid = () => ({ starts_on: today(), ends_on: '', paid_confirmed: false, payment_ref: '' })
export const paidReady = (v) => !!(v.starts_on && v.ends_on && v.ends_on >= v.starts_on && v.paid_confirmed)

// The part of a form that a priced assessment adds: dates, the amount, the payment confirmation
export function PaidFields({ price, currency = 'RWF', count, value, onChange }) {
  const { t } = useI18n()
  const set = (patch) => onChange({ ...value, ...patch })
  return (
    <div className="paid-box">
      <div className="grid grid-2">
        <div className="field"><label htmlFor="paid-from">{t('pr_first_day')} *</label><input id="paid-from" type="date" min={today()} value={value.starts_on} onChange={(e) => set({ starts_on: e.target.value })} /></div>
        <div className="field"><label htmlFor="paid-to">{t('pr_last_day')} *</label><input id="paid-to" type="date" min={value.starts_on || today()} value={value.ends_on} onChange={(e) => set({ ends_on: e.target.value })} /></div>
      </div>
      <div className="paid-amount">
        <span>{t('pr_amount')}</span>
        <strong>{money(price * count, currency)}</strong>
        <small>{takersTimes(count, price, currency, t)}</small>
      </div>
      <div className="field"><label htmlFor="paid-ref">{t('pr_ref_label')}</label><input id="paid-ref" maxLength={190} placeholder={t('pr_ref_ph')} value={value.payment_ref} onChange={(e) => set({ payment_ref: e.target.value })} /></div>
      <label className="paid-confirm"><input type="checkbox" checked={value.paid_confirmed} onChange={(e) => set({ paid_confirmed: e.target.checked })} /> <span>{t('pr_confirm').replace('{amount}', money(price * count, currency))}</span></label>
      <div className="small dim" style={{ marginTop: 6 }}>{t('pr_hint')}</div>
    </div>
  )
}

const BADGE = { pending: 'amber', approved: 'green', declined: 'red' }

// The list of requests: an organisation sees its own, the platform owner sees every one and decides
export function RequestsCard({ platform = false, refresh = 0 }) {
  const { t, lang } = useI18n()
  const confirm = useConfirm()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null) // { id, takers }
  const [declining, setDeclining] = useState(null) // { id, reason }
  const load = () => api('/psychometric/requests').then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load() }, [refresh])
  const day = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '')
  const act = async (fn) => { setError(''); try { await fn(); await load() } catch (e) { setError(e.message) } }
  const showTakers = async (r) => {
    if (open?.id === r.id) return setOpen(null)
    try { const d = await api(`/psychometric/requests/${r.id}`); setOpen({ id: r.id, takers: d.takers_list }) } catch (e) { setError(e.message) }
  }
  if (!rows || (rows.length === 0 && !error)) return null
  const waiting = rows.filter((r) => r.status === 'pending').length
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="stat-label" style={{ marginBottom: 8 }}>{t(platform ? 'pr_title_platform' : 'pr_title_company')}{waiting ? ` · ${t('pr_waiting').replace('{n}', waiting)}` : ''}</div>
      {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table>
          <thead><tr>{platform && <th>{t('pr_col_org')}</th>}<th>{t('pr_col_assessment')}</th><th>{t('pr_col_dates')}</th><th>{t('pr_col_takers')}</th><th>{t('pr_col_amount')}</th><th>{t('status')}</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {platform && <td><strong>{r.company}</strong><div className="small dim">{r.requester}</div></td>}
                <td>{r.test_title}{r.payment_ref && <div className="small dim">{t('pr_ref').replace('{ref}', r.payment_ref)}</div>}</td>
                <td className="small">{day(r.starts_on)} – {day(r.ends_on)}</td>
                <td>
                  <button className="btn ghost sm" aria-expanded={open?.id === r.id} title={t('pr_col_takers')} onClick={() => showTakers(r)}>{r.takers}</button>
                  {open?.id === r.id && <div className="small dim" style={{ marginTop: 4 }}>{open.takers.map((k) => <div key={k.email}>{k.name || k.email}</div>)}</div>}
                </td>
                <td className="mono">{money(r.amount, r.currency)}</td>
                <td>
                  <span className={`badge ${BADGE[r.status] || 'gray'}`}>{t(`pr_st_${r.status}`)}</span>
                  {r.status !== 'pending' && r.decided_by_name && platform && <div className="small dim">{r.decided_by_name}</div>}
                  {r.status === 'declined' && r.decline_reason && <div className="small dim">{r.decline_reason}</div>}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {r.status === 'pending' && platform && (
                    <>
                      <button className="btn sm" onClick={async () => { if (await confirm(t(r.takers === 1 ? 'pr_approve_confirm_one' : 'pr_approve_confirm_many').replace('{amount}', money(r.amount, r.currency)).replace('{company}', r.company).replace('{n}', r.takers), { danger: false, confirmText: t('pr_approve') })) act(() => api.post(`/psychometric/requests/${r.id}/approve`)) }}>{t('pr_approve')}</button>{' '}
                      <button className="btn ghost sm" onClick={() => setDeclining({ id: r.id, reason: '' })}>{t('pr_decline')}</button>
                    </>
                  )}
                  {r.status === 'pending' && !platform && (
                    <button className="btn ghost sm" onClick={async () => { if (await confirm(t('pr_withdraw_confirm'), { danger: true, confirmText: t('pr_withdraw') })) act(() => api(`/psychometric/requests/${r.id}`, { method: 'DELETE' })) }}>{t('pr_withdraw')}</button>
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
            <h2 style={{ marginTop: 0 }}>{t('pr_decline_title')}</h2>
            <div className="field"><label htmlFor="pr-reason">{t('pr_decline_reason')}</label><textarea id="pr-reason" rows="3" maxLength={500} autoFocus value={declining.reason} onChange={(e) => setDeclining({ ...declining, reason: e.target.value })} /></div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn ghost" onClick={() => setDeclining(null)}>{t('cancel')}</button>
              <button className="btn danger" onClick={() => { const d = declining; setDeclining(null); act(() => api.post(`/psychometric/requests/${d.id}/decline`, { reason: d.reason })) }}>{t('pr_decline')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
