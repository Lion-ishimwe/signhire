import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, auth, downloadFile } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { JobsTab, JOB_STATUS } from './Jobs.jsx'
import ClientTemplates from './ClientTemplates.jsx'
import { Navigate } from 'react-router-dom'
import useHiringMode from '../../lib/useHiringMode.js'

// Careers → Clients: the employers you recruit for. Each client has positions,
// a summary (description, website, industry, location, address, contacts,
// owner, creator), the attachments of its applicants and, later, guests.
export const CLIENT_STAGE = { prospect: ['amber', 'Prospect'], active: ['green', 'Active'], inactive: ['gray', 'Inactive'] }
const INDUSTRIES = ['Banking & finance', 'Insurance', 'Telecom & IT', 'Government & public sector', 'NGO & development', 'Education', 'Health', 'Energy & utilities', 'Manufacturing', 'Agriculture', 'Hospitality & tourism', 'Construction & real estate', 'Transport & logistics', 'Media', 'Retail', 'Other']
const fmt = (d) => (d ? new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—')
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 3).map((w) => w[0].toUpperCase()).join('')

export function ClientAvatar({ client, size = 40 }) {
  return client.logo
    ? <img src={client.logo} alt="" style={{ width: size, height: size, objectFit: 'contain', borderRadius: '50%', background: '#fff', border: '1px solid var(--border)' }} />
    : <span style={{ width: size, height: size, borderRadius: '50%', background: 'var(--accent)', color: '#fff', display: 'inline-grid', placeItems: 'center', fontWeight: 700, fontSize: size * 0.34, flex: '0 0 auto' }}>{initials(client.name)}</span>
}

// ---------------- list ----------------
export function ClientsTab({ setError, setInfo }) {
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [q, setQ] = useState('')
  const load = () => api('/careers/clients').then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async (c) => {
    if (!(await confirm(`Delete the client "${c.name}"? Closed positions and their applicants are kept.`, { confirmText: 'Delete' }))) return
    try { await api.delete(`/careers/clients/${c.id}`); load() } catch (e) { setError(e.message) }
  }
  if (!rows) return <div className="dim">Loading…</div>
  const shown = rows.filter((c) => !q || `${c.name} ${c.industry || ''} ${c.location || ''}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 8 }}>
          <input style={{ width: 260 }} placeholder="Search clients…" value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="small dim">{rows.length} client{rows.length === 1 ? '' : 's'}</span>
        </div>
        <button className="btn" onClick={() => setEdit({})}><Icon name="plus" size={14} /> Create client</button>
      </div>
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead><tr><th>Client</th><th>Positions</th><th>Industry</th><th>Location</th><th>Stage</th><th>Owner</th><th>Created</th><th></th></tr></thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/careers/clients/${c.id}`)}>
                <td><div className="row" style={{ gap: 10 }}><ClientAvatar client={c} size={34} /><div><Link to={`/careers/clients/${c.id}`} style={{ fontWeight: 600 }} onClick={(e) => e.stopPropagation()}>{c.name}</Link>{c.is_default ? <div className="small dim">Your own organisation</div> : c.website ? <div className="small dim">{c.website.replace(/^https?:\/\//, '')}</div> : null}</div></div></td>
                <td>{c.position_count}{c.open_count ? <span className="badge green" style={{ marginLeft: 6 }}>{c.open_count} open</span> : null}</td>
                <td>{c.industry || <span className="dim">—</span>}</td>
                <td>{c.location || <span className="dim">—</span>}</td>
                <td><span className={`badge ${CLIENT_STAGE[c.stage]?.[0] || 'gray'}`}>{CLIENT_STAGE[c.stage]?.[1] || c.stage}</span></td>
                <td>{c.owner_name || <span className="dim">—</span>}</td>
                <td className="small">{fmt(c.created_at)}<div className="dim">by {c.created_by_name || 'system'}</div></td>
                <td onClick={(e) => e.stopPropagation()}><ClientMenu client={c} onOpen={() => navigate(`/careers/clients/${c.id}`)} onEdit={() => setEdit(c)} onDelete={() => remove(c)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <div className="muted-note" style={{ margin: 12 }}>No client matches.</div>}
      </div>
      {edit && <ClientEditor client={edit} onClose={() => setEdit(null)} onSaved={(c) => { setEdit(null); load(); if (!edit.id) { setInfo(`Client "${c.name}" created.`); navigate(`/careers/clients/${c.id}`) } }} />}
    </>
  )
}

function ClientMenu({ client, onOpen, onEdit, onDelete }) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!open) return; const close = () => setOpen(false); document.addEventListener('click', close); return () => document.removeEventListener('click', close) }, [open])
  const pick = (fn) => () => { setOpen(false); fn() }
  return (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="kebab" aria-label="Actions" title="Actions" onClick={() => setOpen((o) => !o)}>⋮</button>
      {open && (
        <div className="kebab-menu" style={{ minWidth: 170 }}>
          <button onClick={pick(onOpen)}><Icon name="external-link" size={14} /> Open</button>
          <button onClick={pick(onEdit)}><Icon name="pencil" size={14} /> Edit</button>
          {!client.is_default && auth.user?.role === 'admin' && <><div className="sep" /><button className="danger" onClick={pick(onDelete)}><Icon name="trash" size={14} /> Delete</button></>}
        </div>
      )}
    </div>
  )
}

