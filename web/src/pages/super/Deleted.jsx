import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Deleted items ----------------
// Soft-deleted users, exams, surveys and Talent Insights assessments across
// every company: what was deleted, by whom (name + role), when. One-click
// restore, or delete forever.
const LABEL = { user: 'Account', exam: 'Exam', survey: 'Survey', assessment: 'Talent Insights assessment', interview: 'Interview' }
const BADGE = { user: 'amber', exam: 'blue', survey: 'green', assessment: 'gray', interview: 'blue' }
const RESTORE_NOTE = {
  user: 'The account becomes active again.',
  exam: 'The exam reappears for its company.',
  survey: 'The survey reappears for its company with its questions, recipients and responses.',
  assessment: 'The assessment reappears for its company with its participants and reports.',
  interview: 'The interview reappears for its company with its questions, candidates and scorecards.',
}
const PURGE_NOTE = {
  user: 'The account and all its attempts, assignments and results are erased.',
  exam: 'The exam and all its attempts, assignments and results are erased.',
  survey: 'The survey and every response to it are erased.',
  assessment: 'The assessment and every participant report are erased.',
  interview: 'The interview and every answer and scorecard are erased.',
}
export default function Deleted({ flash, setError }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState([])
  const [companies, setCompanies] = useState([])
  const [filter, setFilter] = useState({ company_id: '', from: '', to: '' })
  const hasFilter = filter.company_id || filter.from || filter.to

  const load = () => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString()
    api(`/super/deleted${q ? '?' + q : ''}`).then(setRows).catch((e) => setError(e.message))
  }
  useEffect(() => { load() }, [filter.company_id, filter.from, filter.to])
  useEffect(() => { api('/super/companies').then(setCompanies).catch(() => {}) }, [])

  async function restore(r) {
    if (!await confirm(`Restore ${LABEL[r.type].toLowerCase()} "${r.label}"? ${RESTORE_NOTE[r.type]}`, { danger: false, confirmText: 'Restore' })) return
    setError('')
    try { await api.post('/super/restore', { type: r.type, id: r.id }); flash(`${LABEL[r.type]} "${r.label}" restored.`); load() }
    catch (err) { setError(err.message) }
  }

  async function purge(r) {
    if (!await confirm(`Permanently delete ${LABEL[r.type].toLowerCase()} "${r.label}"? ${PURGE_NOTE[r.type]} This cannot be undone.`, { title: 'Delete permanently', confirmText: 'Delete forever' })) return
    setError('')
    try { await api.post('/super/purge', { type: r.type, id: r.id }); flash(`${LABEL[r.type]} "${r.label}" permanently deleted.`); load() }
    catch (err) { setError(err.message) }
  }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap' }}>
        <h2>Deleted items <span className="dim small" style={{ fontWeight: 400 }}>({rows.length})</span></h2>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <SearchSelect
            options={companies.map((c) => ({ value: String(c.id), label: c.name }))}
            value={filter.company_id}
            onChange={(v) => setFilter({ ...filter, company_id: v })}
            placeholder="All companies — type to search"
            allLabel="All companies"
            width={200}
          />
          <label className="small dim" style={{ margin: 0 }}>From</label>
          <input type="date" style={{ width: 150 }} value={filter.from}
            onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
          <label className="small dim" style={{ margin: 0 }}>To</label>
          <input type="date" style={{ width: 150 }} value={filter.to}
            onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
          {hasFilter && (
            <button className="btn ghost sm" onClick={() => setFilter({ company_id: '', from: '', to: '' })}>Clear</button>
          )}
        </div>
      </div>
      <div className="muted-note" style={{ marginBottom: 10 }}>
        Users, exams, surveys and Talent Insights assessments removed by assessors, admins or the superadmin are kept here with the action taker. Restore puts them back; Delete forever erases them and everything attached to them.
      </div>
      <div className="scroll-box">
        <table>
          <thead><tr><th>Type</th><th>Item</th><th>Company</th><th>Deleted by</th><th>When</th><th style={{ textAlign: 'right' }}></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.type}-${r.id}`}>
                <td><span className={`badge ${BADGE[r.type] || 'gray'}`}>{r.type}</span></td>
                <td className="small">{r.label}<div className="small dim">{r.detail}{r.sub ? ` · ${r.sub}` : ''}</div></td>
                <td className="small">{r.company || <span className="dim">—</span>}</td>
                <td className="small">{r.deleted_by_name || 'unknown'} <span className="badge gray">{r.deleted_by_role}</span></td>
                <td className="small dim mono" style={{ whiteSpace: 'nowrap' }}>{new Date(r.deleted_at).toLocaleString()}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="btn ghost sm" onClick={() => restore(r)}>↩ Restore</button>{' '}
                  <button className="btn ghost sm danger-text" onClick={() => purge(r)}>Delete forever</button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan="6" className="dim">{hasFilter ? 'No deleted items match this filter.' : 'Nothing has been deleted.'}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
