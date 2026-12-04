import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { Types } from './Requests.jsx'

// Settings, Requests: whether a request may carry a file, and the request types
// (what to fill in, who approves, who confirms it was issued).
export default function RequestSettings() {
  const { t } = useI18n()
  const [s, setS] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api('/people/requests/settings').then(setS).catch((e) => setError(e.message)) }, [])
  const save = async (patch) => {
    setError('')
    try { setS(await api.put('/people/requests/settings', patch)) } catch (e) { setError(e.message) }
  }
  if (error && !s) return <div className="card muted-note">{error}</div>
  if (!s) return <div className="dim">{t('loading')}</div>
  return (
    <>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', gap: 16 }}>
          <div><strong>{t('rq_set_attach')}</strong><div className="small dim" style={{ maxWidth: 620 }}>{t('rq_set_attach_d')}</div></div>
          <label className="switch"><input type="checkbox" checked={s.attachments} aria-label={t('rq_set_attach')} onChange={(e) => save({ attachments: e.target.checked })} /><span className="slider" /></label>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', gap: 16, marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <div><strong>{t('rq_set_amount')}</strong><div className="small dim" style={{ maxWidth: 620 }}>{t('rq_set_amount_d')}</div>{s.amount_rules && <div className="small rq-where">{t('rq_set_amount_where')}</div>}</div>
          <label className="switch"><input type="checkbox" checked={s.amount_rules} aria-label={t('rq_set_amount')} onChange={(e) => save({ amount_rules: e.target.checked })} /><span className="slider" /></label>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', gap: 16, marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <div><strong>{t('rq_set_away')}</strong><div className="small dim" style={{ maxWidth: 620 }}>{t('rq_set_away_d')}</div></div>
          <label className="switch"><input type="checkbox" checked={s.skip_away} aria-label={t('rq_set_away')} onChange={(e) => save({ skip_away: e.target.checked })} /><span className="slider" /></label>
        </div>
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
      </div>
      <h2 className="cp-h" style={{ margin: '4px 0 10px' }}>{t('rq_tab_types')}</h2>
      <Types attachments={s.attachments} amountRules={s.amount_rules} skipAway={s.skip_away} />
    </>
  )
}
