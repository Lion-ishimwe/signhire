import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from './icons.jsx'

// Messages from staff to a candidate who is sitting an exam or an interview.
// The runner feeds `push(list)` with whatever its heartbeat brought back; one
// pop-up shows at a time with an OK button and closes by itself after 15 s.
// Everything received stays behind a small bell so it can be reread.
//
//   const msgs = useLiveMessages({ ack: (id, ok) => api.post(...), load: () => api(...) })
//   ... in the heartbeat: if (r.messages?.length) msgs.push(r.messages)
//   ... in the JSX: {msgs.element}
const AUTO_CLOSE_MS = 15000

export function useLiveMessages({ ack, load } = {}) {
  const [queue, setQueue] = useState([])      // waiting to be shown
  const [history, setHistory] = useState([])  // everything received this session
  const [open, setOpen] = useState(false)     // bell panel
  const [unread, setUnread] = useState(0)
  const seen = useRef(new Set())

  useEffect(() => {
    if (!load) return
    load().then((list) => {
      if (!Array.isArray(list)) return
      list.forEach((m) => seen.current.add(m.id))
      setHistory(list.map((m) => ({ ...m, state: m.state || 'shown' })))
    }).catch(() => {})
  }, [load])

  const push = useCallback((list) => {
    const fresh = (list || []).filter((m) => m && !seen.current.has(m.id))
    if (!fresh.length) return
    fresh.forEach((m) => seen.current.add(m.id))
    setQueue((q) => [...q, ...fresh])
    setHistory((h) => [...h, ...fresh.map((m) => ({ ...m, state: 'shown' }))])
    setUnread((n) => n + fresh.length)
  }, [])

  const settle = useCallback((id, ok) => {
    setQueue((q) => q.filter((m) => m.id !== id))
    setHistory((h) => h.map((m) => (m.id === id ? { ...m, state: ok ? 'ok' : 'dismissed' } : m)))
    if (ack) Promise.resolve(ack(id, ok)).catch(() => {})
  }, [ack])

  const element = (
    <>
      {queue.length > 0 && <Popup key={queue[0].id} message={queue[0]} pending={queue.length - 1} onClose={settle} />}
      {history.length > 0 && (
        <div className="lm-bell-wrap">
          {open && (
            <div className="lm-panel">
              <div className="lm-panel-head"><strong>Messages from staff</strong><button type="button" className="lm-x" onClick={() => setOpen(false)}>✕</button></div>
              {[...history].reverse().map((m) => (
                <div key={m.id} className="lm-item">
                  <div className="lm-item-body">{m.body}</div>
                  <div className="lm-item-meta">{m.from || 'Invigilator'} · {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{m.state === 'ok' ? ' · ✓ OK' : ''}</div>
                </div>
              ))}
            </div>
          )}
          <button type="button" className="lm-bell" title="Messages from staff" onClick={() => { setOpen((o) => !o); setUnread(0) }}>
            <Icon name="bell" size={14} />{unread > 0 && <span className="lm-badge">{unread}</span>}
          </button>
        </div>
      )}
      <style>{CSS}</style>
    </>
  )
  return { push, element, history }
}

function Popup({ message, pending, onClose }) {
  const [left, setLeft] = useState(AUTO_CLOSE_MS / 1000)
  useEffect(() => {
    const t0 = Date.now()
    const t = setInterval(() => {
      const remaining = AUTO_CLOSE_MS - (Date.now() - t0)
      if (remaining <= 0) { clearInterval(t); onClose(message.id, false) } else setLeft(Math.ceil(remaining / 1000))
    }, 250)
    return () => clearInterval(t)
  }, [message.id, onClose])
  return (
    <div className="lm-backdrop" role="dialog" aria-live="assertive">
      <div className="lm-card">
        <div className="lm-from">✉ Message from {message.from || 'the invigilator'}</div>
        <div className="lm-body">{message.body}</div>
        <div className="lm-foot">
          <span className="lm-timer">Closes in {left} s{pending > 0 ? ` · ${pending} more` : ''}</span>
          <button type="button" className="lm-ok" autoFocus onClick={() => onClose(message.id, true)}>OK</button>
        </div>
      </div>
    </div>
  )
}

const CSS = `
.lm-backdrop{position:fixed;inset:0;z-index:100;background:rgba(15,18,32,.45);display:grid;place-items:center;padding:20px}
.lm-card{background:#fff;color:#1f2430;border-radius:16px;padding:20px 22px;max-width:520px;width:100%;box-shadow:0 24px 60px rgba(0,0,0,.35);border-top:5px solid var(--accent,#0055FF)}
:root[data-theme=dark] .lm-card{background:#161a2b;color:#e8ebf2}
.lm-from{font-size:12px;letter-spacing:.06em;text-transform:uppercase;opacity:.6;margin-bottom:8px}
.lm-body{font-size:18px;line-height:1.4;white-space:pre-wrap;word-break:break-word}
.lm-foot{display:flex;justify-content:space-between;align-items:center;margin-top:16px;gap:12px}
.lm-timer{font-size:12px;opacity:.55;font-variant-numeric:tabular-nums}
.lm-ok{background:var(--accent,#0055FF);color:#fff;border:0;border-radius:10px;padding:10px 28px;font-size:15px;font-weight:700;cursor:pointer}
.lm-bell-wrap{position:fixed;left:16px;bottom:16px;z-index:90;display:flex;flex-direction:column;align-items:flex-start;gap:8px}
.lm-bell{position:relative;width:44px;height:44px;border-radius:50%;border:1px solid rgba(120,130,160,.35);background:#fff;font-size:20px;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.18)}
:root[data-theme=dark] .lm-bell{background:#161a2b}
.lm-badge{position:absolute;top:-4px;right:-4px;background:var(--accent,#0055FF);color:#fff;border-radius:999px;font-size:11px;font-weight:700;min-width:18px;height:18px;line-height:18px;padding:0 5px}
.lm-panel{width:320px;max-height:60vh;overflow:auto;background:#fff;color:#1f2430;border-radius:12px;box-shadow:0 12px 36px rgba(0,0,0,.25);border:1px solid rgba(120,130,160,.25)}
:root[data-theme=dark] .lm-panel{background:#161a2b;color:#e8ebf2}
.lm-panel-head{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid rgba(120,130,160,.2)}
.lm-x{background:none;border:0;cursor:pointer;font-size:14px;color:inherit;opacity:.7}
.lm-item{padding:10px 12px;border-bottom:1px solid rgba(120,130,160,.15)}
.lm-item-body{font-size:14px;white-space:pre-wrap;word-break:break-word}
.lm-item-meta{font-size:11px;opacity:.55;margin-top:4px}
`
