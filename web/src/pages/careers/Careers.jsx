import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, auth, downloadFile } from '../../api.js'
import { ScoreBadge, AiReview, EmailModal } from './Screening.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { JobsTab } from './Jobs.jsx'
import { ClientsTab, GuestsTab } from './Clients.jsx'
import ClientTemplates from './ClientTemplates.jsx'
import useHiringMode from '../../lib/useHiringMode.js'
import { DropReason } from './Position.jsx'
import AssignModal, { sendPaidRequest } from './AssignModal.jsx'
import { OffersCard, OfferModal } from './Offers.jsx'
import ExportModal from './ExportModal.jsx'

// Careers (add-on): the two public pages, the positions and the applicants.
const APP_STATUS = { new: ['blue', 'New'], shortlisted: ['amber', 'Shortlisted'], rejected: ['red', 'Rejected'], hired: ['green', 'Hired'] }
const TALENT_STATUS = { new: ['blue', 'New'], contacted: ['amber', 'Contacted'], archived: ['gray', 'Archived'] }
const fmt = (d) => (d ? new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—')

export default function Careers() {
  const [params, setParams] = useSearchParams()
  const hm = useHiringMode()
  const tab = params.get('tab') || (hm.own ? 'jobs' : 'clients')
  const setTab = (t) => setParams({ tab: t })
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  if (!hm.ready) return <div className="dim">Loading…</div>
  // an organisation that hires for itself: no clients on screen, its positions come first
  if (hm.own) {
    const shown = tab === 'clients' ? 'jobs' : tab
    return (
      <>
        <div className="page-head">
          <div><h1>Careers</h1><div className="small dim">Your positions and the people who applied. The public pages, their design and the application form are in <Link to="/settings?tab=career">Settings → Career</Link>.</div></div>
        </div>
        <div className="tabs">
          <button className={`tab${shown === 'jobs' ? ' active' : ''}`} onClick={() => setTab('jobs')}>Positions</button>
          <button className={`tab${shown === 'applicants' ? ' active' : ''}`} onClick={() => setTab('applicants')}>Applicants</button>
          <button className={`tab${shown === 'talent' ? ' active' : ''}`} onClick={() => setTab('talent')}>Talent pool</button>
          <button className={`tab${shown === 'reviewers' ? ' active' : ''}`} onClick={() => setTab('reviewers')}>Reviewers</button>
          <button className={`tab${shown === 'templates' ? ' active' : ''}`} onClick={() => setTab('templates')}>Templates</button>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
        {shown === 'jobs' && <JobsTab clientId={hm.ownClientId} setError={setError} setInfo={setInfo} />}
        {shown === 'applicants' && <ApplicantsTab setError={setError} setInfo={setInfo} />}
        {shown === 'talent' && <TalentTab setError={setError} setInfo={setInfo} />}
        {(shown === 'reviewers' || shown === 'templates') && <OwnClient id={hm.ownClientId} show={shown} setError={setError} setInfo={setInfo} />}
      </>
    )
  }
  return (
    <>
      <div className="page-head">
        <div><h1>Careers</h1><div className="small dim">Your clients, their positions and the people who applied. The public pages, their design and the application form are in <Link to="/settings?tab=career">Settings → Career</Link>.</div></div>
      </div>
      <div className="tabs">
        <button className={`tab${tab === 'clients' ? ' active' : ''}`} onClick={() => setTab('clients')}>Clients</button>
        <button className={`tab${tab === 'jobs' ? ' active' : ''}`} onClick={() => setTab('jobs')}>All positions</button>
        <button className={`tab${tab === 'applicants' ? ' active' : ''}`} onClick={() => setTab('applicants')}>Applicants</button>
        <button className={`tab${tab === 'talent' ? ' active' : ''}`} onClick={() => setTab('talent')}>Talent pool</button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {tab === 'clients' && <ClientsTab setError={setError} setInfo={setInfo} />}
      {tab === 'jobs' && <JobsTab setError={setError} setInfo={setInfo} />}
      {tab === 'applicants' && <ApplicantsTab setError={setError} setInfo={setInfo} />}
      {tab === 'talent' && <TalentTab setError={setError} setInfo={setInfo} />}
    </>
  )
}

// ---------------- applicants ----------------
// The organisation's own (silent) client carries its reviewers and its templates
function OwnClient({ id, show, setError, setInfo }) {
  const [c, setC] = useState(null)
  const load = () => (id ? api(`/careers/clients/${id}`).then(setC).catch((e) => setError(e.message)) : null)
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return <div className="dim">Loading…</div>
  return show === 'reviewers' ? <GuestsTab c={c} own reload={load} setError={setError} setInfo={setInfo} /> : <ClientTemplates c={c} own setError={setError} setInfo={setInfo} />
}

function ApplicantsTab({ setError, setInfo }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState(null)
  const [jobs, setJobs] = useState([])
  const [filter, setFilter] = useState({ job_id: '', status: '', q: '' })
  const [open, setOpen] = useState(null)
  const [exporting, setExporting] = useState(false)
  const load = () => {
    // people who applied for a position; the talent pool has its own tab
    const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(filter).filter(([, v]) => v)), job_id: filter.job_id || 'positions' }).toString()
    api(`/careers/applicants?${qs}`).then(setRows).catch((e) => setError(e.message))
  }
  useEffect(() => { api('/careers/jobs').then(setJobs).catch(() => {}) }, [])
  useEffect(() => { const t = setTimeout(load, filter.q ? 300 : 0); return () => clearTimeout(t) }, [filter]) // eslint-disable-line react-hooks/exhaustive-deps
  const makeCandidate = async (a) => {
    if (!(await confirm(`Create a candidate account for ${a.name}? They receive an email with a temporary password and can then be assigned exams and interviews.`, { danger: false, confirmText: 'Create account' }))) return
    try { const r = await api.post(`/careers/applicants/${a.id}/candidate`); setInfo(r.linked ? `${a.name} already had an account; it is now linked to this application.` : `Candidate account ${r.candidate_no} created for ${a.name}.`); load() } catch (e) { setError(e.message) }
  }
  const remove = async (a) => {
    if (!(await confirm(`Delete ${a.name}'s application and CV? This cannot be undone.`, { confirmText: 'Delete' }))) return
    try { await api.delete(`/careers/applicants/${a.id}`); load() } catch (e) { setError(e.message) }
  }
  const isAdmin = auth.user?.role === 'admin'
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <select style={{ width: 'auto' }} value={filter.job_id} onChange={(e) => setFilter({ ...filter, job_id: e.target.value })}>
          <option value="">All positions</option>
          {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
        </select>
        <select style={{ width: 'auto' }} value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
          <option value="">Any status</option>{Object.entries(APP_STATUS).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}
        </select>
        <input style={{ width: 260 }} placeholder="Search name, email or CV text…" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
        {rows && <span className="small dim">{rows.length} applicant{rows.length === 1 ? '' : 's'}</span>}
        <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={() => setExporting(true)}><Icon name="download" size={15} /> Export to Excel</button>
      </div>
      {exporting && <ExportModal preset={{ scope: 'positions', job_id: filter.job_id }} onClose={() => setExporting(false)} />}
      {!rows ? <div className="dim">Loading…</div> : rows.length === 0 ? <div className="card muted-note">No applicant yet. Share your public pages to receive applications.</div> : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead><tr><th>Applicant</th><th>Position</th><th>Applied</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td><span className="row" style={{ gap: 6, alignItems: 'center' }}><strong>{a.name}</strong><ScoreBadge score={a.ai_score} status={a.ai_status} /></span><div className="small dim">{a.email}{a.phone ? ` · ${a.phone}` : ''}</div></td>
                  <td>{a.job_id ? <Link to={`/careers/positions/${a.job_id}`}>{a.job_title}</Link> : <span className="dim">Talent pool</span>}{a.client_name && <div className="small dim">{a.client_name}</div>}</td>
                  <td className="small">{fmt(a.applied_at)}</td>
                  <td>
                    <span className={`badge ${a.stage_kind === 'hired' ? 'green' : a.stage_kind === 'rejected' ? 'red' : 'blue'}`}>{a.stage_name || APP_STATUS[a.status]?.[1] || a.status}</span>
                    {a.candidate_user_id && <div className="small dim" style={{ marginTop: 4 }}><Icon name="check" size={12} /> candidate account</div>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn ghost sm" onClick={() => setOpen(a)}>Open</button>{' '}
                    <button className="btn ghost sm" onClick={() => downloadFile(`/careers/applicants/${a.id}/cv`, a.cv_name || 'cv')}><Icon name="download" size={14} /> CV</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ApplicantModal id={open.id} onClose={() => setOpen(null)} onCandidate={makeCandidate} onDelete={isAdmin ? remove : null} onChanged={load} setError={setError} />}
    </>
  )
}

