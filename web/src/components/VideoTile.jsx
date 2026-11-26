import { useEffect, useRef } from 'react'
import Icon from './icons.jsx'

// One participant of a live interview room. The <video> stays mounted even
// when the camera is off so the audio keeps playing; an avatar covers it.
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'

export default function VideoTile({ stream, name, label, muted = false, mirror = false, cam = true, mic = true, big = false, placeholder }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.srcObject !== (stream || null)) { el.srcObject = stream || null; if (stream) el.play?.().catch(() => {}) }
  }, [stream])
  const showVideo = !!stream && cam
  return (
    <div className={`vtile${big ? ' big' : ''}`}>
      <video ref={ref} autoPlay playsInline muted={muted} style={{ transform: mirror ? 'scaleX(-1)' : undefined, visibility: showVideo ? 'visible' : 'hidden' }} />
      {!showVideo && (
        <div className="vtile-off">
          {stream ? <span className="vtile-avatar">{initials(name)}</span> : <span className="vtile-wait">{placeholder || 'Connecting…'}</span>}
        </div>
      )}
      <div className="vtile-name">
        {!mic && <span className="vtile-muted" title="Microphone off"><Icon name="x" size={11} /></span>}
        <span>{name}</span>{label && <span className="vtile-label"> · {label}</span>}
      </div>
    </div>
  )
}
