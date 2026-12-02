import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// Client page -> Templates: the offer letter and the contract used for this
// client's positions. They are document templates (Docs -> Templates) attached
// to the client. The offer letter is sent by itself when a candidate of one of
// the client's positions enters the Offer stage.
const KINDS = [
  ['offer', 'Offer letter', 'Sent to the candidate to sign as soon as they are moved to the Offer stage of one of this client\'s positions (a position can have its own letter instead). The newest one that is ready is used.'],
  ['contract', 'Contract', 'Sent to the candidate to sign as soon as they are moved to Hired in one of this client\'s positions. The newest one that is ready is used. It can also be sent by hand from Make offer, on the candidate.'],
]
const MAX = 5 * 1024 * 1024
const readFile = (file) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(new Error('The file could not be read'))
  r.readAsDataURL(file)
})
const when = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '')

const OWN_HELP = {
  offer: 'Sent to the candidate to sign as soon as they are moved to the Offer stage of a position (a position can have its own letter instead). The newest one that is ready is used.',
  contract: 'Sent to the candidate to sign as soon as they are moved to Hired. The newest one that is ready is used. It can also be sent by hand from Make offer, on the candidate.',
}
export default function ClientTemplates({ c, setError, setInfo, own = false }) {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const [pick, setPick] = useState({ offer: '', contract: '' })
  const inputs = { offer: useRef(null), contract: useRef(null) }
  const load = () => api(`/careers/clients/${c.id}/templates`).then(setData).catch((e) => setError(e.message))
  useEffect(() => { load() }, [c.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (kind, file) => {
    if (!file) return
    setError('')
    if (file.type !== 'application/pdf' && !/\.(pdf|docx?|xlsx?)$/i.test(file.name)) return setError('Only PDF, Word and Excel files can be used as a template')
    if (file.size > MAX) return setError('The file is larger than 5 MB')
    setBusy(kind)
    try {
      const r = await api.post(`/careers/clients/${c.id}/templates`, { kind, file: await readFile(file), file_name: file.name })
      navigate(`/documents/${r.id}`) // place the signers and the fields
    } catch (e) { setError(e.message); setBusy('') }
  }
  const attach = async (kind) => {
    if (!pick[kind]) return
    setBusy(kind); setError('')
    try { await api.put(`/careers/clients/${c.id}/templates/${pick[kind]}`, { kind }); setPick({ ...pick, [kind]: '' }); await load() } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const detach = async (t) => {
    if (!(await confirm(`Remove "${t.title}" from ${own ? 'your templates here' : c.name}? The template stays in Docs → Templates.`, { confirmText: 'Remove' }))) return
    try { await api.delete(`/careers/clients/${c.id}/templates/${t.id}`); setInfo(`"${t.title}" is no longer a template of ${c.name}.`); load() } catch (e) { setError(e.message) }
  }

  if (!data) return <div className="dim">Loading…</div>
  if (!data.can_send) return <div className="card muted-note">Templates are kept in Docs, and you do not have access to it. Ask an admin to give you the “Documents” permission.</div>
  return (
    <div className="ct-grid">
      {KINDS.map(([kind, name, help]) => {
        const list = data[kind]
        const inUse = list.find((t) => t.ready)
        return (
          <div className="card ct" key={kind}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 10 }}>
              <h2 style={{ margin: 0 }}>{name}</h2>
              <button className="btn sm" disabled={busy === kind} onClick={() => inputs[kind].current?.click()}><Icon name="upload" size={14} /> {busy === kind ? 'Uploading…' : 'Upload PDF'}</button>
              <input ref={inputs[kind]} type="file" accept="application/pdf,.pdf,.doc,.docx,.xls,.xlsx" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; upload(kind, f) }} />
            </div>
            <div className="small dim" style={{ margin: '6px 0 12px' }}>{own ? OWN_HELP[kind] : help}</div>
            {list.length === 0 && <div className="ct-empty">No {name.toLowerCase()} template yet. Upload the PDF, Word or Excel file, then place the boxes: what the candidate fills in and signs, and what your side fills in and signs.</div>}
            {list.map((t) => (
              <div className="ct-row" key={t.id}>
                <div style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <Link to={`/documents/${t.id}`}><strong>{t.title}</strong></Link>
                    {t.ready ? (inUse?.id === t.id ? <span className="badge green">In use</span> : <span className="badge gray">Ready</span>) : <span className="badge amber" title="Open it and add a signer without a name for the candidate, with a signature box">Not ready</span>}
                  </div>
                  <div className="small dim">{t.page_count} page{t.page_count === 1 ? '' : 's'} · {t.signers} signer{t.signers === 1 ? '' : 's'} · {t.fields} box{t.fields === 1 ? '' : 'es'} · added {when(t.created_at)}</div>
                </div>
                <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                  <Link className="btn ghost sm" to={`/documents/${t.id}`}><Icon name="pencil" size={13} /> {t.ready ? 'Edit' : 'Set up'}</Link>
                  <button className="btn ghost sm" onClick={() => detach(t)} title="Remove from this client" aria-label="Remove from this client"><Icon name="trash" size={14} /></button>
                </div>
              </div>
            ))}
            {data.available.length > 0 && (
              <div className="ct-attach">
                <select value={pick[kind]} onChange={(e) => setPick({ ...pick, [kind]: e.target.value })} aria-label="A template already in Docs">
                  <option value="">Or use a template already in Docs…</option>
                  {data.available.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
                </select>
                <button className="btn ghost sm" disabled={!pick[kind] || busy === kind} onClick={() => attach(kind)}>Use</button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
