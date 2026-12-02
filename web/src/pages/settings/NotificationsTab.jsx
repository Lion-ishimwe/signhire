import { useEffect, useState } from 'react'
import { api, auth } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Settings -> Notifications: for each event, whether I get a notice under the
// bell and whether I get an email. Two master switches turn a whole column off.
// Every change is saved straight away (the app confirms it with its "Saved successfully" message). People whose emails are locked on
// (candidates, guests) see the email switches on and greyed out.
function Switch({ checked, disabled, onChange, label }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
      <span className="slider" />
    </label>
  )
}

export default function NotificationsTab() {
  const { t } = useI18n()
  const [p, setP] = useState(null)
  const [error, setError] = useState('')
  const [org, setOrg] = useState(null) // admins: what the organisation tells its applicants
  useEffect(() => { if (auth.user?.role === 'admin') api('/company/candidate-notices').then(setOrg).catch(() => {}) }, [])
  const saveOrg = async (key, value) => {
    setOrg({ ...org, [key]: value }); setError('')
    try { setOrg(await api.put('/company/candidate-notices', { [key]: value })) } catch (e) { setError(e.message); api('/company/candidate-notices').then(setOrg).catch(() => {}) }
  }

  useEffect(() => { api('/company/notification-prefs').then(setP).catch((e) => setError(e.message)) }, [])

  async function save(next) {
    setP(next); setError('')
    try {
      const events = Object.fromEntries(next.events.map((e) => [e.key, { app: e.app, email: e.email }]))
      setP(await api.put('/company/notification-prefs', { app_all: next.app_all, email_all: next.email_all, events }))
    } catch (e) { setError(e.message); api('/company/notification-prefs').then(setP).catch(() => {}) }
  }
  const setEvent = (key, col, value) => save({ ...p, events: p.events.map((e) => (e.key === key ? { ...e, [col]: value } : e)) })

  if (error && !p) return <div className="error-text">{error}</div>
  if (!p) return <div className="dim">{t('loading')}</div>

  return (
    <div className="card ntf">
      <div className="ntf-head">
        <div className="ntf-title" />
        <div className="ntf-col"><span>{t('ntf_in_app')}</span><Switch checked={p.app_all} label={t('ntf_in_app')} onChange={(v) => save({ ...p, app_all: v })} /></div>
        <div className="ntf-col"><span>{t('ntf_email')}</span><Switch checked={p.email_all} disabled={p.email_locked} label={t('ntf_email')} onChange={(v) => save({ ...p, email_all: v })} /></div>
      </div>
      {error && <div className="error-text" style={{ padding: '10px 22px 0' }}>{error}</div>}
      {p.email_locked && <div className="ntf-note"><Icon name="lock" size={14} /> {t('ntf_email_locked')}</div>}

      {p.groups.map((g) => (
        <div className="ntf-group" key={g}>
          <div className="ntf-group-name">{t(`ntf_g_${g}`)}</div>
          <div className="ntf-rows">
            {p.events.filter((e) => e.group === g).map((e) => (
              <div className="ntf-row" key={e.key}>
                <div className="ntf-text"><strong>{t(`ntf_${e.key}`)}</strong><span>{t(`ntf_${e.key}_d`)}</span></div>
                <div className="ntf-col"><Switch checked={e.app && p.app_all} disabled={!p.app_all} label={`${t(`ntf_${e.key}`)}: ${t('ntf_in_app')}`} onChange={(v) => setEvent(e.key, 'app', v)} /></div>
                <div className="ntf-col"><Switch checked={e.email && p.email_all} disabled={p.email_locked || !p.email_all} label={`${t(`ntf_${e.key}`)}: ${t('ntf_email')}`} onChange={(v) => setEvent(e.key, 'email', v)} /></div>
              </div>
            ))}
          </div>
        </div>
      ))}

      {org?.available && (
        <div className="ntf-group">
          <div className="ntf-group-name">{t('ntf_g_candidates')}</div>
          <div className="ntf-rows">
            <div className="ntf-row">
              <div className="ntf-text"><strong>{t('ntf_stage_change')}</strong><span>{t('ntf_stage_change_d')}</span></div>
              <div className="ntf-col" />
              <div className="ntf-col"><Switch checked={org.stage_change} label={t('ntf_stage_change')} onChange={(v) => saveOrg('stage_change', v)} /></div>
            </div>
            {org.documents && ['auto_offer', 'auto_contract'].map((k) => (
              <div className="ntf-row" key={k}>
                <div className="ntf-text"><strong>{t(`ntf_${k}`)}</strong><span>{t(`ntf_${k}_d`)}</span></div>
                <div className="ntf-col" />
                <div className="ntf-col"><Switch checked={org[k]} label={t(`ntf_${k}`)} onChange={(v) => saveOrg(k, v)} /></div>
              </div>
            ))}
          </div>
        </div>
      )}

      {org && (
        <div className="ntf-group">
          <div className="ntf-group-name">{t('ntf_g_language')}</div>
          <div className="ntf-rows">
            <div className="ntf-row">
              <div className="ntf-text"><strong>{t('ntf_org_language')}</strong><span>{t('ntf_org_language_d')}</span></div>
              <div className="ntf-col" />
              <div className="ntf-col"><select aria-label={t('ntf_org_language')} value={org.language || 'en'} onChange={(e) => saveOrg('language', e.target.value)} style={{ width: 'auto' }}><option value="en">English</option><option value="fr">Français</option></select></div>
            </div>
          </div>
        </div>
      )}

      <div className="ntf-group">
        <div className="ntf-group-name">{t('ntf_g_always')}</div>
        <div className="ntf-rows">
          {['account', 'codes', 'invites'].map((k) => (
            <div className="ntf-row" key={k}>
              <div className="ntf-text"><strong>{t(`ntf_always_${k}`)}</strong><span>{t(`ntf_always_${k}_d`)}</span></div>
              <div className="ntf-col" />
              <div className="ntf-col"><span className="ntf-lock" title={t('ntf_always_on')}><Icon name="lock" size={14} /> {t('ntf_always_on')}</span></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
