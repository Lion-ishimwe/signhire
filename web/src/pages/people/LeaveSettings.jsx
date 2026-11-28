import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'
import { when } from './common.jsx'

// Settings -> Leave settings. Five parts:
//   Leave policies  what the organisation grants, and how
//   Carry-over      what happens to unused days at the end of the year
//   Approval flow   who signs off a request, in which order
//   Work calendar   the working week and the public holidays
//   Rules           the organisation's own rules (backdating, advances, qualifying period...)
const PARTS = [['policies', 'Leave policies'], ['carry', 'Carry-over'], ['flow', 'Approval flow'], ['calendar', 'Work calendar'], ['rules', 'Rules']]
const NAMES = ['Annual leave', 'Business leave', 'Circumstantial leave', 'Compassionate leave', 'Long-term sick leave', 'Maternity leave', 'Miscellaneous leave', 'Paternity leave', 'Short-term sick leave']
const ICONS = ['calendar', 'briefcase', 'award', 'timer', 'users', 'guest', 'map-pin', 'mail', 'flag', 'hourglass', 'clock', 'lightbulb']
const WEEK = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']]
const EMPTY_POLICY = { name: 'Annual leave', accrual: 'constant', employee_group: 'all', days: 18, frequency: 'month', carry_over: false, needs_attachment: false, active: true, color: '#0055ff', icon: 'calendar' }
const EMPTY_STEP = { kind: 'supervisor', approver_id: '', scope: 'company', scope_ids: [], step: 1 }

function Switch({ checked, onChange, label }) {
  return <label className="switch"><input type="checkbox" checked={!!checked} aria-label={label} onChange={(e) => onChange(e.target.checked)} /><span className="slider" /></label>
}
// One rule: an icon, what it does, its switch, and its own fields when it is on
function Rule({ icon, title, text, on, onToggle, children }) {
  return (
    <div className="card lvs-rule">
      <span className="lvs-rule-icon"><Icon name={icon} size={18} /></span>
      <div style={{ flex: 1, minWidth: 0 }}><strong>{title}</strong><div className="small dim">{text}</div>{on && children && <div className="lvs-rule-fields">{children}</div>}</div>
      <Switch checked={on} onChange={onToggle} label={title} />
    </div>
  )
}

