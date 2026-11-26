import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, auth } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { downloadText } from '../../csv.js'

// Staff dashboard:
//   headline figures  ->  action required  ->  recent activity / the week ahead / performance
//   ->  candidate demographics  ->  hiring pipeline (only with the Careers module)
// Blue is the only accent. Green, amber and red appear only where they mean a status.

const TARGET_HOURS = 72 // work should be dealt with within three days of arriving
const DAY = 86400000

const pad = (n) => String(n).padStart(2, '0')
const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const defaultRange = () => { const to = new Date(); const from = new Date(to.getTime() - 29 * DAY); return { from: dayStr(from), to: dayStr(to) } }

// "Today", "Tomorrow", a weekday within the week, otherwise a short date
function useDayLabel() {
  const { t, lang } = useI18n()
  return (iso) => {
    const d = new Date(iso)
    const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / DAY)
    if (diff === 0) return t('dash_today')
    if (diff === 1) return t('dash_tomorrow')
    if (diff > 1 && diff < 7) return d.toLocaleDateString(lang, { weekday: 'long' })
    return d.toLocaleDateString(lang, { day: 'numeric', month: 'short' })
  }
}

function useAgo() {
  const { t } = useI18n()
  return (iso) => {
    const h = (Date.now() - new Date(iso).getTime()) / 3600000
    if (h < 1) return t('dash_age_now')
    if (h < 24) return t('dash_age_hours').replace('{n}', Math.floor(h))
    return t('dash_age_days').replace('{n}', Math.floor(h / 24))
  }
}

// ---------- headline figures ----------
function Kpis({ k }) {
  const { t } = useI18n()
  const ago = useAgo()
  const delta = k.active_candidates.n - k.active_candidates.prev
  const overdue = k.pending_submissions.oldest && (Date.now() - new Date(k.pending_submissions.oldest).getTime()) / 3600000 > TARGET_HOURS
  const cards = [
    { key: 'a', label: t('dash_k_active'), n: k.active_assessments.n, to: '/exams',
      sub: k.active_assessments.sitting > 0 ? t('dash_k_sitting').replace('{n}', k.active_assessments.sitting) : t('dash_k_none_sitting'),
      tone: k.active_assessments.sitting > 0 ? 'ok' : 'idle' },
    { key: 'p', label: t('dash_k_pending'), n: k.pending_submissions.n, to: '/monitor/marking',
      sub: k.pending_submissions.n > 0 ? t('dash_oldest').replace('{age}', ago(k.pending_submissions.oldest)) : t('dash_k_nothing_waiting'),
      tone: k.pending_submissions.n === 0 ? 'ok' : overdue ? 'late' : 'wait' },
    k.upcoming_interviews && { key: 'i', label: t('dash_k_interviews'), n: k.upcoming_interviews.n, to: '/interviews',
      sub: t('dash_k_today_n').replace('{n}', k.upcoming_interviews.today), tone: k.upcoming_interviews.today > 0 ? 'info' : 'idle' },
    k.open_roles && { key: 'r', label: t('dash_k_roles'), n: k.open_roles.n, to: '/careers',
      sub: t('dash_k_applicants').replace('{n}', k.open_roles.applicants), tone: 'idle' },
    { key: 'c', label: t('dash_k_candidates'), n: k.active_candidates.n, to: '/reports',
      sub: delta === 0 ? t('dash_k_same') : t('dash_k_vs_prev').replace('{n}', `${delta > 0 ? '+' : ''}${delta}`),
      tone: delta > 0 ? 'ok' : 'idle' },
  ].filter(Boolean)
  return (
    <div className="dash-kpis">
      {cards.map((c) => (
        <Link key={c.key} to={c.to} className="card dash-kpi">
          <span className="dash-kpi-label">{c.label}</span>
          <span className="dash-kpi-n">{c.n}</span>
          <span className={`dash-kpi-sub ${c.tone}`}><i />{c.sub}</span>
        </Link>
      ))}
    </div>
  )
}

