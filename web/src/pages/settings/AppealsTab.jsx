import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'

// Settings > Appeals (admins): the company's appeal form and the AI hint switch.
const TYPES = [['text', 'Short answer'], ['longtext', 'Long answer'], ['choice', 'Choice']]

export default function AppealsTab() {
  const confirm = useConfirm()
  const [form, setForm] = useState(null)
  const [settings, setSettings] = useState(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  useEffect(() => {
    api('/appeals/form').then(setForm).catch((e) => setError(e.message))
    api('/appeals/settings').then(setSettings).catch(() => {})
  }, [])
  if (!form) return <div className="dim">…</div>
  const fields = form.fields
  const setField = (i, patch) => setForm({ ...form, fields: fields.map((f, k) => (k === i ? { ...f, ...patch } : f)) })
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= fields.length) return; const next = [...fields]; [next[i], next[j]] = [next[j], next[i]]; setForm({ ...form, fields: next }) }
  const save = async () => {
    setError(''); setSaved('')
    try { const r = await api.put('/appeals/form', { fields }); setForm(r); setSaved('Saved') } catch (e) { setError(e.message) }
  }
  const reset = async () => {
    if (!(await confirm('Reset the appeal form to the default? Your changes are lost.', { danger: true, confirmText: 'Reset' }))) return
    try { const r = await api.delete('/appeals/form'); setForm(r); setSaved('Reset to default') } catch (e) { setError(e.message) }
  }
  const toggleAi = async (v) => {
    try { await api.put('/appeals/settings', { appeals_ai: v }); setSettings({ ...settings, appeals_ai: v }) } catch (e) { setError(e.message) }
  }
  return (
    <div className="grid" style={{ gap: 16, maxWidth: 900 }}>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>How appeals work</h2>
        <div className="small dim">
          Candidates can appeal a released result from its result page, once per exam, while the exam's appeal window is open (switch it on per exam, in the exam settings). Assessors and admins review the appeal next to the answers and marks, reply with a decision, and change marks on the marking page when the candidate is right. Guests with report access can read appeals.
        </div>
      </div>

      {settings && (
        <div className="card">
          <label className="row" style={{ gap: 10, alignItems: 'center', fontWeight: 600 }}>
            <input type="checkbox" style={{ width: 16 }} checked={!!settings.appeals_ai} disabled={!settings.ai_enabled} onChange={(e) => toggleAi(e.target.checked)} />
            Let the AI prepare a hint for each appeal
          </label>
          <div className="small dim" style={{ marginTop: 6 }}>
            When a candidate appeals, the AI compares the appeal with their answers, the marks and the marking guide, and gives the assessor a summary, a view on each point and a reply draft. The candidate never sees it; an assessor decides and replies.
            {!settings.ai_enabled && <strong> AI is not enabled for your organisation, so hints are off.</strong>}
          </div>
        </div>
      )}

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div><h2 style={{ margin: 0 }}>Appeal form</h2><div className="small dim">{form.is_custom ? 'Your organisation\'s own version.' : 'The built-in default form.'} Two fields are always there: the disputed questions and the candidate\'s argument.</div></div>
          <div className="row" style={{ gap: 6 }}>
            {form.is_custom && <button className="btn ghost sm" onClick={reset}>Reset to default</button>}
            <button className="btn ghost sm" onClick={() => setForm({ ...form, fields: [...fields, { key: `field_${Date.now().toString().slice(-4)}`, type: 'text', label: 'New question', required: false }] })}>+ Add field</button>
          </div>
        </div>
        {fields.map((f, i) => (
          <div key={f.key} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, marginTop: 10 }}>
            <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="badge gray">{f.type === 'questions' ? 'Question picker' : TYPES.find(([v]) => v === f.type)?.[1] || f.type}</span>
              {f.fixed && <span className="badge blue">always included</span>}
              <span style={{ flex: 1 }} />
              <button className="btn ghost sm" onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
              <button className="btn ghost sm" onClick={() => move(i, 1)} disabled={i === fields.length - 1}>↓</button>
              {!f.fixed && <button className="btn ghost sm danger" onClick={() => setForm({ ...form, fields: fields.filter((_, k) => k !== i) })}>Remove</button>}
            </div>
            <div className="grid grid-2" style={{ marginTop: 8 }}>
              <div className="field"><label>Label</label><input value={f.label} onChange={(e) => setField(i, { label: e.target.value })} maxLength={200} /></div>
              <div className="field"><label>Help text <span className="dim">(optional)</span></label><input value={f.help || ''} onChange={(e) => setField(i, { help: e.target.value })} maxLength={300} /></div>
            </div>
            {!f.fixed && (
              <div className="row" style={{ gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="row small" style={{ gap: 6, alignItems: 'center', fontWeight: 400 }}>Type
                  <select value={f.type} onChange={(e) => setField(i, { type: e.target.value, options: e.target.value === 'choice' ? (f.options?.length ? f.options : ['Option 1', 'Option 2']) : undefined })} style={{ width: 'auto' }}>
                    {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </label>
                <label className="row small" style={{ gap: 6, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" style={{ width: 16 }} checked={!!f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required</label>
              </div>
            )}
            {f.type === 'choice' && (
              <div className="field" style={{ marginTop: 6 }}><label>Options <span className="dim">(one per line)</span></label>
                <textarea rows="3" value={(f.options || []).join('\n')} onChange={(e) => setField(i, { options: e.target.value.split('\n') })} /></div>
            )}
          </div>
        ))}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 10, marginTop: 12 }}>
          {saved && <span className="small dim">✓ {saved}</span>}
          <button className="btn" onClick={save}>Save form</button>
        </div>
      </div>
    </div>
  )
}
