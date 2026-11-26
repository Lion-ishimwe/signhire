import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import SearchSelect from '../../components/SearchSelect.jsx'
import { useI18n } from '../../i18n.jsx'
import InsightsCard from './InsightsCard.jsx'
import Icon from '../../components/icons.jsx'

const BUCKET_LABELS = ['0–19%', '20–39%', '40–59%', '60–79%', '80–100%']
// Validated categorical palette (theme-aware via CSS vars); gray = unspecified
const CAT = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)']
const colorFor = (label, i) => /unspecified/i.test(label) ? 'var(--cOther)' : CAT[i % CAT.length]

// Vertical bar chart with gridlines (counts of people)
function BarChart({ title, data, single }) {
  const { t } = useI18n()
  const W = 320, H = 180, padL = 30, padB = 26, padT = 10
  const plotW = W - padL - 8, plotH = H - padT - padB
  const maxY = Math.max(1, ...data.map((d) => d.n))
  const yTicks = maxY <= 4 ? Array.from({ length: maxY + 1 }, (_, i) => i) : [0, Math.ceil(maxY / 2), maxY]
  const bw = Math.min(44, plotW / Math.max(1, data.length) - 12)
  const x = (i) => padL + (i + 0.5) * (plotW / data.length)
  const y = (v) => padT + plotH - (v / maxY) * plotH
  return (
    <div className="card">
      <h2 style={{ marginBottom: 10 }}>{title}</h2>
      {data.length === 0 ? <div className="muted-note">{t('no_candidates_took')}</div> : (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto' }} role="img" aria-label={title}>
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W - 8} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
              <text x={padL - 5} y={y(t) + 3.5} textAnchor="end" fontSize="9" fill="var(--text-dim)">{t}</text>
            </g>
          ))}
          {data.map((d, i) => (
            <g key={d.label}>
              <rect
                x={x(i) - bw / 2} y={y(d.n)} width={bw}
                height={Math.max(0, plotH + padT - y(d.n))}
                rx="4" fill={d.color || (single ? 'var(--c1)' : colorFor(d.label, i))}
              >
                <title>{`${d.label}: ${d.n}`}</title>
              </rect>
              {d.n > 0 && (
                <text x={x(i)} y={y(d.n) - 4} textAnchor="middle" fontSize="10" fontWeight="600" fill="var(--text)">{d.n}</text>
              )}
              <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="9.5" fill="var(--text-dim)">{d.label}</text>
            </g>
          ))}
        </svg>
      )}
    </div>
  )
}

