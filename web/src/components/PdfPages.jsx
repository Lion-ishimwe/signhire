import { useEffect, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// The address carries a marker so that browsers which stored an earlier copy served with the
// wrong file type (and told to keep it for a month) fetch it again.
pdfjs.GlobalWorkerOptions.workerSrc = `${workerUrl}${workerUrl.includes('?') ? '&' : '?'}t=js`

// Shows a PDF page by page. Each page gets a layer on top of it (children of
// renderLayer) whose coordinates are fractions of the page: x 0..1 from the
// left, y 0..1 from the top. That is how signature fields are placed and shown.
//
//   <PdfPages url="/api/…/file" headers={{ … }} renderLayer={(pageNo) => …} onPageClick={(pageNo, {x, y}) => …} />
function Page({ pdf, no, width, renderLayer, onPageClick }) {
  const canvas = useRef(null)
  const [size, setSize] = useState(null)
  useEffect(() => {
    let task = null, alive = true
    pdf.getPage(no).then((page) => {
      if (!alive) return
      const base = page.getViewport({ scale: 1 })
      const scale = width / base.width
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      const vp = page.getViewport({ scale: scale * ratio })
      const c = canvas.current
      if (!c) return
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height)
      setSize({ w: width, h: Math.round(base.height * scale) })
      task = page.render({ canvasContext: c.getContext('2d'), viewport: vp })
      task.promise.catch(() => { /* a newer render replaced this one */ })
    })
    return () => { alive = false; if (task) task.cancel() }
  }, [pdf, no, width])
  const click = (e) => {
    if (!onPageClick || e.target !== e.currentTarget) return
    const r = e.currentTarget.getBoundingClientRect()
    onPageClick(no, { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height })
  }
  return (
    <div className="pdf-page" data-page={no} style={{ width, height: size?.h || Math.round(width * 1.414) }}>
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} />
      <div className="pdf-layer" onClick={click}>{renderLayer ? renderLayer(no) : null}</div>
      <span className="pdf-page-no">{no}</span>
    </div>
  )
}

export default function PdfPages({ url, headers, renderLayer, onPageClick, maxWidth = 860, onLoaded }) {
  const wrap = useRef(null)
  const [pdf, setPdf] = useState(null)
  const [error, setError] = useState('')
  const [width, setWidth] = useState(0)

  useEffect(() => {
    let alive = true, doc = null
    setPdf(null); setError('')
    const task = pdfjs.getDocument({ url, httpHeaders: headers || {}, withCredentials: false })
    task.promise.then((d) => { doc = d; if (alive) { setPdf(d); onLoaded?.(d.numPages) } else d.destroy() })
      .catch((e) => { if (alive) setError(e?.message || 'The document could not be opened') })
    return () => { alive = false; if (doc) doc.destroy(); else task.destroy?.() }
    // headers are part of the request: a new session reloads the file
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, JSON.stringify(headers || {})])

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const fit = () => setWidth(Math.max(280, Math.min(maxWidth, Math.floor(el.clientWidth))))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [maxWidth])

  return (
    <div className="pdf-pages" ref={wrap}>
      {error && <div className="error-text">{error}</div>}
      {!error && !pdf && <div className="dim" style={{ padding: 24 }}>…</div>}
      {pdf && width > 0 && Array.from({ length: pdf.numPages }, (_, i) => (
        <Page key={i + 1} pdf={pdf} no={i + 1} width={width} renderLayer={renderLayer} onPageClick={onPageClick} />
      ))}
    </div>
  )
}
