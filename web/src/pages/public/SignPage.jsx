import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { auth, homeFor } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import Logo from '../../components/Logo.jsx'
import PdfPages from '../../components/PdfPages.jsx'
import SignaturePad from '../../components/SignaturePad.jsx'
import { SIGNER_COLORS } from '../documents/DocumentEditor.jsx'

// Signing a document from its private link. Works with or without an account:
//   1. the page says who sent what, 2. the signer confirms who they are (their
//   Signhire session, or a code sent to their email), 3. they fill in their
//   fields on the document and finish, or decline.
const API = import.meta.env.VITE_API_URL || ''
const keyOf = (token) => `signhire_sign_${token}`

// The signing endpoints answer 401 until identity is confirmed: handled here,
// never as "signed out of the app".
async function call(token, path = '', { method = 'GET', body, session, bearer } = {}) {
  const r = await fetch(`${API}/api/sign/${token}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(session ? { 'X-Sign-Session': session } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  let d = null
  try { d = await r.json() } catch { /* no body */ }
  if (!r.ok) throw Object.assign(new Error(d?.error || `Request failed (${r.status})`), { status: r.status })
  return d
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// The signer's own signature or initials on the page. Before signing it is a
// button that opens the pad; once filled it can be dragged to adjust its place
// and resized from the corner. A plain click still opens the pad to change it.
function SignBox({ f, box, img, color, label, onOpen, onChange }) {
  const start = useRef(null)
  const drag = (mode) => (e) => {
    if (!img) return
    e.stopPropagation()
    const layer = e.currentTarget.closest('.pdf-layer').getBoundingClientRect()
    start.current = { mode, px: e.clientX, py: e.clientY, b: { ...box }, lw: layer.width, lh: layer.height, moved: false }
    const move = (ev) => {
      const st = start.current
      const dx = (ev.clientX - st.px) / st.lw, dy = (ev.clientY - st.py) / st.lh
      if (!st.moved && Math.hypot(ev.clientX - st.px, ev.clientY - st.py) < 4) return
      st.moved = true
      if (st.mode === 'move') onChange({ ...st.b, x: clamp(st.b.x + dx, 0, 1 - st.b.w), y: clamp(st.b.y + dy, 0, 1 - st.b.h) })
      else onChange({ ...st.b, w: clamp(st.b.w + dx, 0.04, Math.min(0.9, 1 - st.b.x)), h: clamp(st.b.h + dy, 0.015, Math.min(0.4, 1 - st.b.y)) })
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  // a drag must not also count as a click
  const click = () => { if (start.current?.moved) { start.current.moved = false; return } onOpen() }
  return (
    <div data-field={f.id} role="button" tabIndex={0} className={`sign-field mine${img ? ' done adjustable' : ''}`}
      style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%`, '--c': color }}
      onPointerDown={drag('move')} onClick={click} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() } }}>
      {img ? <img src={img} alt={label} draggable={false} /> : <span><Icon name="edit" size={12} /> {label}</span>}
      {img && <span className="sign-grip" onPointerDown={drag('size')} onClick={(e) => e.stopPropagation()} />}
    </div>
  )
}

function Shell({ info, children, wide }) {
  const { t, lang, setLang } = useI18n()
  return (
    <div className="sign-page">
      <header className="sign-top">
        <Link to={auth.user ? homeFor(auth.user) : '/'} aria-label="Signhire"><Logo /></Link>
        {info && <span className="sign-org">{info.document.organization}</span>}
        <span style={{ flex: 1 }} />
        <select className="lang-select" value={lang} aria-label={t('language')} onChange={(e) => setLang(e.target.value)}>
          <option value="en">English</option><option value="fr">Français</option>
        </select>
      </header>
      <main className={`sign-main${wide ? ' wide' : ''}`}>{children}</main>
    </div>
  )
}

