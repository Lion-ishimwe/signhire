import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'

// Candidate's psychometric assessments: the questionnaires sent to them.
export default function MyAssessments() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => { api('/psychometric/my').then(setRows).catch((e) => setError(e.message)) }, [])

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('my_assessments')}</h1>
          <div className="dim small">{t('psych_candidate_hint')}</div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="grid grid-2">
        {(rows || []).map((x) => {
          const done = x.status === 'submitted'
          return (
            <div className="card" key={x.id}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small dim mono">{x.item_count} {t('statements').toLowerCase()}</span>
                {done
                  ? <span className="badge green">{t('submitted')}</span>
                  : x.status === 'in_progress'
                    ? <span className="badge amber">{t('in_progress')}</span>
                    : <span className="badge blue">{t('open')}</span>}
              </div>
              <h2 style={{ margin: '8px 0 4px' }}>{x.title}</h2>
              {x.intro && <div className="small dim" style={{ whiteSpace: 'pre-wrap' }}>{x.intro}</div>}
              <div className="small dim mono" style={{ margin: '10px 0' }}>
                {done
                  ? `${t('submitted')} ${new Date(x.submitted_at).toLocaleString()}`
                  : t('answered_of').replace('{a}', x.answered).replace('{n}', x.item_count)}
              </div>
              {done && !!x.share_report && (
                <button className="btn ghost" onClick={() => navigate(`/my/assessments/${x.id}/report`)}>{t('view_my_report')}</button>
              )}
              {!done && (
                <button className="btn" onClick={() => navigate(`/my/assessments/${x.id}`)}>
                  {x.answered > 0 ? t('resume_assessment') : t('start_assessment')}
                </button>
              )}
            </div>
          )
        })}
      </div>
      {rows && rows.length === 0 && <div className="card muted-note">{t('no_assessments')}</div>}
    </>
  )
}
