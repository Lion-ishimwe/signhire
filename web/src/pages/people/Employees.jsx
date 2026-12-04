import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import { STATUS, SECTION_NAMES, Avatar, StatusBadge, SectionFields, fullName, readFile, when } from './common.jsx'

// People -> Employees: the directory. Filter by status, department, branch
// (and employer for an HR firm), add one employee in four steps, or import many
// from Excel.
const STEPS = ['personal', 'identification', 'work', 'payment']

export default function Employees() {
  const [opts, setOpts] = useState(null)
  const [data, setData] = useState(null)
  const [f, setF] = useState({ q: '', status: '', department_id: '', branch_id: '', client_id: '' })
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const loadOpts = () => api('/people/options').then(setOpts).catch((e) => setError(e.message))
  const load = () => api(`/people/employees?${new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v)))}`).then(setData).catch((e) => setError(e.message))
  useEffect(() => { loadOpts() }, [])
  useEffect(() => { const t = setTimeout(load, f.q ? 300 : 0); return () => clearTimeout(t) }, [f]) // eslint-disable-line react-hooks/exhaustive-deps
  const agency = opts?.mode === 'agency' && opts.employers.length > 1
  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0

  return (
    <>
      <div className="page-head">
        <div><h1>Employees</h1><div className="small dim">Everyone who works for {agency ? 'you and the clients you manage staff for' : 'your organisation'}: their profile, status and documents. Departments and branches are in <Link to="/people/settings">People settings</Link>.</div></div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn ghost" onClick={() => setImporting(true)}><Icon name="upload" size={15} /> Import from Excel</button>
          <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> Add employee</button>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {data && (
        <div className="pp-chips">
          <button className={f.status === '' ? 'on' : ''} onClick={() => setF({ ...f, status: '' })}>All <span>{total}</span></button>
          {Object.entries(STATUS).filter(([k]) => data.counts[k]).map(([k, s]) => <button key={k} className={f.status === k ? 'on' : ''} onClick={() => setF({ ...f, status: f.status === k ? '' : k })}>{s[1]} <span>{data.counts[k]}</span></button>)}
        </div>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <input style={{ width: 260 }} placeholder="Search name, email, job title, number…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {opts?.departments.length > 0 && <select style={{ width: 'auto' }} value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}><option value="">All departments</option>{opts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        {opts?.branches.length > 0 && <select style={{ width: 'auto' }} value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}><option value="">All branches</option>{opts.branches.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        {agency && <select style={{ width: 'auto' }} value={f.client_id} onChange={(e) => setF({ ...f, client_id: e.target.value })}><option value="">All employers</option>{opts.employers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
      </div>
      {!data ? <div className="dim">Loading…</div> : data.employees.length === 0 ? (
        <div className="card muted-note">{total === 0 ? 'No employee yet. Add one, import your list from Excel, or convert a hired candidate from their profile in Careers.' : 'No employee matches these filters.'}</div>
      ) : (
        <div className="pp-grid">
          {data.employees.map((e) => (
            <div className="pp-card-wrap" key={e.id}>
            <Link className="pp-card" to={`/people/employees/${e.id}`}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}><Avatar e={e} px={48} /><StatusBadge status={e.status} /></div>
              <strong className="pp-card-name">{fullName(e)}</strong>
              <div className="small dim">{e.job_title || 'No job title'}</div>
              <div className="pp-card-meta">
                {e.department && <span><Icon name="briefcase" size={12} /> {e.department}</span>}
                {e.branch && <span><Icon name="map-pin" size={12} /> {e.branch}</span>}
                {agency && e.employer && <span><Icon name="companies" size={12} /> {e.employer}</span>}
                {e.joining_date && <span><Icon name="calendar" size={12} /> {when(e.joining_date)}</span>}
              </div>
              <div className="small dim pp-card-foot">{e.employee_no}{e.user_id ? '' : ' · not invited yet'}</div>
            </Link>
            <EmployeeMenu e={e} onDone={load} say={(m) => { setError(''); setInfo(m) }} fail={(m) => { setInfo(''); setError(m) }} />
            </div>
          ))}
        </div>
      )}
      {adding && opts && <AddEmployee opts={opts} agency={agency} onClose={() => setAdding(false)} />}
      {importing && opts && <ImportEmployees opts={opts} agency={agency} onClose={() => setImporting(false)} onDone={(r) => { setInfo(`${r.created} employee${r.created === 1 ? '' : 's'} imported${r.skipped.length ? `, ${r.skipped.length} line(s) skipped` : ''}.`); load(); loadOpts() }} />}
    </>
  )
}

// One employee, in the four steps of the profile
function AddEmployee({ opts, agency, onClose }) {
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [top, setTop] = useState({ first_name: '', last_name: '', email: '', phone: '', job_title: '', department_id: '', branch_id: '', supervisor_id: '', joining_date: '', client_id: '' })
  const [sec, setSec] = useState({ personal: {}, identification: {}, work: {}, payment: {} })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const key = STEPS[step]
  const bind = (k) => ({ value: top[k], onChange: (e) => setTop({ ...top, [k]: e.target.value }) })
  const next = () => {
    if (step === 0 && (!top.first_name.trim() || !top.last_name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(top.email.trim()))) return setError('First name, last name and a valid email are needed.')
    setError(''); setStep(step + 1)
  }
  const save = async () => {
    setBusy(true); setError('')
    try { const r = await api.post('/people/employees', { ...top, ...sec }); navigate(`/people/employees/${r.id}`) } catch (e) { setError(e.message); setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal pp-modal" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>Add an employee</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="pp-steps">{STEPS.map((s, i) => <span key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>{i + 1}. {SECTION_NAMES[s]}</span>)}</div>
        {step === 0 && (
          <div className="pp-form">
            <div className="field"><label>First name *</label><input {...bind('first_name')} autoFocus /></div>
            <div className="field"><label>Last name *</label><input {...bind('last_name')} /></div>
            <div className="field"><label>Email *</label><input type="email" {...bind('email')} /></div>
            <div className="field"><label>Phone</label><input {...bind('phone')} /></div>
          </div>
        )}
        {step === 2 && (
          <div className="pp-form">
            <div className="field"><label>Job title</label><input {...bind('job_title')} /></div>
            <div className="field"><label>Joining date</label><input type="date" {...bind('joining_date')} /></div>
            <div className="field"><label>Department</label><select {...bind('department_id')}><option value="">—</option>{opts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
            <div className="field"><label>Branch</label><select {...bind('branch_id')}><option value="">—</option>{opts.branches.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
            <div className="field"><label>Supervisor</label><select {...bind('supervisor_id')}><option value="">—</option>{opts.people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.job_title ? ` · ${p.job_title}` : ''}</option>)}</select></div>
            {agency && <div className="field"><label>Employer</label><select {...bind('client_id')}><option value="">Our own organisation</option>{opts.employers.filter((x) => !x.is_default).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>}
          </div>
        )}
        <SectionFields fields={opts.sections[key]} values={sec[key]} onChange={(v) => setSec({ ...sec, [key]: v })} />
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
          <button className="btn ghost" onClick={step ? () => { setError(''); setStep(step - 1) } : onClose}>{step ? 'Back' : 'Cancel'}</button>
          {step < STEPS.length - 1 ? <button className="btn" onClick={next}>Continue</button> : <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Add employee'}</button>}
        </div>
      </div>
    </div>
  )
}

function ImportEmployees({ opts, agency, onClose, onDone }) {
  const [file, setFile] = useState(null)
  const [client, setClient] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const run = async () => {
    setBusy(true); setError('')
    try { const r = await api.post('/people/employees/import', { file: await readFile(file), client_id: client || undefined }); setResult(r); onDone(r) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>Import from Excel</h2><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
        {!result ? (
          <>
            <ol className="pp-ol">
              <li><button type="button" className="pp-file-name" onClick={() => downloadFile('/people/employees/template', 'employees-template.xlsx').catch((e) => setError(e.message))}>Download the Excel template</button> and fill one line per employee. First name, last name and email are needed.</li>
              <li>Departments and branches written in the file are created if they do not exist yet.</li>
              <li>Choose the filled file and import. Nobody is emailed: you invite employees afterwards.</li>
            </ol>
            {agency && <div className="field"><label>Employer of these employees</label><select value={client} onChange={(e) => setClient(e.target.value)}><option value="">Our own organisation</option>{opts.employers.filter((x) => !x.is_default).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>}
            <input type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn" disabled={!file || busy} onClick={run}>{busy ? 'Importing…' : 'Import'}</button>
            </div>
          </>
        ) : (
          <>
            <p style={{ margin: '12px 0' }}><strong>{result.created}</strong> employee{result.created === 1 ? '' : 's'} imported.</p>
            {result.skipped.length > 0 && (
              <>
                <div className="stat-label">Lines not imported</div>
                <div className="pp-skipped">{result.skipped.map((s) => <div key={s.row}><strong>Line {s.row}</strong>{s.name ? ` · ${s.name}` : ''} <span className="dim">· {s.reason}</span></div>)}</div>
              </>
            )}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}><button className="btn" onClick={onClose}>Done</button></div>
          </>
        )}
      </div>
    </div>
  )
}

// The actions of one employee behind a kebab (⋮): their account and their status. It closes on any click outside.
const NO_ACCESS = ['suspended', 'terminated', 'retired', 'deceased']
function EmployeeMenu({ e, onDone, say, fail }) {
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [statuses, setStatuses] = useState(false)
  useEffect(() => {
    if (!open) return undefined
    const close = () => { setOpen(false); setStatuses(false) }
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [open])
  const name = fullName(e)
  const run = async (question, confirmText, danger, call, done) => {
    setOpen(false); setStatuses(false)
    if (question && !(await confirm(question, { confirmText, danger }))) return
    try { const r = await call(); say(typeof done === 'function' ? done(r) : done); onDone() } catch (err) { fail(err.message) }
  }
  const away = NO_ACCESS.includes(e.status)
  return (
    <div className="kebab-wrap" onClick={(ev) => ev.stopPropagation()}>
      <button className="kebab" aria-label={`Actions for ${name}`} title="Actions" onClick={() => { setOpen((o) => !o); setStatuses(false) }}>⋮</button>
      {open && !statuses && (
        <div className="kebab-menu" style={{ minWidth: 210 }}>
          <button onClick={() => navigate(`/people/employees/${e.id}`)}><Icon name="users" size={14} /> Open profile</button>
          {!away && <button onClick={() => run(e.user_id ? `Send the invitation to ${name} again?\nThey receive an email at ${e.email} with how to sign in.` : `Invite ${name}?\nAn account is created and they receive an email at ${e.email} with how to sign in.`, e.user_id ? 'Invite again' : 'Send invite', false,
            () => api.post(`/people/employees/${e.id}/invite`), `Invitation sent to ${e.email}.`)}><Icon name="mail" size={14} /> {e.user_id ? 'Invite again' : 'Send invite'}</button>}
          {e.user_id && !away && <button onClick={() => run(`Reset the password of ${name}?\nThey receive a temporary password at ${e.email} and must choose a new one when they sign in.`, 'Reset password', true,
            () => api.post(`/people/employees/${e.id}/reset-password`), `A temporary password was sent to ${e.email}.`)}><Icon name="key" size={14} /> Reset password</button>}
          {e.user_id && !!e.twofa_enabled && <button onClick={() => run(`Switch off two-step sign-in for ${name}?\nThey will sign in with their password only, until they set it up again.`, 'Reset 2FA', true,
            () => api.post(`/people/employees/${e.id}/reset-2fa`), `Two-step sign-in is off for ${name}.`)}><Icon name="lock" size={14} /> Reset 2FA</button>}
          <div className="sep" />
          <button onClick={() => setStatuses(true)}><Icon name="edit" size={14} /> Change status…</button>
        </div>
      )}
      {open && statuses && (
        <div className="kebab-menu" style={{ minWidth: 210 }}>
          <button onClick={() => setStatuses(false)}>← Back</button>
          <div className="sep" />
          {Object.entries(STATUS).map(([k, s]) => (
            <button key={k} disabled={k === e.status} className={NO_ACCESS.includes(k) && k !== e.status ? 'danger' : ''} title={s[2]}
              onClick={() => run(NO_ACCESS.includes(k) ? `Set ${name} to ${s[1]}?\n${s[2]}` : '', s[1], true, () => api.post(`/people/employees/${e.id}/status`, { status: k }), `${name} is now ${s[1]}.`)}>
              <span className={`badge ${s[0]}`} style={{ marginRight: 4 }}>{s[1]}</span>{k === e.status ? ' current' : ''}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