// ---------- action required ----------
function Actions({ a }) {
  const { t } = useI18n()
  const dayLabel = useDayLabel()
  // due = three days after the oldest item arrived
  const due = (oldest) => {
    if (!oldest) return { text: t('dash_today'), late: false }
    const at = new Date(oldest).getTime() + TARGET_HOURS * 3600000
    return at < Date.now() ? { text: t('dash_overdue'), late: true } : { text: dayLabel(at), late: false }
  }
  const row = (key, n, oldest, task, action, to, fixed) => {
    if (!n) return null
    const d = fixed ? { text: t('dash_today'), late: false } : due(oldest)
    return { key, n, task, action, to, due: d, priority: fixed || (d.late ? 'high' : 'medium') }
  }
  const rows = [
    row('flagged', a.flagged.n, null, t('dash_t_flagged'), t('dash_a_review'), '/monitor/marking', 'high'),
    row('marking', a.marking.n, a.marking.oldest, t('dash_t_marking'), t('dash_a_review'), '/monitor/marking'),
    row('appeals', a.appeals.n, a.appeals.oldest, t('dash_t_appeals'), t('dash_a_appeals'), '/appeals'),
    a.interviews && row('interviews', a.interviews.n, a.interviews.oldest, t('dash_t_interviews'), t('dash_a_interviews'), '/interviews'),
    row('ended', a.ended.n, null, t('dash_t_ended'), t('dash_a_review'), '/monitor/marking', 'low'),
  ].filter(Boolean)
  const order = { high: 0, medium: 1, low: 2 }
  rows.sort((x, y) => order[x.priority] - order[y.priority])
  return (
    <section className="dash-block">
      <h2 className="dash-title">{t('dash_action_required')}</h2>
      <div className="card dash-actions">
        {rows.length === 0 ? (
          <div className="dash-clear">
            <span className="dash-clear-ic"><Icon name="check-circle" size={20} /></span>
            <div><strong>{t('dash_all_clear')}</strong><div className="small dim">{t('dash_all_clear_sub')}</div></div>
          </div>
        ) : (
          <table>
            <thead><tr><th>{t('dash_col_priority')}</th><th>{t('dash_col_task')}</th><th>{t('dash_col_due')}</th><th>{t('dash_col_action')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td><span className={`dash-prio ${r.priority}`}>{t(`dash_prio_${r.priority}`)}</span></td>
                  <td><strong>{r.task}</strong> <span className="dash-count">{r.n}</span></td>
                  <td className={r.due.late ? 'dash-late' : 'dim'}>{r.due.text}</td>
                  <td><Link to={r.to} className="dash-more">{r.action}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}

// ---------- recent activity / upcoming ----------
function Recent({ recent }) {
  const { t } = useI18n()
  const ago = useAgo()
  return (
    <div className="card">
      <h2 className="dash-card-title">{t('dash_recent')}</h2>
      {recent.length === 0 ? <div className="muted-note">{t('dash_recent_none')}</div> : (
        <ul className="dash-list">
          {recent.slice(0, 5).map((r, i) => (
            <li key={i}>
              <i className="dash-bullet" />
              <span className="dash-list-main"><strong>{t(`dash_ev_${r.kind}`)}</strong><small>{r.detail}</small></span>
              <span className="dash-list-side">{ago(r.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Upcoming({ upcoming }) {
  const { t, lang } = useI18n()
  const dayLabel = useDayLabel()
  const icon = { interview: 'interview', exam_opens: 'exams', exam_closes: 'clock' }
  return (
    <div className="card">
      <h2 className="dash-card-title">{t('dash_upcoming')}</h2>
      {upcoming.length === 0 ? <div className="muted-note">{t('dash_upcoming_none')}</div> : (
        <ul className="dash-list">
          {upcoming.map((u, i) => (
            <li key={i}>
              <span className="dash-list-ic"><Icon name={icon[u.kind]} size={14} /></span>
              <span className="dash-list-main"><strong>{t(`dash_up_${u.kind}`)}</strong><small>{u.title}</small></span>
              <span className="dash-list-side">
                {dayLabel(u.at)}<small>{new Date(u.at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}</small>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------- performance: assessments completed over the period ----------
function Performance({ p, from, to }) {
  const { t, lang } = useI18n()
  const start = new Date(`${from}T12:00:00`), end = new Date(`${to}T12:00:00`)
  const days = Math.round((end - start) / DAY) + 1
  const step = days > 120 ? 30 : days > 45 ? 7 : 1
  const pts = []
  for (let i = 0; i < days; i += step) {
    let n = 0
    for (let k = 0; k < step && i + k < days; k++) n += p.daily.find((r) => r.d === dayStr(new Date(start.getTime() + (i + k) * DAY)))?.n || 0
    pts.push({ at: new Date(start.getTime() + i * DAY), n })
  }
  // running total, so the line shows how the work accumulated over the period
  let run = 0
  const series = pts.map((x) => ({ ...x, total: (run += x.n) }))
  const W = 420, H = 150, padL = 30, padB = 22, padT = 8, padR = 6
  const plotW = W - padL - padR, plotH = H - padT - padB
  const maxY = Math.max(4, run)
  const x = (i) => padL + (series.length === 1 ? plotW / 2 : (i / (series.length - 1)) * plotW)
  const y = (v) => padT + plotH - (v / maxY) * plotH
  const line = series.map((s, i) => `${x(i)},${y(s.total)}`).join(' ')
  const area = `${padL},${padT + plotH} ${line} ${x(series.length - 1)},${padT + plotH}`
  const ticks = [0, Math.round(maxY / 2), maxY]
  const labels = [0, Math.floor((series.length - 1) / 2), series.length - 1].filter((v, i, arr) => arr.indexOf(v) === i)
  const delta = p.completed - p.completed_prev
  return (
    <div className="card">
      <h2 className="dash-card-title">{t('dash_perf')}</h2>
      <div className="dash-perf-head">
        <div>
          <span className="small dim">{t('dash_perf_completed')}</span>
          <div className="dash-perf-n">{p.completed}</div>
        </div>
        <div className="dash-perf-stats">
          <span><small>{t('dash_col_avg')}</small><strong>{p.avg == null ? '–' : `${p.avg}%`}</strong></span>
          <span><small>{t('dash_col_pass')}</small><strong>{p.pass_rate == null ? '–' : `${p.pass_rate}%`}</strong></span>
        </div>
      </div>
      {p.completed === 0 ? <div className="muted-note">{t('dash_results_none')}</div> : (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto' }} role="img" aria-label={t('dash_perf_completed')}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
              <text x={padL - 6} y={y(v) + 3.5} textAnchor="end" fontSize="10" fill="var(--text-dim)">{v}</text>
            </g>
          ))}
          <polygon points={area} fill="var(--accent)" opacity="0.14" />
          <polyline points={line} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {labels.map((i) => (
            <text key={i} x={x(i)} y={H - 6} fontSize="10" fill="var(--text-dim)"
              textAnchor={i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle'}>
              {series[i].at.toLocaleDateString(lang, { day: 'numeric', month: 'short' })}
            </text>
          ))}
        </svg>
      )}
      <div className="small dim" style={{ marginTop: 6 }}>
        {delta === 0 ? t('dash_k_same') : t('dash_k_vs_prev').replace('{n}', `${delta > 0 ? '+' : ''}${delta}`)}
      </div>
    </div>
  )
}

// ---------- demographics: one pie per question, slices listed beside it ----------
// rows = [{ key, label, n, tone }]; tone picks the slice colour (p0..p4 = blue ramp, px = not given)
function Pie({ rows, total, title }) {
  const R = 60, C = 64
  const shown = rows.filter((r) => r.n > 0)
  const slices = shown.map((r, i) => {
    const before = shown.slice(0, i).reduce((sum, x) => sum + x.n, 0)
    const from = before / total, to = (before + r.n) / total
    const pt = (f) => [C + R * Math.sin(2 * Math.PI * f), C - R * Math.cos(2 * Math.PI * f)]
    const [x1, y1] = pt(from), [x2, y2] = pt(to)
    return { ...r, d: `M${C} ${C} L${x1} ${y1} A${R} ${R} 0 ${to - from > 0.5 ? 1 : 0} 1 ${x2} ${y2} Z` }
  })
  const pct = (n) => Math.round((n / total) * 100)
  return (
    <div className="dash-pie">
      <svg viewBox="0 0 128 128" role="img" aria-label={title}>
        {slices.length === 1
          ? <circle cx={C} cy={C} r={R} className={slices[0].tone}><title>{`${slices[0].label}: ${slices[0].n} (100%)`}</title></circle>
          : slices.map((sl) => <path key={sl.key} d={sl.d} className={sl.tone}><title>{`${sl.label}: ${sl.n} (${pct(sl.n)}%)`}</title></path>)}
      </svg>
      <ul className="dash-legend-list">
        {rows.map((r) => (
          <li key={r.key} className={r.n === 0 ? 'zero' : ''}><i className={r.tone} /><span>{r.label}</span><strong>{r.n}</strong><em>{pct(r.n)}%</em></li>
        ))}
      </ul>
    </div>
  )
}

function Gender({ d }) {
  const { t } = useI18n()
  const name = { female: t('dash_g_female'), male: t('dash_g_male'), other: t('dash_g_other'), unspecified: t('dash_g_unspecified') }
  const tone = { female: 'p0', male: 'p1', other: 'p2', unspecified: 'px' }
  const rows = ['female', 'male', 'other', 'unspecified']
    .map((k) => ({ key: k, label: name[k], tone: tone[k], n: d.gender.find((g) => g.label === k)?.n || 0 }))
    .filter((r) => r.n > 0)
  return (
    <div className="card">
      <h2 className="dash-card-title">{t('dash_gender')}</h2>
      {d.total === 0 ? <div className="muted-note">{t('no_data_yet')}</div> : (
        <>
          <div className="small dim" style={{ marginBottom: 10 }}>{t('dash_n_people').replace('{n}', d.total)}</div>
          <Pie rows={rows} total={d.total} title={t('dash_gender')} />
        </>
      )}
    </div>
  )
}

function Ages({ d }) {
  const { t } = useI18n()
  const groups = ['18-24', '25-34', '35-44', '45-54', '55+']
  const rows = groups.map((k, i) => ({ key: k, label: k.replace('-', '–'), tone: `p${i}`, n: d.ages.find((x) => x.label === k)?.n || 0 }))
  const unknown = d.ages.find((x) => x.label === 'unspecified')?.n || 0
  if (unknown > 0) rows.push({ key: 'unspecified', label: t('dash_g_unspecified'), tone: 'px', n: unknown })
  return (
    <div className="card">
      <h2 className="dash-card-title">{t('dash_ages')}</h2>
      {d.total === 0 ? <div className="muted-note">{t('no_data_yet')}</div> : (
        <>
          <div className="small dim" style={{ marginBottom: 10 }}>{t('dash_n_people').replace('{n}', d.total)}</div>
          <Pie rows={rows} total={d.total} title={t('dash_ages')} />
        </>
      )}
    </div>
  )
}

// ---------- hiring pipeline (Careers module) ----------
function Funnel({ funnel }) {
  const { t } = useI18n()
  const top = Math.max(1, ...funnel.steps.map((s) => s.n))
  return (
    <section className="dash-block">
      <div className="dash-title-row">
        <h2 className="dash-title">{t('dash_funnel')}</h2>
        <Link to="/careers" className="dash-more">{t('careers')} <Icon name="arrow-right" size={14} /></Link>
      </div>
      <div className="card">
        <div className="small dim" style={{ marginBottom: 12 }}>{t('dash_funnel_sub').replace('{jobs}', funnel.open_jobs).replace('{n}', funnel.applicants)}</div>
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
                    <td className="num">{j.applicants}</td>
                    <td className="num">{j.in_pipeline}</td>
                    <td className="num">{j.hired}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

// ---------- "Create new" menu ----------
function CreateMenu({ k }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])
  const items = [
    { to: '/exams', icon: 'exams', label: t('dash_new_exam') },
    { to: '/bank', icon: 'bank', label: t('dash_new_question') },
    k.upcoming_interviews && { to: '/interviews', icon: 'interview', label: t('dash_new_interview') },
    k.open_roles && { to: '/careers', icon: 'briefcase', label: t('dash_new_position') },
  ].filter(Boolean)
  return (
    <div className="dash-create" ref={ref}>
      <button type="button" className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="plus" size={15} /> {t('dash_create_new')}
      </button>
      {open && (
        <div className="dash-menu" role="menu">
          {items.map((i) => (
            <Link key={i.to} to={i.to} role="menuitem"><Icon name={i.icon} size={15} /> {i.label}</Link>
          ))}
        </div>
      )}
    </div>
  )
}

// One CSV of what the page shows
function exportCsv(d, t) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const rows = [
    [t('dashboard'), `${d.from} – ${d.to}`], [],
    [t('dash_k_active'), d.kpis.active_assessments.n],
    [t('dash_k_pending'), d.kpis.pending_submissions.n],
    d.kpis.upcoming_interviews && [t('dash_k_interviews'), d.kpis.upcoming_interviews.n],
    d.kpis.open_roles && [t('dash_k_roles'), d.kpis.open_roles.n],
    [t('dash_k_candidates'), d.kpis.active_candidates.n], [],
    [t('dash_action_required')],
    [t('dash_t_marking'), d.attention.marking.n], [t('dash_t_appeals'), d.attention.appeals.n],
    [t('dash_t_flagged'), d.attention.flagged.n], [t('dash_t_ended'), d.attention.ended.n],
    d.attention.interviews && [t('dash_t_interviews'), d.attention.interviews.n], [],
    [t('dash_perf')],
    [t('dash_perf_completed'), d.performance.completed], [t('dash_col_avg'), d.performance.avg == null ? '' : `${d.performance.avg}%`],
    [t('dash_col_pass'), d.performance.pass_rate == null ? '' : `${d.performance.pass_rate}%`], [],
    [t('dash_gender')], ...d.demographics.gender.map((g) => [g.label, g.n]), [],
    [t('dash_ages')], ...d.demographics.ages.map((a) => [a.label, a.n]),
    ...(d.funnel ? [[], [t('dash_funnel')], ...d.funnel.steps.map((s) => [s.hired ? t('dash_hired') : s.name, s.n])] : []),
  ].filter(Boolean)
  downloadText(`signhire-dashboard-${d.from}_${d.to}.csv`, '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n'))
}

export default function Dashboard() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [range, setRange] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem('signhire_dash_range') || 'null')
      if (saved?.from && saved?.to) return saved
    } catch { /* no storage */ }
    return defaultRange()
  })
  const { t } = useI18n()

  useEffect(() => {
    if (!range.from || !range.to || range.from > range.to) return
    let alive = true
    const load = () => api(`/reports/overview?from=${range.from}&to=${range.to}`)
      .then((d) => { if (alive) { setData(d); setError('') } })
      .catch((e) => { if (alive) setError(e.message) })
    load()
    const timer = setInterval(load, 20000) // queues and live sessions move during the day
    return () => { alive = false; clearInterval(timer) }
  }, [range.from, range.to])

  const pick = (k) => (e) => {
    const next = { ...range, [k]: e.target.value }
    setRange(next)
    try { sessionStorage.setItem('signhire_dash_range', JSON.stringify(next)) } catch { /* private mode */ }
  }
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
        <div className="dash-tools">
          <div className="dash-range" role="group" aria-label={t('dash_period')}>
            <Icon name="calendar" size={15} />
            <input type="date" value={range.from} max={range.to} onChange={pick('from')} aria-label={t('dash_from')} />
            <span>–</span>
            <input type="date" value={range.to} min={range.from} onChange={pick('to')} aria-label={t('dash_to')} />
          </div>
          <button type="button" className="btn ghost" onClick={() => exportCsv(data, t)}><Icon name="download" size={15} /> {t('dash_export')}</button>
          <CreateMenu k={data.kpis} />
        </div>
      </div>

      <Kpis k={data.kpis} />
      <Actions a={data.attention} />

      <div className="dash-three">
        <Recent recent={data.recent} />
        <Upcoming upcoming={data.upcoming} />
        <Performance p={data.performance} from={data.from} to={data.to} />
      </div>

      <section className="dash-block">
        <h2 className="dash-title">{t('dash_demographics')}</h2>
        <div className="dash-two">
          <Gender d={data.demographics} />
          <Ages d={data.demographics} />
        </div>
      </section>

      {data.funnel && <Funnel funnel={data.funnel} />}
    </div>
  )
}
