import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Superadmins ----------------
export default function Superadmins({ flash, setError }) {
  const confirm = useConfirm()
  const [rows, setRows] = useState([])
  const [form, setForm] = useState(null)
  const me = auth.user
  const load = () => api('/super/superadmins').then(setRows).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  async function create(e) {
    e.preventDefault(); setError('')
    try { const r = await api.post('/super/superadmins', form); flash(`Superadmin created — temp password: ${r.temp_password}`); setForm(null); load() }
    catch (err) { setError(err.message) }
  }
  async function act(u, path, msg) {
    if (msg && !await confirm(msg)) return
    setError('')
    try { const r = await api.post(`/users/${u.id}/${path}`); if (r.temp_password) flash(`Temp password: ${r.temp_password}`); load() }
    catch (err) { setError(err.message) }
  }
  return (
    <>
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
        <button className="btn" onClick={() => setForm(form ? null : { name: '', email: '' })}>{form ? 'Close' : '+ New superadmin'}</button>
      </div>
      {form && (
        <form className="card" style={{ marginBottom: 14 }} onSubmit={create}>
          <div className="grid grid-2">
            <div><label>Name</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><label>Email</label><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></div>
          </div>
          <div style={{ marginTop: 10 }}><button className="btn">Create</button></div>
        </form>
      )}
      <div className="card">
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Status</th><th>2FA</th><th style={{ textAlign: 'right' }}></th></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td>{u.name || <span className="dim">unnamed</span>}{u.id === me.id && <span className="badge blue" style={{ marginLeft: 6 }}>you</span>}</td>
                <td className="small dim">{u.email}</td>
                <td>{u.is_active ? <span className="badge green">active</span> : <span className="badge red">off</span>}</td>
                <td>{u.twofa_enabled ? <span className="badge blue">on</span> : <span className="dim small">off</span>}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {u.id !== me.id && (
                    <>
                      <button className="btn ghost sm" onClick={() => act(u, 'reset-password', `Reset password for ${u.email}?`)}>Reset pwd</button>{' '}
                      {u.is_active
                        ? <button className="btn ghost sm" onClick={() => act(u, 'disable', `Disable superadmin ${u.email}?`)}>Disable</button>
                        : <button className="btn ghost sm" onClick={() => act(u, 'activate')}>Activate</button>}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="muted-note" style={{ marginTop: 10 }}>
          The last active superadmin can't be disabled or deleted.
        </div>
      </div>
    </>
  )
}
