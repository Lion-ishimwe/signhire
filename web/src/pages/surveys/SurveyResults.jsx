import { useEffect, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import { TYPE_KEYS } from './SurveyEditor.jsx'
import Icon from '../../components/icons.jsx'

// Results of one survey: completion, then one card per question with the
// distribution of answers. Anonymous surveys stay hidden until enough people
// have answered. Identified surveys can also list every response.
export default function SurveyResults({ t, surveyId, anonymous }) {
  const [r, setR] = useState(null)
  const [error, setError] = useState('')
  const [rows, setRows] = useState(null)
  const [showRows, setShowRows] = useState(false)

  useEffect(() => { api(`/surveys/${surveyId}/results`).then(setR).catch((e) => setError(e.message)) }, [surveyId])
  useEffect(() => {
    if (!showRows || rows) return
    api(`/surveys/${surveyId}/responses`).then(setRows).catch((e) => setError(e.message))
  }, [showRows, rows, surveyId])

  if (error) return <div className="error-text">{error}</div>
  if (!r) return <div className="dim">{t('loading')}</div>
  const st = r.stats

  return (
    <>
      <div className="grid grid-4" style={{ marginBottom: 14 }}>
        <div className="card dash-tile"><div className="v">{st.invited}</div><div className="l">{t('sv_sent_word')}</div></div>
        <div className="card dash-tile"><div className="v" style={{ color: 'var(--success)' }}>{st.submitted}</div><div className="l">{t('sv_answered_word')}</div></div>
        <div className="card dash-tile"><div className="v" style={{ color: st.in_progress ? 'var(--warn)' : undefined }}>{st.in_progress}</div><div className="l">{t('in_progress')}</div></div>
        <div className="card dash-tile"><div className="v">{st.rate}%</div><div className="l">{t('sv_response_rate')}</div></div>
      </div>

      {r.hidden && (
        <div className="card muted-note">{t('sv_hidden_note').replace('{n}', r.min_anonymous).replace('{k}', st.submitted)}</div>
      )}

      {!r.hidden && (
        <>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginBottom: 10 }}>
            {!anonymous && st.submitted > 0 && <button className="btn ghost sm" onClick={() => setShowRows((x) => !x)}>{showRows ? t('sv_show_summary') : t('sv_show_responses')}</button>}
            {st.submitted > 0 && <button className="btn ghost sm" onClick={() => downloadFile(`/surveys/${surveyId}/results.xlsx`, `survey-${surveyId}-results.xlsx`).catch((e) => setError(e.message))}><Icon name="download" size={14} /> {t('sv_export_xlsx')}</button>}
          </div>
          {st.submitted === 0 && <div className="card muted-note">{t('sv_no_responses_yet')}</div>}

          {!showRows && st.submitted > 0 && r.questions.map((q) => <QuestionResult key={q.id} q={q} t={t} />)}

          {showRows && rows && (
            <div className="card table-wrap" style={{ overflowX: 'auto' }}>
              <table>
                <thead><tr><th>#</th><th>{t('name')}</th><th>{t('submitted')}</th>{rows.questions.map((q) => <th key={q.id} style={{ minWidth: 160 }}>{q.prompt}</th>)}</tr></thead>
                <tbody>
                  {rows.rows.map((row, i) => (
                    <tr key={row.id}>
                      <td className="mono">{i + 1}</td>
                      <td>{row.respondent?.name || row.respondent?.email || ''}<div className="small dim">{row.respondent?.email}{row.respondent?.company ? ` · ${row.respondent.company}` : ''}</div></td>
                      <td className="small dim">{new Date(row.submitted_at).toLocaleString()}</td>
                      {rows.questions.map((q) => <td key={q.id} style={{ whiteSpace: 'pre-wrap' }}>{row.answers[q.id]}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  )
}

// Colours for the slices of a single-choice question (one per option)
const PALETTE = ['var(--accent)', '#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#9333ea', '#f43f5e', '#0ea5e9', '#84cc16']

// Pie chart drawn as a donut: one slice per option, share in the middle on hover
function Donut({ slices, size = 120 }) {
  const total = slices.reduce((s, x) => s + (Number(x.value) || 0), 0)
  if (!total) return null
  const r = 44; const c = 2 * Math.PI * r; let offset = 0
  return (
    <svg className="sv-donut" width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={slices.map((s) => `${s.label}: ${s.value}`).join(', ')}>
      <circle cx="60" cy="60" r={r} fill="none" stroke="rgba(120,130,160,.15)" strokeWidth="18" />
      {slices.filter((s) => s.value > 0).map((s, i) => {
        const len = (s.value / total) * c
        const el = (
          <circle key={i} cx="60" cy="60" r={r} fill="none" stroke={s.color} strokeWidth="18"
            strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 60 60)">
            <title>{s.label}: {s.value} ({Math.round((s.value / total) * 100)}%)</title>
          </circle>
        )
        offset += len
        return el
      })}
      <text x="60" y="64" textAnchor="middle" fontSize="16" fontWeight="700" fill="currentColor">{total}</text>
    </svg>
  )
}

function Bar({ label, count, pct, color }) {
  return (
    <div className="sv-bar-row">
      <div className="sv-bar-label" title={label}>{label}</div>
      <div className="sv-bar-track"><div className="sv-bar-fill" style={{ width: `${pct}%`, background: color }} /></div>
      <div className="sv-bar-val mono">{count} · {pct}%</div>
    </div>
  )
}

function QuestionResult({ q, t }) {
  if (q.type === 'section') return <h2 style={{ margin: '18px 0 8px' }}>{q.prompt}</h2>
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
        <div className="sv-q-text">{q.prompt}</div>
        <span className="small dim mono" style={{ flexShrink: 0 }}>{q.answered} {t('sv_answers_word')} · <span className="badge gray">{t(TYPE_KEYS[q.type])}</span></span>
      </div>
      {q.options && (
        <div className="sv-chart-row">
          {q.type === 'single' && q.answered > 0 && <Donut slices={q.options.map((o, i) => ({ label: o.label, value: o.count, color: PALETTE[i % PALETTE.length] }))} />}
          <div style={{ flex: 1, minWidth: 0 }}>
            {q.options.map((o, i) => <Bar key={o.id} label={o.label} count={o.count} pct={o.pct} color={q.type === 'single' ? PALETTE[i % PALETTE.length] : 'var(--accent)'} />)}
          </div>
        </div>
      )}
      {q.type === 'yesno' && (
        <div className="sv-chart-row">
          {q.answered > 0 && <Donut slices={[{ label: t('sv_yes'), value: q.yes, color: 'var(--success)' }, { label: t('sv_no'), value: q.no, color: 'var(--error)' }]} />}
          <div style={{ flex: 1, minWidth: 0 }}>
            <Bar label={t('sv_yes')} count={q.yes} pct={q.yes_pct} color="var(--success)" />
            <Bar label={t('sv_no')} count={q.no} pct={q.answered ? 100 - q.yes_pct : 0} color="var(--error)" />
          </div>
        </div>
      )}
      {q.type === 'scale' && (
        <>
          <div className="row" style={{ gap: 14, marginBottom: 8, alignItems: 'baseline' }}>
            <span className="sv-avg">{q.average ?? '–'}</span>
            <span className="small dim">{t('sv_average')} ({q.scale_min} = {q.scale_low || q.scale_min}, {q.scale_max} = {q.scale_high || q.scale_max})</span>
          </div>
          <div className="sv-dist">
            {Object.entries(q.distribution).map(([v, c]) => {
              const pct = q.answered ? Math.round((c / q.answered) * 100) : 0
              return (
                <div className="sv-dist-col" key={v} title={`${v}: ${c}`}>
                  <div className="sv-dist-bar"><div style={{ height: `${pct}%` }} /></div>
                  <div className="small dim mono">{v}</div>
                  <div className="small mono">{c}</div>
                </div>
              )
            })}
          </div>
        </>
      )}
      {q.texts && (
        <div className="sv-texts">
          {q.texts.length === 0 && <div className="small dim">{t('sv_no_text_answers')}</div>}
          {q.texts.map((x, i) => (
            <div className="sv-text" key={i}>
              <div style={{ whiteSpace: 'pre-wrap' }}>{x.text}</div>
              <div className="small dim">{x.respondent ? `${x.respondent} · ` : ''}{new Date(x.submitted_at).toLocaleDateString()}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
