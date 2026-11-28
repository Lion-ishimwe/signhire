import { useEffect, useState } from 'react'
import { api, auth } from '../api.js'

// How the organisation recruits (set by Signhire when the organisation is created):
//   agency : it recruits for clients (an HR firm) - clients, their positions, their guests
//   own    : it hires for itself (a company, an NGO) - no clients on screen; its
//            positions sit under one silent client, the organisation itself
// Asked once per sign-in and shared by every screen.
let cache = null // { key, promise }
function load() {
  const key = auth.token || ''
  if (!cache || cache.key !== key) {
    cache = { key, promise: api('/careers/status').then((s) => ({ mode: s?.mode === 'own' ? 'own' : 'agency', ownClientId: s?.own_client_id || null })).catch(() => ({ mode: 'agency', ownClientId: null })) }
  }
  return cache.promise
}

export default function useHiringMode() {
  const [m, setM] = useState(null)
  useEffect(() => { let on = true; load().then((v) => { if (on) setM(v) }); return () => { on = false } }, [])
  return { ready: !!m, mode: m?.mode || 'agency', own: m?.mode === 'own', ownClientId: m?.ownClientId || null }
}
