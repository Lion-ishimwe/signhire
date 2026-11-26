import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.js'

// The interviewer's view of the AI assistant of one live interview: the
// transcript as it is written, and the latest suggestions (a provisional score
// per competency with its evidence, what the answer shows and lacks, and
// follow-up questions). Polled every few seconds while `active`.
const POLL_MS = 3000

export function useAssist(inviteId, active) {
  const [info, setInfo] = useState({ enabled: null, message: null, live: null, live_at: null, thinking: false, hearing: false, error: null })
  const [lines, setLines] = useState([])
  const after = useRef(0)

  useEffect(() => { after.current = 0; setLines([]) }, [inviteId])
  useEffect(() => {
    if (!active) return
    let stop = false, busy = false
    const tick = async () => {
      if (busy || stop) return
      busy = true
      try {
        const r = await api(`/interviews/invites/${inviteId}/assist?after=${after.current}`)
        if (stop) return
        if (r.transcript?.length) {
          after.current = r.transcript[r.transcript.length - 1].id
          setLines((prev) => { const seen = new Set(prev.map((l) => l.id)); return [...prev, ...r.transcript.filter((l) => !seen.has(l.id))].sort((a, b) => new Date(a.spoken_at) - new Date(b.spoken_at) || a.id - b.id) })
        }
        setInfo({ enabled: r.enabled, message: r.message, live: r.live, live_at: r.live_at, thinking: r.thinking, hearing: r.hearing, error: r.error })
      } catch { /* the next poll tries again */ } finally { busy = false }
    }
    tick()
    const t = setInterval(tick, POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [inviteId, active])

  // consecutive lines of one speaker read as one turn
  const turns = useMemo(() => {
    const out = []
    for (const l of lines) {
      const last = out[out.length - 1]
      const at = new Date(l.spoken_at).getTime()
      if (last && last.role === l.role && last.speaker === l.speaker && at - last.end < 20000) { last.body += ' ' + l.body; last.end = at; last.id = l.id }
      else out.push({ id: l.id, first: l.id, role: l.role, speaker: l.speaker, body: l.body, at, end: at })
    }
    return out
  }, [lines])

  return { ...info, lines, turns }
}

// The weighted score on the 1..5 scale, as the server computes it (unrated competencies are left out)
export function weighted(comps, scores) {
  const val = (c) => Number(scores?.[c.id] ?? scores?.[String(c.id)])
  const rated = comps.filter((c) => Number.isFinite(val(c)) && val(c) > 0)
  if (!rated.length) return { score: null, pct: null, rated: 0, of: comps.length }
  const w = (c) => (Number(c.weight) > 0 ? Number(c.weight) : 0)
  const sumW = rated.reduce((s, c) => s + w(c), 0)
  const score = sumW > 0 ? rated.reduce((s, c) => s + w(c) * val(c), 0) / sumW : rated.reduce((s, c) => s + val(c), 0) / rated.length
  return { score: Math.round(score * 10) / 10, pct: Math.round((score / 5) * 100), rated: rated.length, of: comps.length }
}
