import { Fragment, useEffect, useRef, useState } from 'react'
import { api, auth } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import { useI18n } from '../../i18n.jsx'
import { parseCsv, downloadText } from '../../csv.js'
import { useBulkProgress } from '../../components/BulkProgress.jsx'
import Icon from '../../components/icons.jsx'

const ROLE_BADGE = { admin: 'blue', assessor: 'amber', candidate: 'gray', guest: 'green' }
const ROLES = ['admin', 'assessor', 'candidate', 'guest']

// Fine-grained permissions and their labels, per role (label keys resolved via t)
const ASSESSOR_PERM_KEYS = {
  create_exams: 'perm_create_exams',
  edit_exams: 'perm_edit_exams',
  delete_exams: 'perm_delete_exams',
  manage_guests: 'perm_manage_guests',
  view_marks: 'perm_view_marks',
  comment_marks: 'perm_comment_marks',
  view_answers: 'perm_view_answers',
  view_surveys: 'perm_view_surveys',
  manage_surveys: 'perm_manage_surveys',
  view_interviews: 'perm_view_interviews',
  manage_interviews: 'perm_manage_interviews',
  second_chance_interviews: 'perm_second_chance_interviews',
  second_chance_exams: 'perm_second_chance_exams',
  manage_careers: 'perm_manage_careers',
  manage_documents: 'perm_manage_documents',
  manage_people: 'perm_manage_people',
  manage_payroll: 'perm_manage_payroll',
}
const GUEST_PERM_KEYS = {
  view_marks: 'perm_view_marks',
  view_answers: 'perm_view_answers',
  comment: 'perm_comment',
  view_live: 'perm_view_live',
}
// Most permissions default ON (off only when explicitly disabled); these are
// sensitive and start OFF until explicitly granted.
const DEFAULT_OFF = new Set(['view_live', 'view_surveys', 'manage_surveys', 'view_interviews', 'manage_interviews', 'second_chance_interviews', 'manage_documents', 'second_chance_exams', 'manage_careers', 'manage_people', 'manage_payroll'])
const permLabels = (role, t) => Object.fromEntries(
  Object.entries(role === 'guest' ? GUEST_PERM_KEYS : ASSESSOR_PERM_KEYS).map(([k, key]) => [k, t(key)]))

const EMPTY = { name: '', email: '', role: 'candidate', guest_days: 3 }

// Remaining guest access as a compact chip label
function guestLeft(u, t) {
  if (u.role !== 'guest' || !u.guest_expires_at) return null
  const ms = new Date(u.guest_expires_at).getTime() - Date.now()
  if (ms <= 0) return { label: t('expired_word'), cls: 'red' }
  const hours = ms / 3_600_000
  if (hours < 24) return { label: t('hours_left').replace('{n}', Math.max(1, Math.round(hours))), cls: 'amber' }
  return { label: t('days_left').replace('{n}', Math.round(hours / 24)), cls: 'gray' }
}

