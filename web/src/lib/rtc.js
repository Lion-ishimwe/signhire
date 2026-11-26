// WebRTC helpers shared by the exam and interview runners (candidate side)
// and the live wall. ICE servers come from the API: STUN always, plus the
// platform's TURN relay with short-lived credentials when it is configured.
import { api } from '../api.js'

const STUN_ONLY = [{ urls: 'stun:stun.l.google.com:19302' }]
let cached = null
let cachedAt = 0

export async function iceServers() {
  if (cached && Date.now() - cachedAt < 60 * 60_000) return cached
  try { cached = (await api('/rtc/ice')).iceServers || STUN_ONLY } catch { cached = STUN_ONLY }
  cachedAt = Date.now()
  return cached
}

// Vanilla ICE: wait for gathering so the SDP carries every candidate (max 3 s)
export function waitIceComplete(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()
    const check = () => {
      if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', check); resolve() }
    }
    pc.addEventListener('icegatheringstatechange', check)
    setTimeout(resolve, 3000)
  })
}

// Candidate side: answer one viewer's offer. The viewer offers receive-only
// video slots in a fixed order (camera first, then screen for exam spotlights);
// we attach our tracks to those slots. Tile mode is kept small and cheap.
export const MAX_WATCHERS = 6
export async function answerOffer({ pc, offerSdp, mode, camera, screen }) {
  if (import.meta.env.DEV) (window.__rtcPeers ||= []).push(pc) // dev-only: proof scripts read getStats()
  await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp })
  const slots = pc.getTransceivers()
  const feed = async (tr, track) => {
    if (!tr || !track) return
    await tr.sender.replaceTrack(track)
    tr.direction = 'sendonly'
  }
  await feed(slots[0], camera || null)
  if (mode !== 'tile') await feed(slots[1], screen || null)
  await pc.setLocalDescription(await pc.createAnswer())
  if (mode === 'tile' && slots[0]?.sender) {
    try {
      const p = slots[0].sender.getParameters()
      p.encodings = [{ ...(p.encodings?.[0] || {}), maxBitrate: 180_000, scaleResolutionDownBy: 2, maxFramerate: 10 }]
      await slots[0].sender.setParameters(p)
    } catch { /* older browsers: full size, still fine */ }
  }
  await waitIceComplete(pc)
  return pc.localDescription.sdp
}
