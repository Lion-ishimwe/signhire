import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'

// Captures a signature (or initials) and returns it as a PNG with a transparent
// background: drawn with the mouse or a finger, or typed in a handwriting style.
const W = 520, H = 180
const INK = '#06042E'

export default function SignaturePad({ title, hint, name = '', initialsMode = false, onDone, onCancel }) {
  const { t } = useI18n()
  const [mode, setMode] = useState('draw')
  const [typed, setTyped] = useState(initialsMode ? name.split(/\s+/).filter(Boolean).map((p) => p[0]).join('').toUpperCase().slice(0, 4) : name)
  const [empty, setEmpty] = useState(true)
  const canvas = useRef(null)
  const drawing = useRef(false)
  const last = useRef(null)

  const clear = () => { const c = canvas.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); setEmpty(true) }
  useEffect(() => {
    if (mode !== 'draw') return
    const c = canvas.current
    const ctx = c.getContext('2d')
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = INK; ctx.lineWidth = 3.2
    const at = (e) => { const r = c.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height } }
    const down = (e) => { e.preventDefault(); c.setPointerCapture(e.pointerId); drawing.current = true; last.current = at(e) }
    const move = (e) => {
      if (!drawing.current) return
      const p = at(e)
      ctx.beginPath(); ctx.moveTo(last.current.x, last.current.y); ctx.lineTo(p.x, p.y); ctx.stroke()
      last.current = p; setEmpty(false)
    }
    const up = () => { drawing.current = false }
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move)
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up)
    return () => { c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up) }
  }, [mode])

  // crop to the ink so the signature fills its box on the document
  function trimmed(src) {
    const ctx = src.getContext('2d')
    const { data, width, height } = ctx.getImageData(0, 0, src.width, src.height)
    let x0 = width, y0 = height, x1 = -1, y1 = -1
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
    if (x1 < 0) return null
    const pad = 6, w = x1 - x0 + 1 + pad * 2, h = y1 - y0 + 1 + pad * 2
    const out = document.createElement('canvas'); out.width = w; out.height = h
    out.getContext('2d').drawImage(src, x0 - pad, y0 - pad, w, h, 0, 0, w, h)
    return out.toDataURL('image/png')
  }
  function done() {
    let src = canvas.current
    if (mode === 'type') {
      src = document.createElement('canvas'); src.width = W * 2; src.height = H * 2
      const ctx = src.getContext('2d')
      ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'
      let size = 150
      do { ctx.font = `italic ${size}px "Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive`; size -= 6 } while (ctx.measureText(typed).width > src.width - 60 && size > 30)
      ctx.fillText(typed, src.width / 2, src.height / 2)
    }
    const png = trimmed(src)
    if (png) onDone(png)
  }
  const ready = mode === 'draw' ? !empty : typed.trim().length > 0

  return (
    <div className="modal-backdrop" style={{ zIndex: 95 }} onClick={onCancel}>
      <div className="card modal sigpad" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
          <h2>{title}</h2>
          <button type="button" className="dash-act-x" aria-label={t('close')} onClick={onCancel}><Icon name="x" size={16} /></button>
        </div>
        {hint && <div className="small dim" style={{ marginBottom: 10 }}>{hint}</div>}
        <div className="dash-seg" style={{ marginBottom: 12 }}>
          <button type="button" className={mode === 'draw' ? 'on' : ''} onClick={() => setMode('draw')}>{t('sig_draw')}</button>
          <button type="button" className={mode === 'type' ? 'on' : ''} onClick={() => setMode('type')}>{t('sig_type')}</button>
        </div>
        {mode === 'draw' ? (
          <div className="sigpad-area">
            <canvas ref={canvas} width={W * 2} height={H * 2} aria-label={t('sig_draw_here')} />
            {empty && <span className="sigpad-hint">{t('sig_draw_here')}</span>}
          </div>
        ) : (
          <>
            <input value={typed} onChange={(e) => setTyped(e.target.value.slice(0, initialsMode ? 5 : 60))} autoFocus aria-label={t('sig_type')} />
            <div className="sigpad-area sigpad-typed"><span>{typed || ' '}</span></div>
          </>
        )}
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
          {mode === 'draw' ? <button type="button" className="btn ghost sm" onClick={clear} disabled={empty}>{t('sig_clear')}</button> : <span />}
          <div className="row">
            <button type="button" className="btn ghost" onClick={onCancel}>{t('cancel')}</button>
            <button type="button" className="btn" onClick={done} disabled={!ready}>{t('sig_use')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