export default function UsersTab() {
  const me = auth.user
  const confirm = useConfirm()
  const bulk = useBulkProgress()
  const { t } = useI18n()
  const [users, setUsers] = useState([])
  const [view, setView] = useState(localStorage.getItem('signhire_users_view') || 'cards')
  // Two sub-groups: staff accounts (admins/assessors/guests) vs candidates
  const [group, setGroup] = useState(localStorage.getItem('signhire_users_group') || 'staff')
  const [form, setForm] = useState(null)
  const [expanded, setExpanded] = useState(null) // assessor id whose access panel is open
  const [menuFor, setMenuFor] = useState(null) // user id whose action menu is open
  const [toolMenu, setToolMenu] = useState(false) // toolbar kebab (template, bulk upload)
  const [search, setSearch] = useState('')
  const [notice, setNotice] = useState(null)
  const [bulkResult, setBulkResult] = useState(null)
  const [emailEdit, setEmailEdit] = useState(null) // { user, value } — change-email modal
  const [durEdit, setDurEdit] = useState(null) // { user, days } — guest access-duration modal
  const [error, setError] = useState('')
  const fileRef = useRef(null)

  const load = () => api('/users').then(setUsers).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])

  // Close the action menu on any outside click or Escape
  useEffect(() => {
    if (menuFor == null && !toolMenu) return
    const close = () => { setMenuFor(null); setToolMenu(false) }
    const onKey = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', onKey) }
  }, [menuFor, toolMenu])

  function setViewMode(v) { setView(v); localStorage.setItem('signhire_users_view', v) }
  function setGroupMode(g) { setGroup(g); localStorage.setItem('signhire_users_group', g) }

  async function createUser(e) {
    e.preventDefault(); setError('')
    try {
      const payload = { ...form }
      if (form.role === 'guest') payload.guest_hours = Math.round((Number(form.guest_days) || 3) * 24)
      const r = await api.post('/users', payload)
      setNotice({ email: form.email, password: r.temp_password, candidate_no: r.candidate_no })
      setForm(null); load()
    } catch (err) { setError(err.message) }
  }

  async function changeRole(u, role) {
    if (role === u.role) return
    if (!await confirm(t('change_role_confirm').replace('{email}', u.email).replace('{a}', t('role_' + u.role)).replace('{b}', t('role_' + role)), { title: t('change_role'), confirmText: t('change_role'), danger: false })) { load(); return }
    setError('')
    try { await api.post(`/users/${u.id}/role`, { role }); load() }
    catch (err) { setError(err.message); load() }
  }

  async function changeEmail(e) {
    e.preventDefault(); setError('')
    try {
      await api.post(`/users/${emailEdit.user.id}/email`, { email: emailEdit.value })
      setEmailEdit(null); load()
    } catch (err) { setError(err.message) }
  }

  async function togglePerm(u, key, value) {
    const permissions = { ...u.permissions, [key]: value }
    setUsers((list) => list.map((x) => x.id === u.id ? { ...x, permissions } : x))
    try { await api.put(`/users/${u.id}/permissions`, { permissions }) }
    catch (err) { setError(err.message); load() }
  }

  async function action(u, path, confirmMsg, opts) {
    if (confirmMsg && !await confirm(confirmMsg, opts)) return
    setError('')
    try {
      const r = await api.post(`/users/${u.id}/${path}`)
      if (r.temp_password) setNotice({ email: u.email, password: r.temp_password })
      load()
    } catch (err) { setError(err.message) }
  }

  async function remove(u) {
    if (!await confirm(t('delete_user_confirm').replace('{email}', u.email), { title: t('delete_user'), confirmText: t('delete_user') })) return
    setError('')
    try { await api.delete(`/users/${u.id}`); load() }
    catch (err) { setError(err.message) }
  }

  // Bulk-create candidate accounts from a CSV (name,email). Existing emails
  // are skipped and reported.
  async function bulkUpload(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setError('')
    const rows = parseCsv(await f.text())
    const header = rows.shift()?.map((h) => h.trim().toLowerCase())
    if (!header || !header.includes('email')) return setError(t('invalid_template_file'))
    const emailIdx = header.indexOf('email')
    const nameIdx = header.indexOf('name')
    const list = rows.map((r) => ({ email: r[emailIdx]?.trim(), name: nameIdx >= 0 ? r[nameIdx]?.trim() : '' })).filter((x) => x.email)
    const fresh = await api('/users')
    const created = []
    const skipped = []
    const p = bulk.start(t('bulk_title_users'), list.length, { okWord: t('bulk_word_created') })
    for (const { email, name } of list) {
      if (p.stopped) break
      p.step(email)
      const existing = fresh.find((u) => u.email.toLowerCase() === email.toLowerCase())
      if (existing) {
        const reason = t('already_exists_as').replace('{role}', t('role_' + existing.role))
        skipped.push({ email, reason }); p.skip(reason); continue
      }
      try {
        const u = await api.post('/users', { name, email, role: 'candidate' })
        created.push({ name, email, candidate_no: u.candidate_no }); p.ok()
      } catch (err) { skipped.push({ email, reason: err.message }); p.skip(err.message) }
    }
    load()
    await p.finish({ next: t('bulk_see_details') })
    setBulkResult({ created, skipped })
  }

  const canAdmin = me.role === 'admin' || me.role === 'superadmin'

  // ---------- shared per-user controls ----------
  const RoleSelect = ({ u }) => (
    canAdmin && u.id !== me.id
      ? <select value={u.role} onChange={(e) => changeRole(u, e.target.value)} style={{ width: 'auto' }}>
          {ROLES.map((r) => <option key={r} value={r}>{t('role_' + r)}</option>)}
        </select>
      : <span className={`badge ${ROLE_BADGE[u.role]}`}>{t('role_' + u.role)}</span>
  )

  // Assessors may change candidate and guest emails; admins may change anyone's
  const canEditEmail = (u) =>
    u.id !== me.id && (canAdmin || (me.role === 'assessor' && ['candidate', 'guest'].includes(u.role)))

  // 3-dots action menu (used in both card and list views)
  const Actions = ({ u }) => {
    const showAdmin = canAdmin && u.id !== me.id
    const showEmail = canEditEmail(u)
    // Assessors may (soft-)delete candidate and guest accounts; admins anyone
    const showDelete = showAdmin || (me.role === 'assessor' && u.id !== me.id && ['candidate', 'guest'].includes(u.role))
    if (!showAdmin && !showEmail && !showDelete) return null
    const open = menuFor === u.id
    const hasAccess = u.role === 'assessor' || u.role === 'guest'
    return (
      <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
        <button className="kebab" aria-label={t('actions')} title={t('actions')}
          onClick={(e) => { e.stopPropagation(); setMenuFor(open ? null : u.id) }}>⋮</button>
        {open && (
          <div className="kebab-menu">
            {showEmail && (
              <button onClick={() => { setMenuFor(null); setError(''); setEmailEdit({ user: u, value: u.email }) }}>
                <Icon name="inbox" size={14} /> {t('change_email')}
              </button>
            )}
            {showAdmin && hasAccess && (
              <button onClick={() => { setMenuFor(null); setExpanded(expanded === u.id ? null : u.id) }}>
                <Icon name="settings" size={14} /> {t('access_permissions')}
              </button>
            )}
            {u.role === 'guest' && (canAdmin || me.role === 'assessor') && (
              <button onClick={() => { setMenuFor(null); setError(''); setDurEdit({ user: u, days: 3 }) }}>
                <Icon name="activeExams" size={14} /> {t('access_duration')}
              </button>
            )}
            {showAdmin && (u.is_active
              ? <button onClick={() => { setMenuFor(null); action(u, 'disable', t('suspend_confirm').replace('{email}', u.email)) }}>
                  <Icon name="live" size={14} /> {t('suspend')}
                </button>
              : <button onClick={() => { setMenuFor(null); action(u, 'activate') }}>
                  <Icon name="live" size={14} /> {t('activate')}
                </button>)}
            {showAdmin && (
              <button onClick={() => { setMenuFor(null); action(u, 'reset-password', t('reset_password_confirm').replace('{email}', u.email), { danger: false, confirmText: t('reset') }) }}>
                <Icon name="settings" size={14} /> {t('reset_password_action')}
              </button>
            )}
            {showAdmin && !!u.twofa_enabled && (
              <button onClick={() => { setMenuFor(null); action(u, 'reset-2fa', t('reset_2fa_confirm').replace('{email}', u.email), { danger: false, confirmText: t('reset') }) }}>
                <Icon name="settings" size={14} /> {t('reset_2fa')}
              </button>
            )}
            {showDelete && (
              <>
                <div className="sep" />
                <button className="danger" onClick={() => { setMenuFor(null); remove(u) }}>
                  <Icon name="logout" size={14} /> {t('delete')}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  // Access toggles open in a modal (from the ⋮ menu) for both roles
  const AccessModal = ({ u }) => (
    <div className="modal-backdrop" onClick={() => setExpanded(null)}>
      <div className="card modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
          <h2>{u.role === 'guest' ? t('guest_access') : t('assessor_access')}</h2>
          <button type="button" className="btn ghost sm" onClick={() => setExpanded(null)}>✕</button>
        </div>
        <div className="small dim" style={{ marginBottom: 12 }}>
          {u.name || u.email} · <span className={`badge ${ROLE_BADGE[u.role]}`}>{t('role_' + u.role)}</span>
        </div>
        {Object.entries(permLabels(u.role, t)).map(([key, label]) => (
          <div className="toggle-row" key={key}>
            <span className="small">{label}</span>
            <label className="switch">
              <input type="checkbox"
                checked={DEFAULT_OFF.has(key) ? u.permissions?.[key] === true : u.permissions?.[key] !== false}
                onChange={(e) => togglePerm(u, key, e.target.checked)} />
              <span className="slider" />
            </label>
          </div>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button type="button" className="btn" onClick={() => setExpanded(null)}>{t('close')}</button>
        </div>
      </div>
    </div>
  )

  const hasAccessPanel = (u) => (u.role === 'assessor' || u.role === 'guest') && canAdmin

  const isCandidate = (u) => u.role === 'candidate'
  const needle = search.trim().toLowerCase()
  const matches = (u) => !needle
    || (u.name || '').toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle)
    || (u.candidate_no || '').toLowerCase().includes(needle) || u.role.includes(needle)
  const shown = users.filter((u) => (group === 'candidates' ? isCandidate(u) : !isCandidate(u)) && matches(u))
  const candCount = users.filter(isCandidate).length
  const staffCount = users.length - candCount

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap' }}>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <div className="seg">
            <button className={group === 'staff' ? 'active' : ''} onClick={() => setGroupMode('staff')}>
              <Icon name="users" size={14} /> {t('users')} ({staffCount})
            </button>
            <button className={group === 'candidates' ? 'active' : ''} onClick={() => setGroupMode('candidates')}>
              <Icon name="candidates" size={14} /> {t('candidates')} ({candCount})
            </button>
          </div>
          <div className="seg">
            <button className={view === 'cards' ? 'active' : ''} title={t('cards')} aria-label={t('cards')} onClick={() => setViewMode('cards')}>
              <Icon name="grid" size={15} />
            </button>
            <button className={view === 'list' ? 'active' : ''} title={t('list')} aria-label={t('list')} onClick={() => setViewMode('list')}>
              <Icon name="list" size={15} />
            </button>
          </div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <input placeholder={t('search_users')} value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 240 }} />
          {canAdmin && (
            <button className="btn" onClick={() => setForm(form ? null : { ...EMPTY, role: group === 'candidates' ? 'candidate' : 'assessor' })}>
              {form ? t('close') : `+ ${t('add_user')}`}
            </button>
          )}
          <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="kebab" aria-label={t('actions')} title={t('actions')} onClick={() => setToolMenu((m) => !m)}>⋮</button>
            {toolMenu && (
              <div className="kebab-menu" style={{ minWidth: 230 }}>
                <button onClick={() => { setToolMenu(false); fileRef.current?.click() }}>
                  <Icon name="upload" size={14} /> {t('bulk_upload_candidates')}
                </button>
                <button onClick={() => { setToolMenu(false); downloadText('candidate-template.csv', 'name,email\nJane Doe,jane@example.com\nJohn Smith,john@example.com\n') }}>
                  <Icon name="download" size={14} /> {t('download_template')}
                </button>
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={bulkUpload} />
        </div>
      </div>
      {needle && shown.length === 0 && <div className="card muted-note" style={{ marginBottom: 14 }}>{t('no_users_match')}</div>}

      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {notice && (
        <div className="card" style={{ marginBottom: 14, borderColor: 'var(--success)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="small">
              {t('account_ready')} <strong>{notice.email}</strong>.{' '}
              {t('temp_password')} <span className="mono" style={{ color: 'var(--warn)' }}>{notice.password}</span>
              {notice.candidate_no && <> · № <span className="mono">{notice.candidate_no}</span></>}
            </span>
            <button className="btn ghost sm" onClick={() => setNotice(null)}>✕</button>
          </div>
        </div>
      )}

      {form && (
        <form className="card" style={{ marginBottom: 16 }} onSubmit={createUser}>
          <h2 style={{ marginBottom: 10 }}>{t('add_user')}</h2>
          <div className="grid grid-4">
            <div><label>{t('name_optional')}</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><label>{t('email')}</label><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></div>
            <div><label>{t('role')}</label>
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {ROLES.map((r) => <option key={r} value={r}>{t('role_' + r)}</option>)}
              </select></div>
            {form.role === 'guest' && (
              <div><label>{t('active_for_days')}</label>
                <input type="number" min="0.5" max="365" step="0.5" value={form.guest_days}
                  onChange={(e) => setForm({ ...form, guest_days: e.target.value })} /></div>
            )}
          </div>
          <div className="muted-note" style={{ margin: '10px 0' }}>
            {t('temp_password_note')}
          </div>
          <button className="btn">{t('create_send_credentials')}</button>
        </form>
      )}

      {view === 'cards' ? (
        <div className="user-grid">
          {shown.map((u) => (
            <div className="card user-card" key={u.id} style={!u.is_active ? { opacity: 0.6 } : {}}>
              <div className="head">
                <div className="av">{(u.name || u.email)[0]?.toUpperCase()}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{u.name || <span className="dim">{t('unnamed')}</span>}</div>
                  <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.email}</div>
                </div>
                <Actions u={u} />
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <RoleSelect u={u} />
                <span className="small dim">
                  {u.is_active ? <span className="badge green">{t('active')}</span> : <span className="badge red">{t('suspended')}</span>}
                  {(() => { const g = guestLeft(u, t); return g && <span className={`badge ${g.cls}`} style={{ marginLeft: 6 }}><Icon name="hourglass" size={14} /> {g.label}</span> })()}
                  {u.candidate_no && <span className="mono" style={{ marginLeft: 6 }}>{u.candidate_no}</span>}
                  {!!u.twofa_enabled && <span className="badge blue" style={{ marginLeft: 6 }}>2FA</span>}
                </span>
              </div>
            </div>
          ))}
          {shown.length === 0 && <div className="card muted-note">{t('no_users_in_group')}</div>}
        </div>
      ) : (
        <div className="card">
          <table>
            <thead><tr><th>{t('user')}</th><th>{t('role')}</th><th>{t('status')}</th><th>2FA</th><th>№</th><th style={{ textAlign: 'right' }}>{t('actions')}</th></tr></thead>
            <tbody>
              {shown.map((u) => (
                <Fragment key={u.id}>
                  <tr style={!u.is_active ? { opacity: 0.6 } : {}}>
                    <td>{u.name || <span className="dim">{t('unnamed')}</span>}<div className="small dim">{u.email}</div></td>
                    <td><RoleSelect u={u} /></td>
                    <td>
                      {u.is_active ? <span className="badge green">{t('active')}</span> : <span className="badge red">{t('suspended')}</span>}
                      {(() => { const g = guestLeft(u, t); return g && <span className={`badge ${g.cls}`} style={{ marginLeft: 6 }}><Icon name="hourglass" size={14} /> {g.label}</span> })()}
                    </td>
                    <td>{u.twofa_enabled ? <span className="badge blue">{t('on')}</span> : <span className="dim small">{t('off')}</span>}</td>
                    <td className="mono small">{u.candidate_no || ''}</td>
                    <td style={{ textAlign: 'right' }}>
                      <Actions u={u} />
                    </td>
                  </tr>
                </Fragment>
              ))}
              {shown.length === 0 && <tr><td colSpan="6" className="dim">{t('no_users_in_group')}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {durEdit && (
        <div className="modal-backdrop" onClick={() => setDurEdit(null)}>
          <form className="card modal" style={{ width: 400 }} onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault(); setError('')
              try {
                await api.post(`/users/${durEdit.user.id}/guest-expiry`, { days: Number(durEdit.days) })
                setDurEdit(null); load()
              } catch (err) { setError(err.message) }
            }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{t('access_duration')}</h2>
              <button type="button" className="btn ghost sm" onClick={() => setDurEdit(null)}>✕</button>
            </div>
            <div className="small dim" style={{ marginBottom: 10 }}>
              {durEdit.user.name || durEdit.user.email}
              {durEdit.user.guest_expires_at && (
                <> · {t('current_expiry')}: <span className="mono">{new Date(durEdit.user.guest_expires_at).toLocaleString()}</span></>
              )}
            </div>
            <label>{t('active_for_days')}</label>
            <input type="number" min="0.5" max="365" step="0.5" autoFocus value={durEdit.days}
              onChange={(e) => setDurEdit({ ...durEdit, days: e.target.value })} required />
            <div className="small dim" style={{ margin: '8px 0' }}>{t('guest_expiry_hint')}</div>
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn ghost" onClick={() => setDurEdit(null)}>{t('cancel')}</button>
              <button className="btn">{t('save')}</button>
            </div>
          </form>
        </div>
      )}

      {expanded != null && (() => {
        const u = users.find((x) => x.id === expanded)
        return u && hasAccessPanel(u) ? <AccessModal u={u} /> : null
      })()}

      {emailEdit && (
        <div className="modal-backdrop" onClick={() => setEmailEdit(null)}>
          <form className="card modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()} onSubmit={changeEmail}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{t('change_email')}</h2>
              <button type="button" className="btn ghost sm" onClick={() => setEmailEdit(null)}>✕</button>
            </div>
            <div className="small dim" style={{ marginBottom: 10 }}>
              {t('change_email_hint').replace('{name}', emailEdit.user.name || emailEdit.user.email)}
            </div>
            <label>{t('new_email')}</label>
            <input type="email" value={emailEdit.value} autoFocus required
              onChange={(e) => setEmailEdit({ ...emailEdit, value: e.target.value })} />
            {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button type="button" className="btn ghost" onClick={() => setEmailEdit(null)}>{t('cancel')}</button>
              <button className="btn">{t('save_email')}</button>
            </div>
          </form>
        </div>
      )}

      {bulk.element}


      {bulkResult && (
        <div className="modal-backdrop" onClick={() => setBulkResult(null)}>
          <div className="card modal" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>{t('bulk_upload_result')}</h2>
              <button className="btn ghost sm" onClick={() => setBulkResult(null)}>✕</button>
            </div>
            <div className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>
              ✓ {t('n_created_credentials').replace('{n}', bulkResult.created.length)}
            </div>
            {bulkResult.created.length > 0 && (
              <div style={{ maxHeight: '30vh', overflowY: 'auto', marginBottom: 10 }}>
                {bulkResult.created.map((c, i) => (
                  <div className="list-item small" key={i}>
                    <span>{c.name || <span className="dim">{t('unnamed')}</span>} <span className="dim">{c.email}</span></span>
                    <span className="mono dim">{c.candidate_no}</span>
                  </div>
                ))}
              </div>
            )}
            {bulkResult.skipped.length > 0 && (
              <>
                <div className="small" style={{ color: 'var(--warn)', margin: '6px 0' }}>
                  <Icon name="alert" size={14} /> {t('n_skipped').replace('{n}', bulkResult.skipped.length)}
                </div>
                <div style={{ maxHeight: '24vh', overflowY: 'auto' }}>
                  {bulkResult.skipped.map((c, i) => (
                    <div className="list-item small" key={i}>
                      <span>{c.email}</span>
                      <span className="badge amber">{c.reason}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
