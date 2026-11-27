import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'

// Captures a signature (or initials) and returns it as a PNG with a transparent
// background: drawn with the mouse or a finger, typed in a handwriting style, or
// uploaded as a picture (a photo or scan of a signature on paper).
const W = 520, H = 180
const INK = '#06042E'
const MAX_UPLOAD = 8 * 1024 * 1024 // a phone photo fits; it is reduced before it is used
const MAX_CHARS = 380_000 // what the server accepts for one signature image

export default function SignaturePad({ title, hint, name = '', initialsMode = false, onDone, onCancel }) {
  const { t } = useI18n()
  const [mode, setMode] = useState('draw')
  const [typed, setTyped] = useState(initialsMode ? name.split(/\s+/).filter(Boolean).map((p) => p[0]).join('').toUpperCase().slice(0, 4) : name)
  const [empty, setEmpty] = useState(true)
  const canvas = useRef(null)
  const drawing = useRef(false)
  const last = useRef(null)
  const fileInput = useRef(null)
  const [picture, setPicture] = useState(null) // canvas holding the uploaded signature, background removed
  const [preview, setPreview] = useState('')
  const [problem, setProblem] = useState('')

  // An uploaded picture is usually dark ink on white paper: the paper becomes
  // transparent so only the ink is placed on the document.
  function loadPicture(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    setProblem('')
    if (!file) return
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setProblem(t('sig_upload_type'))
    if (file.size > MAX_UPLOAD) return setProblem(t('sig_upload_big'))
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onerror = () => { URL.revokeObjectURL(url); setProblem(t('sig_upload_type')) }
    img.onload = () => {
      URL.revokeObjectURL(url)
      const k = Math.min(1, 900 / img.width, 400 / img.height)
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k))
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0, c.width, c.height)
      const px = ctx.getImageData(0, 0, c.width, c.height)
      const d = px.data
      let ink = 0
      for (let i = 0; i < d.length; i += 4) {
        const light = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 // 0 dark .. 255 white
        if (d[i + 3] < 16 || light > 200) d[i + 3] = 0 // paper
        else { d[i + 3] = Math.min(255, Math.round((255 - light) * 1.9) + 60); ink++ }
      }
      if (ink < 40) return setProblem(t('sig_upload_empty'))
      ctx.putImageData(px, 0, 0)
      setPicture(c); setPreview(c.toDataURL('image/png'))
    }
    img.src = url
  }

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
    if (mode === 'upload') src = picture
    let png = src && trimmed(src)
    // keep the image within what the server accepts: shrink it until it fits
    for (let k = 0.8; png && png.length > MAX_CHARS && k > 0.2; k -= 0.15) {
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(src.width * k)); c.height = Math.max(1, Math.round(src.height * k))
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height)
      png = trimmed(c)
    }
    if (png) onDone(png)
  }
  const ready = mode === 'draw' ? !empty : mode === 'type' ? typed.trim().length > 0 : !!picture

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
          <button type="button" className={mode === 'upload' ? 'on' : ''} onClick={() => setMode('upload')}>{t('sig_upload')}</button>
        </div>
        {mode === 'draw' ? (
          <div className="sigpad-area">
            <canvas ref={canvas} width={W * 2} height={H * 2} aria-label={t('sig_draw_here')} />
            {empty && <span className="sigpad-hint">{t('sig_draw_here')}</span>}
          </div>
        ) : mode === 'type' ? (
          <>
            <input value={typed} onChange={(e) => setTyped(e.target.value.slice(0, initialsMode ? 5 : 60))} autoFocus aria-label={t('sig_type')} />
            <div className="sigpad-area sigpad-typed"><span>{typed || ' '}</span></div>
          </>
        ) : (
          <>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={loadPicture} />
            <button type="button" className={`sigpad-area sigpad-drop${preview ? ' has' : ''}`} onClick={() => fileInput.current?.click()}>
              {preview ? <img src={preview} alt={title} /> : (
                <span className="sigpad-drop-hint"><Icon name="upload" size={22} /><strong>{t('sig_upload_choose')}</strong><small>{t('sig_upload_hint')}</small></span>
              )}
            </button>
            {problem && <div className="error-text">{problem}</div>}
          </>
        )}
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
          {mode === 'draw' ? <button type="button" className="btn ghost sm" onClick={clear} disabled={empty}>{t('sig_clear')}</button>
            : mode === 'upload' && preview ? <button type="button" className="btn ghost sm" onClick={() => fileInput.current?.click()}>{t('sig_upload_other')}</button> : <span />}
          <div className="row">
            <button type="button" className="btn ghost" onClick={onCancel}>{t('cancel')}</button>
            <button type="button" className="btn" onClick={done} disabled={!ready}>{t('sig_use')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
