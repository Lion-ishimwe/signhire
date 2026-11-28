import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'
import SignaturePad from '../../components/SignaturePad.jsx'
import { SECTION_NAMES, Avatar, StatusBadge, SectionFields, SectionView, Documents, fullName, tenure, when } from './common.jsx'

// What an employee sees of themselves: their profile (they may correct their
// personal, identification and payment details, never their job or pay),
// their signature and their documents.
const ORDER = ['personal', 'identification', 'work', 'payment']

export default function MyProfile() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'profile'
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [draft, setDraft] = useState({})
  const [signing, setSigning] = useState(false)
  const load = () => api('/people/me').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d) return <div className="dim">Loading…</div>
  const e = d.employee
  const save = async () => {
    setError('')
    try { await api.put('/people/me', { [editing]: Object.fromEntries(d.sections[editing].map((f) => [f.key, draft[f.key] ?? ''])) }); setEditing(null); load() } catch (err) { setError(err.message) }
  }
  const sign = async (signature) => { setSigning(false); try { await api.put('/people/me/signature', { signature }); load() } catch (err) { setError(err.message) } }
  return (
    <div className="pp">
      <div className="pp-head">
        <Avatar e={e} px={84} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 style={{ margin: 0 }}>{fullName(e)}</h1>
          <div className="dim">{e.job_title || ''}{e.department ? ` · ${e.department}` : ''}</div>
          <div className="row" style={{ gap: 8, marginTop: 8 }}><StatusBadge status={e.status} /><span className="small dim">{e.employee_no}</span></div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      <div className="tabs">
        <button className={`tab${tab === 'profile' ? ' active' : ''}`} onClick={() => setParams({})}>Profile</button>
        <button className={`tab${tab === 'documents' ? ' active' : ''}`} onClick={() => setParams({ tab: 'documents' })}>Documents{d.files.length ? ` (${d.files.length})` : ''}</button>
      </div>
      {tab === 'profile' && (
        <div className="pp-layout">
          <div className="card pp-side">
            <div className="pp-side-row"><Icon name="mail" size={16} /><div><span>Contact email</span><strong>{e.email}</strong></div></div>
            <div className="pp-side-row"><Icon name="phone" size={16} /><div><span>Phone number</span><strong>{e.phone || '—'}</strong></div></div>
            <hr />
            <div className="pp-side-row"><Icon name="users" size={16} /><div><span>Supervisor</span><strong>{e.supervisor || '—'}</strong></div></div>
            <div className="pp-side-row"><Icon name="calendar" size={16} /><div><span>Joining date</span><strong>{when(e.joining_date) || '—'}</strong></div></div>
            <div className="pp-side-row"><Icon name="timer" size={16} /><div><span>Time with the organisation</span><strong>{tenure(e.joining_date) || '—'}</strong></div></div>
            <hr />
            <div className="pp-side-row"><Icon name="edit" size={16} /><div><span>Signature</span></div></div>
            {e.signature ? <img className="pp-signature" src={e.signature} alt="Your signature" /> : <div className="small dim" style={{ marginBottom: 8 }}>No signature yet.</div>}
            <button className="btn ghost sm" onClick={() => setSigning(true)}>{e.signature ? 'Update' : 'Add signature'}</button>
          </div>
          <div style={{ minWidth: 0 }}>
            {ORDER.map((k) => {
              const mine = d.self_sections.includes(k)
              return (
                <div className="card pp-section" key={k}>
                  <div className="pp-section-head"><h2>{SECTION_NAMES[k]}</h2>{mine ? editing !== k && <button className="btn ghost sm" onClick={() => { setDraft({ ...e[k] }); setEditing(k) }}><Icon name="pencil" size={13} /> Edit</button> : <span className="small dim"><Icon name="lock" size={12} /> Kept by HR</span>}</div>
                  {editing === k ? (
                    <>
                      <SectionFields fields={d.sections[k]} values={draft} onChange={setDraft} />
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><button className="btn ghost sm" onClick={() => setEditing(null)}>Cancel</button><button className="btn sm" onClick={save}>Save</button></div>
                    </>
                  ) : <SectionView fields={d.sections[k]} values={e[k]} />}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {tab === 'documents' && <Documents base="/people/me" data={d} reload={load} readOnly setError={setError} />}
      {signing && <SignaturePad title="Your signature" name={fullName(e)} onCancel={() => setSigning(false)} onDone={sign} />}
    </div>
  )
}
