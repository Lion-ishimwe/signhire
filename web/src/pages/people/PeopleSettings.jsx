import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import LeaveSettings from './LeaveSettings.jsx'

// People settings, kept apart from the organisation's general Settings.
// Today: the organisation structure. Leave and Payroll settings join it as
// those parts are built.
const KINDS = [
  ['departments', 'Departments', 'Finance, Operations, Programmes…', 'Used to filter employees and, later, to route leave approvals.'],
  ['branches', 'Branches', 'Kigali, Musanze, Head office…', 'The places your employees work from.'],
]
const SOON = [['Payroll', 'PAYE, RSSB, RAMA, MMI and CBHI rules, approval levels, banks and pay components.']]

export default function PeopleSettings() {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'structure'
  const [opts, setOpts] = useState(null)
  const [error, setError] = useState('')
  const [name, setName] = useState({ departments: '', branches: '' })
  const [edit, setEdit] = useState(null) // { kind, id, name }
  const load = () => api('/people/options').then(setOpts).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  const run = async (fn) => { setError(''); try { await fn(); await load() } catch (e) { setError(e.message) } }
  if (error && !opts) return <div className="error-text">{error}</div>
  if (!opts) return <div className="dim">Loading…</div>
  return (
    <>
      <div className="page-head"><div><button className="btn ghost sm" onClick={() => navigate('/people')}>← Employees</button><h1 style={{ marginTop: 6 }}>People settings</h1><div className="small dim">How your organisation is structured. These settings are separate from the general Settings.</div></div></div>
      <div className="tabs">
        <button className={`tab${tab === 'structure' ? ' active' : ''}`} onClick={() => setParams({})}>Structure</button>
        <button className={`tab${tab === 'leave' ? ' active' : ''}`} onClick={() => setParams({ tab: 'leave' })}>Leave</button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {tab === 'leave' && <LeaveSettings />}
      {tab === 'structure' && <div className="ct-grid">
        {KINDS.map(([kind, title, ph, help]) => (
          <div className="card" key={kind}>
            <h2 style={{ marginTop: 0, marginBottom: 2 }}>{title}</h2>
            <div className="small dim" style={{ marginBottom: 12 }}>{help}</div>
            <form className="row" style={{ gap: 8, marginBottom: 6 }} onSubmit={(e) => { e.preventDefault(); if (name[kind].trim()) run(async () => { await api.post(`/people/structure/${kind}`, { name: name[kind] }); setName({ ...name, [kind]: '' }) }) }}>
              <input value={name[kind]} maxLength={120} placeholder={ph} onChange={(e) => setName({ ...name, [kind]: e.target.value })} />
              <button className="btn sm" disabled={!name[kind].trim()}><Icon name="plus" size={14} /> Add</button>
            </form>
            {opts[kind].length === 0 && <div className="small dim" style={{ padding: '8px 0' }}>None yet.</div>}
            {opts[kind].map((x) => (
              <div className="ct-row" key={x.id}>
                {edit?.kind === kind && edit.id === x.id ? (
                  <form className="row" style={{ gap: 8, flex: 1 }} onSubmit={(e) => { e.preventDefault(); run(async () => { await api.put(`/people/structure/${kind}/${x.id}`, { name: edit.name }); setEdit(null) }) }}>
                    <input autoFocus value={edit.name} maxLength={120} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                    <button className="btn sm">Save</button><button type="button" className="btn ghost sm" onClick={() => setEdit(null)}>Cancel</button>
                  </form>
                ) : (
                  <>
                    <div><strong>{x.name}</strong><div className="small dim">{x.employees} employee{x.employees === 1 ? '' : 's'}</div></div>
                    <div className="row" style={{ gap: 4 }}>
                      <button className="doc-icon-btn" title="Rename" aria-label="Rename" onClick={() => setEdit({ kind, id: x.id, name: x.name })}><Icon name="pencil" size={14} /></button>
                      <button className="doc-icon-btn" title="Delete" aria-label="Delete" onClick={async () => { if (await confirm(`Delete "${x.name}"?`, { confirmText: 'Delete' })) run(() => api.delete(`/people/structure/${kind}/${x.id}`)) }}><Icon name="trash" size={14} /></button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
        {SOON.map(([title, text]) => (
          <div className="card pp-soon" key={title}><h2 style={{ marginTop: 0, marginBottom: 2 }}>{title} <span className="badge gray">Coming next</span></h2><div className="small dim">{text}</div></div>
        ))}
      </div>}
    </>
  )
}
