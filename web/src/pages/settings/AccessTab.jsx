import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'

// Settings > Access (admins): company-wide integrity rules for every exam.
// The two camera rules only apply while the camera is mandatory.
// One rule row. Declared at module level so React keeps the inputs mounted between renders.
function Row({ checked, onChange, disabled, title, children }) {
  return (
    <label className="row" style={{ gap: 12, alignItems: 'flex-start', padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 10, marginBottom: 10, opacity: disabled ? 0.55 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}>
      <input type="checkbox" style={{ width: 16, marginTop: 3 }} checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span style={{ flex: 1 }}>
        <strong>{title}</strong>
        {children}
      </span>
    </label>
  )
}

export default function AccessTab() {
  const [s, setS] = useState(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api('/company/access').then(setS).catch((e) => setError(e.message)) }, [])
  if (!s) return <div className="dim">…</div>
  const cam = s.exam_camera_required
  const save = async () => {
    setBusy(true); setError(''); setSaved('')
    try { const r = await api.put('/company/access', s); setS(r); setSaved('Saved. Applies to every exam sitting that starts from now on.') } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="grid" style={{ gap: 16, maxWidth: 900 }}>
      <div className="card">
        <h2 style={{ marginTop: 0, marginBottom: 12 }}>Exam access rules</h2>
        <Row checked={s.exam_dq_tab_switch} onChange={(v) => setS({ ...s, exam_dq_tab_switch: v })}
          title="Leaving the exam tab disqualifies immediately" />
        <Row checked={cam} onChange={(v) => setS({ ...s, exam_camera_required: v, ...(v ? {} : { exam_dq_multiple_faces: false, exam_dq_face_missing_limit: null }) })}
          title="Camera is mandatory" />
        <Row checked={s.exam_dq_multiple_faces} disabled={!cam} onChange={(v) => setS({ ...s, exam_dq_multiple_faces: v })}
          title="A second person in view disqualifies immediately" />
        <Row checked={!!s.exam_dq_face_missing_limit} disabled={!cam} onChange={(v) => setS({ ...s, exam_dq_face_missing_limit: v ? 3 : null })}
          title="Disqualify when the camera cannot identify the candidate's face">
          {!!s.exam_dq_face_missing_limit && (
            <div className="row small" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
              Disqualify after
              <input type="number" min="1" max="20" style={{ width: 70 }} value={s.exam_dq_face_missing_limit} onChange={(e) => setS({ ...s, exam_dq_face_missing_limit: Number(e.target.value) || 1 })} onClick={(e) => e.preventDefault()} />
              warnings
            </div>
          )}
        </Row>
        {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
        {saved && <div className="small" style={{ color: 'var(--success)', marginBottom: 8 }}><Icon name="check" size={14} /> {saved}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save rules'}</button>
        </div>
      </div>
    </div>
  )
}
