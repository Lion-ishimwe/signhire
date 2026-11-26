import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// The surveys sent to me: pending ones to answer, completed ones to look
// back at (only while the sender keeps them visible).
export default function MySurveys() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => { api('/surveys/my').then(setRows).catch((e) => setError(e.message)) }, [])

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('my_surveys')}</h1>
          <div className="dim small">{t('sv_my_hint')}</div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="grid grid-2">
        {(rows || []).map((x) => {
          const done = x.status === 'submitted'
          return (
            <div className="card" key={x.id}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small dim mono">{x.question_count} {t('sv_questions_word')}{x.anonymous ? ` · ${t('sv_anonymous')}` : ''}</span>
                {done ? <span className="badge green">{t('submitted')}</span>
                  : x.status === 'in_progress' ? <span className="badge amber">{t('in_progress')}</span>
                    : <span className="badge blue">{t('sv_new_badge')}</span>}
              </div>
              <h2 style={{ margin: '8px 0 4px' }}>{x.title}</h2>
              {x.intro && <div className="small dim" style={{ whiteSpace: 'pre-wrap' }}>{x.intro}</div>}
              <div className="small dim mono" style={{ margin: '10px 0' }}>
                {done ? `${t('submitted')} ${new Date(x.submitted_at).toLocaleString()}`
                  : <>{t('answered_of').replace('{a}', x.answered).replace('{n}', x.question_count)}{x.closes_at ? ` · ${t('sv_closes_on')} ${new Date(x.closes_at).toLocaleDateString()}` : ''}</>}
              </div>
              {done
                ? <button className="btn ghost" onClick={() => navigate(`/my/surveys/${x.id}/view`)}>{t('sv_view_answers')}</button>
                : <button className="btn" onClick={() => navigate(`/my/surveys/${x.id}`)}>{x.answered > 0 ? t('resume_assessment') : t('sv_answer_now')}</button>}
            </div>
          )
        })}
      </div>
      {rows && rows.length === 0 && (
        <div className="card muted-note" style={{ textAlign: 'center', padding: 36 }}>
          <div style={{ marginBottom: 10 }}><Icon name="survey" size={28} /></div>
          {t('sv_none_for_you')}
        </div>
      )}
    </>
  )
}
