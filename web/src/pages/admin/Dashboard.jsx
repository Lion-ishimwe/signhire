import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Categorical palette (validated for light & dark surfaces via CSS vars);
// gray is reserved for the "unspecified / other" slot.
const CAT = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)']
const OTHER = 'var(--cOther)'
const colorFor = (label, i) => /unspecified|other/i.test(label) ? OTHER : CAT[i % CAT.length]

// ---------- donut (identity → categorical) ----------
function Donut({ title, data }) {
  const { t } = useI18n()
  const total = data.reduce((s, d) => s + d.n, 0)
  const R = 44, C = 2 * Math.PI * R
  let acc = 0
  return (
    <div className="card">
      <h2 style={{ marginBottom: 12 }}>{title}</h2>
      {total === 0 ? <div className="muted-note">{t('no_data_yet')}</div> : (
        <div className="row" style={{ alignItems: 'center', gap: 18 }}>
          <svg width="116" height="116" viewBox="0 0 116 116" role="img" aria-label={title}>
            {data.map((d, i) => {
              const frac = d.n / total
              const dash = frac * C
              const el = (
                <circle
                  key={d.label} cx="58" cy="58" r={R} fill="none"
                  stroke={colorFor(d.label, i)} strokeWidth="14"
                  strokeDasharray={`${Math.max(dash - 2, 0.5)} ${C - dash + 2}`}
                  strokeDashoffset={-acc * C + C / 4}
                  strokeLinecap="butt"
                >
                  <title>{`${d.label}: ${d.n} (${Math.round(frac * 100)}%)`}</title>
                </circle>
              )
              acc += frac
              return el
            })}
          </svg>
          <div className="legend" style={{ flex: 1 }}>
            {data.map((d, i) => (
              <div className="legend-item" key={d.label} style={{ justifyContent: 'space-between' }}>
                <span><span className="legend-swatch" style={{ background: colorFor(d.label, i) }} />{d.label}</span>
                <span className="mono" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  <strong>{d.n}</strong> <span className="dim">({Math.round((d.n / total) * 100)}%)</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ---------- 14-day trend: submissions (bars) + violations (line), one axis ----------
function TrendChart({ subs, viols }) {
  const { t } = useI18n()
  const days = []
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    days.push({
      key,
      label: d.toLocaleDateString([], { day: '2-digit', month: '2-digit' }),
      subs: subs.find((r) => r.d === key)?.n || 0,
      viols: viols.find((r) => r.d === key)?.n || 0,
    })
  }
  const W = 560, H = 200, padL = 34, padB = 26, padT = 12
  const plotW = W - padL - 10, plotH = H - padT - padB
  const maxY = Math.max(2, ...days.map((d) => Math.max(d.subs, d.viols)))
  const yTicks = [0, Math.ceil(maxY / 2), maxY]
  const x = (i) => padL + (i + 0.5) * (plotW / days.length)
  const y = (v) => padT + plotH - (v / maxY) * plotH
  const barW = Math.min(18, (plotW / days.length) - 6)
  const linePts = days.map((d, i) => `${x(i)},${y(d.viols)}`).join(' ')

  return (
    <div className="card" style={{ overflow: 'hidden' }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <h2>{t('activity_14')}</h2>
        <div className="row small dim" style={{ gap: 14 }}>
          <span><span className="legend-swatch" style={{ background: 'var(--c1)', display: 'inline-block', marginRight: 6 }} />{t('submissions')}</span>
          <span><span style={{ display: 'inline-block', width: 14, height: 2, background: 'var(--c3)', verticalAlign: 'middle', marginRight: 6 }} />{t('violations')}</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Submissions and violations per day">
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - 10} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" fontSize="10" fill="var(--text-dim)">{t}</text>
          </g>
        ))}
        {days.map((d, i) => (
          <g key={d.key}>
            <rect
              x={x(i) - barW / 2} y={y(d.subs)}
              width={barW} height={Math.max(0, plotH + padT - y(d.subs))}
              rx="4" fill="var(--c1)"
            >
              <title>{`${d.label} — ${d.subs} submission(s), ${d.viols} violation(s)`}</title>
            </rect>
            {i % 2 === 1 && (
              <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="9.5" fill="var(--text-dim)">{d.label}</text>
            )}
          </g>
        ))}
        <polyline points={linePts} fill="none" stroke="var(--c3)" strokeWidth="2" strokeLinejoin="round" />
        {days.map((d, i) => d.viols > 0 && (
          <circle key={d.key} cx={x(i)} cy={y(d.viols)} r="3.5" fill="var(--c3)" stroke="var(--surface)" strokeWidth="2">
            <title>{`${d.label} — ${d.viols} violation(s)`}</title>
          </circle>
        ))}
      </svg>
    </div>
  )
}

// ---------- KPI tile with icon chip ----------
function Kpi({ icon, chipBg, label, value, sub, valueColor }) {
  return (
    <div className="card kpi">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stat-label">{label}</div>
        <span className="kpi-chip" style={{ background: chipBg }}><Icon name={icon} size={15} /></span>
      </div>
      <div className="stat-value" style={valueColor ? { color: valueColor } : {}}>{value}</div>
      {sub && <div className="small dim">{sub}</div>}
    </div>
  )
}

export default function Dashboard() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const { t } = useI18n()

  useEffect(() => {
    const load = () => api('/reports/dashboard').then(setData).catch((e) => setError(e.message))
    load()
    const timer = setInterval(load, 10000)
    return () => clearInterval(timer)
  }, [])

  if (error) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">{t('loading')}</div>

  const { stats, gender, ages, recent, byExam, subsDaily = [], violDaily = [] } = data
  const maxExam = Math.max(1, ...byExam.map((b) => b.submissions))

  return (
    <>
      <div className="page-head"><h1>{t('dashboard')}</h1></div>

      <div className="grid grid-4">
        <Kpi icon="activeExams" chipBg="rgba(26,115,232,0.12)" label={t('active_exams')}
          value={stats.active_exams} sub={t('n_pending_month').replace('{n}', stats.pending_exams_month)} />
        <Kpi icon="candidates" chipBg="rgba(13,148,136,0.12)" label={t('candidates')}
          value={stats.candidates} sub={t('n_taking_now').replace('{n}', stats.active_candidates)} />
        <Kpi icon="inbox" chipBg="rgba(124,58,237,0.12)" label={t('submissions')}
          value={stats.submissions} sub={t('n_in_progress').replace('{n}', stats.active_submissions)} />
        <Kpi icon="alert" chipBg="rgba(239,68,68,0.12)" label={t('violations')}
          value={stats.violations} valueColor={stats.violations > 0 ? 'var(--error)' : undefined}
          sub={t('violations_sub')} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 14, marginTop: 14 }} className="dash-mid">
        <TrendChart subs={subsDaily} viols={violDaily} />
        <div className="card">
          <h2 style={{ marginBottom: 12 }}>{t('submissions_by_exam')}</h2>
          {byExam.map((b) => (
            <div className="bar-row" key={b.code}>
              <span className="mono small" style={{ width: 76 }}>{b.code}</span>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${(b.submissions / maxExam) * 100}%`, background: 'var(--c1)' }} /></div>
              <span className="mono small" style={{ fontVariantNumeric: 'tabular-nums' }}>{b.submissions}</span>
            </div>
          ))}
          {byExam.length === 0 && <div className="muted-note">{t('no_exams_yet')}</div>}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14, marginTop: 14 }} className="dash-bottom">
        <Donut title={t('candidates_by_gender')} data={gender.map((g) => ({ label: g.label, n: g.n }))} />
        <Donut title={t('candidates_by_age')} data={ages.map((a) => ({ label: a.label, n: a.n }))} />
        <div className="card">
          <h2 style={{ marginBottom: 8 }}>{t('recent_activity')}</h2>
          {recent.map((r, i) => (
            <div className="list-item" key={i} style={{ padding: '7px 0' }}>
              <span className="small">
                <span className={`badge ${r.kind === 'violation' ? 'red' : 'green'}`}>{r.kind === 'violation' ? t('violation_word').toLowerCase() : r.kind === 'submission' ? t('submission_one') : r.kind}</span>{' '}
                {r.text}
              </span>
              <span className="small dim mono">{r.at ? new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
            </div>
          ))}
          {recent.length === 0 && <div className="muted-note">{t('activity_empty')}</div>}
        </div>
      </div>
    </>
  )
}
