import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useI18n } from '../../i18n.jsx'
import Logo from '../../components/Logo.jsx'

// Where the buttons of the "payment to approve" email lead. The link is private
// to one request for a paid psychometric assessment, so no sign-in is asked.
//   ?do=approve  approves at once and says so
//   ?do=decline  asks for an optional reason, then declines
//   ?do=view     shows the request, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/psychometric-request`
const money = (n, c) => `${c} ${Number(n || 0).toLocaleString('en-US')}`
const STATE = { approved: 'ok', declined: 'bad', pending: 'wait' }

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Something went wrong')
  return data
}

export default function PsychApprove() {
  const { t, lang, setLang } = useI18n()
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

  const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(lang, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
  const pending = r?.status === 'pending'
  const invited = r ? (r.invited ?? r.takers) : 0
  return (
    <div className="ld">
      <div className="ld-top" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Logo />
        <select className="lang-select" value={lang} aria-label={t('language')} onChange={(e) => setLang(e.target.value)}>
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
      </div>
      <div className="card ld-card">
        {!r && !error && <div className="dim">{t('loading')}</div>}
        {!r && error && <><h1>{t('pa_bad_link')}</h1><p className="dim">{error}</p></>}
        {r && (
          <>
            <div className="small dim">{r.company} · {t('pa_kind')}</div>
            <h1>{r.test_title}</h1>
            {done && <div className={`ld-result ${done === 'approve' ? 'ok' : 'bad'}`}>{done === 'approve' ? t(invited === 1 ? 'pa_done_approved_one' : 'pa_done_approved_many').replace('{n}', invited).replace('{company}', r.company) : t('pa_done_declined').replace('{company}', r.company)}</div>}
            <div className="ld-kv">
              <span>{t('pr_col_amount')}</span><strong>{money(r.amount, r.currency)}</strong>
              <span>{t('psych_price')}</span><strong style={{ fontWeight: 500 }}>{t(r.takers === 1 ? 'pr_takers_one' : 'pr_takers_many').replace('{n}', r.takers).replace('{price}', money(r.unit_price, r.currency))}</strong>
              <span>{t('pa_from')}</span><strong>{day(r.starts_on)}</strong>
              <span>{t('pa_to')}</span><strong>{day(r.ends_on)}</strong>
              <span>{t('pa_requested_by')}</span><strong style={{ fontWeight: 500 }}>{r.requester}</strong>
              <span>{t('pa_payment')}</span><strong style={{ fontWeight: 500 }}>{t(r.paid_confirmed ? 'pa_paid_yes' : 'pa_paid_no')}{r.payment_ref ? ` · ${t('pr_ref').replace('{ref}', r.payment_ref)}` : ''}</strong>
              <span>{t('pr_col_takers')}</span><strong style={{ fontWeight: 500 }}>{r.takers_list.join(', ')}</strong>
              <span>{t('status')}</span><strong className={`ld-state ${STATE[r.status] || 'wait'}`}>{pending ? t('pa_st_pending') : t(`pr_st_${r.status}`)}{!pending && r.decided_by_name ? ` · ${r.decided_by_name}` : ''}</strong>
              {r.status === 'declined' && r.decline_reason && <><span>{t('pa_reason_given')}</span><strong style={{ fontWeight: 500 }}>{r.decline_reason}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {pending && !declining && (
              <div className="ld-actions">
                <button className="btn ld-approve" disabled={!!busy} onClick={() => act('approve')}>{busy === 'approve' ? t('pa_approving') : t('pr_approve')}</button>
                <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => setDeclining(true)}>{t('pr_decline')}</button>
              </div>
            )}
            {pending && declining && (
              <div style={{ marginTop: 16 }}>
                <div className="field"><label htmlFor="pa-reason">{t('pa_why')}</label><textarea id="pa-reason" rows="3" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
                <div className="ld-actions">
                  <button className="btn ld-decline-go" disabled={!!busy} onClick={() => act('decline')}>{busy === 'decline' ? t('pa_declining') : t('pa_decline_go')}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => setDeclining(false)}>{t('back')}</button>
                </div>
              </div>
            )}
            <p className="small dim" style={{ marginTop: 16 }}>{t('pa_check_first')} <Link to="/login">{t('pa_sign_in')}</Link></p>
          </>
        )}
      </div>
    </div>
  )
}
