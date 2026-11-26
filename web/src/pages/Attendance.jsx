import { useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { api } from '../api.js'
import SearchSelect from '../components/SearchSelect.jsx'
import { useI18n } from '../i18n.jsx'
import Icon from '../components/icons.jsx'

const actionLabel = (t, action) => ({
  checked_in: { text: t('checked_in'), cls: 'green' },
  already_checked_in: { text: t('already_checked_in'), cls: 'blue' },
  checked_out: { text: t('checked_out'), cls: 'green' },
  already_checked_out: { text: t('already_checked_out'), cls: 'blue' },
  not_checked_in: { text: t('not_checked_in'), cls: 'amber' },
}[action])

export default function Attendance() {
  const { t } = useI18n()
  const [mode, setMode] = useState('in') // 'in' | 'out'
  const [code, setCode] = useState('')
  const [result, setResult] = useState(null) // scan result modal
  const [error, setError] = useState('')
  const [exams, setExams] = useState([])
  const [sheetExam, setSheetExam] = useState('')
  const [sheet, setSheet] = useState(null)
  const [search, setSearch] = useState('')
  const [rowFilter, setRowFilter] = useState('all') // all | in | not_in | out
  const [scanning, setScanning] = useState(false)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const scanTimer = useRef(null)
  const modeRef = useRef(mode)
  const lastScan = useRef({ code: '', at: 0 })
  const autoClose = useRef(null)

  useEffect(() => { modeRef.current = mode }, [mode])

  useEffect(() => {
    api('/exams').then((rows) => {
      const published = rows.filter((x) => x.status === 'published')
      setExams(published)
      if (published.length) setSheetExam(String(published[0].id))
    }).catch(() => {})
    return () => { stopScan(); clearTimeout(autoClose.current) }
  }, [])

  useEffect(() => {
    if (!sheetExam) return setSheet(null)
    api(`/attendance/exams/${sheetExam}`).then(setSheet).catch((e) => setError(e.message))
  }, [sheetExam, result])

  // Scan → the server records automatically (or refuses when no exam is assigned)
  async function processScan(value, { fromCamera = false } = {}) {
    const v = value?.trim()
    if (!v) return
    setError('')
    try {
      const r = await api.post('/attendance/scan', { code: v, direction: modeRef.current })
      setResult(r)
      clearTimeout(autoClose.current)
      if (fromCamera) {
        // door-flow: keep the queue moving — close the modal and keep scanning
        autoClose.current = setTimeout(() => setResult(null), 4500)
      }
    } catch (err) {
      setError(err.message)
    }
  }

  async function startScan() {
    setError(''); setResult(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      })
      streamRef.current = stream
      videoRef.current.srcObject = stream
      await videoRef.current.play()
      setScanning(true)
      scanTimer.current = setInterval(() => {
        const video = videoRef.current
        if (!video || video.readyState < 2) return
        if (!canvasRef.current) canvasRef.current = document.createElement('canvas')
        const canvas = canvasRef.current
        const scale = Math.min(1, 640 / (video.videoWidth || 640))
        canvas.width = Math.round((video.videoWidth || 640) * scale)
        canvas.height = Math.round((video.videoHeight || 480) * scale)
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
        if (found?.data) {
          // ignore repeat reads of the same card for 5 seconds
          const now = Date.now()
          if (found.data === lastScan.current.code && now - lastScan.current.at < 5000) return
          lastScan.current = { code: found.data, at: now }
          setCode(found.data)
          processScan(found.data, { fromCamera: true })
        }
      }, 250)
    } catch {
      setError(t('camera_unavailable'))
    }
  }

  function stopScan() {
    clearInterval(scanTimer.current)
    streamRef.current?.getTracks().forEach((tr) => tr.stop())
    streamRef.current = null
    setScanning(false)
  }

  const checkedIn = sheet ? sheet.rows.filter((r) => r.checkin_at).length : 0
  const checkedOut = sheet ? sheet.rows.filter((r) => r.checkout_at).length : 0
  const needle = search.trim().toLowerCase()
  const shownRows = (sheet?.rows || []).filter((r) => {
    if (rowFilter === 'in' && !r.checkin_at) return false
    if (rowFilter === 'not_in' && r.checkin_at) return false
    if (rowFilter === 'out' && !r.checkout_at) return false
    if (!needle) return true
    return (r.name || '').toLowerCase().includes(needle) || (r.email || '').toLowerCase().includes(needle) || (r.candidate_no || '').toLowerCase().includes(needle)
  })

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('attendance')}</h1>
          <div className="dim small">{t('attendance_hint')}</div>
        </div>
        <div className="row">
          <button className={`btn sm ${mode === 'in' ? 'success' : 'ghost'}`} onClick={() => setMode('in')}>
            ✓ {t('check_in')} {t('mode')}
          </button>
          <button className={`btn sm ${mode === 'out' ? '' : 'ghost'}`}
            style={mode === 'out' ? { background: 'var(--warn)' } : {}}
            onClick={() => setMode('out')}>
            ↩ {t('check_out')} {t('mode')}
          </button>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h2>{t('scan_station')}</h2>
            <span className={`badge ${mode === 'in' ? 'green' : 'amber'}`}>
              {mode === 'in' ? t('recording_checkins') : t('recording_checkouts')}
            </span>
          </div>

          <div className="scan-area" style={{ marginBottom: 12 }}>
            <video ref={videoRef} muted playsInline style={{ display: scanning ? 'block' : 'none' }} />
            {scanning
              ? <div className="scan-frame" />
              : (
                <div className="scan-idle">
                  <span className="glyph"><Icon name="check-square" size={16} /></span>
                  {t('point_camera')}
                  <div style={{ marginTop: 14 }}>
                    <button className="btn" onClick={startScan}>{t('start_camera')}</button>
                  </div>
                </div>
              )}
          </div>
          {scanning && (
            <div style={{ textAlign: 'center', marginBottom: 12 }}>
              <button className="btn ghost sm" onClick={stopScan}>{t('stop_camera')}</button>
            </div>
          )}

          <form className="row" onSubmit={(e) => { e.preventDefault(); processScan(code) }}>
            <input className="mono" placeholder={t('type_code_placeholder')} value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="btn ghost">{mode === 'in' ? t('check_in') : t('check_out')}</button>
          </form>
        </div>

        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <h2>{t('attendance_sheet')}</h2>
            <SearchSelect
              options={exams.map((x) => ({ value: String(x.id), label: `${x.code} — ${x.title}` }))}
              value={sheetExam}
              onChange={setSheetExam}
              placeholder={exams.length ? t('select_exam_search') : t('no_published_exams')}
              width={260}
            />
          </div>
          {sheet && (
            <>
              <div className="row" style={{ marginBottom: 14 }}>
                <div className="mini-stat"><div className="v">{sheet.rows.length}</div><div className="l">{t('assigned')}</div></div>
                <div className="mini-stat"><div className="v" style={{ color: 'var(--success)' }}>{checkedIn}</div><div className="l">{t('checked_in')}</div></div>
                <div className="mini-stat"><div className="v">{checkedOut}</div><div className="l">{t('checked_out')}</div></div>
              </div>
              <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
                <input placeholder={t('search_candidates')} value={search} onChange={(e) => setSearch(e.target.value)} style={{ flex: '1 1 220px', minWidth: 180 }} />
                <select value={rowFilter} onChange={(e) => setRowFilter(e.target.value)} style={{ width: 'auto' }}>
                  <option value="all">{t('all_statuses')}</option>
                  <option value="in">{t('checked_in')}</option>
                  <option value="not_in">{t('filter_not_checked_in')}</option>
                  <option value="out">{t('checked_out')}</option>
                </select>
                {(needle || rowFilter !== 'all') && <span className="small dim mono">{shownRows.length} / {sheet.rows.length}</span>}
              </div>
              <table>
                <thead><tr><th>{t('candidate')}</th><th>№</th><th>{t('col_in')}</th><th>{t('col_out')}</th><th>{t('attempt')}</th></tr></thead>
                <tbody>
                  {shownRows.map((r) => (
                    <tr key={r.candidate_id}>
                      <td>{r.name || r.email}</td>
                      <td className="mono small">{r.candidate_no}</td>
                      <td className="small">{r.checkin_at
                        ? <span style={{ color: 'var(--success)' }}>{new Date(r.checkin_at).toLocaleTimeString()}</span>
                        : ''}</td>
                      <td className="small">{r.checkout_at ? new Date(r.checkout_at).toLocaleTimeString() : ''}</td>
                      <td>{r.attempt_status
                        ? <span className={`badge ${['submitted', 'marked'].includes(r.attempt_status) ? 'green' : 'amber'}`}>{t('status_' + r.attempt_status)}</span>
                        : ''}</td>
                    </tr>
                  ))}
                  {sheet.rows.length === 0 && <tr><td colSpan="5" className="dim">{t('no_candidates_for_exam')}</td></tr>}
                  {sheet.rows.length > 0 && shownRows.length === 0 && <tr><td colSpan="5" className="dim">{t('no_match_found')}</td></tr>}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>

      {result && (
        <div className="modal-backdrop" onClick={() => { clearTimeout(autoClose.current); setResult(null) }}>
          <div className="card modal" style={{ width: 470 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{
                color: result.recorded ? 'var(--success)'
                  : result.exams.length === 0 ? 'var(--error)' : 'var(--accent)',
              }}>
                {result.recorded
                  ? (result.direction === 'in' ? `✓ ${t('checked_in')}` : `✓ ${t('checked_out')}`)
                  : result.exams.length === 0 ? `✕ ${t('not_recorded')}`
                  : `ℹ ${t('already_recorded')}`}
              </h2>
              <button className="btn ghost sm" onClick={() => { clearTimeout(autoClose.current); setResult(null) }}>✕</button>
            </div>

            <div className="candidate-strip" style={{ marginBottom: 12 }}>
              {result.candidate.photo
                ? <img src={result.candidate.photo} alt="" style={{ width: 84, height: 84 }} />
                : <div className="no-photo" style={{ width: 84, height: 84 }}>{t('no_photo')}</div>}
              <div>
                <div style={{ fontWeight: 700, fontSize: 17 }}>{result.candidate.name}</div>
                <div className="mono small dim">{result.candidate.candidate_no}</div>
                <div className="small" style={{ marginTop: 4 }}>
                  <span className="dim">{t('id_number')}:</span>{' '}
                  <span className="mono">{result.candidate.id_number}</span>
                </div>
              </div>
            </div>

            {result.exams.length === 0 ? (
              <div className="card" style={{ background: 'var(--bg)', borderColor: 'var(--error)', textAlign: 'center' }}>
                <strong style={{ color: 'var(--error)' }}>
                  {result.direction === 'out' ? t('nothing_to_check_out') : t('no_exam_for_candidate')}
                </strong>
                <div className="small dim" style={{ marginTop: 4 }}>{result.message}</div>
              </div>
            ) : (
              <div>
                <div className="stat-label" style={{ marginBottom: 6 }}>{t('assigned_exams')}</div>
                {result.exams.map((x) => {
                  const a = actionLabel(t, x.action) || { text: x.action, cls: 'gray' }
                  return (
                    <div className="list-item" key={x.code}>
                      <span><span className="mono">{x.code}</span> {x.title}</span>
                      <span className={`badge ${a.cls}`}>
                        {a.text}{x.at ? ` · ${new Date(x.at).toLocaleTimeString()}` : ''}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