export default function SignPage() {
  const { token } = useParams()
  const { t, lang } = useI18n()
  const [info, setInfo] = useState(null)
  const [session, setSession] = useState(() => { try { return sessionStorage.getItem(keyOf(token)) || '' } catch { return '' } })
  const [content, setContent] = useState(null)
  const [error, setError] = useState('')
  const [fatal, setFatal] = useState('')
  const [busy, setBusy] = useState('')
  // identity
  const [codeSent, setCodeSent] = useState(null)
  const [code, setCode] = useState('')
  // signing
  const [signature, setSignature] = useState('')
  const [initials, setInitials] = useState('')
  const [values, setValues] = useState({})
  const [boxes, setBoxes] = useState({}) // where the signer moved or resized their own signature fields
  const [pad, setPad] = useState(null) // 'signature' | 'initials'
  const [consent, setConsent] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')

  useEffect(() => { document.documentElement.dataset.theme = 'light' }, [])

  const keep = (s) => { setSession(s); try { sessionStorage.setItem(keyOf(token), s) } catch { /* private mode */ } }
  const loadContent = useCallback(async (s) => {
    try { setContent(await call(token, '/content', { session: s })) }
    catch (e) { if (e.status === 401) { setSession(''); try { sessionStorage.removeItem(keyOf(token)) } catch { /* ignore */ } } else setError(e.message) }
  }, [token])

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const i = await call(token)
        if (!alive) return
        setInfo(i)
        let s = session
        // someone signed in to the account this document was sent to needs no code
        if (!s && auth.token) { try { s = (await call(token, '/session', { method: 'POST', bearer: auth.token })).session; if (alive) keep(s) } catch { /* another account: use the code */ } }
        if (s && alive) await loadContent(s)
      } catch (e) { if (alive) setFatal(e.message) }
    })()
    return () => { alive = false }
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (name, fn) => { setBusy(name); setError(''); try { await fn() } catch (e) { setError(e.message) } finally { setBusy('') } }
  const sendCode = () => run('code', async () => { setCodeSent(await call(token, '/code', { method: 'POST' })); setCode('') })
  const verify = (e) => { e.preventDefault(); run('verify', async () => { const r = await call(token, '/verify', { method: 'POST', body: { code } }); keep(r.session); await loadContent(r.session) }) }

  const headers = useMemo(() => ({ 'X-Sign-Session': session }), [session])
  const mine = content ? content.fields.filter((f) => f.mine) : []
  const done = (f) => f.locked || (f.type === 'signature' ? !!signature : f.type === 'initials' ? !!initials : f.type === 'text' ? !!String(values[f.id] || '').trim() : true)
  const missing = mine.filter((f) => f.required && !done(f))
  const total = mine.filter((f) => f.type !== 'name' && f.type !== 'date').length
  const filled = mine.filter((f) => f.type !== 'name' && f.type !== 'date' && done(f)).length

  const finish = () => run('sign', async () => {
    await call(token, '/sign', { method: 'POST', session, body: { consent: true, signature, initials: initials || undefined, values, boxes } })
    await loadContent(session)
    setInfo(await call(token, '', { session }))
  })
  const decline = () => run('decline', async () => {
    await call(token, '/decline', { method: 'POST', session, body: { reason } })
    setDeclining(false); await loadContent(session)
  })
  const download = () => run('dl', async () => {
    const r = await fetch(`${API}/api/sign/${token}/signed`, { headers })
    if (!r.ok) throw new Error(t('doc_download_failed'))
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await r.blob()); a.download = `${content.document.title}-signed.pdf`; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  })
  const jump = () => {
    const f = missing[0]
    if (!f) return
    document.querySelector(`[data-field="${f.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    if (f.type === 'signature' || f.type === 'initials') setPad(f.type)
  }

  if (fatal) return <Shell><div className="card sign-card"><span className="sign-ic bad"><Icon name="alert" size={22} /></span><h1>{t('sign_bad_link')}</h1><p className="dim">{fatal}</p></div></Shell>
  if (!info) return <Shell><div className="dim" style={{ padding: 24 }}>{t('loading')}</div></Shell>

  // ---- step 2: confirm identity
  if (!session || !content) {
    return (
      <Shell info={info}>
        <div className="card sign-card">
          <span className="sign-ic"><Icon name="file-text" size={22} /></span>
          <h1>{info.document.title}</h1>
          <p className="dim">{t('sign_from').replace('{name}', info.document.sent_by || info.document.organization).replace('{org}', info.document.organization)}</p>
          <div className="sign-who"><Icon name="guest" size={15} /> {info.signer.name} · {info.signer.email}</div>
          {session && !content && !error ? <div className="dim">{t('loading')}</div> : info.signer.has_account ? (
            <>
              <p className="small dim">{auth.token ? t('sign_other_account') : t('sign_login_intro')}</p>
              <Link className="btn sign-wide" to={`/login?next=/sign/${token}`} onClick={() => { if (auth.token) auth.logout() }}><Icon name="lock" size={15} /> {t('sign_login_first')}</Link>
            </>
          ) : !codeSent ? (
            <>
              <p className="small dim">{t('sign_code_intro')}</p>
              <button className="btn sign-wide" disabled={busy === 'code'} onClick={sendCode}><Icon name="lock" size={15} /> {busy === 'code' ? '…' : t('sign_send_code')}</button>
            </>
          ) : (
            <form onSubmit={verify}>
              <p className="small dim">{t(codeSent.via === 'sender' ? 'sign_code_sent_sender' : 'sign_code_sent').replace('{email}', codeSent.sent_to).replace('{name}', codeSent.sent_to).replace('{n}', codeSent.minutes)}</p>
              <input className="sign-code mono" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="000000"
                inputMode="numeric" autoComplete="one-time-code" autoFocus aria-label={t('sign_code')} />
              <button className="btn sign-wide" disabled={busy === 'verify' || code.length !== 6}>{busy === 'verify' ? '…' : t('sign_open')}</button>
              <button type="button" className="sign-link" disabled={busy === 'code'} onClick={sendCode}>{t('sign_resend')}</button>
            </form>
          )}
          {error && <div className="error-text">{error}</div>}
          <div className="sign-safe"><Icon name="shield" size={13} /> {t('sign_private')}</div>
        </div>
      </Shell>
    )
  }

  // ---- step 3: the document
  const st = content.state
  const colorOf = (signerId) => SIGNER_COLORS[Math.max(0, content.signers.findIndex((s) => s.id === signerId)) % SIGNER_COLORS.length]
  const today = new Date().toLocaleDateString(lang, { day: '2-digit', month: 'short', year: 'numeric' })
  const banner = {
    waiting: ['clock', t('sign_b_waiting')], signed: ['check-circle', t('sign_b_signed')], completed: ['check-circle', t('sign_b_completed')],
    declined: ['x-circle', t('sign_b_declined')], cancelled: ['x-circle', t('sign_b_cancelled')],
  }[st]

  return (
    <Shell info={info} wide>
      <div className="sign-head">
        <div style={{ minWidth: 0 }}>
          <h1>{content.document.title}</h1>
          <div className="small dim">{t('sign_from').replace('{name}', content.document.sent_by || info.document.organization).replace('{org}', info.document.organization)}</div>
        </div>
        {st === 'completed' && content.document.signed_ready && <button className="btn" disabled={busy === 'dl'} onClick={download}><Icon name="download" size={15} /> {t('doc_download_signed')}</button>}
      </div>
      {content.document.message && st === 'ready' && <div className="sign-message"><strong>{content.document.sent_by}</strong> {content.document.message}</div>}
      {banner && <div className={`sign-banner ${st}`}><Icon name={banner[0]} size={17} /> {banner[1]}</div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="sign-layout">
        <div className="doc-canvas">
          <PdfPages url={`${API}/api/sign/${token}/file`} headers={headers}
            renderLayer={(page) => content.fields.filter((f) => f.page === page).map((f) => {
              const box = { left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%`, '--c': colorOf(f.signer_id) }
              const other = content.signers.find((s) => s.id === f.signer_id)
              if (f.locked) return <div key={f.id} className="sign-field fixed" style={box}><span>{f.value}</span></div>
              if (!f.mine || st !== 'ready') {
                const signed = other?.status === 'signed'
                return <div key={f.id} className={`sign-field other${signed ? ' done' : ''}`} style={box}><span>{signed ? <><Icon name="check" size={11} /> {other.name}</> : (f.mine ? t(`doc_f_${f.type}`) : other?.name)}</span></div>
              }
              if (f.type === 'signature' || f.type === 'initials') {
                const img = f.type === 'signature' ? signature : initials
                return (
                  <SignBox key={f.id} f={f} img={img} color={colorOf(f.signer_id)} box={boxes[f.id] || { x: f.x, y: f.y, w: f.w, h: f.h }}
                    label={img ? t(`doc_f_${f.type}`) : f.type === 'signature' ? t('sign_here') : t('sign_initial_here')}
                    onOpen={() => setPad(f.type)} onChange={(b) => setBoxes((all) => ({ ...all, [f.id]: b }))} />
                )
              }
              if (f.type === 'text') {
                return <input key={f.id} data-field={f.id} className={`sign-field mine text${done(f) ? ' done' : ''}`} style={box} value={values[f.id] || ''} maxLength={300}
                  placeholder={(f.label || t('doc_f_text')) + (f.required ? ' *' : '')} aria-label={f.label || t('doc_f_text')} onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))} />
              }
              return <div key={f.id} className="sign-field mine auto done" style={box}><span>{f.type === 'name' ? content.me.name : today}</span></div>
            })} />
        </div>

        <aside className="doc-side">
          <div className="card">
            <h2 className="dash-card-title">{t('doc_signers')}</h2>
            {content.signers.map((s, i) => (
              <div key={s.id} className="doc-person">
                <span className={`doc-state ${s.status}`}><Icon name={s.status === 'signed' ? 'check' : s.status === 'declined' ? 'x' : 'clock'} size={12} /></span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong>{s.name}{s.me ? ` (${t('sign_you')})` : ''}</strong>
                  <div className="small dim">{t('doc_level_n').replace('{n}', s.level)} · {s.email}</div>
                </div>
                <span className="doc-dot" style={{ '--c': SIGNER_COLORS[i % SIGNER_COLORS.length] }} />
              </div>
            ))}
          </div>
          {st === 'ready' && (
            <div className="card sign-finish">
              <h2 className="dash-card-title">{t('sign_finish_title')}</h2>
              <div className="doc-progress" style={{ marginBottom: 10 }}>
                <div className="dash-track"><div style={{ width: `${total ? (filled / total) * 100 : 100}%` }} /></div><span>{filled}/{total}</span>
              </div>
              {missing.length > 0 && <button type="button" className="btn ghost sign-wide" onClick={jump}><Icon name="arrow-down" size={15} /> {t('sign_next_field')}</button>}
              {(signature || initials) && <div className="small dim" style={{ marginTop: 10 }}>{t('sign_adjust_hint')}</div>}
              <label className="doc-check" style={{ margin: '12px 0' }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>{t('sign_consent')}</span>
              </label>
              <button className="btn sign-wide" disabled={missing.length > 0 || !consent || busy === 'sign'} onClick={finish}>
                <Icon name="check" size={15} /> {busy === 'sign' ? '…' : t('sign_finish')}
              </button>
              <button type="button" className="sign-link" onClick={() => setDeclining(true)}>{t('sign_decline')}</button>
            </div>
          )}
        </aside>
      </div>

      {pad && (
        <SignaturePad initialsMode={pad === 'initials'} name={content.me.name}
          title={pad === 'signature' ? t('sig_title') : t('sig_title_initials')} hint={t('sig_hint')}
          onCancel={() => setPad(null)} onDone={(png) => { if (pad === 'signature') setSignature(png); else setInitials(png); setPad(null) }} />
      )}
      {declining && (
        <div className="modal-backdrop" style={{ zIndex: 95 }} onClick={() => setDeclining(false)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginBottom: 6 }}>{t('sign_decline_title')}</h2>
            <p className="small dim" style={{ marginBottom: 10 }}>{t('sign_decline_hint')}</p>
            <textarea rows={4} value={reason} maxLength={500} autoFocus onChange={(e) => setReason(e.target.value)} placeholder={t('sign_decline_ph')} />
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn ghost" onClick={() => setDeclining(false)}>{t('cancel')}</button>
              <button className="btn danger" disabled={reason.trim().length < 3 || busy === 'decline'} onClick={decline}>{t('sign_decline')}</button>
            </div>
          </div>
        </div>
      )}
    </Shell>
  )
}