export function ClientEditor({ client, onClose, onSaved }) {
  const [f, setF] = useState({ name: client.name || '', website: client.website || '', industry: client.industry || '', location: client.location || '', address: client.address || '', description: client.description || '', stage: client.stage || 'active', logo: client.logo || null, owner_id: client.owner_id || '' })
  const [staff, setStaff] = useState([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const logoRef = useRef(null)
  useEffect(() => { api('/users').then((u) => setStaff(u.filter((x) => ['admin', 'assessor'].includes(x.role) && x.is_active !== 0))).catch(() => {}) }, [])
  const pickLogo = (file) => {
    if (!file) return
    if (file.size > 2 * 1024 * 1024) { setErr('The logo must be 2 MB or smaller'); return }
    const r = new FileReader(); r.onload = () => setF({ ...f, logo: r.result }); r.readAsDataURL(file)
  }
  const save = async () => {
    setBusy(true); setErr('')
    const body = { ...f, owner_id: f.owner_id || null }
    try { const c = client.id ? await api.put(`/careers/clients/${client.id}`, body) : await api.post('/careers/clients', body); onSaved(c) } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><h2 style={{ margin: 0 }}>{client.id ? 'Edit client' : 'Create client'}</h2><button className="btn ghost sm" onClick={onClose}>✕</button></div>
        <div className="row" style={{ gap: 14, alignItems: 'center', marginBottom: 10 }}>
          <ClientAvatar client={{ name: f.name || 'Client', logo: f.logo }} size={56} />
          <input ref={logoRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => pickLogo(e.target.files?.[0])} />
          <button className="btn ghost sm" type="button" onClick={() => logoRef.current?.click()}><Icon name="upload" size={14} /> {f.logo ? 'Replace logo' : 'Add logo'}</button>
          {f.logo && <button className="btn ghost sm" type="button" onClick={() => setF({ ...f, logo: null })}>Remove</button>}
        </div>
        <div className="grid grid-2" style={{ gap: 10 }}>
          <div className="field"><label>Client name *</label><input value={f.name} disabled={!!client.is_default} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Rwanda Space Agency" /></div>
          <div className="field"><label>Website</label><input value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} placeholder="www.example.rw" /></div>
          <div className="field"><label>Industry</label><input list="client-industries" value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })} /><datalist id="client-industries">{INDUSTRIES.map((x) => <option key={x} value={x} />)}</datalist></div>
          <div className="field"><label>Location</label><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Kigali, Rwanda" /></div>
          <div className="field" style={{ gridColumn: '1 / -1' }}><label>Address</label><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
          <div className="field"><label>Stage</label><select value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>{Object.entries(CLIENT_STAGE).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}</select></div>
          <div className="field"><label>Owner</label><select value={f.owner_id} onChange={(e) => setF({ ...f, owner_id: e.target.value })}><option value="">{client.id ? '—' : 'Me'}</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}</select></div>
        </div>
        <div className="field"><label>Description</label><textarea rows="4" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What the client does, what they usually hire for, anything the team should know." /></div>
        {err && <div className="error-text" style={{ marginBottom: 8 }}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : client.id ? 'Save' : 'Create client'}</button>
        </div>
      </div>
    </div>
  )
}

