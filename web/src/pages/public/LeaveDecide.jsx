import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useI18n } from '../../i18n.jsx'
import Logo from '../../components/Logo.jsx'

// Where the buttons of the leave approval email lead. The link in the email is
// personal to one approver and one request, so no sign-in is asked.
//   ?do=approve  approves at once and says so
//   ?do=decline  asks for an optional reason, then declines
//   ?do=view     shows the request, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/leave`
// status -> [colour class, translation key]
const STATE = { approved: ['ok', 'lv_st_approved'], declined: ['bad', 'lv_st_declined'], cancelled: ['dim', 'ld_st_cancelled'], pending: ['wait', 'ld_st_pending'] }

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || '')
  return data
}

export default function LeaveDecide() {
  const { t, lang, setLang } = useI18n()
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
    try { setD(await call(token, { action, reason })); setDone(action); setDeclining(false) } catch (e) { setError(e.message || t('ld_wrong')) } finally { setBusy('') }
  }
  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    call(token).then((x) => {
      setD(x)
      // the Approve button of the email: one click is the decision
      if (want === 'approve' && x.can_decide && !started.current) { started.current = true; act('approve') }
    }).catch((e) => setError(e.message || t('ld_wrong')))
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  // English keeps the browser's own date format, as before; French dates are written in French
  const day = (x) => new Date(`${x}T00:00:00`).toLocaleDateString(lang === 'fr' ? 'fr' : undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
  const r = d?.request
  const s = r ? STATE[r.status] || STATE.pending : null
  const who = r ? r.waiting_on.join(` ${t('lv_or')} `) : ''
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
        {!d && !error && <div className="dim">{t('loading')}</div>}
        {!d && error && <><h1>{t('ld_bad_link')}</h1><p className="dim">{error}</p></>}
        {d && (
          <>
            <div className="small dim">{d.organization} · {t('ld_kind')}</div>
            <h1>{r.employee}</h1>
            {r.job_title && <div className="dim" style={{ marginTop: -6, marginBottom: 12 }}>{r.job_title}</div>}
            {done && <div className={`ld-result ${done === 'approve' ? 'ok' : 'bad'}`}>{done === 'approve' ? (r.status === 'approved' ? t('ld_done_approved') : t('ld_done_next').replace('{who}', who)) : t('ld_done_declined')}</div>}
            <div className="ld-kv">
              <span>{t('ld_leave')}</span><strong>{r.type}</strong>
              <span>{t('ld_from')}</span><strong>{day(r.start_date)}</strong>
              <span>{t('ld_to')}</span><strong>{day(r.end_date)}</strong>
              <span>{t('ld_working_days')}</span><strong>{r.days}{r.half_day ? ` ${t('ld_half')}` : ''}</strong>
              {r.backup && <><span>{t('ld_covered_by')}</span><strong>{r.backup}</strong></>}
              {r.reason && <><span>{t('ld_their_note')}</span><strong style={{ fontWeight: 500 }}>{r.reason}</strong></>}
              <span>{t('status')}</span><strong className={`ld-state ${s[0]}`}>{t(s[1])}{r.status !== 'pending' && r.decided_by_name ? ` ${t('lv_by_x').replace('{name}', r.decided_by_name)}` : r.status === 'pending' ? ` (${who})` : ''}</strong>
              {r.status === 'declined' && r.decline_reason && <><span>{t('ld_reason_given')}</span><strong style={{ fontWeight: 500 }}>{r.decline_reason}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {d.can_decide && !declining && (
              <div className="ld-actions">
                <button className="btn ld-approve" disabled={!!busy} onClick={() => act('approve')}>{busy === 'approve' ? t('ld_approving') : t('lv_approve')}</button>
                <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => setDeclining(true)}>{t('lv_decline')}</button>
              </div>
            )}
            {d.can_decide && declining && (
              <div style={{ marginTop: 16 }}>
                <div className="field"><label>{t('ld_why')}</label><textarea rows="3" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
                <div className="ld-actions">
                  <button className="btn ld-decline-go" disabled={!!busy} onClick={() => act('decline')}>{busy === 'decline' ? t('ld_declining') : t('ld_decline_go')}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => setDeclining(false)}>{t('back')}</button>
                </div>
              </div>
            )}
            {!d.can_decide && !done && r.status === 'pending' && <p className="small dim" style={{ marginTop: 14 }}>{d.expired ? t('ld_expired') : t('ld_not_turn')} {t('ld_sign_in_see')}</p>}
            <p className="small dim" style={{ marginTop: 16 }}>{t('ld_deciding_as').replace('{name}', d.approver)} <Link to="/login?next=/my/leave">{t('ld_open_my')}</Link> {t('ld_for_all')}</p>
          </>
        )}
      </div>
    </div>
  )
}
