import { useEffect, useRef, useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

export default function MyExams() {
  const [exams, setExams] = useState([])
  const [error, setError] = useState('')
  const [enrollFor, setEnrollFor] = useState(null) // assigned exam whose key modal is open
  const [enrollKey, setEnrollKey] = useState('')
  const [enrollError, setEnrollError] = useState('')
  const [reading, setReading] = useState(null) // exam whose instructions are open
  const navigate = useNavigate()
  const { t } = useI18n()

  // Live clock synced to the server: window gates (Start button appearing,
  // closes) update every second with NO page refresh and no network call.
  const offsetRef = useRef(0)
  const [nowTick, setNowTick] = useState(Date.now())

  const load = () => api('/attempts/my-exams').then((rows) => {
    if (rows[0]?.server_now) offsetRef.current = new Date(rows[0].server_now).getTime() - Date.now()
    setExams(rows)
  }).catch((e) => setError(e.message))

  useEffect(() => {
    load()
    const refetch = setInterval(load, 15000)   // background data refresh
    const tick = setInterval(() => setNowTick(Date.now()), 1000) // instant window gates
    return () => { clearInterval(refetch); clearInterval(tick) }
  }, [])

  function windowInfo(x) {
    const now = new Date(nowTick + offsetRef.current)
    if (x.opens_at && new Date(x.opens_at) > now)
      return { open: false, note: t('opens_x').replace('{dt}', new Date(x.opens_at).toLocaleString()) }
    if (x.closes_at && new Date(x.closes_at) < now)
      return { open: false, closed: true, note: t('window_closed') }
    if (x.closes_at)
      return { open: true, note: t('closes_x').replace('{dt}', new Date(x.closes_at).toLocaleString()) }
    return { open: true, note: null }
  }

  // Only assigned exams are listed. A keyed exam stays locked until the
  // candidate enters the enrollment key their assessor gave them.
  async function enroll(e) {
    e.preventDefault()
    setEnrollError('')
    try {
      await api.post('/attempts/enroll', { exam_id: enrollFor.id, key: enrollKey })
      const examId = enrollFor.id
      setEnrollFor(null); setEnrollKey('')
      const rows = await api('/attempts/my-exams')
      setExams(rows)
      const fresh = rows.find((row) => row.id === examId)
      if (fresh?.instructions) setReading(fresh)
    } catch (err) { setEnrollError(err.message) }
  }

  async function start(exam) {
    try {
      const r = await api.post(`/attempts/start/${exam.id}`)
      navigate(`/take/${r.attempt_id}`)
    } catch (e) { setError(e.message) }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('my_exams')}</h1>
          <div className="dim small">{t('my_exams_hint')}</div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="grid grid-2">
        {exams.map((x) => {
          const done = ['submitted', 'marked', 'grace', 'disqualified'].includes(x.attempt_status)
          const win = windowInfo(x)
          return (
            <div className="card" key={x.id}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="mono dim">{x.code}</span>
                {x.attempt_status === 'disqualified'
                  ? <span className="badge red">Disqualified</span>
                  : x.attempt_status === 'marked'
                  ? <span className="badge green">{t('scored')} {x.total_score}/{x.max_score}</span>
                  : done
                    ? <span className="badge blue">{t('submitted')}</span>
                    : x.attempt_status === 'in_progress'
                      ? <span className="badge amber">{t('in_progress')}</span>
                      : !x.unlocked
                        ? <span className="badge amber"><Icon name="key" size={14} /> {t('enrollment_key_required')}</span>
                        : win.open
                          ? <span className="badge green">{t('open')}</span>
                          : <span className="badge gray">{t('status_scheduled')}</span>}
              </div>
              <h2 style={{ margin: '8px 0 4px' }}>{x.title}</h2>
              <div className="small dim">{x.description}</div>
              <div className="small dim mono" style={{ margin: '10px 0' }}>
                {x.duration_minutes} {t('min_abbr')} · {x.question_count} {t('questions_word')} · {x.max_score} {t('marks_word')} · {t('pass_word')} {x.pass_mark}%
              </div>
              {win.note && (
                <div className="small" style={{ color: win.open ? 'var(--text-dim)' : 'var(--warn)', marginBottom: 10 }}>
                  {win.open ? win.note : <><Icon name="lock" size={12} /> {win.note}</>}
                </div>
              )}
              <div className="row">
                {!x.unlocked && !done && !win.closed && (
                  <button className="btn" onClick={() => { setEnrollKey(''); setEnrollError(''); setEnrollFor(x) }}>
                    <Icon name="key" size={14} /> {t('enter_enrollment_key')}
                  </button>
                )}
                {x.unlocked && !done && (win.open || x.attempt_status === 'in_progress') && (
                  <button className="btn" onClick={() => start(x)}>
                    {x.attempt_status === 'in_progress' ? t('resume_exam') : t('start_exam')}
                  </button>
                )}
                {x.unlocked && !done && !win.open && !win.closed && (
                  <button className="btn" disabled title={win.note}>
                    {t('start_exam')} {t('waiting_for_start')}
                  </button>
                )}
                {x.unlocked && !done && x.instructions && (
                  <button className="btn ghost" onClick={() => setReading(x)}>{t('instructions')}</button>
                )}
                {done && (
                  <Link className="btn ghost" to={`/results/${x.attempt_id}`}>{t('view_result')}</Link>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {exams.length === 0 && !error && (
        <div className="card muted-note">
          {t('no_exams_assigned')}
        </div>
      )}

      {enrollFor && (
        <div className="modal-backdrop" onClick={() => setEnrollFor(null)}>
          <form className="card modal" onClick={(e) => e.stopPropagation()} onSubmit={enroll}>
            <h2 style={{ marginBottom: 6 }}>{t('unlock')} {enrollFor.code}</h2>
            <p className="dim small" style={{ marginBottom: 14 }}>
              {enrollFor.title}. {t('enroll_hint')}
            </p>
            <div className="field">
              <label>{t('enrollment_key')}</label>
              <input
                className="mono" autoFocus
                placeholder={t('eg_key_placeholder')}
                style={{ letterSpacing: 2, fontSize: 17 }}
                value={enrollKey}
                onChange={(e) => setEnrollKey(e.target.value.toUpperCase())}
                required
              />
            </div>
            {enrollError && <div className="error-text" style={{ marginBottom: 10 }}>{enrollError}</div>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn ghost" onClick={() => setEnrollFor(null)}>{t('cancel')}</button>
              <button className="btn">{t('unlock')}</button>
            </div>
          </form>
        </div>
      )}

      {reading && (
        <div className="modal-backdrop" onClick={() => setReading(null)}>
          <div className="card modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{reading.code} · {t('instructions')}</h2>
              <button className="btn ghost sm" onClick={() => setReading(null)}>✕</button>
            </div>
            <p style={{ whiteSpace: 'pre-wrap', marginBottom: 12 }}>{reading.instructions}</p>
            <div className="muted-note" style={{ marginBottom: 12 }}>
              {reading.duration_minutes} {t('minutes_word')} · {reading.question_count} {t('questions_word')} · {t('pass_mark').toLowerCase()} {reading.pass_mark}%.
              {!windowInfo(reading).open && windowInfo(reading).note
                ? ` ${t('start_appears_note').replace('{note}', windowInfo(reading).note.toLowerCase())}`
                : ` ${t('timer_starts_note')}`}
            </div>
            {windowInfo(reading).open && !['submitted', 'marked', 'grace', 'disqualified'].includes(reading.attempt_status) && (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => { setReading(null); start(reading) }}>
                  {reading.attempt_status === 'in_progress' ? t('resume_exam') : t('start_exam')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
