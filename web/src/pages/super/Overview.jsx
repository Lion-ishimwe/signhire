import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Overview ----------------
export default function Overview() {
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const load = () => api('/super/dashboard').then(setD).catch((e) => setError(e.message))
    load(); const t = setInterval(load, 15000); return () => clearInterval(t)
  }, [])
  if (error) return <div className="error-text">{error}</div>
  if (!d) return <div className="dim">Loading…</div>
  const s = d.stats
  return (
    <>
      <div className="grid grid-4">
        <div className="card"><div className="stat-label">Companies</div><div className="stat-value">{s.active_companies}<span className="dim" style={{ fontSize: 16 }}>/{s.companies}</span></div><div className="small dim">active / total</div></div>
        <div className="card"><div className="stat-label">Candidates</div><div className="stat-value">{s.candidates}</div><div className="small dim">{s.admins} admins · {s.assessors} assessors</div></div>
        <div className="card"><div className="stat-label">Live now</div><div className="stat-value" style={{ color: s.live_attempts ? 'var(--success)' : undefined }}>{s.live_attempts}</div><div className="small dim">exams in progress</div></div>
        <div className="card"><div className="stat-label">Exams this month</div><div className="stat-value">{s.exams_this_month}</div><div className="small dim">{s.active_exams} published now</div></div>
      </div>
      <div className="grid grid-2" style={{ marginTop: 14 }}>
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Live exams by company</h2>
          {d.live.length === 0 ? <div className="muted-note">No exams running right now.</div>
            : d.live.map((l) => (
              <div className="list-item" key={l.id}><span>{l.name}</span><span className="badge green">{l.n} live</span></div>
            ))}
        </div>
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Recent platform activity</h2>
          {d.recent.map((r, i) => (
            <div className="list-item" key={i}>
              <span className="small">{r.detail} {r.company && <span className="dim">· {r.company}</span>}</span>
              <span className="small dim mono">{new Date(r.created_at).toLocaleString()}</span>
            </div>
          ))}
          {d.recent.length === 0 && <div className="muted-note">No activity yet.</div>}
        </div>
      </div>
    </>
  )
}
