import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'

// Settings, Assets: whether the employee signs when confirming an item, and who
// besides HR may assign items and take them back.
export default function AssetSettings() {
  const { t } = useI18n()
  const [s, setS] = useState(null)
  const [people, setPeople] = useState([])
  const [error, setError] = useState('')
  useEffect(() => {
    api('/people/assets/settings').then(setS).catch((e) => setError(e.message))
    api('/people/assets/people').then(setPeople).catch(() => {})
  }, [])
  const save = async (patch) => {
    setError('')
    try { const r = await api.put('/people/assets/settings', patch); setS((x) => ({ ...x, ...r })) } catch (e) { setError(e.message) }
  }
  if (error && !s) return <div className="card muted-note">{error}</div>
  if (!s) return <div className="dim">{t('loading')}</div>
  return (
    <div className="card rq-modal">
      <div className="row" style={{ justifyContent: 'space-between', gap: 16 }}>
        <div><strong>{t('as_set_sign')}</strong><div className="small dim" style={{ maxWidth: 620 }}>{t('as_set_sign_d')}</div></div>
        <label className="switch"><input type="checkbox" checked={s.signature} aria-label={t('as_set_sign')} onChange={(e) => save({ signature: e.target.checked })} /><span className="slider" /></label>
      </div>
      <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
        <strong>{t('as_set_who')}</strong>
        <div className="small dim" style={{ maxWidth: 620, marginBottom: 10 }}>{t('as_set_who_d')}</div>
        {people.length === 0 ? <div className="small dim">{t('as_set_no_people')}</div> : (
          <div className="rq-people" style={{ maxHeight: 260 }}>
            {people.map((p) => (
              <label key={p.id} className="row small" style={{ gap: 6, margin: 0 }}>
                <input type="checkbox" checked={s.assigners.includes(p.id)} onChange={(e) => save({ assigners: e.target.checked ? [...s.assigners, p.id] : s.assigners.filter((id) => id !== p.id) })} /> {p.name}
              </label>
            ))}
          </div>
        )}
      </div>
      {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
    </div>
  )
}
