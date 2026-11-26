import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { auth } from '../api.js'

const IDLE_LIMIT_MS = 60 * 60 * 1000 // 1 hour of inactivity
const KEY = 'signhire_last_activity'

// Signs the user out after an hour without any interaction. Activity is
// tracked in localStorage so multiple tabs share the same idle clock.
export default function IdleLogout() {
  const navigate = useNavigate()

  useEffect(() => {
    if (!auth.token) return
    const touch = () => localStorage.setItem(KEY, String(Date.now()))
    touch()

    // passive + throttled activity tracking
    let last = 0
    const onActivity = () => {
      const now = Date.now()
      if (now - last > 15000) { last = now; touch() }
    }
    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart']
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }))

    const check = setInterval(() => {
      if (!auth.token) return
      const lastActive = Number(localStorage.getItem(KEY)) || Date.now()
      if (Date.now() - lastActive > IDLE_LIMIT_MS) {
        auth.logout()
        localStorage.removeItem(KEY)
        navigate('/login?expired=1', { replace: true })
      }
    }, 30000)

    return () => {
      clearInterval(check)
      events.forEach((e) => window.removeEventListener(e, onActivity))
    }
  }, [navigate])

  return null
}
