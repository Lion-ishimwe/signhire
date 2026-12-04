import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import { STATUS, Avatar, StatusBadge, SectionFields, fullName, readFile, when } from './common.jsx'

// People -> Employees: the directory. Filter by status, department, branch
// (and employer for an HR firm), add one employee in four steps, or import many
// from Excel.
const STEPS = ['personal', 'identification', 'work', 'payment']

export default function Employees() {
  const { t } = useI18n()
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
  useEffect(() => { const id = setTimeout(load, f.q ? 300 : 0); return () => clearTimeout(id) }, [f]) // eslint-disable-line react-hooks/exhaustive-deps
  const agency = opts?.mode === 'agency' && opts.employers.length > 1
  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0

  return (
    <>
      <div className="page-head">
        <div><h1>{t('employees')}</h1><div className="small dim">{t(agency ? 'em_intro_agency' : 'em_intro_org')} <Link to="/people/settings">{t('people_settings')}</Link>.</div></div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn ghost" onClick={() => setImporting(true)}><Icon name="upload" size={15} /> {t('em_import')}</button>
          <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> {t('em_add')}</button>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {data && (
        <div className="pp-chips">
          <button className={f.status === '' ? 'on' : ''} onClick={() => setF({ ...f, status: '' })}>{t('em_all')} <span>{total}</span></button>
          {Object.keys(STATUS).filter((k) => data.counts[k]).map((k) => <button key={k} className={f.status === k ? 'on' : ''} onClick={() => setF({ ...f, status: f.status === k ? '' : k })}>{t(`em_st_${k}`)} <span>{data.counts[k]}</span></button>)}
        </div>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <input style={{ width: 260 }} placeholder={t('em_search')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {opts?.departments.length > 0 && <select style={{ width: 'auto' }} value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}><option value="">{t('em_all_departments')}</option>{opts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        {opts?.branches.length > 0 && <select style={{ width: 'auto' }} value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}><option value="">{t('em_all_branches')}</option>{opts.branches.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        {agency && <select style={{ width: 'auto' }} value={f.client_id} onChange={(e) => setF({ ...f, client_id: e.target.value })}><option value="">{t('em_all_employers')}</option>{opts.employers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
      </div>
      {!data ? <div className="dim">{t('loading')}</div> : data.employees.length === 0 ? (
        <div className="card muted-note">{total === 0 ? t('em_none_yet') : t('em_none_match')}</div>
      ) : (
        <div className="pp-grid">
          {data.employees.map((e) => (
            <div className="pp-card-wrap" key={e.id}>
              <Link className="pp-card" to={`/people/employees/${e.id}`}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}><Avatar e={e} px={48} /><StatusBadge status={e.status} /></div>
                <strong className="pp-card-name">{fullName(e)}</strong>
                <div className="small dim">{e.job_title || t('em_no_job_title')}</div>
                <div className="pp-card-meta">
                  {e.department && <span><Icon name="briefcase" size={12} /> {e.department}</span>}
                  {e.branch && <span><Icon name="map-pin" size={12} /> {e.branch}</span>}
                  {agency && e.employer && <span><Icon name="companies" size={12} /> {e.employer}</span>}
                  {e.joining_date && <span><Icon name="calendar" size={12} /> {when(e.joining_date)}</span>}
                </div>
                <div className="small dim pp-card-foot">{e.employee_no}{e.user_id ? '' : ` · ${t('em_not_invited')}`}</div>
              </Link>
              <EmployeeMenu e={e} onDone={load} say={(m) => { setError(''); setInfo(m) }} fail={(m) => { setInfo(''); setError(m) }} />
            </div>
          ))}
        </div>
      )}
      {adding && opts && <AddEmployee opts={opts} agency={agency} onClose={() => setAdding(false)} />}
      {importing && opts && <ImportEmployees opts={opts} agency={agency} onClose={() => setImporting(false)} onDone={(r) => { setInfo(`${t('em_imported_n').replace('{n}', r.created)}${r.skipped.length ? ` ${t('em_skipped_n').replace('{n}', r.skipped.length)}` : ''}`); load(); loadOpts() }} />}
    </>
  )
}

// One employee, in the four steps of the profile
function AddEmployee({ opts, agency, onClose }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [top, setTop] = useState({ first_name: '', last_name: '', email: '', phone: '', job_title: '', department_id: '', branch_id: '', supervisor_id: '', joining_date: '', client_id: '' })
  const [sec, setSec] = useState({ personal: {}, identification: {}, work: {}, payment: {} })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const key = STEPS[step]
  const bind = (k) => ({ value: top[k], onChange: (e) => setTop({ ...top, [k]: e.target.value }) })
  const next = () => {
    if (step === 0 && (!top.first_name.trim() || !top.last_name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(top.email.trim()))) return setError(t('em_need_basics'))
    setError(''); setStep(step + 1)
  }
  const save = async () => {
    setBusy(true); setError('')
    try { const r = await api.post('/people/employees', { ...top, ...sec }); navigate(`/people/employees/${r.id}`) } catch (e) { setError(e.message); setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal pp-modal" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{t('em_add_title')}</h2><button className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        <div className="pp-steps">{STEPS.map((s, i) => <span key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>{i + 1}. {t(`em_sec_${s}`)}</span>)}</div>
        {step === 0 && (
          <div className="pp-form">
            <div className="field"><label>{t('em_first_name')} *</label><input {...bind('first_name')} autoFocus /></div>
            <div className="field"><label>{t('em_last_name')} *</label><input {...bind('last_name')} /></div>
            <div className="field"><label>{t('email')} *</label><input type="email" {...bind('email')} /></div>
            <div className="field"><label>{t('em_phone')}</label><input {...bind('phone')} /></div>
          </div>
        )}
        {step === 2 && (
          <div className="pp-form">
            <div className="field"><label>{t('em_job_title')}</label><input {...bind('job_title')} /></div>
            <div className="field"><label>{t('em_joining_date')}</label><input type="date" {...bind('joining_date')} /></div>
            <div className="field"><label>{t('em_department')}</label><select {...bind('department_id')}><option value="">—</option>{opts.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
            <div className="field"><label>{t('em_branch')}</label><select {...bind('branch_id')}><option value="">—</option>{opts.branches.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
            <div className="field"><label>{t('em_supervisor')}</label><select {...bind('supervisor_id')}><option value="">—</option>{opts.people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.job_title ? ` · ${p.job_title}` : ''}</option>)}</select></div>
            {agency && <div className="field"><label>{t('em_employer')}</label><select {...bind('client_id')}><option value="">{t('em_own_org')}</option>{opts.employers.filter((x) => !x.is_default).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>}
          </div>
        )}
        <SectionFields fields={opts.sections[key]} values={sec[key]} onChange={(v) => setSec({ ...sec, [key]: v })} />
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
          <button className="btn ghost" onClick={step ? () => { setError(''); setStep(step - 1) } : onClose}>{step ? t('back') : t('cancel')}</button>
          {step < STEPS.length - 1 ? <button className="btn" onClick={next}>{t('em_continue')}</button> : <button className="btn" disabled={busy} onClick={save}>{busy ? t('em_saving') : t('em_add')}</button>}
        </div>
      </div>
    </div>
  )
}

function ImportEmployees({ opts, agency, onClose, onDone }) {
  const { t } = useI18n()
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
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>{t('em_import')}</h2><button className="btn ghost sm" onClick={onClose} aria-label={t('close')}>✕</button></div>
        {!result ? (
          <>
            <ol className="pp-ol">
              <li><button type="button" className="pp-file-name" onClick={() => downloadFile('/people/employees/template', 'employees-template.xlsx').catch((e) => setError(e.message))}>{t('em_imp_template')}</button> {t('em_imp_1')}</li>
              <li>{t('em_imp_2')}</li>
              <li>{t('em_imp_3')}</li>
            </ol>
            {agency && <div className="field"><label>{t('em_imp_employer')}</label><select value={client} onChange={(e) => setClient(e.target.value)}><option value="">{t('em_own_org')}</option>{opts.employers.filter((x) => !x.is_default).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>}
            <input type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button className="btn ghost" onClick={onClose}>{t('cancel')}</button>
              <button className="btn" disabled={!file || busy} onClick={run}>{busy ? t('em_importing') : t('em_imp_go')}</button>
            </div>
          </>
        ) : (
          <>
            <p style={{ margin: '12px 0' }}>{t('em_imported_n').replace('{n}', result.created)}</p>
            {result.skipped.length > 0 && (
              <>
                <div className="stat-label">{t('em_lines_skipped')}</div>
                <div className="pp-skipped">{result.skipped.map((s) => <div key={s.row}><strong>{t('em_line_n').replace('{n}', s.row)}</strong>{s.name ? ` · ${s.name}` : ''} <span className="dim">· {s.reason}</span></div>)}</div>
              </>
            )}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}><button className="btn" onClick={onClose}>{t('em_done')}</button></div>
          </>
        )}
      </div>
    </div>
  )
}

// The actions of one employee behind a kebab (⋮): their account and their status. It closes on any click outside.
const NO_ACCESS = ['suspended', 'terminated', 'retired', 'deceased']
function EmployeeMenu({ e, onDone, say, fail }) {
  const { t } = useI18n()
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
  const say2 = (k) => t(k).replace('{name}', name).replace('{email}', e.email || '')
  const run = async (question, confirmText, danger, call, done) => {
    setOpen(false); setStatuses(false)
    if (question && !(await confirm(question, { confirmText, danger }))) return
    try { await call(); say(done); onDone() } catch (err) { fail(err.message) }
  }
  const away = NO_ACCESS.includes(e.status)
  return (
    <div className="kebab-wrap" onClick={(ev) => ev.stopPropagation()}>
      <button className="kebab" aria-label={say2('em_m_actions_for')} title={t('em_m_actions')} onClick={() => { setOpen((o) => !o); setStatuses(false) }}>⋮</button>
      {open && !statuses && (
        <div className="kebab-menu" style={{ minWidth: 230 }}>
          <button onClick={() => navigate(`/people/employees/${e.id}`)}><Icon name="users" size={14} /> {t('em_m_open')}</button>
          {!away && <button onClick={() => run(say2(e.user_id ? 'em_m_reinvite_q' : 'em_m_invite_q'), t(e.user_id ? 'em_m_reinvite' : 'em_m_invite'), false,
            () => api.post(`/people/employees/${e.id}/invite`), say2('em_m_invited'))}><Icon name="mail" size={14} /> {t(e.user_id ? 'em_m_reinvite' : 'em_m_invite')}</button>}
          {e.user_id && !away && <button onClick={() => run(say2('em_m_password_q'), t('em_m_password'), true,
            () => api.post(`/people/employees/${e.id}/reset-password`), say2('em_m_password_done'))}><Icon name="key" size={14} /> {t('em_m_password')}</button>}
          {e.user_id && !!e.twofa_enabled && <button onClick={() => run(say2('em_m_2fa_q'), t('em_m_2fa'), true,
            () => api.post(`/people/employees/${e.id}/reset-2fa`), say2('em_m_2fa_done'))}><Icon name="lock" size={14} /> {t('em_m_2fa')}</button>}
          <div className="sep" />
          <button onClick={() => setStatuses(true)}><Icon name="edit" size={14} /> {t('em_m_status')}</button>
        </div>
      )}
      {open && statuses && (
        <div className="kebab-menu" style={{ minWidth: 230 }}>
          <button onClick={() => setStatuses(false)}>← {t('back')}</button>
          <div className="sep" />
          {Object.entries(STATUS).map(([k, s]) => (
            <button key={k} disabled={k === e.status} className={NO_ACCESS.includes(k) && k !== e.status ? 'danger' : ''} title={t(`em_st_${k}_d`)}
              onClick={() => run(NO_ACCESS.includes(k) ? `${say2('em_m_set_q').replace('{status}', t(`em_st_${k}`))}\n${t(`em_st_${k}_d`)}` : '', t(`em_st_${k}`), true, () => api.post(`/people/employees/${e.id}/status`, { status: k }), say2('em_m_set_done').replace('{status}', t(`em_st_${k}`)))}>
              <span className={`badge ${s[0]}`} style={{ marginRight: 4 }}>{t(`em_st_${k}`)}</span>{k === e.status ? ` ${t('em_m_current')}` : ''}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
