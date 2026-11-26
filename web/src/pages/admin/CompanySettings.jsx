import { useEffect, useState } from 'react'
import { api, fileToDataUrl } from '../../api.js'
import { useI18n } from '../../i18n.jsx'

// Rendered as the Organization tab of Settings (embedded: no page heading).
export default function CompanySettings({ embedded = false }) {
  const { t } = useI18n()
  const [company, setCompany] = useState(null)
  const [deleted, setDeleted] = useState([])
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    api('/company/settings').then(setCompany).catch((e) => setError(e.message))
    api('/company/deleted').then(setDeleted).catch(() => {})
  }, [])

  if (error && !company) return <div className="error-text">{error}</div>
  if (!company) return <div className="dim">{t('loading')}</div>

  async function save(e) {
    e.preventDefault()
    try {
      await api.put('/company/settings', { name: company.name, logo: company.logo })
      setMsg(t('saved_branding')); setTimeout(() => setMsg(''), 3000)
    } catch (err) { setError(err.message) }
  }

  async function pickLogo(e) {
    const f = e.target.files?.[0]
    e.target.value = '' // so picking the same file again still fires
    if (!f) return
    try {
      const dataUrl = await fileToDataUrl(f, 300)
      setCompany((c) => ({ ...c, logo: dataUrl }))
      setMsg(t('logo_ready')); setTimeout(() => setMsg(''), 4000)
    } catch {
      setError(t('image_read_error'))
    }
  }

  return (
    <>
      {!embedded && <div className="page-head"><h1>{t('org_settings')}</h1></div>}
      {msg && <div className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>{msg}</div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      <form className="card" onSubmit={save} style={{ maxWidth: 560, marginBottom: 16 }}>
        <div className="field"><label>{t('company_name_label')}</label>
          <input value={company.name || ''} onChange={(e) => setCompany({ ...company, name: e.target.value })} required /></div>
        <div className="field">
          <label>{t('logo')}</label>
          <div className="row">
            {company.logo && <img src={company.logo} alt="" style={{ maxHeight: 56, borderRadius: 8, background: '#fff', padding: 4 }} />}
            <input type="file" accept="image/*" onChange={pickLogo} />
          </div>
        </div>
        <button className="btn">{t('save')}</button>
      </form>

      <div className="card">
        <h2 style={{ marginBottom: 6 }}>{t('deleted_by_assessors')} <span className="dim small" style={{ fontWeight: 400 }}>({deleted.length})</span></h2>
        <div className="muted-note" style={{ marginBottom: 10 }}>
          {t('deleted_note')}
        </div>
        <div className="scroll-box">
          <table>
            <thead><tr><th>{t('type')}</th><th>{t('item')}</th><th>{t('deleted_by')}</th><th>{t('when')}</th></tr></thead>
            <tbody>
              {deleted.map((r) => (
                <tr key={`${r.type}-${r.id}`}>
                  <td><span className={`badge ${r.type === 'user' ? 'amber' : r.type === 'survey' ? 'green' : 'blue'}`}>{t(({ user: 'type_user', exam: 'type_exam', survey: 'type_survey', interview: 'type_interview' })[r.type] || 'type')}</span></td>
                  <td className="small">{r.label}<div className="small dim">{r.detail}{r.sub ? ` · ${r.sub}` : ''}</div></td>
                  <td className="small">{r.deleted_by_name || t('unknown')} <span className="badge gray">{t('role_' + r.deleted_by_role) === 'role_' + r.deleted_by_role ? r.deleted_by_role : t('role_' + r.deleted_by_role)}</span></td>
                  <td className="small dim mono" style={{ whiteSpace: 'nowrap' }}>{new Date(r.deleted_at).toLocaleString()}</td>
                </tr>
              ))}
              {deleted.length === 0 && <tr><td colSpan="4" className="dim">{t('nothing_deleted')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}
