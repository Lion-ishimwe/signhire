import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// Superadmin: the norm groups of a standard instrument, how many responses
// each has collected, the computed tables, and the switch that turns a norm
// on for reports. Below the minimum sample a norm can only be provisional.
export default function NormsTab({ t, test, run }) {
  const confirm = useConfirm()
  const [groups, setGroups] = useState(null)
  const [norms, setNorms] = useState([])
  const [editing, setEditing] = useState(null) // {id?, name, description}
  const [open, setOpen] = useState(null) // group id whose table is expanded

  const load = async () => {
    const [g, n] = await Promise.all([api(`/psychometric/tests/${test.id}/norm-groups`), api(`/psychometric/tests/${test.id}/norms`)])
    setGroups(g); setNorms(n)
  }
  useEffect(() => { load().catch(() => {}) }, [test.id])

  const act = (fn, msg) => run(async () => { await fn(); await load() }, msg)
  const minN = groups?.[0]?.min_n ?? 200

  async function activate(g) {
    try {
      await api.put(`/psychometric/tests/${test.id}/norm-groups/${g.id}`, { active: true })
      await load()
    } catch (e) {
      if (e.status !== 409 || !/provisional/i.test(e.message)) return run(() => Promise.reject(e))
      if (await confirm(t('norm_provisional_confirm').replace('{n}', g.n_last).replace('{min}', minN), { danger: false, confirmText: t('norm_activate_anyway') })) {
        await act(() => api.put(`/psychometric/tests/${test.id}/norm-groups/${g.id}`, { active: true, force: true }), t('saved'))
      }
    }
  }

  if (!groups) return <div className="dim">{t('loading')}</div>

  return (
    <>
      <div className="card muted-note" style={{ marginBottom: 14 }}>{t('norms_intro').replace('{min}', minN)}</div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <div className="stat-label">{t('norm_groups')} ({groups.length})</div>
        <button className="btn sm" onClick={() => setEditing({ name: '', description: '' })}>+ {t('add_norm_group')}</button>
      </div>
      {groups.length === 0 && <div className="card muted-note">{t('no_norm_groups')}</div>}
      {groups.map((g) => {
        const table = norms.filter((n) => n.norm_group_id === g.id)
        return (
          <div className="card" key={g.id} style={{ marginBottom: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <strong>{g.name}</strong>
                  {g.active
                    ? <span className={`badge ${g.provisional ? 'amber' : 'green'}`}>{g.provisional ? t('norm_provisional') : t('norm_active')}</span>
                    : <span className="badge gray">{t('norm_inactive')}</span>}
                </div>
                {g.description && <div className="small dim">{g.description}</div>}
                <div className="small dim mono" style={{ marginTop: 4 }}>
                  {t('norm_responses').replace('{n}', g.submitted).replace('{min}', minN)}
                  {g.computed_at && <> · {t('norm_computed_on').replace('{dt}', new Date(g.computed_at).toLocaleString()).replace('{n}', g.n_last)}</>}
                </div>
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button className="btn ghost sm" disabled={!g.submitted} onClick={() => act(() => api.post(`/psychometric/tests/${test.id}/norm-groups/${g.id}/compute`), t('norm_computed'))}>
                  <Icon name="pulse" size={14} /> {t('compute_norm')}
                </button>
                {g.active
                  ? <button className="btn ghost sm" onClick={() => act(() => api.put(`/psychometric/tests/${test.id}/norm-groups/${g.id}`, { active: false }))}>{t('norm_deactivate')}</button>
                  : <button className="btn ghost sm" disabled={!table.length} onClick={() => activate(g)}>{t('norm_activate')}</button>}
                <button className="btn ghost sm" title={t('edit')} onClick={() => setEditing({ id: g.id, name: g.name, description: g.description || '' })}><Icon name="edit" size={14} /></button>
                <button className="btn ghost sm" title={t('delete')} onClick={async () => { if (await confirm(t('delete_norm_group_confirm'), { danger: true })) act(() => api.delete(`/psychometric/tests/${test.id}/norm-groups/${g.id}`)) }}><Icon name="trash" size={14} /></button>
              </div>
            </div>
            {table.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <button className="btn ghost sm" onClick={() => setOpen(open === g.id ? null : g.id)}>{open === g.id ? t('hide_norm_table') : t('show_norm_table')}</button>
                {open === g.id && (
                  <table style={{ marginTop: 8 }}>
                    <thead><tr><th>{t('dimensions')}</th><th>n</th><th>{t('norm_mean')}</th><th>{t('norm_sd')}</th><th>{t('norm_distribution')}</th></tr></thead>
                    <tbody>
                      {table.map((n) => (
                        <tr key={n.dimension_id}>
                          <td>{n.dimension}</td>
                          <td className="mono">{n.n}</td>
                          <td className="mono">{n.mean ?? 'n/a'}</td>
                          <td className="mono">{n.sd ?? 'n/a'}</td>
                          <td><Sparkline dist={n.dist} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        )
      })}

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <form className="card modal" onClick={(e) => e.stopPropagation()} onSubmit={async (e) => {
            e.preventDefault()
            await act(() => editing.id
              ? api.put(`/psychometric/tests/${test.id}/norm-groups/${editing.id}`, { name: editing.name, description: editing.description })
              : api.post(`/psychometric/tests/${test.id}/norm-groups`, editing), t('saved'))
            setEditing(null)
          }}>
            <h2 style={{ marginBottom: 10 }}>{editing.id ? t('edit') : t('add_norm_group')}</h2>
            <div className="field"><label>{t('norm_group_name')} *</label>
              <input autoFocus required value={editing.name} placeholder={t('norm_group_ph')} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></div>
            <div className="field"><label>{t('norm_group_desc')}</label>
              <input value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>{t('cancel')}</button>
              <button className="btn" disabled={!editing.name.trim()}>{t('save')}</button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

// Tiny histogram of the score distribution (1..10 in 0.5 buckets)
function Sparkline({ dist }) {
  const buckets = Array.from({ length: 19 }, (_, i) => 1 + i * 0.5)
  const counts = buckets.map((b) => Object.entries(dist || {}).reduce((s, [k, c]) => (Number(k) >= b && Number(k) < b + 0.5 ? s + c : s), 0))
  const max = Math.max(1, ...counts)
  return (
    <div className="row" style={{ gap: 2, alignItems: 'flex-end', height: 28 }} title={buckets.map((b, i) => `${b}: ${counts[i]}`).join(', ')}>
      {counts.map((c, i) => <div key={i} style={{ width: 6, height: `${Math.max(2, (c / max) * 100)}%`, background: c ? 'var(--accent)' : 'var(--surface-2)', borderRadius: 2 }} />)}
    </div>
  )
}
