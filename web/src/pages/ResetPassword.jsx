import { useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { api } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Logo from '../components/Logo.jsx'

export default function ResetPassword() {
  const { token } = useParams()
  const navigate = useNavigate()
  const { t } = useI18n()
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  async function submit(e) {
    e.preventDefault()
    if (pw !== pw2) return setError(t('passwords_no_match'))
    try {
      await api.post('/auth/reset-password', { token, new_password: pw })
      setDone(true)
      setTimeout(() => navigate('/login'), 1800)
    } catch (err) { setError(err.message) }
  }

  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit}>
        <div className="auth-logo"><Logo /></div>
        {done ? (
          <p style={{ textAlign: 'center', color: 'var(--success)' }}>{t('password_updated')}</p>
        ) : (
          <>
            <div className="field">
              <label>{t('new_password')}</label>
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={8} />
            </div>
            <div className="field">
              <label>{t('confirm_password')}</label>
              <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
            </div>
            <button className="btn" style={{ width: '100%', justifyContent: 'center' }}>{t('change_password')}</button>
            {error && <div className="error-text">{error}</div>}
          </>
        )}
      </form>
    </div>
  )
}
