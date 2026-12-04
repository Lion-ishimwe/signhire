import { useI18n } from '../../i18n.jsx'
import { useEffect, useState } from 'react'
import { api, downloadFile, fetchFile } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// Shared by the People screens: statuses, the avatar, the field inputs of a
// profile section, and the documents (folders and files) of an employee.
export const STATUS = {
  active: ['green', 'Active', 'Employed and using the system.'],
  inactive: ['gray', 'Inactive', 'Has not signed in yet. Still appears on reports.'],
  suspended: ['amber', 'Suspended', 'Temporarily on hold. Cannot sign in until reactivated.'],
  terminated: ['red', 'Terminated', 'No longer employed. Cannot sign in.'],
  retired: ['gray', 'Retired', 'Left on retirement. Cannot sign in.'],
  deceased: ['gray', 'Deceased', 'Cannot sign in.'],
}
export const SECTION_NAMES = { personal: 'Personal information', identification: 'Identification information', work: 'Work information', payment: 'Payment preference' }
export const fullName = (e) => `${e.first_name || ''} ${e.last_name || ''}`.trim()
export const when = (d) => (d ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00` : d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '')
export const size = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
export const readFile = (file) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(new Error('The file could not be read'))
  r.readAsDataURL(file)
})
// "1 year, 6 months" since the joining date
export function tenure(d) {
  if (!d) return ''
  const a = new Date(`${String(d).slice(0, 10)}T00:00:00`), b = new Date()
  let m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() - (b.getDate() < a.getDate() ? 1 : 0)
  if (m < 0) return 'Not started yet'
  const y = Math.floor(m / 12); m %= 12
  return [y && `${y} year${y === 1 ? '' : 's'}`, (m || !y) && `${m} month${m === 1 ? '' : 's'}`].filter(Boolean).join(', ')
}

export function Avatar({ e, px = 44 }) {
  const initials = `${e.first_name?.[0] || ''}${e.last_name?.[0] || ''}`.toUpperCase()
  return e.photo
    ? <img className="pp-avatar" src={e.photo} alt="" style={{ width: px, height: px }} />
    : <span className="pp-avatar" style={{ width: px, height: px, fontSize: px * 0.36 }}>{initials || '?'}</span>
}
// A word of the profile in the reader's language: the translation when there is one, else the text the server gave
export const optKey = (o) => `po_${String(o).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`
export function useWords() {
  const { t } = useI18n()
  const or = (key, fallback) => { const v = t(key); return v === key ? fallback : v }
  return { t, label: (f) => or(`pf_${f.key}`, f.label), option: (o) => or(optKey(o), o) }
}
export function StatusBadge({ status }) {
  const { t } = useI18n()
  const s = STATUS[status]
  if (!s) return <span className="badge gray">{status}</span>
  return <span className={`badge ${s[0]}`} title={t(`em_st_${status}_d`)}>{t(`em_st_${status}`)}</span>
}

export function FieldInput({ f, value, onChange }) {
  const { option } = useWords()
  // what is saved stays as the server defines it; only what is read is translated
  if (f.type === 'select') return <select value={value || ''} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{f.options.map((o) => <option key={o} value={o}>{option(o)}</option>)}</select>
  return <input type={f.type === 'date' ? 'date' : 'text'} value={value || ''} maxLength={300} onChange={(e) => onChange(e.target.value)} />
}
// The fields of one section, as a form grid
export function SectionFields({ fields, values, onChange }) {
  const { label } = useWords()
  return <div className="pp-form">{fields.map((f) => <div className="field" key={f.key}><label>{label(f)}</label><FieldInput f={f} value={values[f.key]} onChange={(v) => onChange({ ...values, [f.key]: v })} /></div>)}</div>
}
// A section shown read-only, three values to a row
export function SectionView({ fields, values }) {
  return <div className="pp-kv">{fields.map((f) => <div key={f.key}><span>{f.label}</span><strong>{f.type === 'date' ? when(values[f.key]) || '—' : values[f.key] || '—'}</strong></div>)}</div>
}

const download = (path, name) => downloadFile(path, name)
const FILE_ICON = { pdf: 'file-text', docx: 'file-text', jpg: 'file', png: 'file' }
const SOURCE = { application: 'From the application', offer: 'Signed offer letter', contract: 'Signed contract' }
// What the browser can show by itself
const PREVIEW = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }
const extOf = (f) => String(f.ext || f.name?.split('.').pop() || '').toLowerCase()
export const canPreview = (f) => !!PREVIEW[extOf(f)]

// A file shown in a window: PDF pages or the picture, with Download beside it
export function FilePreview({ path, file, onClose }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const type = PREVIEW[extOf(file)]
  useEffect(() => {
    let made = ''
    let gone = false
    fetchFile(path).then((blob) => {
      if (gone) return
      // the type is set here so the browser shows the file instead of offering to save it
      made = URL.createObjectURL(new Blob([blob], { type }))
      setUrl(made)
    }).catch((e) => { if (!gone) setError(e.message) })
    const key = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', key)
    return () => { gone = true; document.removeEventListener('keydown', key); if (made) URL.revokeObjectURL(made) }
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal pp-preview" role="dialog" aria-label={`Preview of ${file.name}`} onClick={(e) => e.stopPropagation()}>
        <div className="pp-preview-head">
          <strong title={file.name}>{file.name}</strong>
          <span className="row" style={{ gap: 6, flexShrink: 0 }}>
            <button className="btn ghost sm" onClick={() => downloadFile(path, file.name).catch((e) => setError(e.message))}><Icon name="download" size={14} /> Download</button>
            <button className="btn ghost sm" aria-label="Close the preview" onClick={onClose}>✕</button>
          </span>
        </div>
        <div className="pp-preview-body">
          {error ? <div className="error-text" style={{ padding: 18 }}>{error}</div>
            : !url ? <div className="dim" style={{ padding: 18 }}>Loading…</div>
              : type === 'application/pdf' ? <iframe title={file.name} src={url} />
                : <img alt={file.name} src={url} />}
        </div>
      </div>
    </div>
  )
}

// Folders and files of an employee. base: the API path of the employee
// ('/people/employees/12'); readOnly: the employee's own view (download only).
export function Documents({ base, data, reload, readOnly = false, setError }) {
  const confirm = useConfirm()
  const [open, setOpen] = useState(null) // folder id, or null for the top level
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(null)
  const [viewing, setViewing] = useState(null) // the file shown in the preview window
  const folder = data.folders.find((f) => f.id === open) || null
  const files = data.files.filter((f) => (f.folder_id || null) === (folder ? folder.id : null))
  const run = async (fn) => { setError(''); try { await fn(); await reload() } catch (e) { setError(e.message) } }
  const upload = async (list) => {
    setBusy(true); setError('')
    try {
      for (const file of list) {
        if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than 5 MB`)
        await api.post(`${base}/files`, { file: await readFile(file), name: file.name, folder_id: folder?.id || null })
      }
      await reload()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const ask = (label, initial = '') => { const v = window.prompt(label, initial); return v == null ? null : v.trim() }
  return (
    <div className="card pp-docs">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="pp-crumbs">
          <button type="button" className={folder ? '' : 'on'} onClick={() => setOpen(null)}><Icon name="folder-open" size={15} /> Documents</button>
          {folder && <><span>/</span><button type="button" className="on">{folder.name}</button></>}
        </div>
        {!readOnly && (
          <div className="row" style={{ gap: 8 }}>
            {!folder && <button className="btn ghost sm" onClick={() => { const name = ask('Name of the new folder'); if (name) run(() => api.post(`${base}/folders`, { name })) }}><Icon name="folder" size={14} /> New folder</button>}
            <label className={`btn sm${busy ? ' disabled' : ''}`}><Icon name="upload" size={14} /> {busy ? 'Uploading…' : 'Upload file'}
              <input type="file" hidden multiple accept=".pdf,.docx,.jpg,.jpeg,.png" disabled={busy} onChange={(e) => { const l = [...e.target.files]; e.target.value = ''; if (l.length) upload(l) }} />
            </label>
          </div>
        )}
      </div>
      {!folder && (
        <div className="pp-folders">
          {data.folders.map((f) => (
            <div className="pp-folder" key={f.id} onClick={() => setOpen(f.id)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(f.id) }}>
              <Icon name="folder" size={22} />
              <div style={{ minWidth: 0 }}><strong>{f.name}</strong><div className="small dim">{data.files.filter((x) => x.folder_id === f.id).length} file(s)</div></div>
              {!readOnly && (
                <span className="row" style={{ gap: 2, marginLeft: 'auto' }} onClick={(e) => e.stopPropagation()}>
                  <button className="doc-icon-btn" title="Rename" aria-label="Rename" onClick={() => { const name = ask('Rename the folder', f.name); if (name) run(() => api.put(`${base}/folders/${f.id}`, { name })) }}><Icon name="pencil" size={13} /></button>
                  <button className="doc-icon-btn" title="Delete folder" aria-label="Delete folder" onClick={async () => { if (await confirm(`Delete the folder "${f.name}"? Its files are kept and go back to the top level.`, { confirmText: 'Delete folder' })) run(() => api.delete(`${base}/folders/${f.id}`)) }}><Icon name="trash" size={13} /></button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {files.length === 0 ? <div className="small dim" style={{ padding: '10px 2px' }}>{folder ? 'This folder is empty.' : data.folders.length ? 'No file at the top level. Open a folder.' : 'No document yet.'}</div> : (
        <div className="pp-files">
          {files.map((f) => (
            <div className="pp-file" key={f.id}>
              <Icon name={FILE_ICON[f.ext] || 'file'} size={18} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <button type="button" className="pp-file-name" title={canPreview(f) ? 'Preview' : 'Download'} onClick={() => (canPreview(f) ? setViewing(f) : download(`${base}/files/${f.id}`, f.name).catch((e) => setError(e.message)))}>{f.name}</button>
                <div className="small dim">{size(f.size)} · {when(f.created_at)}{SOURCE[f.source] ? ` · ${SOURCE[f.source]}` : f.uploaded_by_name ? ` · ${f.uploaded_by_name}` : ''}</div>
              </div>
              {moving === f.id ? (
                <select autoFocus value="" onChange={(e) => { const v = e.target.value; setMoving(null); if (v !== '') run(() => api.put(`${base}/files/${f.id}`, { folder_id: v === 'top' ? null : Number(v) })) }} onBlur={() => setMoving(null)} style={{ width: 'auto' }}>
                  <option value="">Move to…</option>
                  {f.folder_id && <option value="top">Top level</option>}
                  {data.folders.filter((x) => x.id !== f.folder_id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              ) : (
                <span className="row" style={{ gap: 2 }}>
                  {canPreview(f) && <button className="doc-icon-btn" title="Preview" aria-label={`Preview ${f.name}`} onClick={() => setViewing(f)}><Icon name="eye" size={14} /></button>}
                  <button className="doc-icon-btn" title="Download" aria-label="Download" onClick={() => download(`${base}/files/${f.id}`, f.name).catch((e) => setError(e.message))}><Icon name="download" size={14} /></button>
                  {!readOnly && <button className="doc-icon-btn" title="Move" aria-label="Move" onClick={() => setMoving(f.id)}><Icon name="folder-open" size={14} /></button>}
                  {!readOnly && <button className="doc-icon-btn" title="Rename" aria-label="Rename" onClick={() => { const name = ask('Rename the file', f.name); if (name) run(() => api.put(`${base}/files/${f.id}`, { name })) }}><Icon name="pencil" size={13} /></button>}
                  {!readOnly && <button className="doc-icon-btn" title="Delete" aria-label="Delete" onClick={async () => { if (await confirm(`Delete "${f.name}"? This cannot be undone.`, { confirmText: 'Delete' })) run(() => api.delete(`${base}/files/${f.id}`)) }}><Icon name="trash" size={13} /></button>}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {viewing && <FilePreview path={`${base}/files/${viewing.id}`} file={viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}
