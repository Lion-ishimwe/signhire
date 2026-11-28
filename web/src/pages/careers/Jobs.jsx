import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import useHiringMode from '../../lib/useHiringMode.js'

// Positions (jobs) of the careers add-on: list, editor and actions menu.
// Used by the Careers page (all clients) and by a client page (one client).
export const JOB_STATUS = { draft: ['gray', 'Draft'], published: ['green', 'Published'], closed: ['red', 'Closed'] }
const EMPLOYMENT = ['Full-time', 'Part-time', 'Contract', 'Internship', 'Temporary', 'Volunteer']
const fmtDay = (d) => (d ? new Date(d).toLocaleDateString() : '—')

// ---------------- positions ----------------
export function JobsTab({ clientId, clientName, setError, setInfo, onChanged }) {
  const confirm = useConfirm()
  const [jobs, setJobs] = useState(null)
  const [edit, setEdit] = useState(null) // null | {} (new) | job
  const load = () => api(`/careers/jobs${clientId ? `?client_id=${clientId}` : ''}`).then(setJobs).then(() => onChanged?.()).catch((e) => setError(e.message))
  useEffect(() => { load() }, [clientId]) // eslint-disable-line react-hooks/exhaustive-deps
  const setStatus = async (j, status) => {
    setError('')
    try { await api.put(`/careers/jobs/${j.id}`, { status }); load(); setInfo(`"${j.title}" is now ${JOB_STATUS[status][1].toLowerCase()}.`) } catch (e) { setError(e.message) }
  }
  const remove = async (j) => {
    if (!(await confirm(`Delete "${j.title}"? Applicants already received are kept.`, { confirmText: 'Delete' }))) return
    try { await api.delete(`/careers/jobs/${j.id}`); load() } catch (e) { setError(e.message) }
  }
  if (!jobs) return <div className="dim">Loading…</div>
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <span className="small dim">{jobs.length} position{jobs.length === 1 ? '' : 's'}. Only published positions appear on the public page, until their closing date.</span>
        <button className="btn" onClick={() => setEdit(clientId ? { client_id: clientId, client_name: clientName } : {})}><Icon name="plus" size={14} /> New position</button>
      </div>
      {jobs.length === 0 && <div className="card muted-note">No position yet. Create one, then publish it to show it on your Jobs page.</div>}
      <div className="grid" style={{ gap: 10 }}>
        {jobs.map((j) => (
          <div className="card" key={j.id}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><Link to={`/careers/positions/${j.id}`} style={{ fontSize: 16, fontWeight: 700 }}>{j.title}</Link>{j.status === 'published' && j.closes_at && new Date(j.closes_at) < new Date(new Date().toDateString()) ? <span className="badge amber" title="The closing date has passed: no longer shown on the public page">Expired</span> : <span className={`badge ${JOB_STATUS[j.status][0]}`}>{JOB_STATUS[j.status][1]}</span>}</div>
                <div className="small dim" style={{ marginTop: 4 }}>{!clientId && j.client_name && <Link to={`/careers/clients/${j.client_id}`} style={{ marginRight: 6 }}><Icon name="briefcase" size={12} /> {j.client_name}</Link>}{[j.department, j.location, j.employment_type].filter(Boolean).join(' · ') || 'No details yet'}{j.closes_at ? ` · closes ${fmtDay(j.closes_at)}` : ''}</div>
                <div className="small" style={{ marginTop: 4 }}><Link to={`/careers/positions/${j.id}`}>{j.applicant_count} applicant{j.applicant_count === 1 ? '' : 's'}</Link>{j.new_count > 0 ? <span className="badge blue" style={{ marginLeft: 6 }}>{j.new_count} new</span> : null}</div>
              </div>
              <JobMenu job={j} onStatus={(st) => setStatus(j, st)} onEdit={() => setEdit(j)} onDelete={() => remove(j)} />
            </div>
          </div>
        ))}
      </div>
      {edit && <JobEditor job={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
    </>
  )
}

// Actions of one position behind a kebab (⋮), closing on any click outside
export function JobMenu({ job, onStatus, onEdit, onDelete }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])
  const pick = (fn) => () => { setOpen(false); fn() }
  return (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="kebab" aria-label="Actions" title="Actions" onClick={() => setOpen((o) => !o)}>⋮</button>
      {open && (
        <div className="kebab-menu" style={{ minWidth: 180 }}>
          {job.status !== 'published' && <button onClick={pick(() => onStatus('published'))}><Icon name="check" size={14} /> Publish</button>}
          {job.status === 'published' && <button onClick={pick(() => onStatus('draft'))}><Icon name="x" size={14} /> Unpublish</button>}
          {job.status !== 'closed' && <button onClick={pick(() => onStatus('closed'))}><Icon name="lock" size={14} /> Close position</button>}
          <button onClick={pick(onEdit)}><Icon name="pencil" size={14} /> Edit</button>
          {onDelete && <><div className="sep" />
          <button className="danger" onClick={pick(onDelete)}><Icon name="trash" size={14} /> Delete</button></>}
        </div>
      )}
    </div>
  )
}

