import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'

// A short confirmation shown whenever a change has been saved anywhere in the
// app. api.js announces every successful change (see announceSaved there); this
// shows it for two seconds at most, then it goes away by itself.
const SHOW_MS = 2000

export default function SavedToast() {
  const { t } = useI18n()
  const [toast, setToast] = useState(null) // { kind, n } — n restarts the animation for a second save
  const timer = useRef(null)

  useEffect(() => {
    const show = (e) => {
      clearTimeout(timer.current)
      setToast((prev) => ({ kind: e.detail?.kind || 'saved', n: (prev?.n || 0) + 1 }))
      timer.current = setTimeout(() => setToast(null), SHOW_MS)
    }
    window.addEventListener('signhire:saved', show)
    return () => { window.removeEventListener('signhire:saved', show); clearTimeout(timer.current) }
  }, [])

  if (!toast) return null
  return (
    <div className="saved-toast" key={toast.n} role="status" aria-live="polite">
      <span><Icon name="check" size={14} /></span>
      {t(`toast_${toast.kind}`)}
    </div>
  )
}
