import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'

// The interview panel: colleagues the creator invites as extra interviewers.
// A panel member can open the interview, join the live room and fill a
// scorecard, even without the general interviews permission. Shown as a card
// on the Candidates tab and as a modal from inside the interview room.
const roleLabel = { admin: 'Admin', assessor: 'Assessor', guest: 'Guest' }

export function usePanel(interviewId, setError) {
  const [data, setData] = useState(null)
  const load = () => api(`/interviews/${interviewId}/panel`).then(setData).catch((e) => setError?.(e.message))
  useEffect(() => { load() }, [interviewId]) // eslint-disable-line react-hooks/exhaustive-deps
  return [data, load]
}

// The list of members with Remove, plus the invitation form (managers only)
export function PanelEditor({ interviewId, data, reload, setError, compact = false }) {
  const confirm = useConfirm()
  const [userId, setUserId] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState('')
  if (!data) return <div className="dim">…</div>
  const canManage = !!data.can_manage
  const invite = async (e) => {
    e?.preventDefault()
    if (!userId) return
    setBusy(true); setError?.(''); setSent('')
    try {
      const r = await api.post(`/interviews/${interviewId}/panel`, { user_id: Number(userId), message: message.trim() || undefined })
      setSent(`${r.name || r.email} is on the panel. They received an email with the link.`)
      setUserId(''); setMessage('')
      await reload()
    } catch (err) { setError?.(err.message) } finally { setBusy(false) }
  }
  const remove = async (p) => {
    if (!(await confirm(`Remove ${p.name || p.email} from the panel? They lose access to this interview unless they have the general interviews permission.`, { title: 'Remove from the panel', confirmText: 'Remove' }))) return
    setError?.('')
    try { await api.delete(`/interviews/${interviewId}/panel/${p.id}`); await reload() } catch (err) { setError?.(err.message) }
  }
  return (
    <div className="grid" style={{ gap: 12 }}>
      {data.panel.length === 0 && <div className="muted-note">No other interviewer yet. {canManage ? 'Invite a colleague below: they join the room with you and score the candidate on their own scorecard.' : ''}</div>}
      {data.panel.length > 0 && (
        <ul className="panel-list">
          {data.panel.map((p) => (
            <li key={p.id} className="panel-member">
              <div className="avatar" aria-hidden>{(p.name || p.email || '?').trim().charAt(0).toUpperCase()}</div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600 }}>{p.name || p.email}{!p.is_active && <span className="badge amber" style={{ marginLeft: 6 }}>inactive</span>}</div>
                <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.email} · {roleLabel[p.role] || p.role}{p.invited_by_name ? ` · invited by ${p.invited_by_name}` : ''}</div>
              </div>
              {canManage && <button type="button" className="btn ghost sm" onClick={() => remove(p)}>Remove</button>}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form onSubmit={invite} className="grid" style={{ gap: 8 }}>
          <div className="field" style={{ margin: 0 }}>
            <label>Invite an interviewer</label>
            {data.staff.length === 0
              ? <div className="small dim">Every admin, assessor and guest of your organization is already on the panel. Add accounts under Users first.</div>
              : <SearchSelect options={data.staff.map((u) => ({ value: u.id, label: `${u.name || u.email}${u.name ? ` (${u.email})` : ''} · ${roleLabel[u.role] || u.role}` }))} value={userId} onChange={setUserId} placeholder="Choose a colleague…" width={compact ? 300 : 420} />}
          </div>
          {userId && (
            <div className="field" style={{ margin: 0 }}>
              <label>Message <span className="dim">(optional, goes in the email)</span></label>
              <textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Please focus on the technical questions." />
            </div>
          )}
          {(data.staff.length > 0 || sent) && (
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              {data.staff.length > 0 && <button className="btn" type="submit" disabled={!userId || busy}>{busy ? 'Sending…' : 'Send invitation'}</button>}
              {sent && <span className="small" style={{ color: 'var(--green, #15803d)' }}>{sent}</span>}
            </div>
          )}
        </form>
      )}
    </div>
  )
}

// Card on the Candidates tab of a live interview
export function PanelCard({ iv, setError }) {
  const [data, reload] = usePanel(iv.id, setError)
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, alignItems: 'baseline' }}>
        <h2 style={{ margin: 0 }}>Interview panel{data ? ` (${data.panel.length + 1})` : ''}</h2>
        <span className="small dim">You and the interviewers you invite. Everyone on the panel can join the room and score.</span>
      </div>
      <PanelEditor interviewId={iv.id} data={data} reload={reload} setError={setError} />
    </div>
  )
}

// Modal from the interview room header
export function PanelModal({ interviewId, onClose }) {
  const [error, setError] = useState('')
  const [data, reload] = usePanel(interviewId, setError)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Interview panel</h2>
          <button type="button" className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <p className="small dim" style={{ marginTop: 0 }}>Invited interviewers get an email with the link; they open this candidate's room from the Candidates tab and join you here.</p>
        {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
        <PanelEditor interviewId={interviewId} data={data} reload={reload} setError={setError} compact />
      </div>
    </div>
  )
}
