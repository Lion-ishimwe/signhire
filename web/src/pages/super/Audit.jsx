import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Platform audit ----------------
export default function Audit() {
  const [logs, setLogs] = useState([])
  const [range, setRange] = useState({ from: '', to: '' })
  const [error, setError] = useState('')
  useEffect(() => {
    const q = new URLSearchParams(Object.entries(range).filter(([, v]) => v)).toString()
    api(`/super/audit${q ? '?' + q : ''}`).then(setLogs).catch((e) => setError(e.message))
  }, [range.from, range.to])
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap' }}>
        <h2>Platform audit <span className="dim small" style={{ fontWeight: 400 }}>({logs.length})</span></h2>
        <div className="row">
          <label className="small dim" style={{ margin: 0 }}>From</label>
          <input type="date" style={{ width: 150 }} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
          <label className="small dim" style={{ margin: 0 }}>To</label>
          <input type="date" style={{ width: 150 }} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
          {(range.from || range.to) && <button className="btn ghost sm" onClick={() => setRange({ from: '', to: '' })}>Clear</button>}
        </div>
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="scroll-box">
        <table>
          <thead><tr><th>When</th><th>Company</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id}>
                <td className="small dim mono" style={{ whiteSpace: 'nowrap' }}>{new Date(l.created_at).toLocaleString()}</td>
                <td className="small">{l.company || <span className="dim">platform</span>}</td>
                <td className="small">{l.user_name || 'system'}</td>
                <td><span className="badge blue">{l.action}</span></td>
                <td className="small">{l.detail}</td>
              </tr>
            ))}
            {logs.length === 0 && <tr><td colSpan="5" className="dim">No activity.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