// ---------------- talent pool ----------------
// People who left their CV through the public Talent pool page: no position,
// no pipeline, a simple status, and "Consider for a position" when one fits.
function TalentTab({ setError, setInfo }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState(null)
  const [filter, setFilter] = useState({ talent_status: '', q: '' })
  const [open, setOpen] = useState(null)
  const load = () => {
    const qs = new URLSearchParams({ job_id: 'talent', ...Object.fromEntries(Object.entries(filter).filter(([, v]) => v)) }).toString()
    api(`/careers/applicants?${qs}`).then(setRows).catch((e) => setError(e.message))
  }
  useEffect(() => { const t = setTimeout(load, filter.q ? 300 : 0); return () => clearTimeout(t) }, [filter]) // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async (a) => {
    if (!(await confirm(`Remove ${a.name} from the talent pool, with their CV and attachments? This cannot be undone.`, { confirmText: 'Remove' }))) return
    try { await api.delete(`/careers/applicants/${a.id}`); load() } catch (e) { setError(e.message) }
  }
  const isAdmin = auth.user?.role === 'admin'
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <select style={{ width: 'auto' }} value={filter.talent_status} onChange={(e) => setFilter({ ...filter, talent_status: e.target.value })}>
          <option value="">Any status</option>{Object.entries(TALENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}
        </select>
        <input style={{ width: 280 }} placeholder="Search name, email, answers or CV text…" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
        {rows && <span className="small dim">{rows.length} {rows.length === 1 ? 'person' : 'people'}</span>}
      </div>
      {!rows ? <div className="dim">Loading…</div> : rows.length === 0 ? <div className="card muted-note">Nobody in the talent pool yet. People join it through your public Talent pool page.</div> : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead><tr><th>Person</th><th>Joined</th><th>Attachments</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td><span className="row" style={{ gap: 6, alignItems: 'center' }}><strong>{a.name}</strong><ScoreBadge score={a.ai_score} status={a.ai_status} /></span><div className="small dim">{a.email}{a.phone ? ` · ${a.phone}` : ''}</div></td>
                  <td className="small">{fmt(a.applied_at)}</td>
                  <td className="small"><Icon name="paperclip" size={13} /> CV{a.files_count ? ` + ${a.files_count} file${a.files_count === 1 ? '' : 's'}` : ''}</td>
                  <td>
                    <span className={`badge ${TALENT_STATUS[a.talent_status]?.[0] || 'blue'}`}>{TALENT_STATUS[a.talent_status]?.[1] || a.talent_status}</span>
                    {a.shared_clients > 0 && <div className="small dim" style={{ marginTop: 4 }}><Icon name="guest" size={12} /> shared with {a.shared_clients} client{a.shared_clients === 1 ? '' : 's'}</div>}
                    {a.candidate_user_id && <div className="small dim" style={{ marginTop: 4 }}><Icon name="check" size={12} /> candidate account</div>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn ghost sm" onClick={() => setOpen(a)}>Open</button>{' '}
                    <button className="btn ghost sm" onClick={() => downloadFile(`/careers/applicants/${a.id}/cv`, a.cv_name || 'cv')}><Icon name="download" size={14} /> CV</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ApplicantModal id={open.id} onClose={() => setOpen(null)} onDelete={isAdmin ? remove : null} onChanged={load} setError={setError} />}
    </>
  )
}

