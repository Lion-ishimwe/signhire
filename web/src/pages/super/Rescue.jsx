import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Attempt rescue ----------------
// Answers autosave server-side, so a dead laptop loses no work. If the clock
// lapsed and the attempt auto-submitted, Restore reopens it with fresh
// minutes — the candidate signs in on any machine and clicks Resume.
// Only counts and timestamps are shown here, never the answers themselves.
export default function Rescue({ flash, setError }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState([])
  const [minutes, setMinutes] = useState({}) // attempt id → minutes to grant

  const load = () => api('/super/attempts/recent').then(setRows).catch((e) => setError(e.message))
  useEffect(() => {
    load()
    const timer = setInterval(load, 15000)
    return () => clearInterval(timer)
  }, [])

  async function restore(r) {
    const mins = Math.max(1, Number(minutes[r.id]) || 15)
    if (!await confirm(
      `Restore ${r.candidate_name}'s ${r.exam_code} attempt with ${mins} fresh minute(s)? ` +
      'Their saved answers are untouched — they sign in and click Resume.',
      { danger: false, confirmText: 'Restore' }
    )) return
    setError('')
    try {
      await api.post(`/super/attempts/${r.id}/reopen`, { minutes: mins })
      flash(`Attempt restored — ${r.candidate_name} has ${mins} minute(s) on the clock.`)
      load()
    } catch (err) { setError(err.message) }
  }

  const STATUS_BADGE = { in_progress: 'blue', grace: 'amber', submitted: 'green', marked: 'gray' }
  return (
    <div className="card">
      <h2 style={{ marginBottom: 6 }}>Attempt rescue</h2>
      <div className="muted-note" style={{ marginBottom: 10 }}>
        Every answer autosaves to the server — a crashed laptop loses nothing. If time ran
        out before the candidate was back, restore the attempt below and they can resume on
        any machine. Answer content is never shown here.
      </div>
      <div className="scroll-box">
        <table>
          <thead><tr>
            <th>Candidate</th><th>Exam</th><th>Status</th><th>Saved answers</th>
            <th>Last activity</th><th>Clock</th><th style={{ textAlign: 'right' }}></th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.candidate_name}<div className="small dim mono">{r.candidate_no}</div></td>
                <td className="small"><span className="mono">{r.exam_code}</span><div className="small dim">{r.company}</div></td>
                <td>
                  <span className={`badge ${STATUS_BADGE[r.status] || 'gray'}`}>{r.status}</span>
                  {r.reopened_at && <div className="small dim">restored {new Date(r.reopened_at).toLocaleTimeString()}</div>}
                </td>
                <td className="mono">{r.answers_saved}</td>
                <td className="small dim mono">{r.last_activity ? new Date(r.last_activity).toLocaleTimeString() : '—'}</td>
                <td className="small dim mono" style={{ whiteSpace: 'nowrap' }}>
                  {r.status === 'in_progress'
                    ? `ends ${new Date(r.ends_at).toLocaleTimeString()}`
                    : r.submitted_at ? `submitted ${new Date(r.submitted_at).toLocaleTimeString()}` : ''}
                </td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {r.status !== 'marked' && (
                    <span className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                      <input
                        type="number" min="1" max="480" placeholder="15"
                        style={{ width: 70 }}
                        value={minutes[r.id] ?? ''}
                        onChange={(e) => setMinutes({ ...minutes, [r.id]: e.target.value })}
                      />
                      <span className="small dim">min</span>
                      <button className="btn ghost sm" onClick={() => restore(r)}><Icon name="refresh" size={14} /> Restore</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan="7" className="dim">No attempts in the last 48 hours.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
