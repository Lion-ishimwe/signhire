import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- Cross-tenant users ----------------
export default function Users({ flash, setError }) {
  const confirm = useConfirm()
  const me = auth.user
  const [q, setQ] = useState('')
  const [rows, setRows] = useState([])
  const [menuFor, setMenuFor] = useState(null) // user id whose ⋮ menu is open
  const [edit, setEdit] = useState(null)       // { user, name, email }

  const search = () => {
    if (q.trim().length < 2) { setRows([]); return }
    api(`/super/users?q=${encodeURIComponent(q)}`).then(setRows).catch((e) => setError(e.message))
  }
  useEffect(() => {
    const t = setTimeout(search, 300)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    if (menuFor == null) return
    const close = () => setMenuFor(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuFor])

  async function act(u, path) {
    setError('')
    try {
      const r = await api.post(`/users/${u.id}/${path}`)
      if (r.temp_password) flash(`${u.email} — new temp password: ${r.temp_password}`)
      search()
    } catch (err) { setError(err.message) }
  }

  async function remove(u) {
    if (!await confirm(
      `Permanently delete ${u.email}? The account and everything attached to it (attempts, assignments, results) is erased. This cannot be undone.`,
      { title: 'Delete user', confirmText: 'Delete forever' }
    )) return
    setError('')
    try { await api.delete(`/users/${u.id}`); flash(`${u.email} permanently deleted.`); search() }
    catch (err) { setError(err.message) }
  }

  async function saveEdit(e) {
    e.preventDefault(); setError('')
    try {
      if (edit.name !== (edit.user.name || '')) await api.post(`/users/${edit.user.id}/name`, { name: edit.name })
      if (edit.email.trim().toLowerCase() !== edit.user.email) await api.post(`/users/${edit.user.id}/email`, { email: edit.email })
      setEdit(null); search()
    } catch (err) { setError(err.message) }
  }

  return (
    <div className="card">
      <label>Find any user across all companies</label>
      <input placeholder="Search by email or name…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {rows.length > 0 && (
        <table style={{ marginTop: 12 }}>
          <thead><tr><th>User</th><th>Company</th><th>Role</th><th>Status</th><th style={{ textAlign: 'right' }}></th></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td>{u.name || <span className="dim">unnamed</span>}<div className="small dim">{u.email}</div></td>
                <td className="small">{u.company || <span className="dim">platform</span>}</td>
                <td><span className="badge gray">{u.role}</span></td>
                <td>{u.is_active ? <span className="badge green">active</span> : <span className="badge red">off</span>}</td>
                <td style={{ textAlign: 'right' }}>
                  <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                    <button className="kebab" aria-label="Actions"
                      onClick={() => setMenuFor(menuFor === u.id ? null : u.id)}>⋮</button>
                    {menuFor === u.id && (
                      <div className="kebab-menu">
                        <button onClick={() => { setMenuFor(null); setEdit({ user: u, name: u.name || '', email: u.email }) }}>
                          <Icon name="edit" size={14} /> Edit
                        </button>
                        <button onClick={() => { setMenuFor(null); act(u, 'reset-password') }}>
                          <Icon name="settings" size={14} /> Reset password
                        </button>
                        {!!u.twofa_enabled && (
                          <button onClick={() => { setMenuFor(null); act(u, 'reset-2fa') }}>
                            <Icon name="settings" size={14} /> Reset 2FA
                          </button>
                        )}
                        {u.id !== me?.id && (u.is_active
                          ? <button onClick={() => { setMenuFor(null); act(u, 'disable') }}>
                              <Icon name="live" size={14} /> Disable
                            </button>
                          : <button onClick={() => { setMenuFor(null); act(u, 'activate') }}>
                              <Icon name="live" size={14} /> Activate
                            </button>)}
                        {u.id !== me?.id && (
                          <>
                            <div className="sep" />
                            <button className="danger" onClick={() => { setMenuFor(null); remove(u) }}>
                              <Icon name="trash" size={14} /> Delete
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.trim().length >= 2 && rows.length === 0 && <div className="muted-note" style={{ marginTop: 10 }}>No users match.</div>}

      {edit && (
        <div className="modal-backdrop" onClick={() => setEdit(null)}>
          <form className="card modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()} onSubmit={saveEdit}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>Edit user</h2>
              <button type="button" className="btn ghost sm" onClick={() => setEdit(null)}>✕</button>
            </div>
            <div className="field"><label>Name</label>
              <input value={edit.name} autoFocus onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
            <div className="field"><label>Email</label>
              <input type="email" value={edit.email} required onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></div>
            <div className="small dim" style={{ marginBottom: 6 }}>
              Changing the email notifies the user; their password stays the same.
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn">Save</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
