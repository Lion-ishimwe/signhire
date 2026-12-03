import { useEffect, useRef, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// Settings -> Career -> Email templates. The organisation writes its own emails
// here; a pipeline stage then picks one for candidates who enter it and one for
// candidates who are dropped from it (Pipeline -> the stage's menu -> Emails).
const BLANK = { name: '', subject: '', body: '' }
const fill = (text, vars) => String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (all, k) => (k.toLowerCase() in vars ? vars[k.toLowerCase()] : all))

export default function EmailTemplates({ site, setError, setInfo }) {
  const confirm = useConfirm()
  const [d, setD] = useState(null)
  const [form, setForm] = useState(null) // { id?, name, subject, body }
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const last = useRef('body') // the field the cursor was in last: a placeholder goes there
  const bodyRef = useRef(null), subjectRef = useRef(null)
  const can = site.is_admin
  const load = () => api('/careers/email-templates').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <div className="dim">Loading…</div>

  const save = async (e) => {
    e.preventDefault(); setBusy(true); setFormError('')
    try {
      if (form.id) await api.put(`/careers/email-templates/${form.id}`, form)
      else await api.post('/careers/email-templates', form)
      setInfo(`Template "${form.name}" saved.`); setForm(null); load()
    } catch (err) { setFormError(err.message) } finally { setBusy(false) }
  }
  const remove = async (tp) => {
    if (!(await confirm(tp.used ? `Delete "${tp.name}"? ${tp.used} stage${tp.used === 1 ? ' uses' : 's use'} it and will go back to the standard message.` : `Delete "${tp.name}"?`, { confirmText: 'Delete' }))) return
    try { await api.delete(`/careers/email-templates/${tp.id}`); load() } catch (e) { setError(e.message) }
  }
  // put {{word}} where the cursor is, in the subject or the text
  const insert = (key) => {
    const field = last.current, el = field === 'subject' ? subjectRef.current : bodyRef.current
    const cur = form[field] || '', at = el?.selectionStart ?? cur.length, to = el?.selectionEnd ?? cur.length
    const tag = `{{${key}}}`
    setForm({ ...form, [field]: cur.slice(0, at) + tag + cur.slice(to) })
    setTimeout(() => { if (el) { el.focus(); el.setSelectionRange(at + tag.length, at + tag.length) } }, 0)
  }
  return (
    <div className="grid" style={{ gap: 14, maxWidth: 980 }}>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0 }}>Email templates</h2>
          {can && <button className="btn sm" onClick={() => { setFormError(''); setForm({ ...BLANK }) }}><Icon name="plus" size={14} /> New template</button>}
        </div>
        <div className="small dim" style={{ marginBottom: 12 }}>Write the emails your candidates receive. Then open Pipeline, choose a stage and pick the template to send when a candidate enters that stage, or when they are dropped from it.</div>
        {d.templates.length === 0 ? <div className="small dim">No template yet.</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr><th>Name</th><th>Subject</th><th>Creator</th><th>Used by</th><th /></tr></thead>
              <tbody>
                {d.templates.map((tp) => (
                  <tr key={tp.id}>
                    <td><strong>{tp.name}</strong></td>
                    <td className="small" style={{ maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={tp.subject}>{tp.subject}</td>
                    <td className="small">{tp.created_by_name || <span className="dim">–</span>}</td>
                    <td className="small">{tp.used ? `${tp.used} stage${tp.used === 1 ? '' : 's'}` : <span className="dim">–</span>}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="btn ghost sm" onClick={() => { setFormError(''); setForm({ id: tp.id, name: tp.name, subject: tp.subject, body: tp.body }) }}>{can ? 'Edit' : 'View'}</button>{' '}
                      {can && <button className="btn ghost sm" aria-label={`Delete ${tp.name}`} title="Delete" onClick={() => remove(tp)}><Icon name="trash" size={13} /></button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {form && (
        <div className="modal-backdrop" onClick={() => setForm(null)}>
          <form className="card modal etp" onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <h2 style={{ margin: 0 }}>{form.id ? 'Email template' : 'New email template'}</h2>
              <button type="button" className="btn ghost sm" aria-label="Close" onClick={() => setForm(null)}>✕</button>
            </div>
            <div className="etp-cols">
              <div>
                <div className="field"><label htmlFor="etp-name">Name *</label><input id="etp-name" required maxLength={120} disabled={!can} autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="For example: Candidate rejection" /></div>
                <div className="field"><label htmlFor="etp-subject">Subject *</label><input id="etp-subject" ref={subjectRef} required maxLength={200} disabled={!can} value={form.subject} onFocus={() => { last.current = 'subject' }} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></div>
                <div className="field"><label htmlFor="etp-body">Text of the email *</label><textarea id="etp-body" ref={bodyRef} required rows="11" maxLength={8000} disabled={!can} value={form.body} onFocus={() => { last.current = 'body' }} onChange={(e) => setForm({ ...form, body: e.target.value })} /></div>
                {can && (
                  <div>
                    <div className="small dim" style={{ marginBottom: 6 }}>Click to insert. Each one is replaced by the real value when the email is sent.</div>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{d.placeholders.map((p) => <button type="button" key={p.key} className="btn ghost sm etp-tag" title={p.what} onClick={() => insert(p.key)}>{`{{${p.key}}}`}</button>)}</div>
                  </div>
                )}
              </div>
              <div className="etp-preview">
                <div className="stat-label" style={{ marginBottom: 8 }}>How it reads to {d.sample.candidate_name}</div>
                <div className="etp-mail"><strong>{fill(form.subject, d.sample) || 'Subject'}</strong><div>{fill(form.body, d.sample) || 'The text of your email.'}</div></div>
              </div>
            </div>
            {formError && <div className="error-text" style={{ marginTop: 10 }}>{formError}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="btn ghost" onClick={() => setForm(null)}>{can ? 'Cancel' : 'Close'}</button>
              {can && <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save template'}</button>}
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