// The applicant's actions behind a kebab (⋮): items are { icon, label, run, danger? }, falsy ones skipped; the danger one sits after a separator
function ApplicantMenu({ items }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])
  const list = items.filter(Boolean)
  const main = list.filter((x) => !x.danger)
  const danger = list.filter((x) => x.danger)
  const pick = (fn) => () => { setOpen(false); fn() }
  return (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="kebab" aria-label="Applicant actions" title="Applicant actions" onClick={() => setOpen((o) => !o)}>⋮</button>
      {open && (
        <div className="kebab-menu" style={{ minWidth: 240 }}>
          {main.map((x) => <button key={x.label} onClick={pick(x.run)}><Icon name={x.icon} size={14} /> {x.label}</button>)}
          {danger.length > 0 && <div className="sep" />}
          {danger.map((x) => <button key={x.label} className="danger" onClick={pick(x.run)}><Icon name={x.icon} size={14} /> {x.label}</button>)}
        </div>
      )}
    </div>
  )
}

// Share a talent pool entry's files with the guests of a client, file by file;
// what is already shared is listed per client and can be withdrawn
function ShareTalentModal({ applicant, onClose, setError }) {
  const [clients, setClients] = useState(null)
  const [state, setState] = useState(null) // { files, clients: [{ client_id, client_name, keys }] }
  const [clientId, setClientId] = useState('')
  const [keys, setKeys] = useState(null) // null = every file
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setErr] = useState('')
  const reload = () => api(`/careers/applicants/${applicant.id}/shares`).then(setState).catch((e) => setErr(e.message))
  useEffect(() => { api('/careers/clients').then(setClients).catch((e) => setErr(e.message)); reload() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const allKeys = (state?.files || []).map((x) => x.key)
  const chosen = keys || allKeys
  const toggle = (k) => setKeys((cur) => { const c = new Set(cur || allKeys); if (c.has(k)) c.delete(k); else c.add(k); return [...c] })
  const run = async (body, msg) => {
    setBusy(true); setErr('')
    try { const r = await api.post(`/careers/applicants/${applicant.id}/share`, body); setNote(msg(r)); await reload() } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const share = () => run({ client_id: Number(clientId), keys: chosen, shared: true }, (r) => `${r.changed} file${r.changed === 1 ? '' : 's'} shared with the guests of ${clients.find((c) => c.id === Number(clientId))?.name}.`)
  const stop = (c) => run({ client_id: c.client_id, keys: c.keys, shared: false }, () => `No longer shared with the guests of ${c.client_name}.`)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}><h2 style={{ margin: 0 }}>Share {applicant.name}'s files</h2><button className="btn ghost sm" onClick={onClose}>✕</button></div>
        <div className="small dim" style={{ marginBottom: 10 }}>The guests of the chosen client see this person under "Talent pool shared with you" on their portal and can download the files you tick. Nothing else about the person is shown.</div>
        {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
        {note && <div className="muted-note" style={{ marginBottom: 8 }}>{note}</div>}
        {state?.clients?.length > 0 && (
          <div className="card" style={{ background: 'var(--bg)', marginBottom: 10 }}>
            <div className="stat-label" style={{ marginBottom: 4 }}>Currently shared</div>
            {state.clients.map((c) => (
              <div key={c.client_id} className="row small" style={{ gap: 10, padding: '3px 0', justifyContent: 'space-between', alignItems: 'center' }}>
                <span><strong>{c.client_name}</strong> <span className="dim">· {c.keys.map((k) => state.files.find((x) => x.key === k)?.label || k).join(', ')}{c.shared_by_name ? ` · by ${c.shared_by_name}` : ''}</span></span>
                <button className="btn ghost sm" disabled={busy} onClick={() => stop(c)}><Icon name="x" size={13} /> Stop sharing</button>
              </div>
            ))}
          </div>
        )}
        <div className="field"><label>Client</label>
          <select value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">{clients ? 'Choose a client…' : 'Loading…'}</option>
            {(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="field"><label>Files</label>
          {(state?.files || []).map((x) => (
            <label key={x.key} className="row small" style={{ gap: 8, alignItems: 'center', padding: '2px 0' }}>
              <input type="checkbox" style={{ width: 16 }} checked={chosen.includes(x.key)} onChange={() => toggle(x.key)} /> {x.label} <span className="dim">· {x.name}</span>
            </label>
          ))}
          {state && state.files.length === 0 && <div className="small dim">No file to share.</div>}
        </div>
        <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onClose}>Close</button>
          <button className="btn" disabled={!clientId || !chosen.length || busy} onClick={share}><Icon name="guest" size={14} /> {busy ? 'Sharing…' : 'Share with guests'}</button>
        </div>
      </div>
    </div>
  )
}

// Pick the position a talent pool entry is considered for
function ConsiderModal({ applicant, onClose, onDone, setError }) {
  const [jobs, setJobs] = useState(null)
  const [jobId, setJobId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError2] = useState('') // shown inside the dialog, which covers the page's own error line
  useEffect(() => { api('/careers/jobs').then((rows) => setJobs(rows.filter((j) => j.status !== 'closed'))).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    if (!jobId) return
    setBusy(true); setError2('')
    try { const r = await api.post(`/careers/applicants/${applicant.id}/consider`, { job_id: Number(jobId) }); onDone(r); onClose() } catch (e) { setError2(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Consider {applicant.name} for a position</h2>
        <div className="small dim" style={{ marginBottom: 10 }}>A copy of their profile, answers, CV and attachments joins that position's applicants at the first stage. Their talent pool entry stays.</div>
        <div className="field"><label>Position</label>
          <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
            <option value="">{jobs ? 'Choose a position…' : 'Loading…'}</option>
            {(jobs || []).map((j) => <option key={j.id} value={j.id}>{j.title}{j.client_name ? ` · ${j.client_name}` : ''}{j.status !== 'published' ? ` (${j.status})` : ''}</option>)}
          </select>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
        <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!jobId || busy} onClick={go}>{busy ? 'Adding…' : 'Add to applicants'}</button>
        </div>
      </div>
    </div>
  )
}

export function ApplicantModal({ id, stages: stagesProp, onClose, onCandidate, onDelete, onChanged, onMoved, setError }) {
  const confirm = useConfirm()
  const [a, setA] = useState(null)
  const [note, setNote] = useState('')
  const [stages, setStages] = useState(stagesProp || null)
  const [drop, setDrop] = useState(null)
  const [assign, setAssign] = useState(null) // stage waiting for the exam or assessment to assign
  const [mail, setMail] = useState(false)
  const [consider, setConsider] = useState(false)
  const [share, setShare] = useState(false) // talent pool: share files with a client's guests
  const [offer, setOffer] = useState(false)
  const [info, setInfo] = useState('')
  const reload = () => api(`/careers/applicants/${id}`).then((x) => { setA(x); setNote(x.note || '') }).catch((e) => setError(e.message))
  useEffect(() => { reload() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!stagesProp) api('/careers/stages').then(setStages).catch(() => {}) }, [stagesProp])
  const saveNote = async () => { try { await api.put(`/careers/applicants/${id}`, { note }); onChanged() } catch (e) { setError(e.message) } }
  const setTalentStatus = async (talent_status) => { try { await api.put(`/careers/applicants/${id}`, { talent_status }); reload(); onChanged() } catch (e) { setError(e.message) } }
  const moveTo = async (stage, extra = {}) => {
    if (stage.kind === 'rejected' && !extra.drop_reason) { setDrop(stage); return }
    if (stage.assigns && extra.assign === undefined) { setAssign(stage); return }
    const { assign: _asked, paid, ...body } = extra
    if (paid) { delete body.test_id; delete body.norm_group_id } // a priced assessment is requested after the move, not assigned
    try {
      const r = await api.put(`/careers/applicants/${id}/stage`, { stage_id: stage.id, ...body })
      if (paid) { try { const said = await sendPaidRequest(extra, [Number(id)]); setInfo(`${a.name} moved to ${stage.name}. ${said}`) } catch (e) { setError(`${a.name} moved to ${stage.name}, but the request was not sent: ${e.message}`) } }
      if (r.assigned) setInfo((m) => `${m || `${a.name} moved to ${stage.name}.`} ${r.assigned.already ? `They already had “${r.assigned.title}”.` : `“${r.assigned.title}” was assigned and they were told by email.`}`)
      if (r.assign_warning) setError(`${a.name} moved to ${stage.name}, but nothing was assigned: ${r.assign_warning}`)
      if (r.account_created) setInfo(`Candidate account created; the login was sent to ${a.email}.`)
      else if (r.account_warning) setError(`Moved to ${stage.name}, but no candidate account: ${r.account_warning}`)
      if (r.contract_sent) setInfo(`${a.name} moved to ${stage.name}. The contract was sent to them to sign.`)
      else if (r.contract_warning) setError(r.contract_warning)
      if (r.offer_sent) setInfo(`${a.name} moved to ${stage.name}. The offer letter was sent to them to sign.`)
      else if (r.offer_warning) setError(r.offer_warning)
      reload(); onChanged(); onMoved?.()
    } catch (e) { setError(e.message) }
  }
  const makeCandidate = onCandidate || (async (x) => {
    if (!(await confirm(`Create a candidate account for ${x.name}? They receive an email with a temporary password and can then be assigned exams and interviews.`, { danger: false, confirmText: 'Create account' }))) return
    try { await api.post(`/careers/applicants/${x.id}/candidate`); reload(); onChanged() } catch (e) { setError(e.message) }
  })
  if (!a) return null
  const isTalent = !a.job_id // a talent pool entry: no pipeline, a simple status instead
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: 'min(820px, 100vw - 32px)' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <div><div className="row" style={{ gap: 8, alignItems: 'center' }}><h2 style={{ margin: 0 }}>{a.name}</h2><ScoreBadge score={a.ai_score} status={a.ai_status} /></div><div className="small dim">{a.email}{a.phone ? ` · ${a.phone}` : ''} · {a.job_title || 'Talent pool'} · applied {fmt(a.applied_at)}</div></div>
          <div className="row" style={{ gap: 4, alignItems: 'center' }}>
            <Link className="btn ghost sm" to={`/careers/applicants/${a.id}`} onClick={onClose}><Icon name="external-link" size={14} /> Full profile</Link>
            <ApplicantMenu
              items={[
                { icon: 'download', label: `Download CV (${a.cv_name}${a.cv_size ? `, ${Math.round(a.cv_size / 1024)} KB` : ''})`, run: () => downloadFile(`/careers/applicants/${a.id}/cv`, a.cv_name || 'cv') },
                isTalent && { icon: 'plus', label: 'Consider for a position', run: () => setConsider(true) },
                isTalent && { icon: 'guest', label: "Share files with a client's guests", run: () => setShare(true) },
                { icon: 'mail', label: 'Send email', run: () => setMail(true) },
                !a.candidate_user_id && { icon: 'users', label: 'Create candidate account', run: () => makeCandidate(a) },
                onDelete && { icon: 'trash', label: 'Delete', danger: true, run: () => { onClose(); onDelete(a) } },
              ]}
            />
            <button className="btn ghost sm" onClick={onClose}>✕</button>
          </div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '8px 0 12px' }}>
          {!isTalent && stages && (
            <select value={a.stage_id || ''} onChange={(e) => { const st = stages.find((x) => x.id === Number(e.target.value)); if (st) moveTo(st) }} style={{ width: 'auto' }} title="Pipeline stage">
              {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
          )}
          {isTalent && (
            <select value={a.talent_status || 'new'} onChange={(e) => setTalentStatus(e.target.value)} style={{ width: 'auto' }} title="Talent pool status">
              {Object.entries(TALENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v[1]}</option>)}
            </select>
          )}
          {a.candidate_user_id && <span className="badge green">Candidate account linked</span>}
          <span className="small dim"><Icon name="paperclip" size={13} /> {a.cv_name}{a.files?.length ? ` + ${a.files.length} file${a.files.length === 1 ? '' : 's'}` : ''} · actions in the ⋮ menu</span>
        </div>
        {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
        {!isTalent && <OffersCard applicantId={a.id} canOffer={!['hired', 'rejected'].includes(a.stage_kind)} onMake={() => setOffer(true)} />}
        {offer && <OfferModal applicant={a} jobTitle={a.job_title} onClose={() => setOffer(false)} />}
        <div style={{ marginBottom: 10 }}><AiReview a={a} onChanged={() => { reload(); onChanged() }} setError={setError} /></div>
        {isTalent && a.positions?.length > 0 && (
          <div className="card" style={{ background: 'var(--bg)', marginBottom: 10 }}>
            <div className="stat-label" style={{ marginBottom: 4 }}>Considered for</div>
            {a.positions.map((p) => <div key={p.id} className="row small" style={{ gap: 10, padding: '3px 0', justifyContent: 'space-between' }}><Link to={`/careers/positions/${p.job_id}`}>{p.job_title}</Link><span className={`badge ${p.stage_kind === 'hired' ? 'green' : p.stage_kind === 'rejected' ? 'red' : 'blue'}`}>{p.stage_name || 'New'}</span></div>)}
          </div>
        )}
        {a.cover_note && <div className="card" style={{ background: 'var(--bg)', marginBottom: 10 }}><div className="stat-label">Cover letter</div><div style={{ whiteSpace: 'pre-wrap' }}>{a.cover_note}</div></div>}
        {a.answers?.length > 0 && (
          <div className="card" style={{ background: 'var(--bg)', marginBottom: 10 }}>
            <div className="stat-label" style={{ marginBottom: 4 }}>Answers</div>
            {a.answers.map((x) => <div key={x.key} className="row small" style={{ gap: 10, padding: '3px 0' }}><span className="dim" style={{ minWidth: 160 }}>{x.label}</span><span>{String(x.value)}</span></div>)}
          </div>
        )}
        {a.files?.length > 0 && (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
            {a.files.map((x) => <button key={x.key} className="btn ghost sm" onClick={() => downloadFile(`/careers/applicants/${a.id}/files/${x.key}`, x.name)}><Icon name="paperclip" size={14} /> {x.label}: {x.name}</button>)}
          </div>
        )}
        <div className="field"><label>Internal note</label><textarea rows="2" value={note} onChange={(e) => setNote(e.target.value)} onBlur={saveNote} placeholder="Visible to your staff only" /></div>
        {a.drop_reason && <div className="small" style={{ color: 'var(--error)', marginBottom: 8 }}>Dropped: {a.drop_reason}</div>}
        {(a.attempts?.length > 0 || a.interviews?.length > 0) && (
          <div className="card" style={{ background: 'var(--bg)', marginBottom: 10 }}>
            <div className="stat-label" style={{ marginBottom: 4 }}>Assessments and interviews</div>
            {a.attempts.map((t) => <div key={'t' + t.id} className="row small" style={{ gap: 10, padding: '3px 0', justifyContent: 'space-between' }}><span><Icon name="exams" size={13} /> {t.exam_code} · {t.exam_title}</span><span>{t.status === 'marked' || t.status === 'submitted' ? <Link to={`/monitor/marking/${t.id}`}>{t.total_score != null ? `${t.total_score}/${t.max_score}` : t.status}</Link> : <span className="dim">{t.status}</span>}</span></div>)}
            {a.interviews.map((v) => <div key={'v' + v.id} className="row small" style={{ gap: 10, padding: '3px 0', justifyContent: 'space-between' }}><span><Icon name="interview" size={13} /> {v.title}</span><span>{['submitted', 'reviewed'].includes(v.status) ? <Link to={`/interviews/${v.interview_id}/review/${v.id}`}>{v.status}</Link> : <span className="dim">{v.status}</span>}</span></div>)}
          </div>
        )}
        {a.emails?.length > 0 && (
          <details style={{ marginBottom: 10 }}><summary className="small dim" style={{ cursor: 'pointer' }}>Emails sent ({a.emails.length})</summary>
            {a.emails.map((m) => <div key={m.id} className="small" style={{ padding: '3px 0' }}>{new Date(m.created_at).toLocaleString()} · <strong>{m.subject}</strong> <span className="dim">· {m.status}</span></div>)}
          </details>
        )}
        {a.history?.length > 0 && (
          <details style={{ marginBottom: 10 }}><summary className="small dim" style={{ cursor: 'pointer' }}>Stage history ({a.history.length})</summary>
            {a.history.map((h) => <div key={h.id} className="small" style={{ padding: '3px 0' }}>{new Date(h.created_at).toLocaleString()} · {h.from_name ? `${h.from_name} → ` : ''}<strong>{h.to_name}</strong>{h.by_name ? ` by ${h.by_name}` : ''}{h.note ? <span className="dim"> · {h.note}</span> : null}</div>)}
          </details>
        )}
        {a.cv_text ? (
          <details><summary className="small dim" style={{ cursor: 'pointer' }}>CV text (extracted for search)</summary><div className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto', marginTop: 6, padding: 8, background: 'var(--bg)', borderRadius: 6 }}>{a.cv_text}</div></details>
        ) : <div className="small dim">The CV text could not be read; download the file to view it.</div>}
      </div>
      {assign && <AssignModal applicants={[a]} stage={assign} onClose={() => setAssign(null)} onPick={(extra) => { const st = assign; setAssign(null); moveTo(st, extra) }} />}
      {drop && <DropReason applicant={a} stage={drop} onClose={() => setDrop(null)} onPick={(reason) => { const st = drop; setDrop(null); moveTo(st, { drop_reason: reason }) }} />}
      {share && <ShareTalentModal applicant={a} onClose={() => { setShare(false); onChanged() }} setError={setError} />}
      {consider && <ConsiderModal applicant={a} onClose={() => setConsider(false)} onDone={(r) => { setInfo(`${a.name} is now among the applicants of ${r.job_title}.`); reload(); onChanged() }} setError={setError} />}
      {mail && <EmailModal applicant={a} onClose={() => setMail(false)} onSent={(r) => { setInfo(r.delivered ? `Email sent to ${r.to}.` : `Email to ${r.to} saved in the outbox (sending is not configured on this server).`); reload() }} setError={setError} />}
    </div>
  )
}
