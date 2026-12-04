import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useI18n } from '../../i18n.jsx'
import Logo from '../../components/Logo.jsx'
import SignaturePad from '../../components/SignaturePad.jsx'

// Where the buttons of the "an item was assigned to you" email lead. The link is
// personal to one employee and one item, so no sign-in is asked.
//   ?do=accept   confirms at once (or opens the signature, when one is asked)
//   ?do=dispute  asks what is wrong, then tells the person who assigned it
//   ?do=view     shows the item, with both choices
const API = `${import.meta.env.VITE_API_URL || ''}/api/public/asset`
const STATE = { accepted: 'ok', returned: 'dim', disputed: 'bad', pending: 'wait' }

async function call(token, body) {
  const res = await fetch(`${API}/${token}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || '')
  return data
}

export default function AssetConfirm() {
  const { t, lang, setLang } = useI18n()
  const { token } = useParams()
  const [params] = useSearchParams()
  const want = params.get('do')
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState('')
  const [disputing, setDisputing] = useState(want === 'dispute')
  const [signing, setSigning] = useState(false)
  const [reason, setReason] = useState('')
  const started = useRef(false)
  const act = async (action, extra = {}) => {
    setBusy(action); setError('')
    try { setD(await call(token, { action, ...extra })); setDone(action); setDisputing(false); setSigning(false) } catch (e) { setError(e.message || t('ld_wrong')) } finally { setBusy('') }
  }
  const accept = (x = d) => (x.signature ? setSigning(true) : act('accept'))
  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    call(token).then((x) => {
      setD(x)
      // the "I received this" button of the email: one click is the confirmation
      if (want === 'accept' && x.can_answer && !started.current) { started.current = true; accept(x) }
    }).catch((e) => setError(e.message || t('ld_wrong')))
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  const day = (x) => new Date(`${x}T00:00:00`).toLocaleDateString(lang === 'fr' ? 'fr' : undefined, { day: 'numeric', month: 'long', year: 'numeric' })
  const a = d?.item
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
            <div className="small dim">{d.organization} · {t('as_c_kind')}</div>
            <h1>{a.name}</h1>
            <div className="dim" style={{ marginTop: -6, marginBottom: 12 }}>{t('as_for').replace('{name}', d.employee)}</div>
            {done && <div className={`ld-result ${done === 'accept' ? 'ok' : 'bad'}`}>{done === 'accept' ? t('as_c_done_ok') : t('as_c_done_no')}</div>}
            <div className="ld-kv">
              <span>{t('as_category')}</span><strong>{t(`as_cat_${a.category}`)}</strong>
              {a.serial && <><span>{t('as_serial')}</span><strong>{a.serial}</strong></>}
              <span>{t('as_condition')}</span><strong>{t(`as_cond_${a.condition_out}`)}</strong>
              <span>{t('as_given')}</span><strong>{day(a.given_on)} · {t('as_by').replace('{name}', a.assigned_by_name || '')}</strong>
              {a.note && <><span>{t('as_note')}</span><strong style={{ fontWeight: 500, whiteSpace: 'pre-wrap' }}>{a.note}</strong></>}
              <span>{t('status')}</span><strong className={`ld-state ${STATE[a.status] || 'wait'}`}>{t(`as_st_${a.status}`)}</strong>
              {a.status === 'disputed' && a.dispute_reason && <><span>{t('ld_reason_given')}</span><strong style={{ fontWeight: 500 }}>{a.dispute_reason}</strong></>}
            </div>
            {error && <div className="error-text" style={{ marginTop: 12 }}>{error}</div>}
            {d.can_answer && !disputing && (
              <>
                <p className="small" style={{ marginTop: 14 }}>{d.signature ? t('as_ask_sign') : t('as_ask')}</p>
                <div className="ld-actions">
                  <button className="btn ld-approve" disabled={!!busy} onClick={() => accept()}>{busy === 'accept' ? t('as_c_confirming') : t('as_received')}</button>
                  <button className="btn ghost ld-decline" disabled={!!busy} onClick={() => setDisputing(true)}>{t('as_not_received_btn')}</button>
                </div>
              </>
            )}
            {d.can_answer && disputing && (
              <div style={{ marginTop: 16 }}>
                <div className="field"><label>{t('as_dispute_why')}</label><textarea rows="3" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></div>
                <div className="ld-actions">
                  <button className="btn ld-decline-go" disabled={!!busy || !reason.trim()} onClick={() => act('dispute', { reason })}>{t('as_dispute_go')}</button>
                  <button className="btn ghost" disabled={!!busy} onClick={() => setDisputing(false)}>{t('back')}</button>
                </div>
              </div>
            )}
            {!d.can_answer && !done && a.status === 'pending' && <p className="small dim" style={{ marginTop: 14 }}>{t('ld_expired')}</p>}
            {!d.can_answer && !done && a.status !== 'pending' && <p className="small dim" style={{ marginTop: 14 }}>{t('as_c_already')}</p>}
            <p className="small dim" style={{ marginTop: 16 }}><Link to="/login?next=/my/assets">{t('as_c_open')}</Link></p>
          </>
        )}
      </div>
      {signing && <SignaturePad title={t('as_sign_title')} hint={t('as_sign_hint')} name={d.employee} onCancel={() => setSigning(false)} onDone={(png) => act('accept', { signature: png })} />}
    </div>
  )
}
