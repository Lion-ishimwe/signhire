import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'

// Admin notification bell. Platform broadcasts from the superadmins land here:
// unread ones pop up as a modal the admin closes after reading, and the full
// history stays available under the bell.
//
// Each message pops up only once: closing the popup marks it read on the
// server AND remembers the ids locally, so it never reappears — even if the
// mark-read request is lost mid-flight.
const DISMISSED_KEY = 'signhire_dismissed_broadcasts'
const readDismissed = () => {
  try { return JSON.parse(localStorage.getItem(DISMISSED_KEY)) || [] } catch { return [] }
}
const saveDismissed = (ids) => localStorage.setItem(DISMISSED_KEY, JSON.stringify([...new Set(ids)].slice(-100)))

export default function NotificationBell() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [open, setOpen] = useState(false)
  const [popup, setPopup] = useState(null)
  const shownIds = useRef(new Set()) // already popped this session

  const load = async () => {
    try {
      const rows = await api('/company/notifications')
      setItems(rows)
      const dismissed = readDismissed()
      setPopup((current) => {
        if (current) return current // never stack onto an open popup
        const fresh = rows.filter((n) => !n.is_read && !dismissed.includes(n.id) && !shownIds.current.has(n.id))
        if (!fresh.length) return null
        fresh.forEach((n) => shownIds.current.add(n.id))
        return fresh
      })
    } catch { /* the bell is non-critical — never block the page on it */ }
  }

  useEffect(() => {
    load()
    const timer = setInterval(load, 60000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', onKey) }
  }, [open])

  const unread = items.filter((n) => !n.is_read).length

  async function markRead(ids) {
    if (!ids.length) return
    saveDismissed([...readDismissed(), ...ids]) // local fallback so it can never pop again
    setItems((list) => list.map((n) => (ids.includes(n.id) ? { ...n, is_read: true } : n)))
    try { await api.post('/company/notifications/read', { ids }) } catch { /* dismissed locally regardless */ }
  }

  function closePopup() {
    const ids = popup.map((n) => n.id)
    setPopup(null)
    markRead(ids)
  }

  // A notice that points somewhere (e.g. a submitted assessment's report)
  function openLink(n) {
    markRead([n.id])
    setPopup(null)
    setOpen(false)
    navigate(n.link)
  }

  return (
    <div className="notif-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="topbar-btn" title={t('notifications')} aria-label={t('notifications')}
        onClick={() => setOpen((o) => !o)}>
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="notif-badge">{unread > 9 ? '9+' : unread}</span>}
      </button>

      {open && (
        <div className="notif-panel">
          <div className="row" style={{ justifyContent: 'space-between', padding: '10px 14px' }}>
            <strong className="small">{t('notifications')}</strong>
            {unread > 0 && (
              <button className="btn ghost sm" onClick={() => markRead(items.filter((n) => !n.is_read).map((n) => n.id))}>
                {t('mark_all_read')}
              </button>
            )}
          </div>
          <div className="notif-list">
            {items.length === 0 && <div className="dim small" style={{ padding: '14px' }}>{t('no_notifications')}</div>}
            {items.map((n) => (
              <div key={n.id} className={`notif-item${n.is_read ? '' : ' unread'}`}
                onClick={() => !n.is_read && markRead([n.id])}>
                <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <strong className="small">{n.subject}</strong>
                  {!n.is_read && <span className="notif-dot" />}
                </div>
                <div className="small" style={{ whiteSpace: 'pre-wrap', margin: '4px 0' }}>{n.body}</div>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div className="small dim mono">{new Date(n.created_at).toLocaleString()}</div>
                  {n.link && <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); openLink(n) }}>{t('open')}</button>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {popup && (
        <div className="modal-backdrop" style={{ zIndex: 80 }}>
          <div className="card modal" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ gap: 8, marginBottom: 10 }}>
              <Icon name="bell" size={18} />
              <h2>{t('notifications')}</h2>
            </div>
            <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
              {popup.map((n) => (
                <div key={n.id} style={{ marginBottom: 14 }}>
                  <strong>{n.subject}</strong>
                  <div className="small" style={{ whiteSpace: 'pre-wrap', margin: '4px 0' }}>{n.body}</div>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div className="small dim mono">{new Date(n.created_at).toLocaleString()}</div>
                    {n.link && <button className="btn ghost sm" onClick={() => openLink(n)}>{t('open')}</button>}
                  </div>
                </div>
              ))}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6 }}>
              <button className="btn" onClick={closePopup}>{t('close')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