export function JobEditor({ job, onClose, onSaved }) {
  const hm = useHiringMode()
  const [f, setF] = useState({ guest_from_stage_id: job.guest_from_stage_id || '', client_id: job.client_id || '', title: job.title || '', department: job.department || '', location: job.location || '', employment_type: job.employment_type || '', description: job.description || '', closes_at: job.closes_at ? String(job.closes_at).slice(0, 10) : '', status: job.status || 'draft' })
  const [clients, setClients] = useState(null)
  const [stages, setStages] = useState([])
  useEffect(() => { api('/careers/stages').then((rows) => { setStages(rows); const k = rows.find((st) => st.key_guests); if (!job.id && k) setF((x) => (x.guest_from_stage_id ? x : { ...x, guest_from_stage_id: k.id })) }).catch(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api('/careers/clients').then((rows) => { setClients(rows); if (!job.client_id) { const d = rows.find((c) => c.is_default) || rows[0]; if (d) setF((x) => ({ ...x, client_id: x.client_id || d.id })) } }).catch(() => setClients([])) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // the position's offer letter: sent by itself when a candidate enters the Offer stage
  const [offer, setOffer] = useState({ template_id: '', salary: '', signer_id: '' })
  const [clientTpl, setClientTpl] = useState(null) // the offer letter of the position's client, used when the position has none
  const [offerOpts, setOfferOpts] = useState(null)
  const [team, setTeam] = useState([])
  useEffect(() => {
    api('/careers/offer-options').then(setOfferOpts).catch(() => setOfferOpts({ can_send: false, templates: [] }))
    api('/careers/offer-signers').then(setTeam).catch(() => {})
    if (job.id) api(`/careers/jobs/${job.id}/offer-setup`).then((o) => { setOffer({ template_id: o.template_id || '', salary: o.salary || '', signer_id: o.signer_id || '' }); setClientTpl(o.client_template || null) }).catch(() => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (status) => {
    setBusy(true); setErr('')
    const body = { ...f, client_id: f.client_id || null, closes_at: f.closes_at || null, status: status || f.status, guest_from_stage_id: f.guest_from_stage_id ? Number(f.guest_from_stage_id) : null }
    try {
      const saved = job.id ? await api.put(`/careers/jobs/${job.id}`, body) : await api.post('/careers/jobs', body)
      if (offerOpts?.can_send && (job.id || offer.template_id || offer.salary || offer.signer_id)) await api.put(`/careers/jobs/${saved.id}/offer-setup`, { template_id: offer.template_id || null, salary: offer.salary, signer_id: offer.signer_id || null }, { quiet: true })
      onSaved()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><h2 style={{ margin: 0 }}>{job.id ? 'Edit position' : 'New position'}</h2><button className="btn ghost sm" onClick={onClose}>✕</button></div>
        {!hm.own && <div className="field"><label>Client *</label>{clients ? <select value={f.client_id} disabled={!!job.client_name && !job.id} onChange={(e) => setF({ ...f, client_id: e.target.value })}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_default ? ' (your organisation)' : ''}</option>)}</select> : <div className="dim small">Loading clients…</div>}</div>}
        <div className="field"><label>Title *</label><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Human Resources Assistant" /></div>
        <div className="grid grid-3" style={{ gap: 10 }}>
          <div className="field"><label>Department</label><input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></div>
          <div className="field"><label>Location</label><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Kigali / Remote" /></div>
          <div className="field"><label>Type</label><select value={f.employment_type} onChange={(e) => setF({ ...f, employment_type: e.target.value })}><option value="">—</option>{EMPLOYMENT.map((x) => <option key={x}>{x}</option>)}</select></div>
        </div>
        <div className="field"><label>Description *</label><textarea rows="10" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Responsibilities, requirements, what you offer, how the process works…" /></div>
        <div className="field" style={{ maxWidth: 240 }}><label>Closing date (optional)</label><input type="date" value={f.closes_at} onChange={(e) => setF({ ...f, closes_at: e.target.value })} /></div>
        <div className="field" style={{ maxWidth: 420 }}>
          <label>{hm.own ? 'Visible to reviewers (guest accounts)' : 'Client visibility (guest accounts)'}</label>
          <select value={f.guest_from_stage_id} onChange={(e) => setF({ ...f, guest_from_stage_id: e.target.value })}>
            <option value="">{hm.own ? 'Not shared with reviewers' : "Not shared with the client's guests"}</option>
            {stages.filter((st) => st.kind !== 'rejected').map((st) => <option key={st.id} value={st.id}>From “{st.name}” onwards</option>)}
          </select>
          <div className="small dim">{hm.own ? 'Your reviewers see the candidates who reached this stage, with the details each one was granted (Careers → Reviewers).' : "The client's guests see the candidates who reached this stage, with the details each guest was granted (Client → Guests)."}</div>
        </div>
        {offerOpts?.can_send && (
          <div className="job-offer">
            <div className="stat-label">Offer letter (optional)</div>
            <div className="small dim" style={{ margin: '2px 0 10px' }}>Choose a document template and the candidate receives the offer letter to sign as soon as they are moved to the Offer stage. After they sign, it goes to the person who signs for the company, and everyone receives the signed copy by email.</div>
            {offerOpts.templates.length === 0 ? <div className="small dim">You have no document template yet. Create one in Docs → Templates, with a signer left without a name for the candidate.</div> : (
              <div className="job-offer-grid">
                <div className="field" style={{ margin: 0 }}><label>Offer template</label>
                  <select value={offer.template_id} onChange={(e) => setOffer({ ...offer, template_id: e.target.value })}>
                    <option value="">{clientTpl ? `${hm.own ? 'Your offer letter' : "The client's offer letter"}: ${clientTpl.title}` : 'No automatic offer'}</option>
                    {offerOpts.templates.map((x) => <option key={x.id} value={x.id} disabled={x.open_signers === 0}>{x.title}{x.open_signers === 0 ? ' (no open signer)' : ''}</option>)}
                  </select>
                </div>
                <div className="field" style={{ margin: 0 }}><label>Proposed salary</label><input value={offer.salary} disabled={!offer.template_id && !clientTpl} maxLength={120} placeholder="RWF 1,200,000 per month" onChange={(e) => setOffer({ ...offer, salary: e.target.value })} /></div>
                <div className="field" style={{ margin: 0 }}><label>Signs for the company</label>
                  <select value={offer.signer_id} disabled={!offer.template_id && !clientTpl} onChange={(e) => setOffer({ ...offer, signer_id: e.target.value })}>
                    <option value="">Whoever moves the candidate</option>
                    {team.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}
        {err && <div className="error-text" style={{ marginBottom: 8 }}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn ghost" disabled={busy} onClick={() => save(f.status === 'published' ? 'published' : 'draft')}>{busy ? 'Saving…' : 'Save'}</button>
          {f.status !== 'published' && <button className="btn" disabled={busy} onClick={() => save('published')}>Save & publish</button>}
        </div>
      </div>
    </div>
  )
}