// ---------------- client page ----------------
export default function ClientPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'positions'
  const setTab = (t) => setParams({ tab: t })
  const [c, setC] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [edit, setEdit] = useState(false)
  const load = () => api(`/careers/clients/${id}`).then(setC).catch((e) => setError(e.message))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  const hm = useHiringMode()
  // an organisation that hires for itself has no client pages: everything is under Careers
  if (hm.own) return <Navigate to={`/careers?tab=${tab === 'guests' ? 'reviewers' : tab === 'templates' ? 'templates' : 'jobs'}`} replace />
  if (error && !c) return <div className="error-text">{error}</div>
  if (!c) return <div className="dim">Loading…</div>
  const openCount = c.positions.filter((p) => p.status === 'published').length
  return (
    <>
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div className="row" style={{ gap: 16, alignItems: 'flex-start' }}>
          <ClientAvatar client={c} size={64} />
          <div>
            <div className="small"><Link to="/careers?tab=clients">← All clients</Link></div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><h1 style={{ margin: '2px 0' }}>{c.name}</h1><span className={`badge ${CLIENT_STAGE[c.stage]?.[0] || 'gray'}`}>{CLIENT_STAGE[c.stage]?.[1]}</span>{c.is_default ? <span className="badge gray">Your own organisation</span> : null}</div>
            <div className="small dim">{[c.industry, c.location].filter(Boolean).join(' · ')}{c.website && <> · <a href={c.website} target="_blank" rel="noreferrer">{c.website.replace(/^https?:\/\//, '')}</a></>}{c.owner_name && <> · owner {c.owner_name}</>}</div>
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <span className="badge blue">{openCount} open · {c.positions.length} position{c.positions.length === 1 ? '' : 's'}</span>
          <button className="btn ghost sm" onClick={() => setEdit(true)}><Icon name="pencil" size={14} /> Edit client</button>
        </div>
      </div>
      <div className="tabs">
        <button className={`tab${tab === 'positions' ? ' active' : ''}`} onClick={() => setTab('positions')}>Positions{c.positions.length ? ` (${c.positions.length})` : ''}</button>
        <button className={`tab${tab === 'summary' ? ' active' : ''}`} onClick={() => setTab('summary')}>Summary</button>
        <button className={`tab${tab === 'attachments' ? ' active' : ''}`} onClick={() => setTab('attachments')}>Attachments</button>
        <button className={`tab${tab === 'guests' ? ' active' : ''}`} onClick={() => setTab('guests')}>Guests</button>
        <button className={`tab${tab === 'templates' ? ' active' : ''}`} onClick={() => setTab('templates')}>Templates</button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {tab === 'positions' && <JobsTab clientId={c.id} clientName={c.name} setError={setError} setInfo={setInfo} onChanged={load} />}
      {tab === 'summary' && <Summary c={c} reload={load} setError={setError} />}
      {tab === 'attachments' && <Attachments c={c} setError={setError} setInfo={setInfo} />}
      {tab === 'guests' && <GuestsTab c={c} reload={load} setError={setError} setInfo={setInfo} />}
      {tab === 'templates' && <ClientTemplates c={c} setError={setError} setInfo={setInfo} />}
      {edit && <ClientEditor client={c} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load() }} />}
    </>
  )
}

