import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, auth, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import SignaturePad from '../../components/SignaturePad.jsx'
import { STATUS, SECTION_NAMES, Avatar, StatusBadge, SectionFields, SectionView, Documents, fullName, tenure, when } from './common.jsx'
import { BalanceCards, RequestModal } from './leaveCommon.jsx'
import LeaveHistory from './LeaveHistory.jsx'
import { EmployeeAssets } from './Assets.jsx'
import EmployeePay from './EmployeePay.jsx'

// One employee: the header card (contact, supervisor, joining date, signature),
// and the tabs Profile, Team and Documents. More tabs arrive with Leave and Payroll.
const SECTIONS = ['personal', 'identification', 'work', 'payment']

export default function EmployeeProfile() {
  const { id } = useParams()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'profile'
  const [d, setD] = useState(null)
  const [opts, setOpts] = useState(null)
  const [docs, setDocs] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [editing, setEditing] = useState(null) // 'top' or a section key
  const [draft, setDraft] = useState({})
  const [signing, setSigning] = useState(false)
  const [statusOpen, setStatusOpen] = useState(false)
  const [leave, setLeave] = useState(null)
  const [asking, setAsking] = useState(null)
  const loadLeave = () => api(`/people/leave/employees/${id}/balances`).then(setLeave).catch(() => setLeave({ balances: [] }))
  const photo = useRef(null)
  const base = `/people/employees/${id}`
  const load = () => api(base).then(setD).catch((e) => setError(e.message))
  const loadDocs = () => api(`${base}/documents`).then(setDocs).catch((e) => setError(e.message))
  useEffect(() => { setD(null); setDocs(null); setLeave(null); load(); loadDocs(); loadLeave() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api('/people/options').then(setOpts).catch(() => {}) }, [])
  // the Pay tab is for those who may see pay (its own permission)
  const [canPay, setCanPay] = useState(false)
  useEffect(() => { api('/people/status').then((s) => setCanPay(!!s?.can_payroll)).catch(() => {}) }, [])

  if (error && !d) return <div className="error-text">{error}</div>
  if (!d || !opts) return <div className="dim">Loading…</div>
  const e = d.employee
  const agency = opts.mode === 'agency' && opts.employers.length > 1
  const put = async (body, done) => {
    setError('')
    try { const r = await api.put(base, body); setD({ ...d, employee: r.employee }); setEditing(null); done?.() } catch (err) { setError(err.message) }
  }
  const startEdit = (k) => { setDraft(k === 'top' ? { first_name: e.first_name, last_name: e.last_name, email: e.email, phone: e.phone || '', job_title: e.job_title || '', department_id: e.department_id || '', branch_id: e.branch_id || '', supervisor_id: e.supervisor_id || '', joining_date: e.joining_date || '', client_id: e.client_id || '' } : { ...e[k] }); setEditing(k) }
  const saveEdit = () => {
    if (editing === 'top') return put(draft)
    // send every field of the section, so an emptied one is cleared
    put({ [editing]: Object.fromEntries(opts.sections[editing].map((f) => [f.key, draft[f.key] ?? ''])) })
  }
  const setStatus = async (status) => {
    setStatusOpen(false)
    if (status === e.status) return
    if (['terminated', 'deceased', 'retired', 'suspended'].includes(status) && !(await confirm(`Change ${fullName(e)} to ${STATUS[status][1]}? ${STATUS[status][2]}`, { confirmText: 'Change status' }))) return
    try { await api.post(`${base}/status`, { status }); load() } catch (err) { setError(err.message) }
  }
  const invite = async () => {
    if (!(await confirm(e.user_id ? `Send ${fullName(e)} the invitation again?` : `Invite ${fullName(e)}? They receive an email at ${e.email} with a temporary password.`, { danger: false, confirmText: 'Send invite' }))) return
    try { const r = await api.post(`${base}/invite`, {}); setInfo(r.created ? `Invitation sent. Temporary password (shown once): ${r.temp_password}` : `${fullName(e)} already had an account: it is now linked, and they were told by email.`); load() } catch (err) { setError(err.message) }
  }
  const remove = async () => {
    if (!(await confirm(`Remove ${fullName(e)} from your employees? Their documents are kept on the server but no longer shown.`, { confirmText: 'Remove' }))) return
    try { await api.delete(base); navigate('/people') } catch (err) { setError(err.message) }
  }
  const pickPhoto = async (file) => { if (!file) return; try { put({ photo: await fileToDataUrl(file, 320) }) } catch (err) { setError(err.message) } }

  return (
    <div className="pp">
      <button className="btn ghost sm" onClick={() => navigate('/people')}>← Employees</button>
      <div className="pp-head">
        <div className="pp-photo">
          <Avatar e={e} px={84} />
          <button type="button" title="Change photo" aria-label="Change photo" onClick={() => photo.current?.click()}><Icon name="pencil" size={13} /></button>
          <input ref={photo} type="file" accept="image/png,image/jpeg" hidden onChange={(ev) => { const f = ev.target.files?.[0]; ev.target.value = ''; pickPhoto(f) }} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 style={{ margin: 0 }}>{fullName(e)}</h1>
          <div className="dim">{e.job_title || 'No job title'}{e.department ? ` · ${e.department}` : ''}{agency && e.employer ? ` · ${e.employer}` : ''}</div>
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <span className="kebab-wrap">
              <button type="button" className="pp-status" onClick={() => setStatusOpen((o) => !o)} aria-haspopup="menu" aria-expanded={statusOpen}><StatusBadge status={e.status} /> <Icon name="chevron-down" size={13} /></button>
              {statusOpen && <div className="kebab-menu" style={{ left: 0, right: 'auto', width: 300 }}>{Object.entries(STATUS).map(([k, s]) => <button key={k} onClick={() => setStatus(k)}><span><strong>{s[1]}</strong><span className="small dim" style={{ display: 'block' }}>{s[2]}</span></span></button>)}</div>}
            </span>
            <span className="small dim">{e.employee_no}</span>
            {d.account ? <span className="badge blue">Has an account</span> : <span className="badge gray">Not invited yet</span>}
          </div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={invite}><Icon name="mail" size={15} /> {e.user_id ? 'Invite again' : 'Send invite'}</button>
          {auth.user?.role === 'admin' && <button className="btn ghost" onClick={remove} title="Remove employee" aria-label="Remove employee"><Icon name="trash" size={15} /></button>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}

      <div className="tabs">
        <button className={`tab${tab === 'profile' ? ' active' : ''}`} onClick={() => setParams({})}>Profile</button>
        <button className={`tab${tab === 'team' ? ' active' : ''}`} onClick={() => setParams({ tab: 'team' })}>Team{d.team.length ? ` (${d.team.length})` : ''}</button>
        <button className={`tab${tab === 'leave' ? ' active' : ''}`} onClick={() => setParams({ tab: 'leave' })}>Leave</button>
        <button className={`tab${tab === 'documents' ? ' active' : ''}`} onClick={() => setParams({ tab: 'documents' })}>Documents{docs?.files.length ? ` (${docs.files.length})` : ''}</button>
        <button className={`tab${tab === 'assets' ? ' active' : ''}`} onClick={() => setParams({ tab: 'assets' })}>Assets</button>
        {canPay && <button className={`tab${tab === 'pay' ? ' active' : ''}`} onClick={() => setParams({ tab: 'pay' })}>Pay</button>}
      </div>

      {tab === 'profile' && (
        <div className="pp-layout">
          <div className="card pp-side">
            <div className="pp-side-row"><Icon name="mail" size={16} /><div><span>Contact email</span><strong>{e.email}</strong></div></div>
            <div className="pp-side-row"><Icon name="phone" size={16} /><div><span>Phone number</span><strong>{e.phone || '—'}</strong></div></div>
            <div className="pp-side-row"><Icon name="map-pin" size={16} /><div><span>Branch</span><strong>{e.branch || '—'}</strong></div></div>
            <hr />
            <div className="pp-side-row"><Icon name="users" size={16} /><div><span>Supervisor</span><strong>{e.supervisor_id ? <Link to={`/people/employees/${e.supervisor_id}`}>{e.supervisor}</Link> : '—'}</strong></div></div>
            <hr />
            <div className="pp-side-row"><Icon name="calendar" size={16} /><div><span>Joining date</span><strong>{when(e.joining_date) || '—'}</strong></div></div>
            <div className="pp-side-row"><Icon name="timer" size={16} /><div><span>Time with the organisation</span><strong>{tenure(e.joining_date) || '—'}</strong></div></div>
            <hr />
            <div className="pp-side-row"><Icon name="edit" size={16} /><div><span>Signature</span></div></div>
            {e.signature ? <img className="pp-signature" src={e.signature} alt="Signature" /> : <div className="small dim" style={{ marginBottom: 8 }}>No signature yet.</div>}
            <div className="row" style={{ gap: 6 }}>
              <button className="btn ghost sm" onClick={() => setSigning(true)}>{e.signature ? 'Update' : 'Add signature'}</button>
              {e.signature && <button className="btn ghost sm" onClick={() => put({ signature: null })}>Remove</button>}
            </div>
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="card pp-section">
              <div className="pp-section-head"><h2>Employment</h2>{editing !== 'top' && <button className="btn ghost sm" onClick={() => startEdit('top')}><Icon name="pencil" size={13} /> Edit</button>}</div>
              {editing === 'top' ? (
                <>
                  <div className="pp-form">
                    {[['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email'], ['phone', 'Phone'], ['job_title', 'Job title']].map(([k, l]) => <div className="field" key={k}><label>{l}</label><input value={draft[k]} onChange={(ev) => setDraft({ ...draft, [k]: ev.target.value })} /></div>)}
                    <div className="field"><label>Joining date</label><input type="date" value={draft.joining_date} onChange={(ev) => setDraft({ ...draft, joining_date: ev.target.value })} /></div>
                    <div className="field"><label>Department</label><select value={draft.department_id} onChange={(ev) => setDraft({ ...draft, department_id: ev.target.value })}><option value="">—</option>{opts.departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
                    <div className="field"><label>Branch</label><select value={draft.branch_id} onChange={(ev) => setDraft({ ...draft, branch_id: ev.target.value })}><option value="">—</option>{opts.branches.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
                    <div className="field"><label>Supervisor</label><select value={draft.supervisor_id} onChange={(ev) => setDraft({ ...draft, supervisor_id: ev.target.value })}><option value="">—</option>{opts.people.filter((p) => p.id !== e.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
                    {agency && <div className="field"><label>Employer</label><select value={draft.client_id} onChange={(ev) => setDraft({ ...draft, client_id: ev.target.value })}>{opts.employers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>}
                  </div>
                  <EditButtons onCancel={() => setEditing(null)} onSave={saveEdit} />
                </>
              ) : (
                <div className="pp-kv">
                  {[['First name', e.first_name], ['Last name', e.last_name], ['Email', e.email], ['Phone', e.phone], ['Job title', e.job_title], ['Department', e.department], ['Branch', e.branch], ['Supervisor', e.supervisor], ['Joining date', when(e.joining_date)], ...(agency ? [['Employer', e.employer]] : [])].map(([l, v]) => <div key={l}><span>{l}</span><strong>{v || '—'}</strong></div>)}
                </div>
              )}
            </div>
            {SECTIONS.map((k) => (
              <div className="card pp-section" key={k}>
                <div className="pp-section-head"><h2>{SECTION_NAMES[k]}</h2>{editing !== k && <button className="btn ghost sm" onClick={() => startEdit(k)}><Icon name="pencil" size={13} /> Edit</button>}</div>
                {editing === k ? <><SectionFields fields={opts.sections[k]} values={draft} onChange={setDraft} /><EditButtons onCancel={() => setEditing(null)} onSave={saveEdit} /></> : <SectionView fields={opts.sections[k]} values={e[k]} />}
              </div>
            ))}
          </div>
        </div>
      )}
      {tab === 'team' && (
        <div className="card">
          {d.team.length === 0 ? <div className="small dim">Nobody reports to {e.first_name}. Set {e.first_name} as supervisor on another employee's profile.</div> : d.team.map((m) => (
            <div className="pp-team" key={m.id}><Link to={`/people/employees/${m.id}`}><strong>{m.name}</strong></Link><span className="small dim">{m.job_title || ''}</span><StatusBadge status={m.status} /></div>
          ))}
        </div>
      )}
      {tab === 'leave' && (leave ? <><div className="small dim" style={{ marginBottom: 10 }}>What {e.first_name} has left in {leave.year || new Date().getFullYear()}. "Take leave" files it on their behalf.</div><BalanceCards balances={leave.balances} onRequest={setAsking} /><div className="card"><h2 className="cp-h">Leave history</h2><LeaveHistory employeeId={e.id} refresh={leave.balances.reduce((a, b) => a + b.used + b.pending, 0)} setError={setError} /></div></> : <div className="dim">Loading…</div>)}
      {asking && leave && <RequestModal balances={leave.balances} type={asking} forEmployee={{ id: e.id, name: fullName(e) }} onClose={() => setAsking(null)} onDone={loadLeave} />}
      {tab === 'documents' && (docs ? <Documents base={base} data={docs} reload={loadDocs} setError={setError} /> : <div className="dim">Loading…</div>)}
      {tab === 'assets' && <EmployeeAssets employee={{ id: e.id, name: fullName(e), status: e.status }} />}
      {tab === 'pay' && canPay && <EmployeePay employee={{ id: e.id, name: fullName(e) }} />}
      {signing && <SignaturePad title={`Signature of ${fullName(e)}`} name={fullName(e)} onCancel={() => setSigning(false)} onDone={(png) => { setSigning(false); put({ signature: png }) }} />}
    </div>
  )
}

const EditButtons = ({ onCancel, onSave }) => (
  <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><button className="btn ghost sm" onClick={onCancel}>Cancel</button><button className="btn sm" onClick={onSave}>Save</button></div>
)
