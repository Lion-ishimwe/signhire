import { useEffect, useState } from 'react'
import { api } from '../../api.js'

// Shown when one or more candidates enter a stage that asks for something to be
// assigned: an exam (Assessment) or a psychometric assessment (Psychometrics).
// The recruiter picks one for everyone being moved, or moves them without.
// onPick receives what to send with the move: { assign: true, exam_id } /
// { assign: true, test_id, norm_group_id } / { assign: false }.
export default function AssignModal({ applicants, stage, onClose, onPick }) {
  const exam = stage.assigns === 'exam'
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState(null)
  const [group, setGroup] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { api(`/careers/assign-options?kind=${stage.assigns}`).then(setData).catch((e) => setError(e.message)) }, [stage.assigns])
  const who = applicants.length === 1 ? applicants[0].name : `${applicants.length} candidates`
  const items = (data?.items || []).filter((x) => !q.trim() || `${x.title} ${x.detail || ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  const item = data?.items?.find((x) => x.id === picked)
  const needsGroup = !exam && (item?.groups?.length || 0) > 1
  const go = () => onPick(exam ? { assign: true, exam_id: picked } : { assign: true, test_id: picked, norm_group_id: needsGroup ? Number(group) : item?.groups?.[0]?.id || null })
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Move {who} to {stage.name}</h2>
        <p className="small dim" style={{ marginTop: -4 }}>
          {exam ? 'Choose the exam to assign.' : 'Choose the psychometric assessment to send.'} {applicants.length === 1 ? 'The candidate is' : 'Each candidate is'} told by email and finds it after signing in.
        </p>
        {error && <div className="error-text">{error}</div>}
        {!data && !error && <div className="dim">Loading…</div>}
        {data?.unavailable && <div className="muted-note" style={{ marginBottom: 10 }}>{data.unavailable}</div>}
        {data && !data.unavailable && data.items.length === 0 && (
          <div className="muted-note" style={{ marginBottom: 10 }}>{exam ? 'There is no exam yet. Create one under Assessments, or move without assigning.' : 'No psychometric assessment is available yet. They are provided by the platform owner.'}</div>
        )}
        {data && data.items.length > 6 && <div className="field"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search" /></div>}
        {data && data.items.length > 0 && (
          <div className="assign-list" role="radiogroup">
            {items.map((x) => (
              <label key={x.id} className={`assign-row${picked === x.id ? ' on' : ''}`}>
                <input type="radio" name="assign-item" checked={picked === x.id} onChange={() => { setPicked(x.id); setGroup('') }} />
                <span><strong>{x.title}</strong>{x.detail && <small>{x.detail}</small>}</span>
              </label>
            ))}
            {items.length === 0 && <div className="small dim" style={{ padding: 10 }}>Nothing matches.</div>}
          </div>
        )}
        {needsGroup && (
          <div className="field" style={{ marginTop: 10 }}>
            <label>Norm group {applicants.length === 1 ? 'this candidate belongs' : 'these candidates belong'} to</label>
            <select value={group} onChange={(e) => setGroup(e.target.value)}><option value="">Choose…</option>{item.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn ghost" onClick={() => onPick({ assign: false })}>Move without assigning</button>
          <button className="btn" disabled={!picked || (needsGroup && !group)} onClick={go}>Assign and move</button>
        </div>
      </div>
    </div>
  )
}
