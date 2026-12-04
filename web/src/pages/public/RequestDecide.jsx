import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useI18n } from '../../i18n.jsx'
import Logo from '../../components/Logo.jsx'

// Where the buttons of the request approval email lead. The link in the email
// is personal to one approver and one request, so no sign-in is asked.
//   ?do=approve  approves at once and says so
//   ?do=decline  asks for the reason, then declines
//   ?do=view     shows the request, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/staff-request`
const STATE = { approved: 'ok', issued: 'ok', declined: 'bad', cancelled: 'dim', pending: 'wait' }

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || '')
  return data
}

export default function RequestDecide() {
  const { t, lang, setLang } = useI18n()
  const { token } = useParams()
  const [params] = useSearchParams()
  const want = params.get('do')
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState('')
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

  const r = d?.request
  const who = r ? r.waiting_on.map((w) => (w === 'HR' ? t('rq_hr') : w)).join(` ${t('rq_or')} `) : ''
  const show = (v) => (v.type === 'amount' || v.type === 'number' ? Number(v.value).toLocaleString(lang === 'fr' ? 'fr' : undefined) : v.type === 'date' ? new Date(`${v.value}T00:00:00`).toLocaleDateString(lang === 'fr' ? 'fr' : undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : v.value)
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
            <div className="small dim">{d.organization} · {t('rq_d_kind')}</div>
            <h1>{r.employee}</h1>
            {r.job_title && <div className="dim" style={{ marginTop: -6, marginBottom: 12 }}>{r.job_title}</div>}
            {done && <div className={`ld-result ${done === 'approve' ? 'ok' : 'bad'}`}>{done === 'approve' ? (r.status === 'approved' ? t('rq_d_approved') : t('rq_d_next').replace('{who}', who)) : t('rq_d_declined')}</div>}
            <div className="ld-kv">
              <span>{t('rq_d_type')}</span><strong>{r.type}</strong>
              <span>{t('rq_d_request')}</span><strong>{r.title}</strong>
              {r.values.map((v, i) => <span key={i} style={{ display: 'contents' }}><span>{v.label}</span><strong style={{ fontWeight: 500, whiteSpace: 'pre-wrap' }}>{show(v)}</strong></span>)}
              {r.attachment_name && <><span>{t('rq_attach')}</span><strong style={{ fontWeight: 500 }}><a href={`${API}/${token}/attachment`}>{r.attachment_name}</a></strong></>}
              <span>{t('status')}</span><strong className={`ld-state ${STATE[r.status] || 'wait'}`}>{t(`rq_st_${r.status}`)}{r.status !== 'pending' && r.decided_by_name ? ` ${t('lv_by_x').replace('{name}', r.decided_by_name)}` : r.status === 'pending' ? ` (${who})` : ''}</strong>
              {r.status === 'declined' && r.decline_reason && <><span>{t('ld_reason_given')}</span><strong style={{ fontWeight: 500 }}>{r.decline_reason}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {d.can_decide && !declining && (
              <div className="ld-actions">
                <button className="btn ld-approve" disabled={!!busy} onClick={() => act('approve')}>{busy === 'approve' ? t('ld_approving') : t('rq_approve')}</button>
                <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => setDeclining(true)}>{t('rq_decline')}</button>
              </div>
            )}
            {d.can_decide && declining && (
              <div style={{ marginTop: 16 }}>
                <div className="field"><label>{t('rq_decline_why')}</label><textarea rows="3" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
                <div className="ld-actions">
                  <button className="btn ld-decline-go" disabled={!!busy || !reason.trim()} onClick={() => act('decline')}>{busy === 'decline' ? t('ld_declining') : t('rq_decline_go')}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => setDeclining(false)}>{t('back')}</button>
                </div>
              </div>
            )}
            {!d.can_decide && !done && r.status === 'pending' && <p className="small dim" style={{ marginTop: 14 }}>{d.expired ? t('ld_expired') : t('ld_not_turn')}</p>}
            <p className="small dim" style={{ marginTop: 16 }}>{t('ld_deciding_as').replace('{name}', d.approver)} <Link to="/login?next=/my/requests">{t('rq_d_open')}</Link></p>
          </>
        )}
      </div>
    </div>
  )
}
