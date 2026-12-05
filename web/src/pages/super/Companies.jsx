import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Companies ----------------
// Plans: a named bundle of the module switches (see api/src/plans.js)
// name and what are translation keys
const PLANS = [
  { id: 'basic', name: 'plan_basic', what: 'plan_basic_what' },
  { id: 'premium', name: 'plan_premium', what: 'plan_premium_what' },
  { id: 'gold', name: 'plan_gold', what: 'plan_gold_what' },
]
const PLAN_NAMES = { basic: 'plan_basic', premium: 'plan_premium', gold: 'plan_gold', custom: 'plan_custom' }

export default function Companies({ flash, setError }) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [companies, setCompanies] = useState([])
  const [form, setForm] = useState(null)
  const [detail, setDetail] = useState(null)

  const load = () => api('/super/companies').then(setCompanies).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])

  async function create(e) {
    e.preventDefault(); setError('')
    try {
      const r = await api.post('/super/companies', form)
      flash(`Company created — admin temporary password: ${r.temp_password}`)
      setForm(null); load()
    } catch (err) { setError(err.message) }
  }

  async function openDetail(id) {
    setError('')
    try { setDetail(await api(`/super/companies/${id}`)) } catch (e) { setError(e.message) }
  }

  async function suspend(c) {
    const reason = window.prompt(`Suspend "${c.name}" — reason shown to their users (optional):`, '')
    if (reason === null) return
    await api.post(`/super/companies/${c.id}/disable`, { reason })
    load(); if (detail?.company.id === c.id) openDetail(c.id)
  }
  async function activate(c) { await api.post(`/super/companies/${c.id}/activate`); load(); if (detail?.company.id === c.id) openDetail(c.id) }

  async function remove(c) {
    if (!await confirm(`Delete "${c.name}"? Every user, exam, and result in this organization is permanently removed.`, { title: 'Delete company', confirmText: 'Delete company' })) return
    await api.delete(`/super/companies/${c.id}`); setDetail(null); load()
  }
  async function impersonate(c) {
    setError('')
    try {
      const r = await api.post(`/super/companies/${c.id}/impersonate`)
      auth.startImpersonation(r.token, r.user)
      navigate('/admin')
    } catch (err) { setError(err.message) }
  }
  async function addAdmin(c) {
    const email = window.prompt(`Add an admin to "${c.name}" — email:`)
    if (!email) return
    try { const r = await api.post(`/super/companies/${c.id}/admins`, { email }); flash(`Admin added — temp password: ${r.temp_password}`); openDetail(c.id) }
    catch (err) { setError(err.message) }
  }

  return (
    <>
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
        <button className="btn" onClick={() => setForm(form ? null : { name: '', admin_name: '', admin_email: '', contact_email: '', hiring_mode: '' })}>
          {form ? 'Close' : '+ New company'}
        </button>
      </div>
      {form && (
        <form className="card" style={{ marginBottom: 14 }} onSubmit={create}>
          <h2 style={{ marginBottom: 10 }}>Create company</h2>
          <div className="grid grid-4">
            <div><label>Company name *</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
            <div><label>Contact email</label><input type="email" value={form.contact_email} onChange={(e) => setForm({ ...form, contact_email: e.target.value })} /></div>
            <div><label>Admin name</label><input value={form.admin_name} onChange={(e) => setForm({ ...form, admin_name: e.target.value })} /></div>
            <div><label>Admin email *</label><input type="email" value={form.admin_email} onChange={(e) => setForm({ ...form, admin_email: e.target.value })} required /></div>
            <div><label>How it recruits *</label>
              <select value={form.hiring_mode} onChange={(e) => setForm({ ...form, hiring_mode: e.target.value })} required>
                <option value="">Choose…</option>
                <option value="agency">For clients (HR firm)</option>
                <option value="own">For itself (company, NGO)</option>
              </select>
            </div>
          </div>
          <div style={{ marginTop: 10 }}><button className="btn">Create &amp; email credentials</button></div>
        </form>
      )}

      <div className="card">
        <table>
          <thead><tr><th>Company</th><th>{t('plan_col')}</th><th>Users</th><th>Candidates</th><th>Exams</th><th>Status</th><th style={{ textAlign: 'right' }}></th></tr></thead>
          <tbody>
            {companies.map((c) => (
              <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => openDetail(c.id)}>
                <td><strong>{c.name}</strong>{c.contact_email && <div className="small dim">{c.contact_email}</div>}</td>
                <td>{c.plan ? <span className={`badge ${c.plan === 'custom' ? 'gray' : 'blue'}`}>{PLAN_NAMES[c.plan] ? t(PLAN_NAMES[c.plan]) : c.plan}</span> : <span className="dim">–</span>}</td>
                <td className="mono">{c.user_count}</td>
                <td className="mono">{c.candidate_count}</td>
                <td className="mono">{c.exam_count}</td>
                <td>{c.is_active ? <span className="badge green">active</span> : <span className="badge red">suspended</span>}</td>
                <td style={{ textAlign: 'right' }}><button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); openDetail(c.id) }}>Manage</button></td>
              </tr>
            ))}
            {companies.length === 0 && <tr><td colSpan="7" className="dim">No companies yet.</td></tr>}
          </tbody>
        </table>
      </div>

      {detail && (
        <div className="modal-backdrop" onClick={() => setDetail(null)}>
          <div className="card modal" style={{ width: 560, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{detail.company.name}</h2>
              <button className="btn ghost sm" onClick={() => setDetail(null)}>✕</button>
            </div>
            <div className="small dim" style={{ marginBottom: 12 }}>
              {detail.company.is_active ? <span className="badge green">active</span> : <span className="badge red">suspended</span>}
              {detail.company.suspend_reason && <> · {detail.company.suspend_reason}</>}
              {' · '}created {new Date(detail.company.created_at).toLocaleDateString()}
              {detail.last_activity && <> · last activity {new Date(detail.last_activity).toLocaleString()}</>}
            </div>
            <div className="row" style={{ marginBottom: 12 }}>
              <div className="mini-stat"><div className="v">{detail.counts.admin || 0}</div><div className="l">Admins</div></div>
              <div className="mini-stat"><div className="v">{detail.counts.assessor || 0}</div><div className="l">Assessors</div></div>
              <div className="mini-stat"><div className="v">{detail.counts.candidate || 0}</div><div className="l">Candidates</div></div>
              <div className="mini-stat"><div className="v">{detail.exam_count}</div><div className="l">Exams</div></div>
            </div>
            <div className="stat-label" style={{ marginBottom: 6 }}>Admins</div>
            {detail.admins.map((a) => (
              <div className="list-item small" key={a.id}>
                <span>{a.name || a.email} <span className="dim">{a.email}</span></span>
                <span>{a.is_active ? <span className="badge green">active</span> : <span className="badge red">off</span>}</span>
              </div>
            ))}
            {detail.admins.length === 0 && <div className="muted-note">No admins — add one below so someone can manage this workspace.</div>}
            <div className="stat-label" style={{ marginTop: 14 }}>{t('plan_col')}{detail.company.plan === 'custom' ? ` · ${t('plan_custom_note')}` : ''}</div>
            <div className="plan-pick">
              {PLANS.map((p) => (
                <button type="button" key={p.id} className={detail.company.plan === p.id ? 'on' : ''}
                  onClick={async () => {
                    if (detail.company.plan === p.id) return
                    try {
                      await api.post(`/super/companies/${detail.company.id}/plan`, { plan: p.id })
                      flash(t('plan_now_on').replace('{name}', detail.company.name).replace('{plan}', t(p.name)))
                      await openDetail(detail.company.id); load()
                    } catch (err) { setError(err.message) }
                  }}>
                  <strong>{t(p.name)}</strong><small>{t(p.what)}</small>
                </button>
              ))}
            </div>
            <div className="small dim">{t('plan_hint')}</div>
            <div className="toggle-row" style={{ marginTop: 12 }}>
              <span className="small"><Icon name="sparkles" size={14} /> AI features (exam drafting, marking suggestions, Ask AI)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.ai_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/ai`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, ai_enabled: enabled ? 1 : 0 } }))
                      flash(`AI ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">Psychometric assessments (personality questionnaires with scored reports)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.psychometric_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/psychometric`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, psychometric_enabled: enabled ? 1 : 0 } }))
                      flash(`Psychometric assessments ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">Surveys (feedback questionnaires sent to candidates)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.surveys_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/surveys`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, surveys_enabled: enabled ? 1 : 0 } }))
                      flash(`Surveys ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">Interviews (structured interviews, self-recorded or live)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.interviews_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/interviews`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, interviews_enabled: enabled ? 1 : 0 } }))
                      flash(`Interviews ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">How it recruits <span className="dim">· for clients: clients, their positions and guests · for itself: no clients on screen</span></span>
              <select style={{ width: 'auto' }} value={detail.company.hiring_mode || 'agency'} aria-label="How it recruits"
                onChange={async (e) => {
                  const mode = e.target.value
                  setError('')
                  try {
                    await api.post(`/super/companies/${detail.company.id}/hiring-mode`, { mode })
                    setDetail((d) => ({ ...d, company: { ...d.company, hiring_mode: mode } }))
                    flash(`${detail.company.name} now ${mode === 'own' ? 'hires for itself' : 'recruits for clients'}.`)
                  } catch (err) { setError(err.message) }
                }}>
                <option value="agency">For clients (HR firm)</option>
                <option value="own">For itself (company, NGO)</option>
              </select>
            </div>
            <div className="toggle-row">
              <span className="small">People (employees, their documents, hired candidates become employees)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.people_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/people`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, people_enabled: enabled ? 1 : 0 } }))
                      flash(`People ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">Payroll <span className="badge amber">In development</span> <span className="dim">· Gold feature, needs People · pay, monthly payroll, payslips, advances and reports</span></span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.people_enabled && !!detail.company.payroll_enabled} disabled={!detail.company.people_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/payroll`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, payroll_enabled: enabled ? 1 : 0 } }))
                      flash(`Payroll ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">Careers (public jobs page and talent pool, applicants with CVs)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.careers_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/careers`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, careers_enabled: enabled ? 1 : 0 } }))
                      flash(`Careers ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">Documents (send contracts and documents for signature, in order)</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.documents_enabled}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/documents`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, documents_enabled: enabled ? 1 : 0 } }))
                      flash(`Documents ${enabled ? 'enabled' : 'disabled'} for ${detail.company.name}.`)
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">{t('plan_docs_recruit')}</span>
              <label className="switch">
                <input type="checkbox" checked={detail.company.documents_scope === 'recruitment'} disabled={!detail.company.documents_enabled}
                  onChange={async (e) => {
                    const scope = e.target.checked ? 'recruitment' : 'full'
                    try {
                      await api.post(`/super/companies/${detail.company.id}/documents-scope`, { scope })
                      flash(t(scope === 'full' ? 'plan_docs_full_msg' : 'plan_docs_recruit_msg').replace('{name}', detail.company.name))
                      await openDetail(detail.company.id); load()
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="toggle-row">
              <span className="small">{t('plan_psych_own')}</span>
              <label className="switch">
                <input type="checkbox" checked={!!detail.company.psych_own_tests}
                  onChange={async (e) => {
                    const enabled = e.target.checked
                    try {
                      await api.post(`/super/companies/${detail.company.id}/psychometric-own`, { enabled })
                      setDetail((d) => ({ ...d, company: { ...d.company, psych_own_tests: enabled ? 1 : 0 } }))
                      flash(t(enabled ? 'plan_psych_own_on' : 'plan_psych_own_off').replace('{name}', detail.company.name))
                    } catch (err) { setError(err.message) }
                  }} />
                <span className="slider" />
              </label>
            </div>
            <div className="row" style={{ flexWrap: 'wrap', marginTop: 14 }}>
              <button className="btn sm" onClick={() => impersonate(detail.company)}><Icon name="life-buoy" size={14} /> Enter workspace</button>
              <button className="btn ghost sm" onClick={() => addAdmin(detail.company)}>+ Add admin</button>
              <button className="btn ghost sm" onClick={() => downloadFile(`/super/companies/${detail.company.id}/export`, `${detail.company.name}-export.json`).catch((e) => setError(e.message))}><Icon name="download" size={14} /> Export data</button>
              {detail.company.is_active
                ? <button className="btn ghost sm" onClick={() => suspend(detail.company)}>Suspend</button>
                : <button className="btn ghost sm" onClick={() => activate(detail.company)}>Reactivate</button>}
              <button className="btn danger sm" onClick={() => remove(detail.company)}>Delete</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
