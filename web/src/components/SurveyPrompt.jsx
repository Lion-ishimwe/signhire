import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'

// After sign-in, a pending survey pops up once per browser session. "Later"
// snoozes it until the next sign-in; the survey stays reachable from the
// Surveys page and the dashboard meanwhile.
const KEY = (id) => `signhire_survey_snooze_${id}`

export default function SurveyPrompt() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [pending, setPending] = useState(null)

  useEffect(() => {
    api('/surveys/my').then((rows) => {
      const next = rows.find((r) => r.status !== 'submitted' && !sessionStorage.getItem(KEY(r.id)))
      setPending(next || null)
    }).catch(() => {})
  }, [])

  if (!pending || pathname.startsWith('/my/surveys') || pathname.startsWith('/take/')) return null
  const later = () => { sessionStorage.setItem(KEY(pending.id), '1'); setPending(null) }
  const go = () => { sessionStorage.setItem(KEY(pending.id), '1'); setPending(null); navigate(`/my/surveys/${pending.id}`) }

  return (
    <div className="modal-backdrop" onClick={later}>
      <div className="card modal sv-prompt" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="sv-prompt-icon"><Icon name="survey" size={26} /></div>
        <div className="stat-label" style={{ marginBottom: 4 }}>{pending.answered > 0 ? t('sv_prompt_resume') : t('sv_prompt_new')}</div>
        <h2 style={{ marginBottom: 6 }}>{pending.title}</h2>
        {pending.intro && <p className="dim small" style={{ whiteSpace: 'pre-wrap', marginBottom: 8 }}>{pending.intro}</p>}
        <div className="small dim mono" style={{ marginBottom: 14 }}>
          {pending.question_count} {t('sv_questions_word')}{pending.anonymous ? ` · ${t('sv_anonymous')}` : ''}{pending.closes_at ? ` · ${t('sv_closes_on')} ${new Date(pending.closes_at).toLocaleDateString()}` : ''}
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={later}>{t('sv_later')}</button>
          <button className="btn" onClick={go}>{pending.answered > 0 ? t('resume_assessment') : t('sv_answer_now')}</button>
        </div>
      </div>
    </div>
  )
}