function Summary({ c, reload, setError }) {
  const confirm = useConfirm()
  const [k, setK] = useState(null) // contact being edited: {} new | contact
  const [busy, setBusy] = useState(false)
  const Row = ({ label, children }) => <div className="row" style={{ gap: 12, padding: '6px 0', borderBottom: '1px solid var(--border)' }}><span className="small dim" style={{ width: 130, flex: '0 0 auto' }}>{label}</span><span style={{ minWidth: 0 }}>{children || <span className="dim">—</span>}</span></div>
  const saveContact = async () => {
    setBusy(true)
    try { if (k.id) await api.put(`/careers/clients/${c.id}/contacts/${k.id}`, k); else await api.post(`/careers/clients/${c.id}/contacts`, k); setK(null); reload() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const removeContact = async (x) => {
    if (!(await confirm(`Remove ${x.name} from the contacts?`, { confirmText: 'Remove' }))) return
    try { await api.delete(`/careers/clients/${c.id}/contacts/${x.id}`); reload() } catch (e) { setError(e.message) }
  }
  return (
    <div className="grid grid-2" style={{ gap: 14, alignItems: 'start' }}>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>About the client</h2>
        <Row label="Description">{c.description && <span style={{ whiteSpace: 'pre-wrap' }}>{c.description}</span>}</Row>
        <Row label="Website">{c.website && <a href={c.website} target="_blank" rel="noreferrer">{c.website}</a>}</Row>
        <Row label="Industry">{c.industry}</Row>
        <Row label="Location">{c.location}</Row>
        <Row label="Address">{c.address}</Row>
        <Row label="Stage"><span className={`badge ${CLIENT_STAGE[c.stage]?.[0] || 'gray'}`}>{CLIENT_STAGE[c.stage]?.[1]}</span></Row>
        <Row label="Owner">{c.owner_name}</Row>
        <Row label="Created">{fmt(c.created_at)} by {c.created_by_name || 'system'}</Row>
        <Row label="Guests">{c.guests?.length ? c.guests.map((g) => g.name).join(', ') : <span className="dim">None yet</span>}</Row>
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}><h2 style={{ margin: 0 }}>Contacts</h2><button className="btn sm" onClick={() => setK({ name: '', title: '', email: '', phone: '', is_primary: c.contacts.length === 0 })}><Icon name="plus" size={14} /> Add contact</button></div>
        {c.contacts.length === 0 && <div className="small dim">No contact yet. Add the people you deal with at this client.</div>}
        {c.contacts.map((x) => (
          <div key={x.id} className="row" style={{ justifyContent: 'space-between', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
            <div style={{ minWidth: 0 }}>
              <div><strong>{x.name}</strong>{x.is_primary ? <span className="badge green" style={{ marginLeft: 6 }}>Primary</span> : null}</div>
              <div className="small dim">{[x.title, x.email, x.phone].filter(Boolean).join(' · ')}</div>
            </div>
            <div className="row" style={{ gap: 4 }}>
              <button className="btn ghost sm" onClick={() => setK(x)}><Icon name="pencil" size={13} /></button>
              <button className="btn ghost sm" onClick={() => removeContact(x)}><Icon name="trash" size={13} /></button>
            </div>
          </div>
        ))}
        {k && (
          <div className="card" style={{ background: 'var(--bg)', marginTop: 10 }}>
            <div className="grid grid-2" style={{ gap: 8 }}>
              <div className="field"><label>Name *</label><input value={k.name} onChange={(e) => setK({ ...k, name: e.target.value })} autoFocus /></div>
              <div className="field"><label>Title</label><input value={k.title || ''} onChange={(e) => setK({ ...k, title: e.target.value })} placeholder="HR Manager" /></div>
              <div className="field"><label>Email</label><input type="email" value={k.email || ''} onChange={(e) => setK({ ...k, email: e.target.value })} /></div>
              <div className="field"><label>Phone</label><input value={k.phone || ''} onChange={(e) => setK({ ...k, phone: e.target.value })} /></div>
            </div>
            <label className="row small" style={{ gap: 8, marginBottom: 8 }}><input type="checkbox" style={{ width: 16 }} checked={!!k.is_primary} onChange={(e) => setK({ ...k, is_primary: e.target.checked })} /> Primary contact</label>
            <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}><button className="btn ghost sm" onClick={() => setK(null)}>Cancel</button><button className="btn sm" disabled={busy} onClick={saveContact}>{k.id ? 'Save' : 'Add'}</button></div>
          </div>
        )}
      </div>
    </div>
  )
}

function Attachments({ c, setError, setInfo }) {
  const [jobId, setJobId] = useState('')
  return (
    <>
      <ClientFiles c={c} setError={setError} setInfo={setInfo} />
      <div className="row" style={{ justifyContent: 'space-between', margin: '14px 0 6px', flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>Applicants' files</h2>
        <select style={{ width: 'auto' }} value={jobId} onChange={(e) => setJobId(e.target.value)}><option value="">All positions</option>{c.positions.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
      </div>
      <div className="small dim" style={{ marginBottom: 8 }}>Share a file, every file of one candidate, or everything at once with {c.name}'s guests: they download shared files of the candidates they can see on a shared position. A guest with the "CVs" grant sees every CV regardless.</div>
      <AttachmentsBrowser clientId={c.id} jobId={jobId} setError={setError} setInfo={setInfo} />
    </>
  )
}

// Every file the applicants sent (CV + extra files), by candidate, with sharing
// to the client's guests: one file (kebab), all files of the selected candidate,
// or all files of every candidate (header buttons).
export function AttachmentsBrowser({ clientId, jobId = '', setError, setInfo }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState(null)
  const [who, setWho] = useState('all')
  const [menuFor, setMenuFor] = useState(null)
  const [busy, setBusy] = useState(false)
  const [info, setLocalInfo] = useState('')
  const note = (m) => { if (setInfo) setInfo(m); else setLocalInfo(m) }
  const load = () => api(`/careers/clients/${clientId}/attachments${jobId ? `?job_id=${jobId}` : ''}`).then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load(); setWho('all') }, [clientId, jobId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (menuFor == null) return
    const close = () => setMenuFor(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuFor])
  const dl = (r) => downloadFile(r.kind === 'cv' ? `/careers/applicants/${r.applicant_id}/cv` : `/careers/applicants/${r.applicant_id}/files/${r.key}`, r.name)
  const share = async (body, msg) => {
    setBusy(true); setError('')
    try { const r = await api.post(`/careers/clients/${clientId}/attachments/share`, { ...(jobId ? { job_id: Number(jobId) } : {}), ...body }); note(msg(r)); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const shareOne = (r, on) => share({ applicant_id: r.applicant_id, keys: [r.key], shared: on }, () => (on ? `${r.name} is now visible to the client's guests.` : `${r.name} is no longer shared.`))
  if (!rows) return <div className="dim">Loading…</div>
  const people = []
  for (const r of rows) {
    let p = people.find((x) => x.id === r.applicant_id)
    if (!p) { p = { id: r.applicant_id, name: r.applicant_name, job: r.job_title, n: 0, shared: 0 }; people.push(p) }
    p.n++; if (r.shared_at) p.shared++
  }
  const shown = who === 'all' ? rows : rows.filter((r) => r.applicant_id === who)
  const sharedN = shown.filter((r) => r.shared_at).length
  const scopeName = who === 'all' ? 'all candidates' : people.find((p) => p.id === who)?.name || 'this candidate'
  const shareAll = async (on) => {
    const n = shown.filter((r) => (on ? !r.shared_at : !!r.shared_at)).length
    if (!n) return
    const files = `${n} file${n === 1 ? '' : 's'}`
    if (!(await confirm(on ? `Share ${files} of ${scopeName} with the client's guests? They can download them for the candidates they are allowed to see.` : `Stop sharing ${files} of ${scopeName} with the client's guests?`, { title: on ? 'Share with guests' : 'Stop sharing', confirmText: on ? 'Share' : 'Stop sharing', danger: !on }))) return
    share({ ...(who === 'all' ? {} : { applicant_id: who }), shared: on }, (r) => (on ? `${r.changed} file${r.changed === 1 ? '' : 's'} shared with the client's guests.` : `${r.changed} file${r.changed === 1 ? '' : 's'} no longer shared.`))
  }
  return (
    <div className="attach-grid">
      <div className="card attach-people">
        <button className={`attach-person${who === 'all' ? ' active' : ''}`} onClick={() => setWho('all')}><span>All candidates</span><span className="badge gray">{rows.length}</span></button>
        {people.map((p) => (
          <button key={p.id} className={`attach-person${who === p.id ? ' active' : ''}`} onClick={() => setWho(p.id)}>
            <span style={{ minWidth: 0, overflow: 'hidden' }}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>{!jobId && p.job && <span className="small dim" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 400 }}>{p.job}</span>}</span>
            <span className={`badge ${p.shared ? 'green' : 'gray'}`} title={p.shared ? `${p.shared} of ${p.n} shared with guests` : 'Nothing shared with guests'}>{p.shared ? `${p.shared}/` : ''}{p.n}</span>
          </button>
        ))}
        {!people.length && <div className="muted-note">No file yet. CVs and attachments sent by applicants appear here.</div>}
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
          <div><strong>{shown.length} file{shown.length === 1 ? '' : 's'}</strong> <span className="small dim">· {sharedN} shared with the client's guests</span></div>
          <div className="row" style={{ gap: 6 }}>
            {sharedN < shown.length && <button className="btn sm" disabled={busy} onClick={() => shareAll(true)}><Icon name="guest" size={14} /> {who === 'all' ? 'Share all candidates\' files' : 'Share all files'}</button>}
            {sharedN > 0 && <button className="btn ghost sm" disabled={busy} onClick={() => shareAll(false)}><Icon name="lock" size={14} /> Stop sharing{who === 'all' ? ' all' : ''}</button>}
          </div>
        </div>
        {info && <div className="small" style={{ color: 'var(--success)', marginBottom: 6 }}>{info}</div>}
        {shown.map((r) => {
          const k = `${r.applicant_id}:${r.key}`
          return (
            <div key={k} className="list-item" style={{ alignItems: 'center', gap: 10 }}>
              <span className="row" style={{ gap: 8, minWidth: 0, flex: 1, alignItems: 'flex-start' }}>
                <span className={r.shared_at ? 'attach-shared' : 'dim'} title={r.shared_at ? 'Shared with the client\'s guests' : 'Your staff only'} style={{ flexShrink: 0, marginTop: 2 }}><Icon name={r.shared_at ? 'guest' : 'lock'} size={14} /></span>
                <span style={{ minWidth: 0 }}>
                  <span style={{ overflowWrap: 'anywhere' }}>{r.name}</span>
                  <div className="small dim">
                    {[r.label, who === 'all' ? r.applicant_name : null, jobId ? null : r.job_title, r.size ? `${Math.round(r.size / 1024)} KB` : null].filter(Boolean).join(' · ')}
                    {r.shared_at ? <span className="attach-shared"> · shared {fmt(r.shared_at)}{r.shared_by_name ? ` by ${r.shared_by_name}` : ''}</span> : null}
                  </div>
                </span>
              </span>
              <span className="small dim" style={{ whiteSpace: 'nowrap' }}>{fmt(r.at)}</span>
              <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                <button className="kebab" aria-label="File actions" title="File actions" onClick={() => setMenuFor(menuFor === k ? null : k)}>⋮</button>
                {menuFor === k && (
                  <div className="kebab-menu" style={{ minWidth: 220 }}>
                    {r.shared_at
                      ? <button disabled={busy} onClick={() => { setMenuFor(null); shareOne(r, false) }}><Icon name="lock" size={14} /> Stop sharing with guests</button>
                      : <button disabled={busy} onClick={() => { setMenuFor(null); shareOne(r, true) }}><Icon name="guest" size={14} /> Share with guests</button>}
                    <button onClick={() => { setMenuFor(null); dl(r) }}><Icon name="download" size={14} /> Download</button>
                  </div>
                )}
              </div>
            </div>
          )
        })}
        {!shown.length && <div className="muted-note">No file.</div>}
      </div>
    </div>
  )
}

// ---------------- client files: contracts, briefs, anything about the client ----------------
function ClientFiles({ c, setError, setInfo }) {
  const confirm = useConfirm()
  const [files, setFiles] = useState(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef(null)
  const load = () => api(`/careers/clients/${c.id}/files`).then(setFiles).catch((e) => setError(e.message))
  useEffect(() => { load() }, [c.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const upload = async (file) => {
    if (!file) return
    if (file.size > 5 * 1024 * 1024) { setError('Files up to 5 MB'); return }
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file) })
    setBusy(true); setError('')
    try { await api.post(`/careers/clients/${c.id}/files`, { name: file.name, data }); setInfo(`${file.name} added to ${c.name}.`); load() } catch (e) { setError(e.message) } finally { setBusy(false); if (ref.current) ref.current.value = '' }
  }
  const del = async (f) => {
    if (!(await confirm(`Remove ${f.name} from ${c.name}?`, { confirmText: 'Remove' }))) return
    try { await api.delete(`/careers/clients/${c.id}/files/${f.id}`); load() } catch (e) { setError(e.message) }
  }
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>Client files</h2>
        <input ref={ref} type="file" accept=".pdf,.docx,.jpg,.jpeg,.png" style={{ display: 'none' }} onChange={(e) => upload(e.target.files?.[0])} />
        <button className="btn sm" disabled={busy} onClick={() => ref.current?.click()}><Icon name="upload" size={14} /> {busy ? 'Uploading…' : 'Add file'}</button>
      </div>
      <div className="small dim" style={{ marginBottom: 8 }}>Contracts, briefs, job descriptions and other documents about {c.name}. PDF, Word, JPG or PNG, up to 5 MB. Visible to your staff only.</div>
      {!files ? <div className="dim">Loading…</div> : files.length === 0 ? <div className="muted-note">No file yet.</div> : files.map((f) => (
        <div key={f.id} className="list-item">
          <span><Icon name="paperclip" size={14} /> {f.name}<span className="small dim"> · {Math.round(f.size / 1024)} KB · {f.uploaded_by_name || 'staff'} · {fmt(f.created_at)}</span></span>
          <span className="row" style={{ gap: 4 }}>
            <button className="btn ghost sm" onClick={() => downloadFile(`/careers/clients/${c.id}/files/${f.id}`, f.name)} title="Download"><Icon name="download" size={14} /></button>
            <button className="btn ghost sm" onClick={() => del(f)} title="Remove"><Icon name="trash" size={14} /></button>
          </span>
        </div>
      ))}
    </div>
  )
}

// ---------------- guests: people at the client who follow its positions ----------------
const GRANT_LABELS = [['see_names', 'Names', 'Candidate names (otherwise "Candidate 3")'], ['see_stages', 'Stages', 'Pipeline stage of each candidate'], ['see_cvs', 'CVs', 'Download the CVs'], ['see_contacts', 'Contact', 'Email and phone of the candidates'], ['see_notes', 'Notes', 'Your internal notes on the candidates']]
// Which positions a guest follows: all of the client's, or only the ticked ones
function PositionScope({ positions, value, onChange, own }) {
  const some = Array.isArray(value)
  return (
    <div className="guest-scope">
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <label className="small row" style={{ gap: 5 }}><input type="radio" checked={!some} onChange={() => onChange(null)} /> {own ? 'All positions' : 'All positions of this client'}</label>
        <label className="small row" style={{ gap: 5 }}><input type="radio" checked={some} disabled={positions.length === 0} onChange={() => onChange([])} /> Specific positions</label>
      </div>
      {some && (
        <div className="guest-scope-list">
          {positions.map((p) => (
            <label key={p.id} className="small row" style={{ gap: 6 }}>
              <input type="checkbox" checked={value.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))} />
              <span>{p.title}</span>
              {!p.guest_from_stage_id && <span className="badge gray" title="Guests see a position once its visibility stage is set (Edit position → Client visibility)">not shared yet</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
const EMPTY_GUEST = { job_ids: null, user_id: '', name: '', email: '', days: 14, see_names: true, see_stages: true, see_cvs: false, see_contacts: false, see_notes: false }
export function GuestsTab({ c, reload, setError, setInfo, own = false }) {
  const confirm = useConfirm()
  const [form, setForm] = useState(null)
  const [notice, setNotice] = useState(null) // the temporary password, shown once
  const [busy, setBusy] = useState(false)
  const [available, setAvailable] = useState(null) // guest accounts from Settings → Users not yet on this client
  const [scoping, setScoping] = useState(null) // { user_id, job_ids } while a guest's positions are being changed
  const guests = c.guests || []
  const shared = c.positions.filter((p) => p.guest_from_stage_id)
  useEffect(() => { api(`/careers/clients/${c.id}/guests/available`).then(setAvailable).catch(() => setAvailable([])) }, [c.id, guests.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const picked = form?.user_id ? (available || []).find((u) => u.id === Number(form.user_id)) : null
  const add = async () => {
    setBusy(true); setError('')
    try {
      const body = form.user_id ? { ...form, user_id: Number(form.user_id), email: undefined, name: undefined } : { ...form, user_id: undefined }
      const r = await api.post(`/careers/clients/${c.id}/guests`, body)
      setForm(null)
      if (r.created) setNotice({ name: form.name || form.email, email: form.email, password: r.temp_password, expires_at: r.expires_at })
      else setInfo(`${picked ? picked.name : form.email} now follows ${c.name}; the access they already had (exams, other clients) is unchanged.`)
      reload()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const patch = async (g, body, msg) => { try { await api.put(`/careers/clients/${c.id}/guests/${g.user_id}`, body); if (msg) setInfo(msg); reload() } catch (e) { setError(e.message) } }
  const remove = async (g) => {
    if (!(await confirm(`Remove ${g.name} from the guests of ${c.name}? Their guest account stays (Settings → Users).`, { confirmText: 'Remove' }))) return
    try { await api.delete(`/careers/clients/${c.id}/guests/${g.user_id}`); reload() } catch (e) { setError(e.message) }
  }
  return (
    <>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>{own ? 'Reviewers' : `Guests of ${c.name}`}</h2>
          <button className="btn sm" onClick={() => setForm({ ...EMPTY_GUEST })}><Icon name="plus" size={14} /> {own ? 'Add reviewer' : 'Add guest'}</button>
        </div>
        <div className="small dim">{own ? 'People in your organisation who follow recruitment without a staff account: hiring managers, panel or board members. They use the guest portal.' : 'People at the client who follow its recruitment from the guest portal.'} They see the positions shared with them ({shared.length} of {c.positions.length} position{c.positions.length === 1 ? '' : 's'} shared; set the visibility stage on each position), and only the details ticked for them below. Access is time-bound.</div>
      </div>
      {notice && (
        <div className="card" style={{ marginBottom: 12, borderColor: 'var(--success)' }}>
          <div className="stat-label">Guest account created</div>
          <div>{notice.name} can sign in at this platform with <strong>{notice.email}</strong> and the temporary password <code className="mono">{notice.password}</code> (also sent by email; shown here once). Access until {fmt(notice.expires_at)}.</div>
          <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setNotice(null)}>Close</button>
        </div>
      )}
      {form && (
        <div className="modal-backdrop" onClick={() => setForm(null)}>
        <div className="card modal guest-modal" onClick={(e) => e.stopPropagation()}>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <h2 style={{ margin: 0 }}>{own ? 'Add a reviewer' : 'Add a guest'}</h2>
            <button className="btn ghost sm" onClick={() => setForm(null)} aria-label="Close">✕</button>
          </div>
          <div className="field">
            <label>Guest account</label>
            <select value={form.user_id} onChange={(e) => setForm({ ...form, user_id: e.target.value })}>
              <option value="">New guest account (enter the details below)</option>
              {(available || []).map((u) => <option key={u.id} value={u.id}>{u.name} · {u.email}{u.exam_count ? ` · ${u.exam_count} exam${u.exam_count === 1 ? '' : 's'}` : ''}{u.client_count ? ` · ${u.client_count} client${u.client_count === 1 ? '' : 's'}` : ''}{u.expired ? ' · expired' : ''}</option>)}
            </select>
            <div className="small dim">{available === null ? 'Loading the guest accounts…' : available.length ? `${available.length} guest account${available.length === 1 ? '' : 's'} from Settings → Users not yet on this client. Picking one links it at once and keeps the exam access it already has.` : 'No other guest account in Settings → Users yet; a new one is created below.'}</div>
          </div>
          {picked ? (
            <div className="grid grid-3" style={{ gap: 10 }}>
              <div className="field"><label>Guest</label><input value={`${picked.name} · ${picked.email}`} disabled /></div>
              <div className="field"><label>Access until</label><input value={picked.expires_at ? fmt(picked.expires_at) : '—'} disabled /></div>
              <div className="field"><label>Keep open at least (days)</label><input type="number" min="0.5" max="365" step="0.5" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} /></div>
            </div>
          ) : (
            <div className="grid grid-3" style={{ gap: 10 }}>
              <div className="field"><label>Name</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={own ? 'Hiring manager, panel member…' : 'Person at the client'} /></div>
              <div className="field"><label>Email *</label><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder={own ? 'name@yourorganisation.org' : 'name@client.com'} /></div>
              <div className="field"><label>Access (days)</label><input type="number" min="0.5" max="365" step="0.5" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} /></div>
            </div>
          )}
          <div className="small dim" style={{ marginBottom: 6 }}>{picked ? 'The account keeps everything it already follows; the ticks below apply to this client only.' : 'A guest account is created and the login is sent by email. If this email already belongs to a guest account, that account is linked instead.'}</div>
          <div className="row" style={{ gap: 14, flexWrap: 'wrap', marginBottom: 10 }}>
            {GRANT_LABELS.map(([k, label, help]) => <label key={k} className="small row" style={{ gap: 4 }} title={help}><input type="checkbox" checked={!!form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.checked })} /> {label}</label>)}
          </div>
          <div className="field" style={{ marginBottom: 12 }}>
            <label>Positions this guest follows</label>
            <PositionScope own={own} positions={c.positions} value={form.job_ids} onChange={(job_ids) => setForm({ ...form, job_ids })} />
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn ghost" onClick={() => setForm(null)}>Cancel</button>
            <button className="btn" disabled={busy || (!form.user_id && !form.email) || (Array.isArray(form.job_ids) && form.job_ids.length === 0)} onClick={add}>{busy ? 'Saving…' : picked ? 'Link to this client' : 'Add guest'}</button>
          </div>
        </div>
        </div>
      )}
      {guests.length === 0 ? <div className="card muted-note">{own ? 'No reviewer yet.' : 'No guest yet.'}</div> : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead><tr><th>Guest</th><th>Access until</th><th>Positions</th><th>Sees</th><th></th></tr></thead>
            <tbody>
              {guests.map((g) => (
                <tr key={g.user_id}>
                  <td><strong>{g.name}</strong><div className="small dim">{g.email}</div></td>
                  <td className="small">{fmt(g.expires_at)}<div>{g.deleted ? <span className="badge red">Account deleted</span> : g.expired ? <span className="badge amber">Expired</span> : !g.active ? <span className="badge gray">Disabled</span> : <span className="badge green">Active</span>}</div>
                    <div className="row" style={{ gap: 4, marginTop: 4 }}><button className="btn ghost sm" onClick={() => patch(g, { days: 7 }, `${g.name}: access for 7 more days.`)}>+7 d</button><button className="btn ghost sm" onClick={() => patch(g, { days: 30 }, `${g.name}: access for 30 more days.`)}>+30 d</button></div></td>
                  <td className="small" style={{ minWidth: 200 }}>
                    {scoping?.user_id === g.user_id ? (
                      <>
                        <PositionScope own={own} positions={c.positions} value={scoping.job_ids} onChange={(job_ids) => setScoping({ ...scoping, job_ids })} />
                        <div className="row" style={{ gap: 6, marginTop: 8 }}>
                          <button className="btn sm" disabled={Array.isArray(scoping.job_ids) && scoping.job_ids.length === 0} onClick={async () => { await patch(g, { job_ids: scoping.job_ids }); setScoping(null) }}>Save</button>
                          <button className="btn ghost sm" onClick={() => setScoping(null)}>Cancel</button>
                        </div>
                      </>
                    ) : (
                      <>
                        {g.job_ids ? g.job_ids.map((id) => c.positions.find((p) => p.id === id)?.title).filter(Boolean).join(', ') || <span className="dim">None (removed positions)</span> : 'All positions'}
                        <div><button className="btn ghost sm" style={{ marginTop: 4 }} onClick={() => setScoping({ user_id: g.user_id, job_ids: g.job_ids })}><Icon name="pencil" size={12} /> Change</button></div>
                      </>
                    )}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                      {GRANT_LABELS.map(([k, label, help]) => <label key={k} className="small row" style={{ gap: 4 }} title={help}><input type="checkbox" checked={!!g.grants[k]} onChange={(e) => patch(g, { [k]: e.target.checked })} /> {label}</label>)}
                    </div>
                  </td>
                  <td><button className="btn ghost sm" onClick={() => remove(g)} title="Remove from this client"><Icon name="trash" size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
