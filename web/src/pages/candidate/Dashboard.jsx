import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, auth } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { useGuideAvailable } from '../../lib/useGuide.js'

// Countdown text like "2d 3h", "45 min", "3:12"
function countdown(ms) {
  if (ms <= 0) return '0:00'
  const s = Math.floor(ms / 1000)
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}min`
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// Candidate landing page: what is next, what is done, results as far as
// each exam's release rule allows, Psychometric assessments, profile and shortcuts.
export default function CandidateDashboard() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [d, setD] = useState(null)
  const hasGuide = useGuideAvailable()
  const [surveys, setSurveys] = useState([])
  const [interviews, setInterviews] = useState([])
  const [error, setError] = useState('')
  const offsetRef = useRef(0)
  const [tick, setTick] = useState(Date.now())

  const load = () => api('/attempts/dashboard').then((r) => {
    if (r.server_now) offsetRef.current = new Date(r.server_now).getTime() - Date.now()
    setD(r)
  }).catch((e) => setError(e.message))

  useEffect(() => {
    load()
    api('/surveys/my').then(setSurveys).catch(() => {})
    api('/interviews/my').then(setInterviews).catch(() => {})
    const refetch = setInterval(load, 20000)
    const timer = setInterval(() => setTick(Date.now()), 1000)
    return () => { clearInterval(refetch); clearInterval(timer) }
  }, [])

  async function start(exam) {
    try {
      const r = await api.post(`/attempts/start/${exam.id}`)
      navigate(`/take/${r.attempt_id}`)
    } catch (e) { setError(e.message) }
  }

  if (error && !d) return <div className="error-text">{error}</div>
  if (!d) return <div className="dim">{t('loading')}</div>

  const now = tick + offsetRef.current
  const first = (d.profile?.name || auth.user?.name || '').trim().split(' ')[0]
  const pendingSurveys = surveys.filter((s) => s.status !== 'submitted')
  // A pending survey is "up next" only when no exam or assessment is
  const up = d.up_next || (pendingSurveys[0] ? { kind: 'survey', ...pendingSurveys[0] } : null)
  const completed = d.exams.filter((x) => x.state === 'completed')
  const shortcuts = [
    { to: '/my/exams', icon: 'exams', label: t('my_exams') },
    ...(d.talent.enabled ? [{ to: '/my/assessments', icon: 'psych', label: t('assessments') }] : []),
    ...(surveys.length ? [{ to: '/my/surveys', icon: 'survey', label: t('surveys') }] : []),
    { to: '/my-card', icon: 'card', label: t('my_card') },
  ]

  // ----- the "up next" block -----
  // Shown only when something is actually assigned and pending
  let upBody = null
  if (!up) {
    upBody = null
  } else if (up.kind === 'survey') {
    upBody = (
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="small dim">{t('sv_prompt_new')}</div>
          <h2 style={{ margin: '4px 0' }}>{up.title}</h2>
          <div className="small dim">{up.question_count} {t('sv_questions_word')}{up.closes_at ? ` · ${t('sv_closes_on')} ${new Date(up.closes_at).toLocaleDateString()}` : ''}</div>
        </div>
        <button className="btn" onClick={() => navigate(`/my/surveys/${up.id}`)}>
          {up.answered > 0 ? t('resume_assessment') : t('sv_answer_now')}
        </button>
      </div>
    )
  } else if (up.kind === 'talent') {
    upBody = (
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="small dim">{t('pending_assessment')}</div>
          <h2 style={{ margin: '4px 0' }}>{up.title}</h2>
          <div className="small dim">{t('answered_of').replace('{a}', up.answered).replace('{n}', up.item_count)}</div>
        </div>
        <button className="btn" onClick={() => navigate(`/my/assessments/${up.id}`)}>
          {up.answered > 0 ? t('resume_assessment') : t('start_assessment')}
        </button>
      </div>
    )
  } else {
    const opensIn = up.opens_at ? new Date(up.opens_at).getTime() - now : 0
    const closesIn = up.closes_at ? new Date(up.closes_at).getTime() - now : null
    const isUpcoming = up.state === 'upcoming' && opensIn > 0
    upBody = (
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="row" style={{ gap: 8 }}>
            <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>{up.code}</span>
            {up.state === 'running' && <span className="badge amber">{t('in_progress')}</span>}
            {up.state === 'open' && <span className="badge green">{t('window_open_now')}</span>}
            {isUpcoming && <span className="badge blue">{t('opens_in').replace('{t}', countdown(opensIn))}</span>}
          </div>
          <h2 style={{ margin: '4px 0' }}>{up.title}</h2>
          <div className="small dim mono">
            {up.duration_minutes} {t('min_abbr')} · {up.question_count} {t('questions_word')} · {up.max_score} {t('marks_word')}
            {up.opens_at && isUpcoming && <> · {new Date(up.opens_at).toLocaleString()}</>}
            {closesIn != null && closesIn > 0 && !isUpcoming && <> · {t('closes_in').replace('{t}', countdown(closesIn))}</>}
          </div>
          {up.state === 'open' && !up.unlocked && <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}><Icon name="key" size={14} /> {t('enter_key_first')}</div>}
        </div>
        <div className="row">
          {up.state === 'running' && <button className="btn" onClick={() => navigate(`/take/${up.attempt_id}`)}>{t('resume_exam')}</button>}
          {up.state === 'open' && up.unlocked && <button className="btn" onClick={() => start(up)}>{t('start_exam')}</button>}
          {up.state === 'open' && !up.unlocked && <Link className="btn" to="/my/exams">{t('enter_enrollment_key')}</Link>}
          {isUpcoming && <Link className="btn ghost" to="/my/exams">{t('instructions')}</Link>}
        </div>
      </div>
    )
  }

  const scoreCell = (x) => {
    if (x.attempt_status === 'disqualified') return <span className="badge red">Disqualified</span>
    if (x.results === 'released') return <span className="mono" style={{ fontWeight: 600 }}>{x.score} / {x.max_score}</span>
    if (x.results === 'awaiting') return <span className="badge amber">{t('awaiting_results')}</span>
    return <span className="badge gray">{t('results_not_published')}</span>
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('welcome_back').replace('{name}', first || t('candidate'))}</h1>
          <div className="dim small">{t('dash_candidate_sub')}</div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {up && (
        <div className={`card dash-next${up.kind === 'exam' && up.state === 'running' ? ' running' : ''}`} style={{ marginBottom: 14 }}>
          <div className="stat-label" style={{ marginBottom: 8 }}>{t('up_next')}</div>
          {upBody}
        </div>
      )}

      <div className="grid grid-4" style={{ marginBottom: 14 }}>
        <div className="card dash-tile"><div className="v">{d.tiles.assigned}</div><div className="l">{t('exams_assigned')}</div></div>
        <div className="card dash-tile"><div className="v" style={{ color: 'var(--success)' }}>{d.tiles.completed}</div><div className="l">{t('exams_completed')}</div></div>
        <div className="card dash-tile"><div className="v" style={{ color: d.tiles.awaiting ? 'var(--warn)' : undefined }}>{d.tiles.awaiting}</div><div className="l">{t('awaiting_results')}</div></div>
        <div className="card dash-tile"><div className="v">{d.tiles.upcoming}</div><div className="l">{t('upcoming_exams')}</div></div>
      </div>

      <div className="dash-cols">
        <div>
          {interviews.length > 0 && (
            <div className="card" style={{ marginBottom: 14, borderLeft: '3px solid var(--accent)' }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <h2>{t('interviews')}</h2>
              </div>
              {interviews.map((v) => (
                <div className="list-item" key={v.id} style={{ alignItems: 'center' }}>
                  <div style={{ minWidth: 0 }}>
                    <strong>{v.title}</strong>
                    <div className="small dim">
                      {v.booking?.unbooked
                        ? (v.mode === 'live' ? 'Choose the time that suits you' : `${v.question_count} question${v.question_count === 1 ? '' : 's'} · choose the time that suits you`)
                        : v.mode === 'live'
                          ? (v.scheduled_at ? `Scheduled ${new Date(v.scheduled_at).toLocaleString()}` : 'Your interviewer will share a time')
                          : `${v.question_count} question${v.question_count === 1 ? '' : 's'}${v.timed ? ' · timed' : ''}${v.window === 'upcoming' && v.opens_at ? ` · opens ${new Date(v.opens_at).toLocaleString()}` : ''}${v.closes_at ? ` · closes ${new Date(v.closes_at).toLocaleString()}` : ''}`}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                    {v.booking?.slot && v.booking.can_change && <button className="btn ghost sm" onClick={() => navigate(`/my/interviews/${v.id}/book`)} title="Pick another time slot">Change time</button>}
                    {v.booking?.unbooked
                      ? <button className="btn sm" onClick={() => navigate(`/my/interviews/${v.id}/book`)}>Choose a time</button>
                      : v.mode === 'live'
                        ? <button className="btn sm" onClick={() => navigate(`/interview/${v.id}/room`)} title="Open the interview room">Join</button>
                        : v.window === 'upcoming'
                          ? <button className="btn ghost sm" onClick={() => navigate(`/interview/${v.id}`)} title="Read the instructions now; Start unlocks at the opening time">Instructions</button>
                          : v.status === 'disqualified'
                            ? <span className="badge red" title="Contact the organisation: they can grant a second chance">Disqualified</span>
                            : <button className="btn sm" onClick={() => navigate(`/interview/${v.id}`)}>{v.status === 'in_progress' ? 'Continue' : 'Start'}</button>}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="card" style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{t('my_results')}</h2>
              <Link className="small" to="/my/exams">{t('view_all')} →</Link>
            </div>
            {completed.length === 0 && <div className="muted-note">{t('no_results_yet')}</div>}
            {completed.map((x) => (
              <div className="list-item" key={x.id} style={{ alignItems: 'center', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 8 }}><span className="mono small" style={{ color: 'var(--accent)' }}>{x.code}</span><strong>{x.title}</strong></div>
                  <div className="small dim">{x.submitted_at ? `${t('submitted')} ${new Date(x.submitted_at).toLocaleString()}` : ''}</div>
                </div>
                <div className="row" style={{ gap: 10, flexShrink: 0 }}>
                  {scoreCell(x)}
                  {x.results === 'released' && <Link className="btn ghost sm" to={`/results/${x.attempt_id}`}>{t('view_result')}</Link>}
                </div>
              </div>
            ))}
          </div>

          {d.talent.enabled && (
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <h2>{t('latest_talent')}</h2>
                <Link className="small" to="/my/assessments">{t('view_all')} →</Link>
              </div>
              {d.talent.pending.length === 0 && d.talent.reports.length === 0 && d.talent.completed === 0 && <div className="muted-note">{t('no_talent_yet')}</div>}
              {d.talent.pending.map((v) => (
                <div className="list-item" key={v.id} style={{ alignItems: 'center' }}>
                  <div><strong>{v.title}</strong><div className="small dim">{t('answered_of').replace('{a}', v.answered).replace('{n}', v.item_count)}</div></div>
                  <button className="btn sm" onClick={() => navigate(`/my/assessments/${v.id}`)}>{v.answered > 0 ? t('resume_assessment') : t('start_assessment')}</button>
                </div>
              ))}
              {d.talent.reports.map((v) => (
                <div className="list-item" key={v.id} style={{ alignItems: 'center' }}>
                  <div><strong>{v.title}</strong><div className="small dim">{t('completed_evaluation')} · {new Date(v.submitted_at).toLocaleDateString()}</div></div>
                  <Link className="btn ghost sm" to={`/my/assessments/${v.id}/report`}>{t('view_my_report')}</Link>
                </div>
              ))}
              {d.talent.pending.length === 0 && d.talent.reports.length === 0 && d.talent.completed > 0 && <div className="muted-note">{t('talent_completed_note')}</div>}
            </div>
          )}
        </div>

        <div>
          <div className="card" style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <h2>{t('my_profile')}</h2>
              <Link className="small" to="/my-card">{t('view_card')} →</Link>
            </div>
            <div className="row" style={{ gap: 12 }}>
              {d.profile?.photo
                ? <img src={d.profile.photo} alt="" className="dash-avatar" />
                : <div className="dash-avatar initial">{(d.profile?.name || d.profile?.email || '?')[0].toUpperCase()}</div>}
              <div style={{ minWidth: 0 }}>
                <strong>{d.profile?.name || d.profile?.email}</strong>
                <div className="small dim mono">{d.profile?.candidate_no || ''}</div>
                <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.profile?.email}</div>
              </div>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 14 }}>
            <h2 style={{ marginBottom: 6 }}>{t('quick_actions')}</h2>
            {shortcuts.map((s) => (
              <Link key={s.to} to={s.to} className="dash-link">
                <span className="row" style={{ gap: 10 }}><Icon name={s.icon} size={16} /> {s.label}</span>
                <span className="dim">›</span>
              </Link>
            ))}
          </div>

          <div className="card">
            <h2 style={{ marginBottom: 6 }}>{t('need_help')}</h2>
            <div className="small dim">
              {d.company?.contact_email
                ? <>{t('contact_org_at').replace('{email}', '')}<a href={`mailto:${d.company.contact_email}`}>{d.company.contact_email}</a></>
                : t('contact_org')}
            </div>
            {hasGuide && <Link to="/help" className="btn ghost sm" style={{ marginTop: 10 }}><Icon name="book" size={14} /> {t('open_guide')}</Link>}
          </div>
        </div>
      </div>
    </>
  )
}
