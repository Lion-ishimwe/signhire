import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'
import { when } from './common.jsx'

// People settings -> Leave: the leave types, the working week and public
// holidays, what happens to unused days, and who approves leave.
const NAMES = ['Annual leave', 'Business leave', 'Circumstantial leave', 'Compassionate leave', 'Long-term sick leave', 'Maternity leave', 'Miscellaneous leave', 'Paternity leave', 'Short-term sick leave']
const WEEK = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']]
const EMPTY_TYPE = { name: 'Annual leave', accrual: 'constant', employee_group: 'all', days: 18, frequency: 'month', carry_over: false, needs_attachment: false, active: true }
const EMPTY_RULE = { kind: 'supervisor', approver_id: '', scope: 'company', scope_ids: [], step: 1 }

export default function LeaveSettings() {
  const [s, setS] = useState(null)
  const [error, setError] = useState('')
  const [type, setType] = useState(null) // the type being added or edited
  const [rule, setRule] = useState(null)
  const [hol, setHol] = useState({ day: '', name: '' })
  const [carry, setCarry] = useState(null)
  const load = () => api('/people/leave/settings').then((d) => { setS(d); setCarry(d.carry) }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  const run = async (fn) => { setError(''); try { await fn(); await load(); return true } catch (e) { setError(e.message); return false } }
  if (error && !s) return <div className="error-text">{error}</div>
  if (!s) return <div className="dim">Loading…</div>
  const saveType = async (e) => { e.preventDefault(); if (await run(() => (type.id ? api.put(`/people/leave/types/${type.id}`, type) : api.post('/people/leave/types', type)))) setType(null) }
  const saveRule = async (e) => { e.preventDefault(); if (await run(() => (rule.id ? api.put(`/people/leave/approvers/${rule.id}`, rule) : api.post('/people/leave/approvers', rule)))) setRule(null) }
  const scopeList = rule?.scope === 'department' ? s.departments : rule?.scope === 'branch' ? s.branches : s.people
  const scopeName = (a) => (a.scope === 'company' ? 'Everyone' : `${a.scope === 'employee' ? '' : `${a.scope[0].toUpperCase()}${a.scope.slice(1)}: `}${a.scope_ids.map((id) => (a.scope === 'department' ? s.departments : a.scope === 'branch' ? s.branches : s.people).find((x) => x.id === id)?.name).filter(Boolean).join(', ')}`)
  return (
    <div className="lvs">
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="card">
        <div className="pp-section-head"><div><h2>Leave types</h2><div className="small dim">What your organisation grants, in line with its policy and the law. The starting list is only a suggestion: check every figure.</div></div><button className="btn sm" onClick={() => setType({ ...EMPTY_TYPE })}><Icon name="plus" size={14} /> Add new</button></div>
        <table className="table lv-table">
          <thead><tr><th>Leave type</th><th>Group</th><th>Days allowed</th><th>Accrual</th><th>Carries over</th><th /></tr></thead>
          <tbody>{s.types.map((t) => (
            <tr key={t.id} className={t.active ? '' : 'lv-off'}>
              <td><strong>{t.name}</strong>{!t.active && <span className="badge gray" style={{ marginLeft: 6 }}>Off</span>}{t.needs_attachment && <div className="small dim">needs a supporting document</div>}</td>
              <td>{t.employee_group === 'all' ? 'Everyone' : t.employee_group}</td>
              <td>{t.days} per {t.frequency}</td>
              <td>{t.accrual === 'constant' ? 'Constant (granted at the start of the year)' : 'Accrued (earned as time is worked)'}</td>
              <td>{t.carry_over ? 'Yes' : 'No'}</td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Edit" aria-label="Edit" onClick={() => setType({ ...t })}><Icon name="pencil" size={14} /></button>
                <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Delete" aria-label="Delete" onClick={() => { if (window.confirm(`Delete "${t.name}"? If it was already used it is switched off instead, so past leave keeps its meaning.`)) run(() => api.delete(`/people/leave/types/${t.id}`)) }}><Icon name="trash" size={14} /></button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      <div className="ct-grid">
        <div className="card">
          <h2 style={{ marginTop: 0, marginBottom: 2 }}>Working week</h2>
          <div className="small dim" style={{ marginBottom: 12 }}>Only these days count as leave days.</div>
          <div className="lvs-week">{WEEK.map(([n, l]) => <label key={n} className={s.working_days.includes(n) ? 'on' : ''}><input type="checkbox" checked={s.working_days.includes(n)} onChange={(e) => run(() => api.put('/people/leave/settings', { working_days: e.target.checked ? [...s.working_days, n] : s.working_days.filter((x) => x !== n) }))} /> {l}</label>)}</div>
          <h2 style={{ marginTop: 20, marginBottom: 2 }}>Public holidays</h2>
          <div className="small dim" style={{ marginBottom: 10 }}>Not counted as leave days. Add each year's dates.</div>
          <form className="row" style={{ gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.post('/people/leave/holidays', hol))) setHol({ day: '', name: '' }) }}>
            <input type="date" style={{ width: 'auto' }} required value={hol.day} onChange={(e) => setHol({ ...hol, day: e.target.value })} />
            <input placeholder="Name, for example Liberation Day" required maxLength={120} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} />
            <button className="btn sm">Add</button>
          </form>
          {s.holidays.length === 0 && <div className="small dim" style={{ paddingTop: 10 }}>No holiday yet.</div>}
          {s.holidays.map((h) => <div className="ct-row" key={h.id}><div><strong>{h.name}</strong><div className="small dim">{when(h.day)}</div></div><button className="doc-icon-btn" title="Remove" aria-label="Remove" onClick={() => run(() => api.delete(`/people/leave/holidays/${h.id}`))}><Icon name="trash" size={14} /></button></div>)}
        </div>

        <div className="card">
          <h2 style={{ marginTop: 0, marginBottom: 2 }}>Carried days</h2>
          <div className="small dim" style={{ marginBottom: 12 }}>What happens to unused days at the end of the year, for the leave types marked "carries over".</div>
          <div className="field"><label>Unused days</label>
            <select value={carry.type} onChange={(e) => setCarry({ ...carry, type: e.target.value })}>
              <option value="none">End with the year (nothing is carried over)</option><option value="expire">Are carried over, then expire</option><option value="no_expire">Are carried over and never expire</option>
            </select>
          </div>
          {carry.type === 'expire' && (
            <>
              <div className="field"><label>They expire</label><select value={carry.frequency} onChange={(e) => setCarry({ ...carry, frequency: e.target.value })}><option value="yearly">At the end of a year</option><option value="monthly">On a date of the next year</option></select></div>
              {carry.frequency === 'yearly'
                ? <div className="field"><label>After how many years</label><input type="number" min="1" max="10" value={carry.years} onChange={(e) => setCarry({ ...carry, years: e.target.value })} /><div className="small dim">With 1, days left from {new Date().getFullYear() - 1} expire on 31 December {new Date().getFullYear()}.</div></div>
                : <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}><div className="field"><label>Day</label><input type="number" min="1" max="31" value={carry.day} onChange={(e) => setCarry({ ...carry, day: e.target.value })} /></div><div className="field"><label>Month</label><input type="number" min="1" max="12" value={carry.month} onChange={(e) => setCarry({ ...carry, month: e.target.value })} /></div></div>}
            </>
          )}
          {carry.type !== 'none' && <div className="field"><label>Most days that can be carried over</label><input type="number" min="0" max="366" placeholder="No limit" value={carry.max_days ?? ''} onChange={(e) => setCarry({ ...carry, max_days: e.target.value })} /></div>}
          <button className="btn sm" disabled={JSON.stringify(carry) === JSON.stringify(s.carry)} onClick={() => run(() => api.put('/people/leave/settings', { carry }))}>Save</button>
        </div>
      </div>

      <div className="card">
        <div className="pp-section-head"><div><h2>Approvals</h2><div className="small dim">Who approves leave, in order. A step is the employee's own supervisor or a person you name. Nobody approves their own leave; with no step that applies, HR approves.</div></div><button className="btn sm" onClick={() => setRule({ ...EMPTY_RULE, step: (s.approvers.at(-1)?.step || 0) + 1 })}><Icon name="plus" size={14} /> Add new</button></div>
        {s.approvers.length === 0 ? <div className="small dim">No approver yet: every request is approved by HR.</div> : (
          <table className="table lv-table">
            <thead><tr><th>Order</th><th>Approver</th><th>For</th><th /></tr></thead>
            <tbody>{s.approvers.map((a) => (
              <tr key={a.id}>
                <td><span className="badge blue">{a.step}</span></td>
                <td><strong>{a.kind === 'supervisor' ? 'The employee\'s supervisor' : a.approver || 'Someone who left'}</strong></td>
                <td>{scopeName(a)}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Edit" aria-label="Edit" onClick={() => setRule({ ...a, approver_id: a.approver_id || '' })}><Icon name="pencil" size={14} /></button>
                  <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Delete" aria-label="Delete" onClick={() => run(() => api.delete(`/people/leave/approvers/${a.id}`))}><Icon name="trash" size={14} /></button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>

      {type && (
        <div className="modal-backdrop" onClick={() => setType(null)}>
          <form className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={saveType}>
            <h2 style={{ marginTop: 0 }}>{type.id ? 'Edit leave type' : 'New leave type'}</h2>
            <div className="field"><label>Leave type</label><input list="lv-names" required maxLength={80} value={type.name} onChange={(e) => setType({ ...type, name: e.target.value })} /><datalist id="lv-names">{NAMES.map((x) => <option key={x} value={x} />)}</datalist></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label>Accrual type</label><select value={type.accrual} onChange={(e) => setType({ ...type, accrual: e.target.value })}><option value="constant">Constant</option><option value="accrued">Accrued</option></select></div>
              <div className="field"><label>Group</label><select value={type.employee_group} onChange={(e) => setType({ ...type, employee_group: e.target.value })}><option value="all">Everyone</option><option>Local</option><option>Expatriate</option></select></div>
              <div className="field"><label>Days allowed</label><input type="number" min="0" max="366" step="0.5" required value={type.days} onChange={(e) => setType({ ...type, days: e.target.value })} /></div>
              <div className="field"><label>Frequency</label>{type.accrual === 'constant' ? <input value="Per year" disabled /> : <select value={type.frequency === 'week' ? 'week' : 'month'} onChange={(e) => setType({ ...type, frequency: e.target.value })}><option value="month">Per month</option><option value="week">Per week</option></select>}</div>
            </div>
            <div className="small dim" style={{ marginBottom: 10 }}>{type.accrual === 'constant' ? `Each employee is granted ${type.days || 0} days at the start of the year.` : `Each employee earns ${type.days || 0} days per ${type.frequency === 'week' ? 'week' : 'month'} worked${type.frequency !== 'week' ? `, ${Math.round((Number(type.days) || 0) * 12 * 10) / 10} a year` : ''}.`}</div>
            <label className="doc-check"><input type="checkbox" checked={!!type.carry_over} onChange={(e) => setType({ ...type, carry_over: e.target.checked })} /> Unused days carry over to the next year</label>
            <label className="doc-check"><input type="checkbox" checked={!!type.needs_attachment} onChange={(e) => setType({ ...type, needs_attachment: e.target.checked })} /> A supporting document is required</label>
            {type.id && <label className="doc-check"><input type="checkbox" checked={!!type.active} onChange={(e) => setType({ ...type, active: e.target.checked })} /> In use</label>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}><button type="button" className="btn ghost" onClick={() => setType(null)}>Cancel</button><button className="btn">Save</button></div>
          </form>
        </div>
      )}
      {rule && (
        <div className="modal-backdrop" onClick={() => setRule(null)}>
          <form className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={saveRule}>
            <h2 style={{ marginTop: 0 }}>{rule.id ? 'Edit approver' : 'New approver'}</h2>
            <div className="field"><label>Approver</label><select value={rule.kind} onChange={(e) => setRule({ ...rule, kind: e.target.value })}><option value="supervisor">The employee's supervisor</option><option value="person">A specific person</option></select></div>
            {rule.kind === 'person' && <div className="field"><label>Person</label><select required value={rule.approver_id} onChange={(e) => setRule({ ...rule, approver_id: e.target.value })}><option value="">Choose…</option>{s.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
            <div className="grid" style={{ gridTemplateColumns: '1fr 120px', gap: 10 }}>
              <div className="field"><label>Approves for</label><select value={rule.scope} onChange={(e) => setRule({ ...rule, scope: e.target.value, scope_ids: [] })}><option value="company">Everyone</option><option value="department">Departments</option><option value="branch">Branches</option><option value="employee">Chosen employees</option></select></div>
              <div className="field"><label>Order</label><input type="number" min="1" max="9" value={rule.step} onChange={(e) => setRule({ ...rule, step: e.target.value })} /></div>
            </div>
            {rule.scope !== 'company' && (
              <div className="guest-scope-list" style={{ marginBottom: 10 }}>
                {scopeList.length === 0 && <span className="small dim">None yet. Add them in People settings first.</span>}
                {scopeList.map((x) => <label key={x.id} className="small row" style={{ gap: 6 }}><input type="checkbox" style={{ width: 'auto' }} checked={rule.scope_ids.includes(x.id)} onChange={(e) => setRule({ ...rule, scope_ids: e.target.checked ? [...rule.scope_ids, x.id] : rule.scope_ids.filter((y) => y !== x.id) })} /> {x.name}</label>)}
              </div>
            )}
            <div className="small dim">Order 1 approves first, then 2. Two approvers with the same order: either one is enough.</div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}><button type="button" className="btn ghost" onClick={() => setRule(null)}>Cancel</button><button className="btn">Save</button></div>
          </form>
        </div>
      )}
    </div>
  )
}