export default function LeaveSettings() {
  const [params, setParams] = useSearchParams()
  const part = PARTS.some(([k]) => k === params.get('part')) ? params.get('part') : 'policies'
  const [s, setS] = useState(null)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [policy, setPolicy] = useState(null)
  const [step, setStep] = useState(null)
  const [hol, setHol] = useState({ day: '', name: '' })
  const [carry, setCarry] = useState(null)
  const [rules, setRules] = useState(null)
  const load = () => api('/people/leave/settings').then((d) => { setS(d); setCarry(d.carry); setRules(d.custom) }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  const run = async (fn) => { setError(''); try { await fn(); await load(); return true } catch (e) { setError(e.message); return false } }
  if (error && !s) return <div className="error-text">{error}</div>
  if (!s) return <div className="dim">Loading…</div>

  const savePolicy = async (e) => { e.preventDefault(); if (await run(() => (policy.id ? api.put(`/people/leave/types/${policy.id}`, policy) : api.post('/people/leave/types', policy)))) setPolicy(null) }
  const saveStep = async (e) => { e.preventDefault(); if (await run(() => (step.id ? api.put(`/people/leave/approvers/${step.id}`, step) : api.post('/people/leave/approvers', step)))) setStep(null) }
  const saveRules = (patch) => run(() => api.put('/people/leave/settings', { custom: patch }))
  const pick = step?.scope === 'department' ? s.departments : step?.scope === 'branch' ? s.branches : s.people
  const covers = (a) => (a.scope === 'company' ? 'Everyone' : a.scope_ids.map((id) => (a.scope === 'department' ? s.departments : a.scope === 'branch' ? s.branches : s.people).find((x) => x.id === id)?.name).filter(Boolean).join(', '))
  const shown = s.types.filter((t) => !q || t.name.toLowerCase().includes(q.toLowerCase()))
  const year = new Date().getFullYear()

  return (
    <div className="lvs">
      <div className="tabs" style={{ marginBottom: 0 }}>{PARTS.map(([k, l]) => <button key={k} className={`tab${part === k ? ' active' : ''}`} onClick={() => { setError(''); setParams({ tab: 'leave', ...(k === 'policies' ? {} : { part: k }) }) }}>{l}</button>)}</div>
      {error && <div className="error-text">{error}</div>}

      {part === 'policies' && (
        <div className="card">
          <div className="pp-section-head">
            <input style={{ maxWidth: 260 }} placeholder="Find a policy…" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn sm" onClick={() => setPolicy({ ...EMPTY_POLICY })}><Icon name="plus" size={14} /> New policy</button>
          </div>
          <div className="small dim" style={{ marginBottom: 10 }}>Each policy is a kind of leave your organisation grants. The starting list is only a suggestion: check every figure against your own policy and the law.</div>
          <table className="table lv-table">
            <thead><tr><th>Policy</th><th>Granted</th><th>Allowance</th><th>Applies to</th><th>Unused days</th><th /></tr></thead>
            <tbody>{shown.map((t) => (
              <tr key={t.id} className={t.active ? '' : 'lv-off'}>
                <td><span className="lvs-name"><span className="lv-dot" style={{ background: t.color || 'var(--accent)' }}><Icon name={t.icon || 'calendar'} size={13} /></span><span><strong>{t.name}</strong>{!t.active && <span className="badge gray" style={{ marginLeft: 6 }}>Off</span>}{t.needs_attachment && <span className="small dim" style={{ display: 'block' }}>proof required</span>}</span></span></td>
                <td>{t.accrual === 'constant' ? 'Upfront' : 'Earned over time'}</td>
                <td>{t.days} {t.days === 1 ? 'day' : 'days'} a {t.frequency}</td>
                <td>{t.employee_group === 'all' ? 'Everyone' : `${t.employee_group} staff`}</td>
                <td>{t.carry_over ? 'Roll over' : 'Lapse'}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Edit" aria-label="Edit" onClick={() => setPolicy({ ...t, color: t.color || '#0055ff', icon: t.icon || 'calendar' })}><Icon name="pencil" size={14} /></button>
                  <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Remove" aria-label="Remove" onClick={() => { if (window.confirm(`Remove "${t.name}"? If it was already used it is switched off instead, so past leave keeps its meaning.`)) run(() => api.delete(`/people/leave/types/${t.id}`)) }}><Icon name="trash" size={14} /></button>
                </td>
              </tr>
            ))}</tbody>
          </table>
          {shown.length === 0 && <div className="small dim" style={{ padding: 10 }}>No policy matches.</div>}
        </div>
      )}

      {part === 'carry' && (
        <div className="card" style={{ maxWidth: 620 }}>
          <h2 style={{ marginTop: 0, marginBottom: 2 }}>Carry-over</h2>
          <div className="small dim" style={{ marginBottom: 12 }}>What happens at the end of the year to unused days of the policies set to "Roll over".</div>
          <div className="field"><label>Unused days</label>
            <select value={carry.type} onChange={(e) => setCarry({ ...carry, type: e.target.value })}>
              <option value="none">Lapse with the year (nothing moves forward)</option><option value="expire">Roll into next year, with a deadline to use them</option><option value="no_expire">Roll into next year and stay for good</option>
            </select>
          </div>
          {carry.type === 'expire' && (
            <>
              <div className="field"><label>Deadline</label><select value={carry.frequency} onChange={(e) => setCarry({ ...carry, frequency: e.target.value })}><option value="yearly">The end of a year</option><option value="monthly">A set date in the next year</option></select></div>
              {carry.frequency === 'yearly'
                ? <div className="field"><label>How many years they stay usable</label><input type="number" min="1" max="10" value={carry.years} onChange={(e) => setCarry({ ...carry, years: e.target.value })} /><div className="small dim">With 1, days left over from {year - 1} must be used by 31 December {year}.</div></div>
                : <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}><div className="field"><label>Day</label><input type="number" min="1" max="31" value={carry.day} onChange={(e) => setCarry({ ...carry, day: e.target.value })} /></div><div className="field"><label>Month</label><input type="number" min="1" max="12" value={carry.month} onChange={(e) => setCarry({ ...carry, month: e.target.value })} /></div></div>}
            </>
          )}
          {carry.type !== 'none' && <div className="field"><label>Cap on days rolled over</label><input type="number" min="0" max="366" placeholder="No cap" value={carry.max_days ?? ''} onChange={(e) => setCarry({ ...carry, max_days: e.target.value })} /></div>}
          <button className="btn sm" disabled={JSON.stringify(carry) === JSON.stringify(s.carry)} onClick={() => run(() => api.put('/people/leave/settings', { carry }))}>Save</button>
        </div>
      )}

      {part === 'flow' && (
        <div className="card">
          <div className="pp-section-head"><div><h2>Approval flow</h2><div className="small dim">Who signs off a leave request, step by step. A step is the employee's own supervisor or a person you name. Nobody signs off their own leave; when no step applies, HR decides.</div></div><button className="btn sm" onClick={() => setStep({ ...EMPTY_STEP, step: (s.approvers.at(-1)?.step || 0) + 1 })}><Icon name="plus" size={14} /> New step</button></div>
          {s.approvers.length === 0 ? <div className="small dim">No step yet: HR decides every request.</div> : (
            <table className="table lv-table">
              <thead><tr><th>Step</th><th>Signs off</th><th>Covers</th><th /></tr></thead>
              <tbody>{s.approvers.map((a) => (
                <tr key={a.id}>
                  <td><span className="badge blue">{a.step}</span></td>
                  <td><strong>{a.kind === 'supervisor' ? 'Each employee\'s supervisor' : a.approver || 'Someone who left'}</strong></td>
                  <td>{covers(a)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Edit" aria-label="Edit" onClick={() => setStep({ ...a, approver_id: a.approver_id || '' })}><Icon name="pencil" size={14} /></button>
                    <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title="Remove" aria-label="Remove" onClick={() => run(() => api.delete(`/people/leave/approvers/${a.id}`))}><Icon name="trash" size={14} /></button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      )}

      {part === 'calendar' && (
        <div className="ct-grid">
          <div className="card">
            <h2 style={{ marginTop: 0, marginBottom: 2 }}>Working week</h2>
            <div className="small dim" style={{ marginBottom: 12 }}>Only these days are counted when someone takes leave.</div>
            <div className="lvs-week">{WEEK.map(([n, l]) => <label key={n} className={s.working_days.includes(n) ? 'on' : ''}><input type="checkbox" checked={s.working_days.includes(n)} onChange={(e) => run(() => api.put('/people/leave/settings', { working_days: e.target.checked ? [...s.working_days, n] : s.working_days.filter((x) => x !== n) }))} /> {l}</label>)}</div>
          </div>
          <div className="card">
            <h2 style={{ marginTop: 0, marginBottom: 2 }}>Public holidays</h2>
            <div className="small dim" style={{ marginBottom: 10 }}>Never counted as leave. Add each year's dates.</div>
            <form className="row" style={{ gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.post('/people/leave/holidays', hol))) setHol({ day: '', name: '' }) }}>
              <input type="date" style={{ width: 'auto' }} required value={hol.day} onChange={(e) => setHol({ ...hol, day: e.target.value })} />
              <input placeholder="Name of the holiday" required maxLength={120} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} />
              <button className="btn sm">Add</button>
            </form>
            {s.holidays.length === 0 && <div className="small dim" style={{ paddingTop: 10 }}>No holiday yet.</div>}
            {s.holidays.map((h) => <div className="ct-row" key={h.id}><div><strong>{h.name}</strong><div className="small dim">{when(h.day)}</div></div><button className="doc-icon-btn" title="Remove" aria-label="Remove" onClick={() => run(() => api.delete(`/people/leave/holidays/${h.id}`))}><Icon name="trash" size={14} /></button></div>)}
          </div>
        </div>
      )}

      {part === 'rules' && (
        <div className="lvs-rules">
          <Rule icon="clock" title="Heads-up before time off" text="A reminder to the employee and to whoever covers for them, shortly before the leave starts." on={rules.reminders.enabled} onToggle={(v) => saveRules({ reminders: { ...rules.reminders, enabled: v } })}>
            <label>Days ahead<input type="number" min="1" max="30" value={rules.reminders.days_before} onChange={(e) => setRules({ ...rules, reminders: { ...rules.reminders, days_before: e.target.value } })} /></label>
            <button className="btn sm" onClick={() => saveRules({ reminders: rules.reminders })}>Save</button>
          </Rule>
          <Rule icon="award" title="Service bonus days" text="Extra annual leave for years spent with the organisation." on={rules.loyalty.enabled} onToggle={(v) => saveRules({ loyalty: { ...rules.loyalty, enabled: v } })}>
            <label>Bonus days<input type="number" min="1" max="30" value={rules.loyalty.extra_days} onChange={(e) => setRules({ ...rules, loyalty: { ...rules.loyalty, extra_days: e.target.value } })} /></label>
            <label>For every (years)<input type="number" min="1" max="40" value={rules.loyalty.every_years} onChange={(e) => setRules({ ...rules, loyalty: { ...rules.loyalty, every_years: e.target.value } })} /></label>
            <label>Up to (days)<input type="number" min="1" max="60" value={rules.loyalty.max_extra} onChange={(e) => setRules({ ...rules, loyalty: { ...rules.loyalty, max_extra: e.target.value } })} /></label>
            <button className="btn sm" onClick={() => saveRules({ loyalty: rules.loyalty })}>Save</button>
          </Rule>
          <Rule icon="calendar" title="Backdated requests" text="Employees may file leave for days that have already passed, for example sick days logged on their return. HR can always do this." on={rules.past_requests} onToggle={(v) => saveRules({ past_requests: v })} />
          <Rule icon="timer" title="Advance on future days" text="Employees may take more than they have and pay it back from days they earn later." on={rules.negative} onToggle={(v) => saveRules({ negative: v })}>
            <label>Advance limit (days)<input type="number" min="0" max="366" value={rules.borrow_days} onChange={(e) => setRules({ ...rules, borrow_days: e.target.value })} /></label>
            <button className="btn sm" onClick={() => saveRules({ borrow_days: rules.borrow_days })}>Save</button>
          </Rule>
          <Rule icon="hourglass" title="Qualifying period" text="Leave opens only after an employee has worked a minimum time since their joining date." on={rules.min_service_months > 0} onToggle={(v) => saveRules({ min_service_months: v ? 3 : 0 })}>
            <label>Months of service<input type="number" min="1" max="60" value={rules.min_service_months} onChange={(e) => setRules({ ...rules, min_service_months: e.target.value })} /></label>
            <button className="btn sm" onClick={() => saveRules({ min_service_months: rules.min_service_months })}>Save</button>
          </Rule>
          <Rule icon="edit" title="Signed exports" text="The Excel export of leave requests carries the signature of the person who gave the final sign-off (taken from their employee profile)." on={rules.signature_on_report} onToggle={(v) => saveRules({ signature_on_report: v })} />
        </div>
      )}

      {policy && (
        <div className="modal-backdrop" onClick={() => setPolicy(null)}>
          <form className="card modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()} onSubmit={savePolicy}>
            <h2 style={{ marginTop: 0 }}>{policy.id ? 'Edit policy' : 'New policy'}</h2>
            <div className="field"><label>Name</label><input list="lv-names" required maxLength={80} value={policy.name} onChange={(e) => setPolicy({ ...policy, name: e.target.value })} /><datalist id="lv-names">{NAMES.map((x) => <option key={x} value={x} />)}</datalist></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label>Granted</label><select value={policy.accrual} onChange={(e) => setPolicy({ ...policy, accrual: e.target.value })}><option value="constant">Upfront, at the start of the year</option><option value="accrued">Earned over time</option></select></div>
              <div className="field"><label>Applies to</label><select value={policy.employee_group} onChange={(e) => setPolicy({ ...policy, employee_group: e.target.value })}><option value="all">Everyone</option><option value="Local">Local staff</option><option value="Expatriate">Expatriate staff</option></select></div>
              <div className="field"><label>Allowance (days)</label><input type="number" min="0" max="366" step="0.25" required value={policy.days} onChange={(e) => setPolicy({ ...policy, days: e.target.value })} /></div>
              <div className="field"><label>Each</label>{policy.accrual === 'constant' ? <input value="Year" disabled /> : <select value={policy.frequency === 'week' ? 'week' : 'month'} onChange={(e) => setPolicy({ ...policy, frequency: e.target.value })}><option value="month">Month</option><option value="week">Week</option></select>}</div>
            </div>
            <div className="small dim" style={{ marginBottom: 10 }}>{policy.accrual === 'constant' ? `Every employee starts the year with ${policy.days || 0} days.` : `Every employee earns ${policy.days || 0} days per ${policy.frequency === 'week' ? 'week' : 'month'} worked${policy.frequency !== 'week' ? `, ${Math.round((Number(policy.days) || 0) * 12 * 100) / 100} over a full year` : ''}.`}</div>
            <div className="field"><label>Colour and icon</label>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <input type="color" value={policy.color || '#0055ff'} onChange={(e) => setPolicy({ ...policy, color: e.target.value })} style={{ width: 46, height: 36, padding: 2 }} aria-label="Colour" />
                <div className="lvs-icons">{ICONS.map((ic) => <button type="button" key={ic} className={policy.icon === ic ? 'on' : ''} onClick={() => setPolicy({ ...policy, icon: ic })} aria-label={ic} aria-pressed={policy.icon === ic}><Icon name={ic} size={16} /></button>)}</div>
              </div>
            </div>
            <label className="doc-check"><input type="checkbox" checked={!!policy.carry_over} onChange={(e) => setPolicy({ ...policy, carry_over: e.target.checked })} /> Unused days roll over (see Carry-over)</label>
            <label className="doc-check"><input type="checkbox" checked={!!policy.needs_attachment} onChange={(e) => setPolicy({ ...policy, needs_attachment: e.target.checked })} /> Proof is required (a document attached to the request)</label>
            {policy.id && <label className="doc-check"><input type="checkbox" checked={!!policy.active} onChange={(e) => setPolicy({ ...policy, active: e.target.checked })} /> In use</label>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}><button type="button" className="btn ghost" onClick={() => setPolicy(null)}>Cancel</button><button className="btn">Save</button></div>
          </form>
        </div>
      )}
      {step && (
        <div className="modal-backdrop" onClick={() => setStep(null)}>
          <form className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={saveStep}>
            <h2 style={{ marginTop: 0 }}>{step.id ? 'Edit step' : 'New step'}</h2>
            <div className="field"><label>Who signs off</label><select value={step.kind} onChange={(e) => setStep({ ...step, kind: e.target.value })}><option value="supervisor">Each employee's supervisor</option><option value="person">A named person</option></select></div>
            {step.kind === 'person' && <div className="field"><label>Person</label><select required value={step.approver_id} onChange={(e) => setStep({ ...step, approver_id: e.target.value })}><option value="">Choose…</option>{s.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
            <div className="grid" style={{ gridTemplateColumns: '1fr 120px', gap: 10 }}>
              <div className="field"><label>Covers</label><select value={step.scope} onChange={(e) => setStep({ ...step, scope: e.target.value, scope_ids: [] })}><option value="company">Everyone</option><option value="department">Certain departments</option><option value="branch">Certain branches</option><option value="employee">Certain employees</option></select></div>
              <div className="field"><label>Step number</label><input type="number" min="1" max="9" value={step.step} onChange={(e) => setStep({ ...step, step: e.target.value })} /></div>
            </div>
            {step.scope !== 'company' && (
              <div className="guest-scope-list" style={{ marginBottom: 10 }}>
                {pick.length === 0 && <span className="small dim">None yet. Add them in People settings first.</span>}
                {pick.map((x) => <label key={x.id} className="small row" style={{ gap: 6 }}><input type="checkbox" style={{ width: 'auto' }} checked={step.scope_ids.includes(x.id)} onChange={(e) => setStep({ ...step, scope_ids: e.target.checked ? [...step.scope_ids, x.id] : step.scope_ids.filter((y) => y !== x.id) })} /> {x.name}</label>)}
              </div>
            )}
            <div className="small dim">Step 1 decides first, then step 2. Two people on the same step: either one is enough.</div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}><button type="button" className="btn ghost" onClick={() => setStep(null)}>Cancel</button><button className="btn">Save</button></div>
          </form>
        </div>
      )}
    </div>
  )
}
