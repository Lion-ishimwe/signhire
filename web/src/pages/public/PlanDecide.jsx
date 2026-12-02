import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useI18n } from '../../i18n.jsx'
import Logo from '../../components/Logo.jsx'

// Where the buttons of the "your planned leave is near" email lead. The link is
// personal to one plan, so no sign-in is asked.
//   ?do=request  sends the leave request at once (asks for the leave type first when the plan has none)
//   ?do=cancel   cancels the plan
//   ?do=view     shows the plan, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/leave-plan`

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || '')
  return data
}

export default function PlanDecide() {
  const { t, lang, setLang } = useI18n()
  const { token } = useParams()
  const [params] = useSearchParams()
  const want = params.get('do')
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [typeId, setTypeId] = useState('')
  const started = useRef(false)
  const act = async (action, type) => {
    setBusy(action); setError('')
    try { setD(await call(token, { action, type_id: type || undefined })) } catch (e) { setError(e.message || t('ld_wrong')) } finally { setBusy('') }
  }
  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    call(token).then((x) => {
      setD(x)
      setTypeId(x.plan.type_id || '')
      if (started.current || x.passed) return
      // the buttons of the email: one click is the decision (a request needs its leave type first)
      if (want === 'cancel') { started.current = true; act('cancel') }
      else if (want === 'request' && x.plan.type_id) { started.current = true; act('request', x.plan.type_id) }
    }).catch((e) => setError(e.message || t('ld_wrong')))
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  const day = (v) => new Date(`${v}T00:00:00`).toLocaleDateString(lang === 'fr' ? 'fr' : undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
  const p = d?.plan
  const open = d && !d.done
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
            <div className="small dim">{d.organization} · {t('pd_kind')}</div>
            <h1>{d.employee}</h1>
            {d.done === 'requested' && <div className="ld-result ok">{t(d.request.status === 'approved' ? 'pd_done_approved' : 'pd_done_requested')}</div>}
            {d.done === 'cancelled' && <div className="ld-result bad">{t('pd_done_cancelled')}</div>}
            <div className="ld-kv">
              <span>{t('lv_leave_type')}</span><strong>{d.request?.type || p.type || t('lp_any_type')}</strong>
              <span>{t('pa_from')}</span><strong>{day(p.start_date)}</strong>
              <span>{t('pa_to')}</span><strong>{day(p.end_date)}</strong>
              <span>{t('pd_days')}</span><strong>{p.days}</strong>
              {p.note && <><span>{t('lp_note_label')}</span><strong style={{ fontWeight: 500 }}>{p.note}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {open && d.passed && <p className="small dim" style={{ marginTop: 14 }}>{t('pd_passed')}</p>}
            {open && !d.passed && (
              <>
                {!p.type_id && (
                  <div className="field" style={{ marginTop: 16 }}>
                    <label htmlFor="pd-type">{t('pd_choose_type')}</label>
                    <select id="pd-type" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
                      <option value="">{t('am_choose')}</option>
                      {d.types.map((ty) => <option key={ty.id} value={ty.id}>{ty.name} ({t('pd_left').replace('{n}', ty.remaining)})</option>)}
                    </select>
                  </div>
                )}
                <div className="ld-actions">
                  <button className="btn ld-approve" disabled={!!busy || !typeId} onClick={() => act('request', Number(typeId))}>{busy === 'request' ? t('pd_requesting') : t('lp_request_it')}</button>
                  <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => act('cancel')}>{busy === 'cancel' ? t('pd_cancelling') : t('pd_cancel')}</button>
                </div>
              </>
            )}
            <p className="small dim" style={{ marginTop: 16 }}><Link to="/login?next=/my/leave">{t('ld_open_my')}</Link></p>
          </>
        )}
      </div>
    </div>
  )
}
