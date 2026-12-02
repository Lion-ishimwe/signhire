import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api.js'
import { OfferBadge } from './Offers.jsx'
import { REC, pctClass } from './CandidateProfile.jsx'

// The candidates of one position side by side: where each stands and how they
// did in the CV screening, the exams, the interviews and Psychometric assessments.
// Click a column to sort; the best figure of each column is marked.
const COLS = [
  { key: 'name', label: 'Candidate', get: (r) => r.name.toLowerCase(), asc: true },
  { key: 'stage', label: 'Stage', get: (r) => r.stage_position },
  { key: 'ai_score', label: 'AI match', get: (r) => r.ai_score, best: true },
  { key: 'exam_pct', label: 'Exams', get: (r) => r.exam_pct, best: true },
  { key: 'interview_pct', label: 'Interviews', get: (r) => r.interview_pct, best: true },
  { key: 'insights', label: 'Psychometric assessments', get: (r) => (r.insights_total ? r.insights_done / r.insights_total : null) },
  { key: 'offer', label: 'Offer', get: (r) => ({ accepted: 4, sent: 3, draft: 2, declined: 1, withdrawn: 0 })[r.offer_status] ?? null },
]

export default function Compare({ jobId }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [sort, setSort] = useState({ key: 'stage', dir: -1 })
  const [dropped, setDropped] = useState(false)
  useEffect(() => { api(`/careers/jobs/${jobId}/compare`).then(setData).catch((e) => setError(e.message)) }, [jobId])

  const rows = useMemo(() => {
    if (!data) return []
    const col = COLS.find((c) => c.key === sort.key)
    const list = data.rows.filter((r) => dropped || r.stage_kind !== 'rejected')
    // candidates without a figure always go last, whichever way the column is sorted
    return [...list].sort((a, b) => {
      const x = col.get(a), y = col.get(b)
      if (x == null && y == null) return a.name.localeCompare(b.name)
      if (x == null) return 1
      if (y == null) return -1
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.name.localeCompare(b.name)
    })
  }, [data, sort, dropped])
  const best = useMemo(() => Object.fromEntries(COLS.filter((c) => c.best).map((c) => {
    const vals = rows.map((r) => c.get(r)).filter((v) => v != null)
    return [c.key, vals.length > 1 ? Math.max(...vals) : null]
  })), [rows])

  if (error) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">Loading…</div>
  const nDropped = data.rows.filter((r) => r.stage_kind === 'rejected').length
  const pct = (r, key) => (r[key] == null ? <span className="dim">—</span> : <strong className={`cp-pct ${pctClass(r[key])}${best[key] != null && r[key] === best[key] ? ' best' : ''}`}>{r[key]}%</strong>)
  return (
    <div className="card cmp">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <div className="small dim">Click a column to sort. The best figure of a column is circled. Open a name for the full profile.</div>
        {nDropped > 0 && <label className="doc-check"><input type="checkbox" checked={dropped} onChange={(e) => setDropped(e.target.checked)} /> Show dropped ({nDropped})</label>}
      </div>
      {rows.length === 0 ? <div className="dim">No candidate to compare yet.</div> : (
        <div className="cmp-scroll">
          <table className="table cp-table">
            <thead>
              <tr>{COLS.map((c) => (
                <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" className="cmp-th" onClick={() => setSort((s) => (s.key === c.key ? { key: c.key, dir: -s.dir } : { key: c.key, dir: c.asc ? 1 : -1 }))}>
                    {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                </th>
              ))}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/careers/applicants/${r.id}`}><strong>{r.name}</strong></Link>{!r.has_account && <div className="small dim">no candidate account</div>}</td>
                  <td><span className={`badge ${r.stage_kind === 'hired' ? 'green' : r.stage_kind === 'rejected' ? 'red' : 'blue'}`}>{r.stage_name || '—'}</span></td>
                  <td>{pct(r, 'ai_score')}</td>
                  <td>{pct(r, 'exam_pct')}{r.exams_total > 0 && <div className="small dim">{r.exams_passed} passed of {r.exams_total}</div>}</td>
                  <td>{pct(r, 'interview_pct')}{r.recommendations.length > 0 && <div className="row" style={{ gap: 3, flexWrap: 'wrap', marginTop: 2 }}>{r.recommendations.map((x, i) => <span key={i} className={`badge ${REC[x]?.[0] || 'gray'}`}>{REC[x]?.[1] || x}</span>)}</div>}</td>
                  <td>{r.insights_total ? `${r.insights_done}/${r.insights_total} done` : <span className="dim">—</span>}</td>
                  <td>{r.offer_status ? <OfferBadge status={r.offer_status} short /> : <span className="dim">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
