import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, auth } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Staff dashboard. Three questions, top to bottom:
//   1. What needs me now?      (work waiting, each item links to where it is done)
//   2. What is happening today? (live sessions, today's and tomorrow's schedule)
//   3. How are we doing?        (results, activity and the hiring pipeline over the chosen period)
// Colour only ever means a status: green = fine or live, amber = waiting, red = overdue or flagged.

const PERIODS = [7, 30, 90]
const OVERDUE_HOURS = 72 // work waiting longer than this is shown as overdue

const hoursSince = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : 0)

function useAge() {
  const { t } = useI18n()
  return (iso) => {
    const h = hoursSince(iso)
    if (h < 1) return t('dash_age_now')
    if (h < 24) return t('dash_age_hours').replace('{n}', Math.floor(h))
    return t('dash_age_days').replace('{n}', Math.floor(h / 24))
  }
}

// ---------- 1. Needs attention ----------
function Attention({ a }) {
  const { t } = useI18n()
  const age = useAge()
  const items = [
    a.marking.n > 0 && {
      key: 'marking', to: '/monitor/marking', icon: 'submissions', n: a.marking.n, label: t('dash_to_mark'),
      sub: t('dash_oldest').replace('{age}', age(a.marking.oldest)), tone: hoursSince(a.marking.oldest) > OVERDUE_HOURS ? 'late' : 'wait',
    },
    a.appeals.n > 0 && {
      key: 'appeals', to: '/appeals', icon: 'scale', n: a.appeals.n, label: t('dash_appeals_open'),
      sub: t('dash_oldest').replace('{age}', age(a.appeals.oldest)), tone: hoursSince(a.appeals.oldest) > OVERDUE_HOURS ? 'late' : 'wait',
    },
    a.flagged.n > 0 && {
      key: 'flagged', to: '/monitor/marking', icon: 'alert', n: a.flagged.n, label: t('dash_flagged'), sub: t('dash_flagged_sub'), tone: 'late',
    },
    a.ended.n > 0 && {
      key: 'ended', to: '/monitor/marking', icon: 'ban', n: a.ended.n, label: t('dash_ended'), sub: t('dash_ended_sub'), tone: 'late',
    },
    a.interviews && a.interviews.n > 0 && {
      key: 'interviews', to: '/interviews', icon: 'interview', n: a.interviews.n, label: t('dash_interviews_review'),
      sub: t('dash_oldest').replace('{age}', age(a.interviews.oldest)), tone: hoursSince(a.interviews.oldest) > OVERDUE_HOURS ? 'late' : 'wait',
    },
  ].filter(Boolean)

  return (
    <section className="dash-section">
      <h2 className="dash-h">{t('dash_attention')}</h2>
      {items.length === 0 ? (
        <div className="card dash-clear">
          <span className="dash-clear-ic"><Icon name="check-circle" size={20} /></span>
          <div>
            <strong>{t('dash_all_clear')}</strong>
            <div className="small dim">{t('dash_all_clear_sub')}</div>
          </div>
        </div>
      ) : (
        <div className="dash-attn">
          {items.map((i) => (
            <Link key={i.key} to={i.to} className={`card dash-attn-item ${i.tone}`}>
              <span className="dash-attn-ic"><Icon name={i.icon} size={18} /></span>
              <span className="dash-attn-body">
                <span className="dash-attn-n">{i.n}</span>
                <span className="dash-attn-label">{i.label}</span>
                <span className="dash-attn-sub"><span className="dash-dot" />{i.sub}</span>
              </span>
              <span className="dash-attn-go"><Icon name="arrow-right" size={16} /></span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

// ---------- 2. Today ----------
function LiveNow({ live }) {
  const { t } = useI18n()
  return (
    <div className="card">
      <div className="dash-card-head">
        <h2>{t('dash_live_now')}</h2>
        {live.length > 0 && <Link to="/monitor" className="dash-link">{t('dash_open_live')} <Icon name="arrow-right" size={14} /></Link>}
      </div>
      {live.length === 0 ? <div className="muted-note">{t('dash_live_none')}</div> : live.map((e) => {
        const pct = e.assigned ? Math.min(100, Math.round((e.sitting / e.assigned) * 100)) : 0
        return (
          <div className="dash-live" key={e.id}>
            <div className="dash-live-top">
              <span className="dash-live-title"><span className="dash-pulse" />{e.title}</span>
              {e.flags > 0
                ? <span className="badge red">{t('dash_n_flags').replace('{n}', e.flags)}</span>
                : <span className="badge green">{t('dash_no_flags')}</span>}
            </div>
            <div className="dash-live-meta">
              <span className="mono">{e.code}</span>
              <span>{t('dash_sitting').replace('{n}', e.sitting).replace('{m}', e.assigned)}</span>
            </div>
            <div className="dash-track"><div style={{ width: `${pct}%` }} /></div>
          </div>
        )
      })}
    </div>
  )
}

function Schedule({ schedule, today }) {
  const { t, lang } = useI18n()
  const label = { exam_opens: t('dash_exam_opens'), exam_closes: t('dash_exam_closes'), interview: t('dash_live_interview') }
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return (
    <div className="card">
      <div className="dash-card-head"><h2>{t('dash_schedule')}</h2></div>
      {schedule.length === 0 ? <div className="muted-note">{t('dash_schedule_none')}</div> : schedule.map((s, i) => {
        const at = new Date(s.at)
        const isToday = dayKey(at) === today
        return (
          <div className="dash-event" key={i}>
            <div className="dash-event-when">
              <strong>{at.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}</strong>
              <span>{isToday ? t('dash_today') : t('dash_tomorrow')}</span>
            </div>
            <div className="dash-event-what">
              <strong>{s.title}</strong>
              <span>
                {label[s.kind]}{s.code ? ` · ${s.code}` : ''}
                {s.people ? ` · ${t('dash_n_candidates').replace('{n}', s.people)}` : ''}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ---------- 3. The period ----------
function Outcomes({ outcomes }) {
  const { t } = useI18n()
  return (
    <div className="card">
      <div className="dash-card-head">
        <h2>{t('dash_results')}</h2>
        <Link to="/reports" className="dash-link">{t('reports')} <Icon name="arrow-right" size={14} /></Link>
      </div>
      {outcomes.length === 0 ? <div className="muted-note">{t('dash_results_none')}</div> : (
        <table className="dash-table">
          <thead>
            <tr><th>{t('exam')}</th><th className="num">{t('dash_col_submitted')}</th><th className="num">{t('dash_col_avg')}</th><th>{t('dash_col_pass')}</th></tr>
          </thead>
          <tbody>
            {outcomes.map((o) => (
              <tr key={o.id}>
                <td><strong>{o.title}</strong><div className="small dim mono">{o.code}</div></td>
                <td className="num">{o.submitted}{o.marked < o.submitted && <div className="small dim">{t('dash_n_marked').replace('{n}', o.marked)}</div>}</td>
                <td className="num">{o.avg == null ? <span className="dim">–</span> : `${o.avg}%`}</td>
                <td style={{ minWidth: 150 }}>
                  {o.pass_rate == null ? <span className="small dim">{t('dash_not_marked')}</span> : (
                    <div className="dash-pass">
                      <div className="dash-track"><div style={{ width: `${o.pass_rate}%` }} /></div>
                      <span>{o.pass_rate}%</span>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function Activity({ activity, days, today }) {
  const { t, lang } = useI18n()
  // one bar pair per day, or per week for the longest period
  const step = days > 30 ? 7 : 1
  const end = new Date(`${today}T12:00:00`)
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const count = (rows, from, n) => {
    let sum = 0
    for (let k = 0; k < n; k++) { const d = new Date(from); d.setDate(d.getDate() + k); sum += rows.find((r) => r.d === key(d))?.n || 0 }
    return sum
  }
  const buckets = []
  for (let i = Math.ceil(days / step) - 1; i >= 0; i--) {
    const from = new Date(end); from.setDate(from.getDate() - i * step - (step - 1))
    buckets.push({
      label: from.toLocaleDateString(lang, { day: '2-digit', month: '2-digit' }),
      started: count(activity.started, from, step), completed: count(activity.completed, from, step),
    })
  }
  const total = buckets.reduce((s, b) => s + b.started + b.completed, 0)
  const W = 560, H = 190, padL = 30, padB = 24, padT = 10
  const plotW = W - padL - 6, plotH = H - padT - padB
  const maxY = Math.max(2, ...buckets.map((b) => Math.max(b.started, b.completed)))
  const slot = plotW / buckets.length
  const bw = Math.max(2, Math.min(11, slot / 2 - 1.5))
  const y = (v) => padT + plotH - (v / maxY) * plotH
  const every = Math.ceil(buckets.length / 8)
  return (
    <div className="card">
      <div className="dash-card-head">
        <h2>{t('dash_activity')}</h2>
        <div className="dash-legend">
          <span><i style={{ background: 'var(--accent)' }} />{t('dash_started')}</span>
          <span><i style={{ background: 'var(--text)' }} />{t('dash_completed')}</span>
        </div>
      </div>
      {total === 0 ? <div className="muted-note">{t('dash_activity_none')}</div> : (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto' }} role="img" aria-label={t('dash_activity')}>
          {[0, Math.ceil(maxY / 2), maxY].map((v) => (
            <g key={v}>
              <line x1={padL} x2={W - 6} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
              <text x={padL - 6} y={y(v) + 3.5} textAnchor="end" fontSize="10" fill="var(--text-dim)">{v}</text>
            </g>
          ))}
          {buckets.map((b, i) => {
            const cx = padL + (i + 0.5) * slot
            return (
              <g key={i}>
                <rect x={cx - bw - 1} y={y(b.started)} width={bw} height={Math.max(0, padT + plotH - y(b.started))} rx="2" fill="var(--accent)" />
                <rect x={cx + 1} y={y(b.completed)} width={bw} height={Math.max(0, padT + plotH - y(b.completed))} rx="2" fill="var(--text)" />
                <rect x={cx - slot / 2} y={padT} width={slot} height={plotH} fill="transparent">
                  <title>{`${b.label}: ${b.started} ${t('dash_started').toLowerCase()}, ${b.completed} ${t('dash_completed').toLowerCase()}`}</title>
                </rect>
                {i % every === 0 && <text x={cx} y={H - 7} textAnchor="middle" fontSize="9.5" fill="var(--text-dim)">{b.label}</text>}
              </g>
            )
          })}
        </svg>
      )}
    </div>
  )
}

function Funnel({ funnel, days }) {
  const { t } = useI18n()
  const top = Math.max(1, ...funnel.steps.map((s) => s.n))
  return (
    <div className="card">
      <div className="dash-card-head">
        <div>
          <h2>{t('dash_funnel')}</h2>
          <div className="small dim">{t('dash_funnel_sub').replace('{jobs}', funnel.open_jobs).replace('{n}', funnel.applicants)}</div>
        </div>
        <Link to="/careers" className="dash-link">{t('careers')} <Icon name="arrow-right" size={14} /></Link>
      </div>
      {funnel.applicants === 0 ? <div className="muted-note">{t('dash_funnel_none')}</div> : (
        <div className="dash-funnel-grid">
          <div className="dash-funnel">
            {funnel.steps.map((s, i) => {
              const prev = i > 0 ? funnel.steps[i - 1].n : null
              return (
                <div className="dash-funnel-row" key={s.id}>
                  <span className="dash-funnel-name">{s.hired ? t('dash_hired') : s.name}</span>
                  <div className="dash-funnel-bar"><div className={s.hired ? 'hired' : ''} style={{ width: `${Math.max(s.n ? 3 : 0, (s.n / top) * 100)}%` }} /></div>
                  <span className="dash-funnel-n">{s.n}</span>
                  <span className="dash-funnel-pct">{prev ? `${Math.round((s.n / prev) * 100)}%` : ''}</span>
                </div>
              )
            })}
            <div className="small dim" style={{ marginTop: 8 }}>{t('dash_funnel_note')}</div>
          </div>
          <table className="dash-table">
            <thead>
              <tr><th>{t('dash_col_position')}</th><th className="num">{t('dash_col_applicants')}</th><th className="num">{t('dash_col_in_pipeline')}</th><th className="num">{t('dash_hired')}</th></tr>
            </thead>
            <tbody>
              {funnel.jobs.map((j) => (
                <tr key={j.id}>
                  <td><Link to={`/careers/positions/${j.id}`} className="dash-job">{j.title}</Link></td>
                  <td className="num">{j.applicants}{j.recent > 0 && <div className="small dim">{t('dash_n_new').replace('{n}', j.recent).replace('{d}', days)}</div>}</td>
                  <td className="num">{j.in_pipeline}</td>
                  <td className="num">{j.hired}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default function Dashboard() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [days, setDays] = useState(() => {
    const saved = Number(localStorage.getItem('signhire_dash_days'))
    return PERIODS.includes(saved) ? saved : 30
  })
  const { t } = useI18n()

  useEffect(() => {
    let alive = true
    const load = () => api(`/reports/overview?days=${days}`)
      .then((d) => { if (alive) { setData(d); setError('') } })
      .catch((e) => { if (alive) setError(e.message) })
    load()
    const timer = setInterval(load, 15000) // live sessions and queues move during the day
    return () => { alive = false; clearInterval(timer) }
  }, [days])

  const pick = (d) => { setDays(d); try { localStorage.setItem('signhire_dash_days', String(d)) } catch { /* private mode */ } }
  const first = (auth.user?.name || '').trim().split(/\s+/)[0]

  if (error && !data) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">{t('loading')}</div>

  return (
    <div className="dash">
      <div className="page-head">
        <div>
          <h1>{t('dashboard')}</h1>
          <div className="dim small">{first ? t('dash_welcome').replace('{name}', first) : t('dash_welcome_plain')}</div>
        </div>
      </div>

      <Attention a={data.attention} />

      <section className="dash-section">
        <h2 className="dash-h">{t('dash_today_h')}</h2>
        <div className="dash-two">
          <LiveNow live={data.live} />
          <Schedule schedule={data.schedule} today={data.today} />
        </div>
      </section>

      <section className="dash-section">
        <div className="dash-h-row">
          <h2 className="dash-h">{t('dash_period_h')}</h2>
          <div className="dash-seg" role="group" aria-label={t('dash_period')}>
            {PERIODS.map((p) => (
              <button key={p} type="button" className={p === days ? 'on' : ''} aria-pressed={p === days} onClick={() => pick(p)}>
                {t('dash_n_days').replace('{n}', p)}
              </button>
            ))}
          </div>
        </div>
        <div className="dash-two">
          <Outcomes outcomes={data.outcomes} />
          <Activity activity={data.activity} days={data.days} today={data.today} />
        </div>
        {data.funnel && <div style={{ marginTop: 16 }}><Funnel funnel={data.funnel} days={data.days} /></div>}
      </section>
    </div>
  )
}