// Donut chart with legend. segments: [{ label, n, color }]
function Donut({ title, segments, centerTop, centerBottom, footerLabel, footerValue }) {
  const { t } = useI18n()
  const total = segments.reduce((s, x) => s + x.n, 0)
  const R = 54, C = 2 * Math.PI * R
  let acc = 0
  return (
    <div className="card">
      <h2 style={{ marginBottom: 10 }}>{title}</h2>
      {total === 0 ? <div className="muted-note">{t('no_data_yet')}</div> : (
        <div className="row" style={{ gap: 22, flexWrap: 'wrap' }}>
          <svg viewBox="0 0 140 140" style={{ width: 140, flexShrink: 0 }} role="img" aria-label={title}>
            {segments.filter((s) => s.n > 0).map((s) => {
              const frac = s.n / total
              const el = (
                <circle key={s.label} cx="70" cy="70" r={R} fill="none" stroke={s.color} strokeWidth="20"
                  strokeDasharray={`${frac * C} ${C}`} strokeDashoffset={-acc * C} transform="rotate(-90 70 70)" />
              )
              acc += frac
              return el
            })}
            <text x="70" y="68" textAnchor="middle" fontSize="17" fontWeight="700" fill="var(--text)">{centerTop}</text>
            {centerBottom && <text x="70" y="83" textAnchor="middle" fontSize="8.5" fill="var(--text-dim)">{centerBottom}</text>}
          </svg>
          <div className="legend">
            {segments.map((s) => (
              <div className="legend-item" key={s.label}>
                <span className="legend-swatch" style={{ background: s.color }} />
                {s.label} — {s.n} ({Math.round((s.n / total) * 100)}%)
              </div>
            ))}
            {footerLabel && (
              <div className="legend-item" style={{ marginTop: 8, color: 'var(--text-dim)' }}>
                {footerLabel} <strong style={{ color: 'var(--text)', marginLeft: 4 }}>{footerValue}</strong>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// Compact analytics stat card with icon, accent color and progress bar
function StatCard({ icon, tint, label, value, sub, subColor, barPct, valueColor }) {
  return (
    <div className="card stat-card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stat-label">{label}</div>
        <span className="stat-ico" style={{ background: `color-mix(in srgb, ${tint} 15%, transparent)`, color: tint }}><Icon name={icon} size={16} /></span>
      </div>
      <div className="stat-value" style={valueColor ? { color: valueColor } : {}}>{value}</div>
      {sub && <div className="small" style={{ color: subColor || 'var(--text-dim)' }}>{sub}</div>}
      <div className="stat-bar"><div style={{ width: `${Math.max(0, Math.min(100, barPct ?? 0))}%`, background: tint }} /></div>
    </div>
  )
}

const BUCKET_COLORS = ['#E5484D', '#F76808', '#EAB308', '#3B82F6', '#30A46C']
const AGE_COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', '#8B5CF6', 'var(--cOther)']
const GENDER_COLORS = { male: '#3B82F6', female: '#E64980', other: '#EAB308', unspecified: 'var(--cOther)' }

const fmtUsed = (a) => {
  if (!a.started_at || !a.submitted_at) return '—'
  const mins = Math.max(0, Math.round((new Date(a.submitted_at) - new Date(a.started_at)) / 60000))
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`
}

const violationLabel = (t, type) => ({
  tab_switch: t('violation_tab_switch'), fullscreen_exit: t('violation_fullscreen_exit'),
  copy_attempt: t('violation_copy_attempt'), focus_lost: t('violation_focus_lost'),
  camera_off: t('violation_camera_off'), other: t('violation_other'),
}[type])

export default function Reports() {
  const { t } = useI18n()
  const [exams, setExams] = useState([])
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [params, setParams] = useSearchParams()
  const [range, setRange] = useState({ from: '', to: '' })
  const examId = params.get('exam') || ''
  const resultsView = params.get('view') === 'results'
  const overallView = params.get('view') === 'overall'
  const hasRange = range.from || range.to
  const rangeQuery = () => {
    const q = new URLSearchParams(Object.entries(range).filter(([, v]) => v)).toString()
    return q ? `?${q}` : ''
  }

  useEffect(() => {
    api('/exams').then((rows) => {
      setExams(rows)
      if (rows.length && !examId) setParams({ exam: String(rows[0].id) }, { replace: true })
    }).catch((e) => setError(e.message))
  }, [])

  useEffect(() => {
    if (!examId) return
    setReport(null)
    api(`/reports/exams/${examId}${rangeQuery()}`).then(setReport).catch((e) => setError(e.message))
  }, [examId, range.from, range.to])

  async function exportCsv() {
    try { await downloadFile(`/reports/exams/${examId}/export${rangeQuery()}`, `${report.exam.code}-results.csv`) }
    catch (e) { setError(e.message) }
  }
  async function exportExcel() {
    try { await downloadFile(`/reports/exams/${examId}/export-excel${rangeQuery()}`, `${report.exam.code}-results.xlsx`) }
    catch (e) { setError(e.message) }
  }
  async function exportPdf() {
    try { await downloadFile(`/reports/exams/${examId}/export-pdf${rangeQuery()}`, `${report.exam.code}-report.pdf`) }
    catch (e) { setError(e.message) }
  }

  const ExportButtons = () => (
    <>
      <button className="btn ghost sm" onClick={exportCsv}><Icon name="download" size={14} /> CSV</button>
      <button className="btn ghost sm" onClick={exportExcel}><Icon name="download" size={14} /> Excel</button>
      <button className="btn ghost sm" onClick={exportPdf}><Icon name="download" size={14} /> PDF</button>
      <button className="btn ghost sm" onClick={() => window.print()}><Icon name="printer" size={14} /> {t('print')}</button>
    </>
  )

  const pct = (a) => report.max_score ? Math.round((a.total_score / report.max_score) * 100) : 0
  const passed = (a) => a.total_score != null && pct(a) >= report.exam.pass_mark

  // Competition ranking: attempts arrive sorted by score, ties share a rank
  const ranks = {}
  if (report) {
    let rank = 0, prev = null, seen = 0
    for (const a of report.attempts) {
      if (a.total_score == null) continue
      seen++
      if (a.total_score !== prev) { rank = seen; prev = a.total_score }
      ranks[a.id] = rank
    }
  }

  // ---------- full results page ----------
  if (resultsView && report) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1><span className="mono" style={{ color: 'var(--accent)' }}>{report.exam.code}</span> {t('results')}</h1>
            <div className="dim small">
              {report.exam.title} · {t('pass_mark').toLowerCase()} {report.exam.pass_mark}%
              {hasRange && <span style={{ color: 'var(--warn)' }}> · {t('filtered')} {range.from || t('start_lc')} → {range.to || t('today_lc')}</span>}
            </div>
          </div>
          <div className="row">
            <ExportButtons />
            <button className="btn ghost sm" onClick={() => setParams({ exam: examId })}>← {t('back_to_report')}</button>
          </div>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        <div className="card">
          <table>
            <thead>
              <tr><th>{t('rank')}</th><th>{t('candidate_no')}</th><th>{t('name')}</th><th>{t('marks')}</th><th>{t('time_used')}</th><th>{t('status')}</th><th>{t('violations')}</th></tr>
            </thead>
            <tbody>
              {report.attempts.map((a) => (
                <tr key={a.id}>
                  <td className="mono">
                    {ranks[a.id]
                      ? <span style={ranks[a.id] <= 3 ? { fontWeight: 700, color: 'var(--accent)' } : {}}>#{ranks[a.id]}</span>
                      : <span className="dim">—</span>}
                  </td>
                  <td className="mono" style={{ color: 'var(--accent)' }}>{a.candidate_no}</td>
                  <td>{a.candidate_name}<div className="small dim">{a.email}</div></td>
                  <td className="mono">
                    {a.total_score != null ? `${a.total_score} / ${report.max_score}` : t('pending')}
                    {a.total_score != null && <span className="dim small"> ({pct(a)}%)</span>}
                  </td>
                  <td className="mono small">{fmtUsed(a)}</td>
                  <td>
                    {a.total_score == null
                      ? <span className="badge amber">{t('marking_pending')}</span>
                      : passed(a)
                        ? <span className="badge green">{t('pass_badge')}</span>
                        : <span className="badge red">{t('fail_badge')}</span>}
                  </td>
                  <td>{a.violation_count > 0
                    ? <span className="badge red">{a.violation_count}</span>
                    : <span className="badge green">0</span>}</td>
                </tr>
              ))}
              {report.attempts.length === 0 && (
                <tr><td colSpan="7" className="dim">{t('no_submissions_yet')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </>
    )
  }

  // ---------- report overview ----------
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('analytics_title')}</h1>
          <div className="dim small">{t('analytics_sub')}</div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <SearchSelect
            options={exams.map((x) => ({ value: String(x.id), label: `${x.code} — ${x.title}` }))}
            value={examId}
            onChange={(v) => { if (v) setParams({ exam: v }) }}
            placeholder={t('select_exam_search')}
            width={280}
          />
          <label className="small dim" style={{ margin: 0 }}>{t('from')}</label>
          <input type="date" style={{ width: 150 }} value={range.from}
            onChange={(e) => setRange({ ...range, from: e.target.value })} />
          <label className="small dim" style={{ margin: 0 }}>{t('to_label')}</label>
          <input type="date" style={{ width: 150 }} value={range.to}
            onChange={(e) => setRange({ ...range, to: e.target.value })} />
          {hasRange && (
            <button className="btn ghost sm" onClick={() => setRange({ from: '', to: '' })}>{t('clear')}</button>
          )}
          <button className={`btn ${overallView ? '' : 'ghost '}sm`} onClick={() => setParams(overallView ? { exam: examId } : { exam: examId, view: 'overall' })}><Icon name="sparkle" size={14} /> {t(overallView ? 'ins_back_exam' : 'ins_org_report')}</button>
          {report && !overallView && (
            <>
              <button className="btn sm" onClick={() => setParams({ exam: examId, view: 'results' })}>
                {t('view_results')}
              </button>
              <ExportButtons />
            </>
          )}
        </div>
      </div>
      {error && <div className="error-text">{error}</div>}
      {overallView && <InsightsCard scope="overall" rangeQuery={rangeQuery()} />}
      {!overallView && !report && !error && <div className="dim">{t('loading')}</div>}

      {!overallView && report && (
        <>
          {/* KPI cards */}
          <div className="stat-grid">
            <StatCard icon="file-text" tint="#3B82F6" label={t('submitted')} value={report.participation.submitted}
              sub={t('of_n_assigned').replace('{n}', report.participation.assigned)}
              barPct={report.participation.assigned ? (report.participation.submitted / report.participation.assigned) * 100 : 0} />
            <StatCard icon="check-circle" tint="#30A46C" label={t('completed')} value={report.participation.marked}
              sub={report.participation.submitted ? t('pct_marked').replace('{n}', Math.round((report.participation.marked / report.participation.submitted) * 100)) : t('no_submissions')}
              barPct={report.participation.submitted ? (report.participation.marked / report.participation.submitted) * 100 : 0} />
            <StatCard icon="target" tint="#30A46C" label={t('pass_rate')} value={report.pass_rate != null ? `${report.pass_rate}%` : '—'}
              sub={t('passing_score_sub').replace('{n}', report.exam.pass_mark)} barPct={report.pass_rate ?? 0}
              valueColor={report.pass_rate != null ? (report.pass_rate < 50 ? 'var(--error)' : 'var(--success)') : undefined} />
            <StatCard icon="bar-chart" tint="#8B5CF6" label={t('average_score')} value={report.avg_percent != null ? `${report.avg_percent}%` : '—'}
              sub={t('average_marks')} barPct={report.avg_percent ?? 0} />
            <StatCard icon="star" tint="#EAB308" label={t('highest_score')}
              value={report.highest != null && report.max_score ? `${Math.round((report.highest / report.max_score) * 100)}%` : '—'}
              sub={report.highest_by ? t('by_name').replace('{name}', report.highest_by) : t('top_performer')}
              barPct={report.highest != null && report.max_score ? (report.highest / report.max_score) * 100 : 0} />
            <StatCard icon="trending-down" tint="#F76808" label={t('lowest_score')}
              value={report.lowest != null && report.max_score ? `${Math.round((report.lowest / report.max_score) * 100)}%` : '—'}
              sub={report.lowest_by ? t('by_name').replace('{name}', report.lowest_by) : t('needs_improvement')} subColor="#F76808"
              barPct={report.lowest != null && report.max_score ? (report.lowest / report.max_score) * 100 : 0} />
            <StatCard icon="x-circle" tint="#E5484D" label={t('failed')} value={report.fail_count}
              sub={report.pass_rate != null ? t('failure_rate').replace('{n}', 100 - report.pass_rate) : t('below_pass_mark')}
              subColor={report.fail_count ? '#E5484D' : undefined}
              barPct={report.participation.marked ? (report.fail_count / report.participation.marked) * 100 : 0}
              valueColor={report.fail_count ? 'var(--error)' : undefined} />
          </div>

          {/* Pass vs fail · score distribution · competency */}
          <div className="grid grid-3" style={{ marginBottom: 14 }}>
            <Donut title={t('pass_vs_fail')}
              segments={[
                { label: t('passed_label'), n: report.pass_count, color: 'var(--success)' },
                { label: t('failed'), n: report.fail_count, color: 'var(--error)' },
              ]}
              centerTop={report.pass_rate != null ? `${report.pass_rate}%` : '—'} centerBottom={t('pass_rate')}
              footerLabel={t('total_candidates')} footerValue={report.participation.marked} />
            <BarChart title={t('score_distribution')}
              data={report.distribution.map((n, i) => ({ label: BUCKET_LABELS[i], n, color: BUCKET_COLORS[i] }))} />
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <h2>{t('competency_performance')}</h2>
                <span className="small dim">{t('average_score')}</span>
              </div>
              {report.competency.length === 0 && <div className="muted-note">{t('no_marked_yet')}</div>}
              {report.competency.map((c) => (
                <div className="bar-row" key={c.label}>
                  <span className="small" style={{ width: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.label}>{c.label}</span>
                  <div className="bar-track">
                    <div className="bar-fill" style={{
                      width: `${c.percent ?? 0}%`,
                      background: c.percent != null && c.percent < report.exam.pass_mark ? 'var(--error)' : 'var(--c1)',
                    }} />
                  </div>
                  <span className="mono small">{c.percent != null ? `${c.percent}%` : '—'}</span>
                </div>
              ))}
              {report.competency.length > 0 && (
                <div className="row" style={{ justifyContent: 'space-between', marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                  <span className="small" style={{ color: 'var(--accent)', fontWeight: 600 }}>{t('overall_average')}</span>
                  <span className="mono" style={{ color: 'var(--accent)', fontWeight: 700 }}>
                    {report.avg_percent != null ? `${report.avg_percent}%` : '—'}
                  </span>
                </div>
              )}
            </div>
          </div>

          <InsightsCard scope="exam" examId={examId} rangeQuery={rangeQuery()} />

          {/* Demographics + violation summary */}
          <div className="grid grid-3" style={{ marginBottom: 14 }}>
            <Donut title={t('by_age_range')}
              segments={report.ages.map((a, i) => ({ label: a.label, n: a.n, color: AGE_COLORS[i % AGE_COLORS.length] }))}
              centerTop={String(report.ages.reduce((s, a) => s + a.n, 0))} centerBottom={t('total')} />
            <Donut title={t('candidates_by_gender')}
              segments={report.gender.map((g) => ({ label: g.label, n: g.n, color: GENDER_COLORS[g.label] || 'var(--cOther)' }))}
              centerTop={String(report.gender.reduce((s, g) => s + g.n, 0))} centerBottom={t('total')} />
            <div className="card">
              <h2 style={{ marginBottom: 10 }}>{t('violation_summary')}</h2>
              <div className="row" style={{ gap: 12, alignItems: 'baseline' }}>
                <div className="stat-value" style={{ color: report.total_violations ? 'var(--error)' : 'var(--success)' }}>
                  {report.total_violations}
                </div>
                <span className="small dim">{t('total_violations_lc')}</span>
              </div>
              <div className="small" style={{ color: report.attempts.some((a) => a.violation_count > 0) ? 'var(--error)' : 'var(--text-dim)', margin: '4px 0 10px' }}>
                <Icon name="alert" size={14} /> {t('n_flagged').replace('{n}', report.attempts.filter((a) => a.violation_count > 0).length)}
              </div>
              {report.violation_types.map((v) => (
                <div className="bar-row" key={v.label}>
                  <span className="small" style={{ width: 130 }}>{violationLabel(t, v.label) || v.label}</span>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${(v.n / Math.max(1, report.total_violations)) * 100}%`, background: 'var(--error)' }} />
                  </div>
                  <span className="mono small">{v.n} ({Math.round((v.n / Math.max(1, report.total_violations)) * 100)}%)</span>
                </div>
              ))}
              {report.total_violations === 0 && <div className="muted-note">{t('no_violations_exam')}</div>}
            </div>
          </div>

          {/* Top performers + high-risk candidates */}
          <div className="grid grid-2" style={{ marginBottom: 14 }}>
            <div className="card">
              <h2 style={{ marginBottom: 10 }}><Icon name="trophy" size={16} /> {t('top5')}</h2>
              <table>
                <thead><tr><th>{t('rank')}</th><th>{t('candidate')}</th><th style={{ textAlign: 'right' }}>{t('score')}</th></tr></thead>
                <tbody>
                  {report.attempts.filter((a) => a.total_score != null).slice(0, 5).map((a, i) => (
                    <tr key={a.id}>
                      <td className="mono">{i + 1}</td>
                      <td>{a.candidate_name || a.email} <span className="mono dim small">{a.candidate_no}</span></td>
                      <td className="mono" style={{ textAlign: 'right' }}>
                        {pct(a)}%
                        <span className={`badge ${passed(a) ? 'green' : 'red'}`} style={{ marginLeft: 8 }}>{a.total_score}/{report.max_score}</span>
                      </td>
                    </tr>
                  ))}
                  {report.attempts.filter((a) => a.total_score != null).length === 0 && (
                    <tr><td colSpan="3" className="dim">{t('no_marked_yet')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h2 style={{ marginBottom: 10 }}><Icon name="shield" size={16} /> {t('high_risk')}</h2>
              <table>
                <thead><tr><th>{t('candidate')}</th><th>{t('violations')}</th><th style={{ textAlign: 'right' }}>{t('risk_level')}</th></tr></thead>
                <tbody>
                  {[...report.attempts].filter((a) => a.violation_count > 0)
                    .sort((a, b) => b.violation_count - a.violation_count).slice(0, 6).map((a) => (
                      <tr key={a.id}>
                        <td>{a.candidate_name || a.email} <span className="mono dim small">{a.candidate_no}</span></td>
                        <td className="mono">{a.violation_count}</td>
                        <td style={{ textAlign: 'right' }}>
                          <span className={`badge ${a.violation_count >= 5 ? 'red' : a.violation_count >= 2 ? 'amber' : 'green'}`}>
                            {a.violation_count >= 5 ? t('high') : a.violation_count >= 2 ? t('medium') : t('low')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  {!report.attempts.some((a) => a.violation_count > 0) && (
                    <tr><td colSpan="3" className="dim">{t('no_flagged')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Exam overview strip */}
          <div className="card">
            <h2 style={{ marginBottom: 10 }}>{t('exam_overview')}</h2>
            <div className="exam-meta">
              <div><div className="stat-label">{t('exam')}</div><strong>{report.exam.code} — {report.exam.title}</strong></div>
              <div><div className="stat-label">{t('duration')}</div><strong>{t('n_minutes').replace('{n}', report.exam.duration_minutes)}</strong></div>
              <div><div className="stat-label">{t('total_questions')}</div><strong>{report.question_count}</strong></div>
              <div><div className="stat-label">{t('total_marks')}</div><strong>{report.max_score}</strong></div>
              <div><div className="stat-label">{t('passing_marks')}</div><strong>≥ {report.exam.pass_mark}% ({Math.ceil((report.exam.pass_mark / 100) * report.max_score)})</strong></div>
              <div><div className="stat-label">{t('attempts_allowed')}</div><strong>1</strong></div>
              <div><div className="stat-label">{t('proctoring')}</div><strong>{t('enabled')}</strong></div>
              <div><div className="stat-label">{t('exam_mode')}</div><strong>{t('online')}</strong></div>
              <div><div className="stat-label">{t('start_date')}</div><strong>{report.exam.opens_at ? new Date(report.exam.opens_at).toLocaleString() : '—'}</strong></div>
              <div><div className="stat-label">{t('end_date')}</div><strong>{report.exam.closes_at ? new Date(report.exam.closes_at).toLocaleString() : '—'}</strong></div>
            </div>
          </div>
        </>
      )}
    </>
  )
}
