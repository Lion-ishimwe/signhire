import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// The candidate picks (or changes) the time of an interview that uses booked
// slots. Only future slots with a free place are offered; the one they hold is
// highlighted. Changes are allowed until the organisation's cut-off.
const dayKey = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const hm = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const whenRange = (s) => `${dayKey(s.starts_at)}, ${hm(s.starts_at)} – ${hm(s.ends_at)}`

export default function BookInterview() {
  const { inviteId } = useParams()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [changing, setChanging] = useState(false)

  const load = () => api(`/interviews/my/${inviteId}/slots`).then((x) => { setD(x); setError('') }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [inviteId])

  const days = useMemo(() => {
    const m = new Map()
    for (const s of d?.slots || []) { const k = dayKey(s.starts_at); if (!m.has(k)) m.set(k, []); m.get(k).push(s) }
    return [...m.entries()]
  }, [d])

  const book = async (s) => {
    const mine = d.booking.slot
    const msg = mine ? `Move your interview to ${whenRange(s)}?` : `Book ${whenRange(s)}?`
    if (!(await confirm(msg, { title: mine ? 'Change your time' : 'Confirm your time', confirmText: mine ? 'Move' : 'Book', danger: false }))) return
    setBusy(true); setError('')
    try { await api.post(`/interviews/my/${inviteId}/book`, { slot_id: s.id }); setChanging(false); await load() }
    catch (e) { setError(e.message); load() } finally { setBusy(false) }
  }
  const release = async () => {
    if (!(await confirm('Your place will be freed for someone else. You can pick another time afterwards.', { title: 'Release your time?', confirmText: 'Release', danger: true }))) return
    setBusy(true); setError('')
    try { await api.delete(`/interviews/my/${inviteId}/book`); setChanging(true); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  if (error && !d) return <div className="error-text">{error}</div>
  if (!d) return <div className="dim" style={{ padding: 24 }}>…</div>
  const b = d.booking
  const mine = b.slot
  const showList = !mine || changing
  const live = d.mode === 'live'
  const closed = d.interview_status !== 'open'
  const started = d.status !== 'sent'

  return (
    <>
      <div className="page-head">
        <div>
          <button className="btn ghost sm" onClick={() => navigate('/my')}>← Dashboard</button>
          <h1 style={{ marginTop: 6 }}>{d.title}</h1>
          <div className="dim small">{live ? 'A live interview with the panel.' : 'A recorded interview you answer on your own.'} Choose the time that suits you.</div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {d.intro && <div className="card" style={{ marginBottom: 14, whiteSpace: 'pre-wrap' }}>{d.intro}</div>}

      {mine && (
        <div className="card" style={{ marginBottom: 14, borderLeft: '3px solid var(--accent)' }}>
          <div className="row" style={{ gap: 10, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div>
              <div className="small dim">Your interview time</div>
              <div style={{ fontSize: 18, fontWeight: 700, margin: '2px 0' }}><Icon name="calendar" size={16} /> {whenRange(mine)}{mine.label ? <span className="badge gray" style={{ marginLeft: 8 }}>{mine.label}</span> : null}</div>
              <div className="small dim" style={{ marginTop: 4 }}>
                {live
                  ? <>Join the interview room at that time from here or from your dashboard. It opens 30 minutes before.</>
                  : <>Sign in a few minutes early: the Start button on your dashboard unlocks at that time, and the interview must be finished before that time ends.</>}
              </div>
              <div className="small dim" style={{ marginTop: 4 }}>
                {b.can_change
                  ? <>You can change this time until {b.cutoff_hours} hour{b.cutoff_hours === 1 ? '' : 's'} before it starts.</>
                  : started ? 'The interview has started.' : <>This time can no longer be changed. Please contact the organisation if you cannot attend.</>}
              </div>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {live && <button className="btn sm" onClick={() => navigate(`/interview/${inviteId}/room`)}>Join</button>}
              {b.can_change && !changing && <button className="btn ghost sm" disabled={busy} onClick={() => setChanging(true)}><Icon name="pencil" size={14} /> Change time</button>}
              {b.can_change && changing && <button className="btn ghost sm" disabled={busy} onClick={() => setChanging(false)}>Keep it</button>}
              {b.can_change && <button className="btn ghost sm" disabled={busy} onClick={release}><Icon name="x" size={14} /> Release</button>}
            </div>
          </div>
        </div>
      )}

      {closed && !mine && <div className="card muted-note">This interview is not open for booking at the moment.</div>}
      {!closed && showList && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>{mine ? 'Pick a new time' : 'Available times'}</h2>
          {days.length === 0 && <div className="muted-note">No free time at the moment. Please check back later or contact the organisation.</div>}
          {days.map(([day, slots]) => (
            <div key={day}>
              <div className="slot-day">{day}</div>
              <div className="slot-grid">
                {slots.map((s) => (
                  <button key={s.id} className={`slot-btn${s.mine ? ' mine' : ''}`} disabled={busy || s.mine || (!b.can_change && !!mine)} onClick={() => book(s)} title={s.mine ? 'Your current time' : 'Book this time'}>
                    <div style={{ fontWeight: 700 }}><Icon name="clock" size={14} /> {hm(s.starts_at)} – {hm(s.ends_at)}</div>
                    <div className="small dim">{s.label ? `${s.label} · ` : ''}{s.mine ? 'Your time' : s.capacity > 1 ? `${s.free} place${s.free === 1 ? '' : 's'} left` : 'Free'}</div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
