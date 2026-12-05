import { useState, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, auth, fileToDataUrl } from '../api.js'
import useHiringMode from '../lib/useHiringMode.js'
import { useI18n } from '../i18n.jsx'
import UsersTab from './settings/UsersTab.jsx'
import CompanySettings from './admin/CompanySettings.jsx'
import EndMessageTab from './settings/EndMessageTab.jsx'
import AppealsTab from './settings/AppealsTab.jsx'
import AccessTab from './settings/AccessTab.jsx'
import CareerTab from './settings/CareerTab.jsx'
import NotificationsTab from './settings/NotificationsTab.jsx'
import LeaveSettings from './people/LeaveSettings.jsx'
import RequestSettings from './people/RequestSettings.jsx'
import AssetSettings from './people/AssetSettings.jsx'
import PayrollSettings from './people/PayrollSettings.jsx'
import Icon from '../components/icons.jsx'

// How the organisation recruits is decided by Signhire when the organisation is created
function HiringModeNote() {
  const hm = useHiringMode()
  if (!hm.ready) return null
  return (
    <div className="card hm-note">
      <div className="stat-label">How you recruit</div>
      <div className="hm-mode">{hm.own ? 'For your own organisation' : 'For clients'}</div>
      <div className="small dim">{hm.own ? 'Careers shows your positions directly, with no clients. ' : 'Careers is organised by client: each client has its positions, guests and templates. '}This is set by Signhire for your organisation. Contact us to change it.</div>
    </div>
  )
}

