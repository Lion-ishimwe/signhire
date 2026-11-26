import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, homeFor, fileToDataUrl } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Logo from '../components/Logo.jsx'

// First-login flow: forced password change, then (for candidates) profile completion.
export default function Onboarding() {
  const user = auth.user
  const navigate = useNavigate()
  const { t } = useI18n()
  const needsPassword = user?.must_change_password
  const [step, setStep] = useState(needsPassword ? 'password' : 'profile')
  const [error, setError] = useState('')

  const [cur, setCur] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')

  const [profile, setProfile] = useState({
    name: user?.name || '', gender: user?.gender || '', age: user?.age || '',
    id_number: user?.id_number || '', phone: user?.phone || '', photo: user?.photo || null,
  })

  if (!user) return null

  async function changePassword(e) {
    e.preventDefault(); setError('')
    if (pw !== pw2) return setError(t('passwords_no_match'))
    try {
      const r = await api.post('/auth/change-password', { current_password: cur, new_password: pw })
      auth.update(r.user, r.token)
      if (r.user.role === 'candidate' && !r.user.profile_completed) setStep('profile')
      else navigate(homeFor(r.user), { replace: true })
    } catch (err) { setError(err.message) }
  }

  async function saveProfile(e) {
    e.preventDefault(); setError('')
    if (!profile.name || !profile.gender || !profile.age || !profile.id_number) {
      return setError(t('fill_required'))
    }
    try {
      const r = await api.put('/auth/profile', { ...profile, age: Number(profile.age) })
      auth.update(r.user, r.token)
      navigate(homeFor(r.user), { replace: true })
    } catch (err) { setError(err.message) }
  }

  async function pickPhoto(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try { const d = await fileToDataUrl(f); setProfile((p) => ({ ...p, photo: d })) }
    catch { setError(t('image_read_error')) }
  }

  return (
    <div className="login-wrap">
      <div className="card" style={{ width: 460 }}>
        <div className="auth-logo"><Logo /></div>
        {step === 'password' ? (
          <form onSubmit={changePassword}>
            <h2 style={{ marginBottom: 6 }}>{t('change_password')}</h2>
            <p className="dim small" style={{ marginBottom: 14 }}>
              {t('set_new_password_hint')}
            </p>
            <div className="field"><label>{t('current_password')}</label>
              <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} required autoFocus /></div>
            <div className="field"><label>{t('new_password')} (min 8)</label>
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={8} /></div>
            <div className="field"><label>{t('confirm_password')}</label>
              <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></div>
            <button className="btn" style={{ width: '100%', justifyContent: 'center' }}>{t('change_password')}</button>
            {error && <div className="error-text">{error}</div>}
          </form>
        ) : (
          <form onSubmit={saveProfile}>
            <h2 style={{ marginBottom: 6 }}>{t('complete_profile')}</h2>
            <p className="dim small" style={{ marginBottom: 14 }}>
              {t('welcome')}! {t('welcome_details')}
            </p>
            <div className="field"><label>{t('names')} *</label>
              <input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} required autoFocus /></div>
            <div className="grid grid-2">
              <div className="field"><label>{t('gender')} *</label>
                <select value={profile.gender} onChange={(e) => setProfile({ ...profile, gender: e.target.value })} required>
                  <option value="">{t('select_placeholder')}</option>
                  <option value="male">{t('male')}</option>
                  <option value="female">{t('female')}</option>
                  <option value="other">{t('other')}</option>
                </select></div>
              <div className="field"><label>{t('age')} *</label>
                <input type="number" min="10" max="99" value={profile.age}
                  onChange={(e) => setProfile({ ...profile, age: e.target.value })} required /></div>
            </div>
            <div className="field"><label>{t('id_number')} *</label>
              <input value={profile.id_number} onChange={(e) => setProfile({ ...profile, id_number: e.target.value })} required /></div>
            <div className="field"><label>{t('phone')}</label>
              <input value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></div>
            <div className="field">
              <label>{t('photo')} <span className="dim small">({t('optional_word')})</span></label>
              <div className="row">
                {profile.photo && <img src={profile.photo} alt="" style={{ width: 52, height: 52, borderRadius: 8, objectFit: 'cover' }} />}
                <input type="file" accept="image/*" onChange={pickPhoto} />
              </div>
            </div>
            <button className="btn" style={{ width: '100%', justifyContent: 'center' }}>{t('save')}</button>
            {error && <div className="error-text">{error}</div>}
          </form>
        )}
      </div>
    </div>
  )
}
