import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import RadarChart, { CLUSTER_COLORS } from '../../components/RadarChart.jsx'

const bandColor = (b) => (b === 'low' ? 'var(--warn)' : b === 'high' ? 'var(--success)' : 'var(--numbers)')

// A completed assessment in six sections: indicators, the graph, the
// personalised analysis, the detailed table, the assessor's comments and the
// general profile. Staff see everything; a participant (mine=true) sees their
// own report once staff enabled it, without the assessor's comments.
export default function PsychReport({ mine = false, platform = false }) {
  const { inviteId } = useParams()
  const { t } = useI18n()
  const [r, setR] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notes, setNotes] = useState('')
  const [notesMsg, setNotesMsg] = useState('')

  const base = mine ? `/psychometric/my/${inviteId}/report` : `/psychometric/invites/${inviteId}/report`
  const load = () => api(base).then((d) => { setR(d); setNotes((n) => n || d.notes || '') }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [inviteId])
  useEffect(() => {
    if (r?.narrative_status !== 'pending') return
    const timer = setInterval(load, 4000)
    return () => clearInterval(timer)
  }, [r?.narrative_status])

  async function regenerate() {
    setBusy(true); setError('')
    try { setR(await api.post(`/psychometric/invites/${inviteId}/narrative`)) }
    catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }

  async function saveNotes() {
    setError(''); setNotesMsg('')
    try {
      await api.put(`/psychometric/invites/${inviteId}/notes`, { notes })
      setR((x) => ({ ...x, notes }))
      setNotesMsg(t('saved')); setTimeout(() => setNotesMsg(''), 2500)
    } catch (e) { setError(e.message) }
  }

  if (error && !r) return <div className="error-text">{error}</div>
  if (!r) return <div className="dim">{t('loading')}</div>

  const clusters = [...new Set(r.dimensions.map((d) => d.cluster || ''))]
  const clusterColor = (c) => CLUSTER_COLORS[clusters.indexOf(c || '') % CLUSTER_COLORS.length]
  const ind = r.indicators || {}
  const hi = ind.highest?.[0], lo = ind.lowest?.[0]
  // a platform assessment read by an organisation or by the participant: the summary only
  const lim = !!r.limited
  const sections = lim
    ? [['indicators', t('psy_result')], ...(mine ? [] : [['comments', t('comments')]]), ['profile', t('general_profile')]]
    : [
      ['indicators', t('indicators')], ['graph', t('the_graph')], ['analysis', t('personalised_analysis')],
      ['table', t('detailed_table')], ...(mine ? [] : [['comments', t('comments')]]), ['profile', t('general_profile')],
    ]
  const H = ({ n, id, title, hint, right }) => (
    <div id={id} className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10, flexWrap: 'wrap' }}>
      <div>
        <h2><span style={{ color: 'var(--accent)', marginRight: 8 }}>{n}.</span>{title}</h2>
        {hint && <div className="small dim">{hint}</div>}
      </div>
      {right}
    </div>
  )

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small dim" style={{ marginBottom: 4 }}>
            {mine ? <Link to="/my/assessments">← {t('my_assessments')}</Link> : <Link to={`${platform ? '/super/talent' : '/psychometric'}/${r.test.id}`}>← {r.test.title}</Link>}
          </div>
          <h1>{mine ? r.test.title : (r.participant.name || r.participant.email)}</h1>
          <div className="dim small">
            {mine
              ? t('my_report_note')
              : <>{r.participant.email}{r.participant.candidate_no ? ` · ${r.participant.candidate_no}` : ''} · {r.test.title} · {t('completed_evaluation').toLowerCase()} {r.submitted_at ? new Date(r.submitted_at).toLocaleString() : ''}</>}
          </div>
        </div>
        {!mine && (
          <button className="btn ghost" onClick={() => downloadFile(`/psychometric/invites/${inviteId}/report.pdf`, `assessment-${(r.participant.name || 'participant').replace(/\s+/g, '_')}.pdf`).catch((e) => setError(e.message))}>
            <Icon name="download" size={15} /> {t('export_pdf')}
          </button>
        )}
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="psych-toc">
        {sections.map(([id, label], i) => <a key={id} href={`#${id}`}>{i + 1}. {label}</a>)}
      </div>

      {/* 1. Indicators */}
      <div className="card" style={{ marginBottom: 14 }}>
        <H n="1" id="indicators" title={lim ? t('psy_result') : t('indicators')} hint={lim ? t('psy_result_hint') : t('indicators_hint')} />
        <div className="grid grid-3" style={{ marginBottom: 12 }}>
          <div className="mini-stat" style={{ textAlign: 'left', padding: '12px 14px' }}>
            <div className="l">{t('average_score')}</div>
            <div className="v">{ind.average != null ? ind.average : 'n/a'}<span className="small dim" style={{ fontWeight: 400 }}> / 10</span></div>
            {!lim && <div className="small dim">{r.dimensions.length} {t('dimensions').toLowerCase()}</div>}
          </div>
          {!lim && <><div className="mini-stat" style={{ textAlign: 'left', padding: '12px 14px' }}>
            <div className="l">{t('strongest_dimension')}</div>
            <div className="v" style={{ color: hi ? bandColor(hi.band) : undefined }}>{hi ? hi.score10 : 'n/a'}</div>
            <div className="small">{hi?.name || ''}</div>
          </div>
          <div className="mini-stat" style={{ textAlign: 'left', padding: '12px 14px' }}>
            <div className="l">{t('lowest_dimension')}</div>
            <div className="v" style={{ color: lo ? bandColor(lo.band) : undefined }}>{lo ? lo.score10 : 'n/a'}</div>
            <div className="small">{lo?.name || ''}</div>
          </div></>}
        </div>
        {ind.clusters?.length > 1 && (
          <>
            <div className="stat-label" style={{ marginBottom: 6 }}>{t('group_averages')}</div>
            {ind.clusters.map((c) => (
              <div className="psych-row" key={c.name}>
                <div className="psych-label"><span className="psych-swatch" style={{ background: clusterColor(c.name) }} />{c.name || t('ungrouped')} <span className="small dim">({c.count})</span></div>
                <div className="psych-track"><div className="psych-fill" style={{ width: `${c.avg * 10}%`, background: clusterColor(c.name) }} /></div>
                <div className="psych-score">{c.avg}</div>
              </div>
            ))}
          </>
        )}
        <div className="small dim" style={{ marginTop: 10 }}>
          {lim ? t('psy_limited_note') : r.norm
            ? t('norm_report_note').replace('{group}', r.norm.name).replace('{n}', r.norm.n) + (r.norm.provisional ? ` ${t('norm_report_provisional')}` : '')
            : t('psych_scale_note')}
        </div>
      </div>

      {!lim && <>
      {/* 2. The graph */}
      <div className="card" style={{ marginBottom: 14 }}>
        <H n="2" id="graph" title={t('the_graph')} hint={t('graph_hint')} />
        <div className="psych-graph">
          <RadarChart dims={r.dimensions} />
          <div className="psych-legend">
            {clusters.map((c) => (
              <span key={c} className="row small" style={{ gap: 6 }}><span className="psych-swatch" style={{ background: clusterColor(c) }} />{c || t('ungrouped')}</span>
            ))}
          </div>
        </div>
      </div>

      {/* 3. Personalised analysis */}
      <div className="card" style={{ marginBottom: 14 }}>
        <H n="3" id="analysis" title={t('personalised_analysis')} hint={t('analysis_hint')}
          right={!mine && r.narrative_status !== 'ready' && r.narrative_status !== 'pending'
            ? <button className="btn ghost sm" disabled={busy} onClick={regenerate}>{busy ? t('ai_thinking') : t('generate_interpretation')}</button> : null} />
        {r.narrative_status === 'pending' && <div className="muted-note">{t('report_pending')}</div>}
        {r.narrative_status === 'skipped' && <div className="muted-note">{t('report_skipped')}</div>}
        {r.narrative_status === 'failed' && <div className="error-text" style={{ marginTop: 0 }}>{t('report_failed')}</div>}
        {r.narrative_status === 'ready' && (
          <>
            {!mine && <div className="small dim" style={{ marginBottom: 12 }}>{t('psych_ai_note')}</div>}
            {r.dimensions.filter((d) => d.interpretation).map((d) => (
              <div key={d.id} className="psych-interp">
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                  <strong><span className="psych-swatch" style={{ background: clusterColor(d.cluster) }} />{d.name}</strong>
                  <span className="small" style={{ color: bandColor(d.band), fontWeight: 600 }}>{d.score10} / 10{d.percentile != null ? ` · P${d.percentile}` : ''} · {t(`band_${d.band}`)}</span>
                </div>
                <p className="small" style={{ margin: 0, lineHeight: 1.6 }}>{d.interpretation}</p>
              </div>
            ))}
          </>
        )}
      </div>

      {/* 4. The detailed table */}
      <div className="card" style={{ marginBottom: 14 }}>
        <H n="4" id="table" title={t('detailed_table')} />
        <table>
          <thead><tr><th>{t('dimensions')}</th><th>{t('group')}</th><th>{t('score')}</th>{r.norm && <th>{t('percentile')}</th>}{r.norm && <th>{t('sten')}</th>}<th>{t('level')}</th><th style={{ width: '30%' }}></th></tr></thead>
          <tbody>
            {r.dimensions.map((d) => (
              <tr key={d.id}>
                <td><strong>{d.name}</strong>{d.description && <div className="small dim">{d.description}</div>}</td>
                <td className="small"><span className="psych-swatch" style={{ background: clusterColor(d.cluster) }} />{d.cluster || t('ungrouped')}</td>
                <td className="mono" style={{ color: bandColor(d.band), fontWeight: 700 }}>{d.score10 != null ? d.score10 : 'n/a'}</td>
                {r.norm && <td className="mono">{d.percentile != null ? d.percentile : 'n/a'}</td>}
                {r.norm && <td className="mono">{d.sten != null ? d.sten : 'n/a'}</td>}
                <td className="small" style={{ color: bandColor(d.band) }}>{d.score10 != null ? t(`band_${d.band}`) : ''}</td>
                <td><div className="psych-track"><div className="psych-fill" style={{ width: `${(d.score10 || 0) * 10}%`, background: bandColor(d.band) }} /></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      </>}

      {/* 5. Comments (staff only) */}
      {!mine && (
        <div className="card" style={{ marginBottom: 14 }}>
          <H n={lim ? '2' : '5'} id="comments" title={t('comments')} hint={t('comments_hint')} />
          <textarea rows="5" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('no_comments_recorded')} />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
            {notesMsg && <span className="small" style={{ color: 'var(--success)' }}>{notesMsg}</span>}
            <button className="btn sm" onClick={saveNotes} disabled={notes === (r.notes || '')}>{t('save_comments')}</button>
          </div>
        </div>
      )}

      {/* 6. General profile */}
      <div className="card" style={{ marginBottom: 14 }}>
        <H n={lim ? (mine ? '2' : '3') : mine ? '5' : '6'} id="profile" title={t('general_profile')}
          right={lim && !mine && !r.overall && r.narrative_status !== 'pending' ? <button className="btn ghost sm" disabled={busy} onClick={regenerate}>{busy ? t('ai_thinking') : t('generate_interpretation')}</button> : null} />
        {r.overall
          ? <div className="psych-summary"><p style={{ margin: 0 }}>{r.overall}</p></div>
          : <div className="muted-note">{r.narrative_status === 'pending' ? t('report_pending') : t('report_skipped')}</div>}
      </div>
    </>
  )
}
