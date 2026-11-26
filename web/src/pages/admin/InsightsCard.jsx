import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Intelligent report (v3.2). Rule-based findings, question analysis and
// recommendations computed by the server for one exam or the organisation,
// plus an optional AI commentary gated by the organisation's AI switch.
const SEV = { critical: ['red', 'ins_sev_critical'], warn: ['amber', 'ins_sev_warn'], info: ['blue', 'ins_sev_info'], good: ['green', 'ins_sev_good'] }
const VERDICT = { easy: 'green', fair: 'blue', hard: 'amber', review: 'red' }

export default function InsightsCard({ scope, examId, rangeQuery = '' }) {
  const { t, lang } = useI18n()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [showItems, setShowItems] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState('')
  const base = scope === 'exam' ? `/reports/exams/${examId}/insights` : '/reports/insights'
  const url = `${base}${rangeQuery}${rangeQuery ? '&' : '?'}lang=${lang}`

  useEffect(() => {
    if (scope === 'exam' && !examId) return
    setData(null); setError('')
    api(url).then(setData).catch((e) => setError(e.message))
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps

  async function generate(force) {
    setAiBusy(true); setAiError('')
    try {
      const r = await api.post(`${base}/ai${rangeQuery}${rangeQuery ? '&' : '?'}lang=${lang}`, { force })
      setData((d) => ({ ...d, ai: { ...d.ai, commentary: r.commentary } }))
    } catch (e) { setAiError(e.message) } finally { setAiBusy(false) }
  }

  if (error) return <div className="card" style={{ marginBottom: 14 }}><div className="error-text">{error}</div></div>
  if (!data) return <div className="card" style={{ marginBottom: 14 }}><h2><Icon name="sparkle" size={16} /> {t('ins_title')}</h2><div className="dim small">{t('loading')}</div></div>

  const com = data.ai?.commentary
  const critical = data.findings.filter((f) => f.severity === 'critical').length
  const warn = data.findings.filter((f) => f.severity === 'warn').length
  const pctOf = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`)

  return (
    <div className="card ins-card" style={{ marginBottom: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ marginBottom: 2 }}><Icon name="sparkle" size={16} /> {t('ins_title')}</h2>
          <div className="small dim">{t('ins_sub')}</div>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {data.sample.small && <span className="badge amber">{t('ins_small')}</span>}
          {critical > 0 && <span className="badge red">{critical} {t('ins_sev_critical').toLowerCase()}</span>}
          {warn > 0 && <span className="badge amber">{warn} {t('ins_sev_warn').toLowerCase()}</span>}
          {!critical && !warn && data.sample.marked > 0 && <span className="badge green">{t('ins_sev_good')}</span>}
        </div>
      </div>

      <p style={{ margin: '12px 0 14px', fontSize: 15 }}>{data.summary}</p>

      <div className="grid grid-2" style={{ gap: 14, alignItems: 'start' }}>
        <div>
          <h3 className="ins-h3">{t('ins_findings')}</h3>
          {data.findings.length === 0 && <div className="muted-note">—</div>}
          {data.findings.map((f, i) => (
            <div key={i} className="ins-finding">
              <span className={`badge ${SEV[f.severity][0]}`} style={{ whiteSpace: 'nowrap' }}>{t(SEV[f.severity][1])}</span>
              <span>{f.text}{f.exam_id && scope === 'overall' ? <> · <Link to={`/reports?exam=${f.exam_id}`}>{t('ins_col_exam')} →</Link></> : null}</span>
            </div>
          ))}

          <h3 className="ins-h3" style={{ marginTop: 16 }}>{t('ins_recommendations')}</h3>
          <ol className="ins-recs">
            {data.recommendations.map((r, i) => <li key={i}>{r.text}</li>)}
          </ol>
        </div>

        <div>
          {scope === 'exam' ? <ExamFacts d={data} t={t} pctOf={pctOf} /> : <OverallFacts d={data} t={t} />}

          {data.topics?.length > 1 && (
            <>
              <h3 className="ins-h3" style={{ marginTop: 14 }}>{t('ins_topics')}</h3>
              {data.topics.map((tp) => (
                <div className="bar-row" key={tp.label}>
                  <span className="small" style={{ width: 160 }}>{tp.label}</span>
                  <div className="bar-track"><div className="bar-fill" style={{ width: `${tp.percent ?? 0}%`, background: (tp.percent ?? 0) < 50 ? 'var(--error)' : (tp.percent ?? 0) >= 85 ? 'var(--success)' : 'var(--accent)' }} /></div>
                  <span className="mono small" style={{ width: 44, textAlign: 'right' }}>{tp.percent == null ? '—' : `${tp.percent}%`}</span>
                </div>
              ))}
            </>
          )}
        </div>
      </div>

      {scope === 'exam' && data.items?.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <button className="btn ghost sm" onClick={() => setShowItems((v) => !v)}>{showItems ? t('ins_hide_items') : t('ins_show_items')} ({data.items.length})</button>
          {showItems && (
            <>
              <div className="small dim" style={{ margin: '8px 0' }}>{t('ins_disc_hint')}</div>
              <div style={{ overflowX: 'auto' }}>
                <table className="table ins-table">
                  <thead><tr><th>#</th><th>{t('ins_col_q')}</th><th>{t('ins_col_correct')}</th><th>{t('ins_col_facility')}</th><th>{t('ins_col_disc')}</th><th>{t('ins_col_unanswered')}</th><th>{t('ins_col_verdict')}</th></tr></thead>
                  <tbody>
                    {data.items.map((it) => (
                      <tr key={it.id} className={it.review ? 'ins-review' : ''}>
                        <td className="mono">Q{it.position}</td>
                        <td style={{ maxWidth: 420 }}><div className="ins-prompt">{it.prompt}</div>{it.topic && <div className="small dim">{it.topic}</div>}{it.distractor && <div className="small" style={{ color: 'var(--error)' }}>↳ "{it.distractor.label}" {it.distractor.percent}%</div>}</td>
                        <td className="mono">{pctOf(it.correct_rate)}</td>
                        <td className="mono">{pctOf(it.facility)}</td>
                        <td className="mono">{it.discrimination == null ? '—' : it.discrimination.toFixed(2)}</td>
                        <td className="mono">{pctOf(it.unanswered_rate)}</td>
                        <td><span className={`badge ${VERDICT[it.verdict] || 'blue'}`}>{it.verdict_label}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {scope === 'overall' && (
        <div style={{ marginTop: 14 }}>
          <h3 className="ins-h3">{t('ins_exams')}</h3>
          {data.exams.length === 0 && <div className="muted-note">{t('ins_no_exams')}</div>}
          {data.exams.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table className="table ins-table">
                <thead><tr><th>{t('ins_col_exam')}</th><th>{t('ins_col_marked')}</th><th>{t('ins_col_mean')}</th><th>{t('ins_col_pass')}</th><th>{t('ins_col_viol')}</th><th>{t('ins_col_participation')}</th><th>{t('ins_col_pending')}</th><th>{t('ins_appeals')}</th></tr></thead>
                <tbody>
                  {data.exams.map((e) => (
                    <tr key={e.id}>
                      <td><Link to={`/reports?exam=${e.id}`}><span className="mono" style={{ color: 'var(--accent)' }}>{e.code}</span></Link> <span className="small dim">{e.title}</span></td>
                      <td className="mono">{e.marked}/{e.submitted}</td>
                      <td className="mono">{e.mean == null ? '—' : `${e.mean}%`}</td>
                      <td><span className={`badge ${e.pass_rate == null ? 'blue' : e.pass_rate < 40 ? 'red' : e.pass_rate < e.pass_mark ? 'amber' : 'green'}`}>{e.pass_rate == null ? '—' : `${e.pass_rate}%`}</span></td>
                      <td className="mono" style={{ color: e.violations_per_submission >= 1 ? 'var(--error)' : undefined }}>{e.violations_per_submission ?? '—'}</td>
                      <td className="mono">{e.participation == null ? '—' : `${e.participation}%`}</td>
                      <td className="mono">{e.pending || '—'}</td>
                      <td className="mono">{e.appeals ? `${e.appeals} (${e.appeals_upheld} ${t('ins_upheld')})` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ---- optional AI commentary ---- */}
      <div className="ins-ai">
        <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <h3 className="ins-h3" style={{ margin: 0 }}><Icon name="sparkles" size={14} /> {t('ins_ai')}</h3>
            <div className="small dim">{data.ai?.available ? t('ins_ai_sub') : t('ins_ai_off')}</div>
          </div>
          {data.ai?.available && data.sample.marked > 0 && (
            <button className="btn ghost sm" disabled={aiBusy} onClick={() => generate(!!com)}>{aiBusy ? t('ins_working') : com ? t('ins_ai_regenerate') : t('ins_ai_generate')}</button>
          )}
        </div>
        {aiError && <div className="error-text" style={{ marginTop: 8 }}>{aiError}</div>}
        {com && (
          <div style={{ marginTop: 10 }}>
            {com.stale && <div className="small" style={{ color: 'var(--warn)', marginBottom: 6 }}><Icon name="alert" size={14} /> {t('ins_ai_stale')}</div>}
            <p style={{ margin: '0 0 10px' }}>{com.summary}</p>
            <div className="grid grid-2" style={{ gap: 14 }}>
              <div>
                {com.interpretation?.length > 0 && <><div className="small dim" style={{ fontWeight: 600, marginBottom: 4 }}>{t('ins_ai_interpretation')}</div><ul className="ins-list">{com.interpretation.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
              </div>
              <div>
                {com.recommendations?.length > 0 && <><div className="small dim" style={{ fontWeight: 600, marginBottom: 4 }}>{t('ins_recommendations')}</div><ul className="ins-list">{com.recommendations.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
              </div>
            </div>
            {com.caveats?.length > 0 && <div className="small dim" style={{ marginTop: 8 }}>{t('ins_ai_caveats')}: {com.caveats.join(' ')}</div>}
            <div className="small dim" style={{ marginTop: 6 }}>{t('ins_ai_prepared')} {new Date(com.created_at).toLocaleString()}{com.created_by_name ? ` · ${com.created_by_name}` : ''}</div>
          </div>
        )}
      </div>
    </div>
  )
}

function Fact({ label, value, tone }) {
  return (
    <div className="ins-fact">
      <div className="stat-label">{label}</div>
      <strong style={{ color: tone }}>{value}</strong>
    </div>
  )
}

function ExamFacts({ d, t, pctOf }) {
  const s = d.scores, tm = d.timing, ig = d.integrity, ap = d.appeals, mk = d.marking, cmp = d.comparison
  return (
    <div className="ins-facts">
      <Fact label={t('ins_col_marked')} value={`${s.marked} / ${s.submitted}`} />
      <Fact label={t('ins_col_mean')} value={s.mean == null ? '—' : `${s.mean}%`} />
      <Fact label={t('ins_col_pass')} value={s.pass_rate == null ? '—' : `${s.pass_rate}%`} tone={s.pass_rate == null ? undefined : s.pass_rate < 40 ? 'var(--error)' : 'var(--success)'} />
      <Fact label={t('ins_pass_mark') === 'ins_pass_mark' ? t('pass_mark') : t('ins_pass_mark')} value={`${s.pass_mark}%`} />
      <Fact label={t('ins_median_time')} value={tm.median_minutes == null ? '—' : `${tm.median_minutes} / ${tm.duration_minutes} min`} />
      <Fact label={t('ins_near_limit')} value={pctOf(tm.near_limit_rate)} tone={tm.near_limit_rate > 0.4 ? 'var(--warn)' : undefined} />
      <Fact label={t('ins_integrity')} value={ig.per_submission == null ? '—' : `${ig.per_submission} / ${t('submitted').toLowerCase()}`} tone={ig.per_submission >= 1 ? 'var(--error)' : undefined} />
      <Fact label={t('ins_appeals')} value={ap.total ? `${ap.total} · ${ap.upheld} ${t('ins_upheld')} · ${ap.open} ${t('ins_open')}` : '—'} />
      <Fact label={t('ins_col_pending')} value={mk.pending ? `${mk.pending} ${t('ins_pending_marking')}${mk.provisional ? ` · ${mk.provisional} ${t('ins_provisional')}` : ''}` : '—'} tone={mk.pending ? 'var(--warn)' : undefined} />
      <Fact label={t('ins_participation')} value={d.participation.rate == null ? `${d.participation.submitted}` : `${d.participation.rate}% (${d.participation.submitted}/${d.participation.assigned})`} />
      {cmp && <Fact label={cmp.kind === 'previous_period' ? t('ins_prev') : t('ins_org_avg')} value={`${t('ins_col_pass')} ${cmp.pass_rate}% · ${t('ins_col_mean')} ${cmp.mean}% (n=${cmp.n})`} />}
    </div>
  )
}

function OverallFacts({ d, t }) {
  const s = d.totals, cmp = d.comparison
  return (
    <div className="ins-facts">
      <Fact label={t('ins_exams')} value={s.exams} />
      <Fact label={t('ins_col_marked')} value={`${s.marked} / ${s.submitted}`} />
      <Fact label={t('ins_col_mean')} value={s.mean == null ? '—' : `${s.mean}%`} />
      <Fact label={t('ins_col_pass')} value={s.pass_rate == null ? '—' : `${s.pass_rate}%`} tone={s.pass_rate == null ? undefined : s.pass_rate < 40 ? 'var(--error)' : 'var(--success)'} />
      <Fact label={t('ins_integrity')} value={s.violations_per_submission == null ? '—' : `${s.violations_per_submission} / ${t('submitted').toLowerCase()}`} tone={s.violations_per_submission >= 1 ? 'var(--error)' : undefined} />
      <Fact label={t('ins_participation')} value={s.participation == null ? '—' : `${s.participation}% (${s.submitted}/${s.assigned})`} />
      <Fact label={t('ins_appeals')} value={s.appeals ? `${s.appeals} · ${s.appeals_upheld} ${t('ins_upheld')}` : '—'} />
      <Fact label={t('ins_col_pending')} value={s.pending || '—'} tone={s.pending ? 'var(--warn)' : undefined} />
      {cmp && <Fact label={`${t('ins_prev')} (${cmp.from} → ${cmp.to})`} value={`${t('ins_col_pass')} ${cmp.pass_rate}% · ${t('ins_col_mean')} ${cmp.mean}% (n=${cmp.n})`} />}
    </div>
  )
}
