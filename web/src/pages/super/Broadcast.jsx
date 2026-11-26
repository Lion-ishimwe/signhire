import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Broadcast ----------------
export default function Broadcast({ flash, setError }) {
  const [msg, setMsg] = useState({ subject: '', body: '' })
  async function send(e) {
    e.preventDefault(); setError('')
    try { const r = await api.post('/super/broadcast', msg); flash(`Delivered to ${r.sent} company admin(s) — it will pop up on their dashboard and stay in their notification bell.`); setMsg({ subject: '', body: '' }) }
    catch (err) { setError(err.message) }
  }
  return (
    <form className="card" style={{ maxWidth: 640, marginBottom: 12 }} onSubmit={send}>
      <h2 style={{ marginBottom: 12 }}>Broadcast to company admins</h2>
      <div className="field"><label>Subject</label>
        <input value={msg.subject} onChange={(e) => setMsg({ ...msg, subject: e.target.value })} required /></div>
      <div className="field"><label>Message</label>
        <textarea rows="5" value={msg.body} onChange={(e) => setMsg({ ...msg, body: e.target.value })} required /></div>
      <button className="btn">Send broadcast</button>
    </form>
  )
}
