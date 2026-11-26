import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, downloadFile } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Icon from '../components/icons.jsx'

// One position shared with a client guest: the candidates who reached the
// visibility stage, with only the details this guest was granted.
export default function GuestPosition() {
  const { jobId } = useParams()
  const { t } = useI18n()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api(`/guest/positions/${jobId}`).then(setD).catch((e) => setError(e.message)) }, [jobId])
  if (error) return <div className="error-text">{error}</div>
  if (!d) return <div className="dim">{t('loading')}</div>
  const { job, grants, candidates } = d
  const anyFiles = candidates.some((c) => c.files?.length)
  return (
    <>
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div>
          <div className="small"><Link to="/guest">← {t('guest_portal')}</Link></div>
          <h1 style={{ margin: '2px 0' }}>{job.title}</h1>
          <div className="small dim">{[job.client_name, job.department, job.location, job.employment_type].filter(Boolean).join(' · ')}</div>
        </div>
        <span className="badge blue">{candidates.length} {t('gp_candidates')}</span>
      </div>
      <div className="small dim" style={{ marginBottom: 10 }}>{t('gp_visibility_note')}{job.from_stage ? ` “${job.from_stage}”` : ''}.</div>
      {job.description && (
        <details className="card" style={{ marginBottom: 12 }}>
          <summary className="small dim" style={{ cursor: 'pointer' }}>{t('gp_description')}</summary>
          <div style={{ whiteSpace: 'pre-wrap', marginTop: 8, lineHeight: 1.6 }}>{job.description}</div>
        </details>
      )}
      {candidates.length === 0 ? <div className="card muted-note">{t('gp_no_candidates')}</div> : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>{t('gp_candidate')}</th>
                {grants.see_stages && <th>{t('gp_stage')}</th>}
                <th>{t('gp_applied')}</th>
                {grants.see_contacts && <th>{t('gp_contact')}</th>}
                {grants.see_notes && <th>{t('gp_note')}</th>}
                {anyFiles && <th>{t('gp_files')}</th>}
              </tr>
            </thead>
            <tbody>
              {candidates.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.label}</strong>{c.hired && <span className="badge green" style={{ marginLeft: 6 }}>{t('gp_hired')}</span>}{c.headline && <div className="small dim">{c.headline}</div>}</td>
                  {grants.see_stages && <td>{c.stage_name}</td>}
                  <td className="small">{new Date(c.applied_at).toLocaleDateString()}</td>
                  {grants.see_contacts && <td className="small">{c.email}{c.phone ? <div className="dim">{c.phone}</div> : null}</td>}
                  {grants.see_notes && <td className="small" style={{ whiteSpace: 'pre-wrap' }}>{c.note || <span className="dim">—</span>}</td>}
                  {anyFiles && <td><div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>{(c.files || []).map((f) => <button key={f.key} className="btn ghost sm" title={f.name} onClick={() => downloadFile(`/guest/applicants/${c.id}/files/${f.key}`, f.name)}><Icon name="download" size={14} /> {f.label}</button>)}</div></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