export default function Settings() {
  const user = auth.user
  const { t, setLang } = useI18n()
  const canManageUsers = ['admin', 'superadmin', 'assessor'].includes(user.role)
  const [params, setParams] = useSearchParams()
  const isAdmin = user.role === 'admin'
  const isStaff = ['admin', 'assessor'].includes(user.role)
  const [careers, setCareers] = useState({})
  useEffect(() => { if (isStaff) api('/careers/status').then((x) => setCareers(x || {})).catch(() => {}) }, [isStaff])
  const [people, setPeople] = useState({})
  useEffect(() => { if (isStaff) api('/people/status').then((x) => setPeople(x || {})).catch(() => {}) }, [isStaff])
  // The page opens on a menu of cards; each card opens one section (?tab=...).
  // The section lives in the address, so the browser's Back button returns to the menu.
  const sections = [
    { key: 'account', icon: 'guest', title: t('set_profile'), text: t('set_profile_d') },
    { key: 'password', icon: 'key', title: t('change_password'), text: t('set_password_d') },
    { key: 'twofa', icon: 'shield', title: t('two_fa'), text: t('set_2fa_d') },
    user.role !== 'superadmin' && { key: 'notifications', icon: 'bell', title: t('ntf_title'), text: t('set_ntf_d') },
    canManageUsers && { key: 'users', icon: 'users', title: t('users'), text: t('set_users_d') },
    isAdmin && { key: 'organization', icon: 'organization', title: t('company_settings'), text: t('set_org_d') },
    isStaff && { key: 'endmessage', icon: 'message', title: t('end_message_tab'), text: t('set_end_d') },
    isAdmin && { key: 'appeals', icon: 'scale', title: t('appeals'), text: t('set_appeals_d') },
    isAdmin && { key: 'access', icon: 'lock', title: t('access_tab'), text: t('set_access_d') },
    careers.can_view && { key: 'career', icon: 'briefcase', title: t('career_tab'), text: t('set_career_d') },
    people.can_manage && { key: 'leave', icon: 'calendar', title: t('set_leave'), text: t('set_leave_d') },
    people.can_manage && { key: 'requests', icon: 'inbox', title: t('set_requests'), text: t('set_requests_d') },
    people.can_manage && { key: 'assets', icon: 'monitor', title: t('set_assets'), text: t('set_assets_d') },
    people.can_payroll && { key: 'payroll', icon: 'wallet', title: t('set_payroll'), text: t('set_payroll_d') },
  ].filter(Boolean)
  const asked = params.get('tab') === 'security' ? 'password' : params.get('tab')
  // Career appears once its status has loaded: keep the address while waiting
  const tab = sections.some((x) => x.key === asked) || (['career', 'leave', 'payroll'].includes(asked) && isStaff) ? asked : ''
  const current = sections.find((x) => x.key === tab)
  const setTab = (key) => { setMsg(''); setError(''); setParams(key ? { tab: key } : {}) }
  const [profile, setProfile] = useState({
    name: user.name || '', gender: user.gender || '', age: user.age || '',
    id_number: user.id_number || '', phone: user.phone || '', photo: user.photo || null,
    language: user.language || 'en',
  })
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')

  const [cur, setCur] = useState(''); const [pw, setPw] = useState(''); const [pw2, setPw2] = useState('')
  const [twofa, setTwofa] = useState(null)
  const [code, setCode] = useState('')
  const [twofaOn, setTwofaOn] = useState(!!user.twofa_enabled)

  function note(m) { setMsg(m); setError(''); setTimeout(() => setMsg(''), 2500) }

  async function saveProfile(e) {
    e.preventDefault()
    try {
      const r = await api.put('/auth/profile', { ...profile, age: profile.age ? Number(profile.age) : null })
      auth.update(r.user, r.token)
      setLang(r.user.language)
      note(t('saved'))
    } catch (err) { setError(err.message) }
  }

  async function changePassword(e) {
    e.preventDefault()
    if (pw !== pw2) return setError(t('passwords_no_match'))
    try {
      const r = await api.post('/auth/change-password', { current_password: cur, new_password: pw })
      auth.update(r.user, r.token)
      setCur(''); setPw(''); setPw2('')
      note(t('password_changed'))
    } catch (err) { setError(err.message) }
  }

  async function setup2fa() {
    try { setTwofa(await api.post('/auth/2fa/setup')); setError('') }
    catch (err) { setError(err.message) }
  }
  async function enable2fa(e) {
    e.preventDefault()
    try {
      await api.post('/auth/2fa/enable', { code })
      setTwofaOn(true); setTwofa(null); setCode('')
      auth.update({ ...user, twofa_enabled: true })
      note(t('twofa_enabled_msg'))
    } catch (err) { setError(err.message) }
  }
  async function disable2fa(e) {
    e.preventDefault()
    try {
      await api.post('/auth/2fa/disable', { code })
      setTwofaOn(false); setCode('')
      auth.update({ ...user, twofa_enabled: false })
      note(t('twofa_disabled_msg'))
    } catch (err) { setError(err.message) }
  }

  async function pickPhoto(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try { const d = await fileToDataUrl(f); setProfile((p) => ({ ...p, photo: d })) }
    catch { setError(t('image_read_error')) }
  }

  if (!tab) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>{t('settings')}</h1>
            <div className="dim small">{t('settings_intro')}</div>
          </div>
        </div>
        <div className="set-grid">
          {sections.map((x) => (
            <button key={x.key} type="button" className="card set-card" onClick={() => setTab(x.key)}>
              <span className="set-ic"><Icon name={x.icon} size={26} /></span>
              <span className="set-body"><strong>{x.title}</strong><span>{x.text}</span></span>
              <span className="set-go"><Icon name="arrow-right" size={18} /></span>
            </button>
          ))}
        </div>
      </>
    )
  }

  return (
    <>
      <div className="page-head">
        <div>
          <button type="button" className="btn ghost sm" onClick={() => setTab('')}>← {t('settings')}</button>
          <h1 style={{ marginTop: 6 }}>{current?.title || t('career_tab')}</h1>
          {current && <div className="dim small">{current.text}</div>}
        </div>
      </div>
      {['account', 'password', 'twofa'].includes(tab) && msg && <div className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>{msg}</div>}
      {['account', 'password', 'twofa'].includes(tab) && error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {tab === 'notifications' && <NotificationsTab />}
      {tab === 'leave' && people.can_manage && <LeaveSettings />}
      {tab === 'requests' && people.can_manage && <RequestSettings />}
      {tab === 'assets' && people.can_manage && <AssetSettings />}
      {tab === 'payroll' && people.can_payroll && <PayrollSettings />}
      {tab === 'users' && <UsersTab />}
      {tab === 'organization' && <HiringModeNote />}
      {tab === 'organization' && <CompanySettings embedded />}
      {tab === 'endmessage' && <EndMessageTab />}
      {tab === 'appeals' && isAdmin && <AppealsTab />}
      {tab === 'access' && isAdmin && <AccessTab />}
      {tab === 'career' && careers.can_view && <CareerTab />}

      {tab === 'account' && (
        <form className="card" onSubmit={saveProfile} style={{ maxWidth: 560 }}>
          <div className="row" style={{ marginBottom: 14 }}>
            {profile.photo
              ? <img src={profile.photo} alt="" style={{ width: 64, height: 64, borderRadius: 10, objectFit: 'cover' }} />
              : <div style={{ width: 64, height: 64, borderRadius: 10, background: 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} className="dim small">{t('no_photo')}</div>}
            <div>
              <label>{t('photo')}</label>
              <input type="file" accept="image/*" onChange={pickPhoto} />
            </div>
          </div>
          <div className="field"><label>{t('names')}</label>
            <input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} /></div>
          <div className="grid grid-2">
            <div className="field"><label>{t('gender')}</label>
              <select value={profile.gender} onChange={(e) => setProfile({ ...profile, gender: e.target.value })}>
                <option value="">{t('select_placeholder')}</option><option value="male">{t('male')}</option>
                <option value="female">{t('female')}</option><option value="other">{t('other')}</option>
              </select></div>
            <div className="field"><label>{t('age')}</label>
              <input type="number" value={profile.age} onChange={(e) => setProfile({ ...profile, age: e.target.value })} /></div>
          </div>
          <div className="field"><label>{t('id_number')}</label>
            <input value={profile.id_number} onChange={(e) => setProfile({ ...profile, id_number: e.target.value })} /></div>
          <div className="field"><label>{t('phone')}</label>
            <input value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></div>
          <div className="field"><label>{t('email')}</label>
            <input value={user.email} disabled /></div>
          <div className="field"><label>{t('language')}</label>
            <select value={profile.language} onChange={(e) => setProfile({ ...profile, language: e.target.value })}>
              <option value="en">English</option><option value="fr">Français</option>
            </select></div>
          {user.candidate_no && (
            <div className="field"><label>{t('candidate_no')}</label><input value={user.candidate_no} disabled className="mono" /></div>
          )}
          <button className="btn">{t('save')}</button>
        </form>
      )}

      {tab === 'password' && (
        <div style={{ maxWidth: 560 }}>
          <form className="card" onSubmit={changePassword}>
            <div className="field"><label>{t('current_password')}</label>
              <input type="password" value={cur} onChange={(e) => setCur(e.target.value)} required /></div>
            <div className="grid grid-2">
              <div className="field"><label>{t('new_password')}</label>
                <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={8} /></div>
              <div className="field"><label>{t('confirm_password')}</label>
                <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></div>
            </div>
            <button className="btn">{t('change_password')}</button>
          </form>
        </div>
      )}

      {tab === 'twofa' && (
        <div style={{ maxWidth: 560 }}>
          <div className="card">
            {twofaOn ? (
              <form onSubmit={disable2fa}>
                <p className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>✓ {t('enabled')}</p>
                <div className="row">
                  <input style={{ width: 140 }} className="mono" placeholder="123456" value={code}
                    onChange={(e) => setCode(e.target.value)} maxLength={6} />
                  <button className="btn danger sm">{t('disable')}</button>
                </div>
              </form>
            ) : twofa ? (
              <form onSubmit={enable2fa}>
                <p className="dim small" style={{ marginBottom: 10 }}>
                  {t('scan_qr_totp')}
                </p>
                <img src={twofa.qr} alt="2FA QR" style={{ borderRadius: 8, background: '#fff', padding: 6 }} />
                <div className="small dim mono" style={{ margin: '8px 0' }}>{twofa.secret}</div>
                <div className="row">
                  <input style={{ width: 140 }} className="mono" placeholder="123456" value={code}
                    onChange={(e) => setCode(e.target.value)} maxLength={6} required />
                  <button className="btn sm">{t('verify_enable')}</button>
                </div>
              </form>
            ) : (
              <>
                <p className="dim small" style={{ marginBottom: 10 }}>
                  {t('twofa_hint')}
                </p>
                <button className="btn ghost sm" onClick={setup2fa}>{t('setup_2fa')}</button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
