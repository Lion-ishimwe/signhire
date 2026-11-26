import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, auth, homeFor } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Icon from '../components/icons.jsx'
import Logo from '../components/Logo.jsx'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState('login') // login | 2fa | forgot | forgot-sent
  const [preToken, setPreToken] = useState('')
  const [code, setCode] = useState('')
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const expired = searchParams.get('expired') === '1'
  const kicked = searchParams.get('kicked') === '1'
  const { t } = useI18n()

  useEffect(() => {
    // The login page always renders light. Only the DOM attribute is set —
    // the user's saved theme preference is untouched, and Layout re-applies
    // it as soon as they sign in.
    document.documentElement.dataset.theme = 'light'
  }, [])

  function finish(r) {
    auth.login(r.token, r.user, remember)
    navigate(homeFor(r.user), { replace: true })
  }

  async function submit(e) {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      if (mode === 'forgot') {
        const r = await api.post('/auth/forgot-password', { email })
        setMode('forgot-sent'); setError('')
        return void (r)
      }
      if (mode === '2fa') {
        finish(await api.post('/auth/2fa', { pre_token: preToken, code }))
        return
      }
      const r = await api.post('/auth/login', { email, password })
      if (r.twofa_required) {
        setPreToken(r.pre_token); setMode('2fa')
      } else {
        finish(r)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-solo">
      <aside className="login-hero">
        <div className="login-hero-glow" />
        <Link to="/" aria-label="Signhire"><Logo /></Link>
        <div className="login-hero-copy">
          <h1>{t('login_hero_a')} <em>{t('login_hero_b')}</em></h1>
          <p>{t('login_hero_sub')}</p>
          <ul className="login-points">
            <li><span><Icon name="shield" size={15} /></span>{t('login_point_1')}</li>
            <li><span><Icon name="interview" size={15} /></span>{t('login_point_2')}</li>
            <li><span><Icon name="reports" size={15} /></span>{t('login_point_3')}</li>
          </ul>
        </div>
        <div className="login-hero-foot">{t('login_rights').replace('{y}', new Date().getFullYear())}</div>
      </aside>
      <main className="login-right">
        <form className="card login-card" onSubmit={submit}>
          <Link to="/" aria-label="Signhire" className="login-mobile-logo"><Logo /></Link>
          <h1 className="login-title">{mode === 'forgot' || mode === 'forgot-sent' ? t('forgot_password') : t('sign_in')}</h1>
          <p className="dim login-welcome">{t('login_welcome')}</p>

          {expired && mode === 'login' && (
            <div className="login-notice">
              Please sign in again.
            </div>
          )}
          {kicked && mode === 'login' && (
            <div className="login-notice">
              {t('signed_out_other_device')}
            </div>
          )}
          {mode === 'forgot-sent' ? (
            <>
              <p className="dim small" style={{ textAlign: 'center', marginBottom: 16 }}>
                If that email exists, a reset link has been sent to it.
              </p>
              <button type="button" className="btn ghost" style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => setMode('login')}>{t('back_to_login')}</button>
            </>
          ) : mode === '2fa' ? (
            <>
              <div className="field">
                <label>{t('two_fa')}</label>
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456"
                  autoFocus inputMode="numeric" maxLength={6} className="mono" />
              </div>
              <button className="btn" style={{ width: '100%', justifyContent: 'center' }} disabled={busy}>
                {busy ? '…' : t('sign_in')}
              </button>
            </>
          ) : (
            <>
              <div className="field">
                <label>{t('email')}</label>
                <div className="input-icon">
                  <Icon name="mail" size={16} />
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required />
                </div>
              </div>
              {mode === 'login' && (
                <div className="field">
                  <label>{t('password')}</label>
                  <div className="input-icon">
                    <Icon name="lock" size={16} />
                    <input type={showPw ? 'text' : 'password'} value={password}
                      onChange={(e) => setPassword(e.target.value)} required />
                    <button type="button" className="pw-toggle" tabIndex={-1}
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPw((v) => !v)}>
                      <Icon name={showPw ? 'eyeOff' : 'eye'} size={17} />
                    </button>
                  </div>
                </div>
              )}
              {mode === 'login' && (
                <div className="login-row">
                  <label className="remember">
                    <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    {t('remember_me')}
                  </label>
                  <a href="#" className="small rs-link" onClick={(e) => { e.preventDefault(); setMode('forgot'); setError('') }}>
                    {t('forgot_password')}
                  </a>
                </div>
              )}
              <button className="btn" style={{ width: '100%', justifyContent: 'center' }} disabled={busy}>
                {busy ? '…' : mode === 'forgot' ? t('send_reset') : t('sign_in')}
              </button>
              {mode === 'forgot' && (
                <div style={{ textAlign: 'center', marginTop: 12 }}>
                  <a href="#" className="small rs-link" onClick={(e) => { e.preventDefault(); setMode('login'); setError('') }}>
                    {t('back_to_login')}
                  </a>
                </div>
              )}
            </>
          )}

          {error && <div className="error-text">{error}</div>}
          <div className="login-secure">
            <Icon name="shield" size={14} /> {t('secure_platform')}
          </div>
        </form>
        <div className="login-foot login-foot-mobile">{t('login_rights').replace('{y}', new Date().getFullYear())}</div>
      </main>
    </div>
  )
}
