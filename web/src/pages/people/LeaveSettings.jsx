import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { when } from './common.jsx'
import { freqLabel } from './leaveCommon.jsx'

// Settings -> Leave settings. Five parts:
//   Leave policies  what the organisation grants, and how
//   Carry-over      what happens to unused days at the end of the year
//   Approval flow   who signs off a request, in which order
//   Work calendar   the working week and the public holidays
//   Rules           the organisation's own rules (backdating, advances, qualifying period...)
const PARTS = [['policies', 'lvs_part_policies'], ['carry', 'lvs_part_carry'], ['flow', 'lvs_part_flow'], ['calendar', 'lvs_part_calendar'], ['rules', 'lvs_part_rules']]
// Suggested names stay in English: the service bonus rule on the server looks for "annual" in the name
const NAMES = ['Annual leave', 'Business leave', 'Circumstantial leave', 'Compassionate leave', 'Long-term sick leave', 'Maternity leave', 'Miscellaneous leave', 'Paternity leave', 'Short-term sick leave']
const ICONS = ['calendar', 'briefcase', 'award', 'timer', 'users', 'guest', 'map-pin', 'mail', 'flag', 'hourglass', 'clock', 'lightbulb']
const WEEK = [[1, 'lvs_d_mon'], [2, 'lvs_d_tue'], [3, 'lvs_d_wed'], [4, 'lvs_d_thu'], [5, 'lvs_d_fri'], [6, 'lvs_d_sat'], [0, 'lvs_d_sun']]
const EMPTY_POLICY = { name: 'Annual leave', accrual: 'constant', employee_group: 'all', days: 18, frequency: 'month', carry_over: false, needs_attachment: false, active: true, color: '#0055ff', icon: 'calendar' }
const EMPTY_STEP = { kind: 'supervisor', approver_id: '', scope: 'company', scope_ids: [], step: 1 }

function Switch({ checked, onChange, label }) {
  return <label className="switch"><input type="checkbox" checked={!!checked} aria-label={label} onChange={(e) => onChange(e.target.checked)} /><span className="slider" /></label>
}
// One rule: an icon, what it does, its switch, and its own fields when it is on
// Pick people by typing: at most ten suggestions at a time; the chosen ones are listed above the box.
// Two people can share a name, so each line also shows the employee number and the department.
const MAX_SUGGESTIONS = 10
function PeoplePicker({ t, people, value, disabled, onChange, id = 'lvs-pick-list' }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const tag = (p) => [p.employee_no, p.department].filter(Boolean).join(' · ')
  const chosen = value.map((id) => people.find((p) => p.id === id)).filter(Boolean)
  const needle = q.trim().toLowerCase()
  const matches = people.filter((p) => !value.includes(p.id) && (!needle || `${p.name} ${p.employee_no || ''} ${p.department || ''}`.toLowerCase().includes(needle)))
  const shown = matches.slice(0, MAX_SUGGESTIONS)
  const add = (p) => { onChange([...value, p.id]); setQ(''); setAt(0) }
  const key = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && shown[at]) add(shown[at]) }
    else if (e.key === 'Escape') setOpen(false)
  }
  return (
    <div className="lvs-pick">
      {chosen.length > 0 && (
        <div className="lvs-chips">
          {chosen.map((p) => (
            <span className="lvs-chip" key={p.id}>
              <span>{p.name}{tag(p) && <small> {tag(p)}</small>}</span>
              <button type="button" disabled={disabled} aria-label={t('lvs_pick_remove').replace('{name}', p.name)} title={t('remove')} onClick={() => onChange(value.filter((x) => x !== p.id))}>✕</button>
            </span>
          ))}
        </div>
      )}
      <div className="lvs-pick-box">
        <input type="search" role="combobox" aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-label={t('lvs_pick_ph')} placeholder={t(people.length ? 'lvs_pick_ph' : 'lvs_plans_no_people')}
          disabled={disabled || people.length === 0} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={key} />
        {open && !disabled && (
          <div className="lvs-pick-list" id={id} role="listbox">
            {shown.map((p, i) => (
              <button type="button" role="option" aria-selected={i === at} key={p.id} className={i === at ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setAt(i)} onClick={() => add(p)}>
                <strong>{p.name}</strong>{tag(p) && <small>{tag(p)}</small>}
              </button>
            ))}
            {shown.length === 0 && <div className="small dim" style={{ padding: '8px 10px' }}>{t(needle ? 'lvs_pick_none' : 'lvs_pick_all_chosen')}</div>}
            {matches.length > MAX_SUGGESTIONS && <div className="small dim" style={{ padding: '6px 10px' }}>{t('lvs_pick_more').replace('{n}', matches.length - MAX_SUGGESTIONS)}</div>}
          </div>
        )}
      </div>
    </div>
  )
}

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
  const { t } = useI18n()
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
  if (!s) return <div className="dim">{t('loading')}</div>

  const savePolicy = async (e) => { e.preventDefault(); if (await run(() => (policy.id ? api.put(`/people/leave/types/${policy.id}`, policy) : api.post('/people/leave/types', policy)))) setPolicy(null) }
  const saveStep = async (e) => { e.preventDefault(); if (await run(() => (step.id ? api.put(`/people/leave/approvers/${step.id}`, step) : api.post('/people/leave/approvers', step)))) setStep(null) }
  const saveRules = (patch) => run(() => api.put('/people/leave/settings', { custom: patch }))
  const pick = step?.scope === 'department' ? s.departments : step?.scope === 'branch' ? s.branches : s.people
  const covers = (a) => (a.scope === 'company' ? t('lvs_everyone') : a.scope_ids.map((id) => (a.scope === 'department' ? s.departments : a.scope === 'branch' ? s.branches : s.people).find((x) => x.id === id)?.name).filter(Boolean).join(', '))
  const shown = s.types.filter((ty) => !q || ty.name.toLowerCase().includes(q.toLowerCase()))
  const staff = (g) => (g === 'Local' ? t('lvs_staff_local') : g === 'Expatriate' ? t('lvs_staff_expat') : t('lvs_staff_x').replace('{group}', g))
  const year = new Date().getFullYear()

  return (
    <div className="lvs">
      <div className="tabs" style={{ marginBottom: 0 }}>{PARTS.map(([k, l]) => <button key={k} className={`tab${part === k ? ' active' : ''}`} onClick={() => { setError(''); setParams({ tab: 'leave', ...(k === 'policies' ? {} : { part: k }) }) }}>{t(l)}</button>)}</div>
      {error && <div className="error-text">{error}</div>}

      {part === 'policies' && (
        <div className="card">
          <div className="pp-section-head">
            <input style={{ maxWidth: 260 }} placeholder={t('lvs_find')} value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn sm" onClick={() => setPolicy({ ...EMPTY_POLICY })}><Icon name="plus" size={14} /> {t('lvs_new_policy')}</button>
          </div>
          <div className="small dim" style={{ marginBottom: 10 }}>{t('lvs_pol_intro')}</div>
          <table className="table lv-table">
            <thead><tr><th>{t('lv_policy')}</th><th>{t('lvs_granted')}</th><th>{t('lv_allowance')}</th><th>{t('lvs_applies')}</th><th>{t('lvs_unused')}</th><th /></tr></thead>
            <tbody>{shown.map((ty) => (
              <tr key={ty.id} className={ty.active ? '' : 'lv-off'}>
                <td><span className="lvs-name"><span className="lv-dot" style={{ background: ty.color || 'var(--accent)' }}><Icon name={ty.icon || 'calendar'} size={13} /></span><span><strong>{ty.name}</strong>{!ty.active && <span className="badge gray" style={{ marginLeft: 6 }}>{t('lvs_off')}</span>}{ty.needs_attachment && <span className="small dim" style={{ display: 'block' }}>{t('lvs_proof_req')}</span>}</span></span></td>
                <td>{ty.accrual === 'constant' ? t('lvs_upfront') : t('lvs_earned')}</td>
                <td>{t(ty.days === 1 ? 'lvs_days_per_one' : 'lvs_days_per_many').replace('{n}', ty.days).replace('{freq}', freqLabel(ty.frequency, t))}</td>
                <td>{ty.employee_group === 'all' ? t('lvs_everyone') : staff(ty.employee_group)}</td>
                <td>{ty.carry_over ? t('lvs_roll') : t('lvs_lapse')}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title={t('edit')} aria-label={t('edit')} onClick={() => setPolicy({ ...ty, color: ty.color || '#0055ff', icon: ty.icon || 'calendar' })}><Icon name="pencil" size={14} /></button>
                  <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title={t('remove')} aria-label={t('remove')} onClick={() => { if (window.confirm(t('lvs_remove_confirm').replace('{name}', ty.name))) run(() => api.delete(`/people/leave/types/${ty.id}`)) }}><Icon name="trash" size={14} /></button>
                </td>
              </tr>
            ))}</tbody>
          </table>
          {shown.length === 0 && <div className="small dim" style={{ padding: 10 }}>{t('lvs_no_match')}</div>}
        </div>
      )}

      {part === 'carry' && (
        <div className="card" style={{ maxWidth: 620 }}>
          <h2 style={{ marginTop: 0, marginBottom: 2 }}>{t('lvs_part_carry')}</h2>
          <div className="small dim" style={{ marginBottom: 12 }}>{t('lvs_carry_intro')}</div>
          <div className="field"><label>{t('lvs_unused')}</label>
            <select value={carry.type} onChange={(e) => setCarry({ ...carry, type: e.target.value })}>
              <option value="none">{t('lvs_carry_none')}</option><option value="expire">{t('lvs_carry_expire')}</option><option value="no_expire">{t('lvs_carry_keep')}</option>
            </select>
          </div>
          {carry.type === 'expire' && (
            <>
              <div className="field"><label>{t('lvs_deadline')}</label><select value={carry.frequency} onChange={(e) => setCarry({ ...carry, frequency: e.target.value })}><option value="yearly">{t('lvs_dl_year')}</option><option value="monthly">{t('lvs_dl_date')}</option></select></div>
              {carry.frequency === 'yearly'
                ? <div className="field"><label>{t('lvs_years_usable')}</label><input type="number" min="1" max="10" value={carry.years} onChange={(e) => setCarry({ ...carry, years: e.target.value })} /><div className="small dim">{t('lvs_years_hint').replace('{prev}', year - 1).replace('{year}', year)}</div></div>
                : <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}><div className="field"><label>{t('lvs_day')}</label><input type="number" min="1" max="31" value={carry.day} onChange={(e) => setCarry({ ...carry, day: e.target.value })} /></div><div className="field"><label>{t('lvs_month')}</label><input type="number" min="1" max="12" value={carry.month} onChange={(e) => setCarry({ ...carry, month: e.target.value })} /></div></div>}
            </>
          )}
          {carry.type !== 'none' && <div className="field"><label>{t('lvs_cap')}</label><input type="number" min="0" max="366" placeholder={t('lvs_no_cap')} value={carry.max_days ?? ''} onChange={(e) => setCarry({ ...carry, max_days: e.target.value })} /></div>}
          <button className="btn sm" disabled={JSON.stringify(carry) === JSON.stringify(s.carry)} onClick={() => run(() => api.put('/people/leave/settings', { carry }))}>{t('save')}</button>
        </div>
      )}

      {part === 'flow' && (
        <div className="card">
          <div className="pp-section-head"><div><h2>{t('lvs_part_flow')}</h2><div className="small dim">{t('lvs_flow_intro')}</div></div><button className="btn sm" onClick={() => setStep({ ...EMPTY_STEP, step: (s.approvers.at(-1)?.step || 0) + 1 })}><Icon name="plus" size={14} /> {t('lvs_new_step')}</button></div>
          {s.approvers.length === 0 ? <div className="small dim">{t('lvs_no_step')}</div> : (
            <table className="table lv-table">
              <thead><tr><th>{t('lvs_step')}</th><th>{t('lvs_signs')}</th><th>{t('lvs_covers')}</th><th /></tr></thead>
              <tbody>{s.approvers.map((a) => (
                <tr key={a.id}>
                  <td><span className="badge blue">{a.step}</span></td>
                  <td><strong>{a.kind === 'supervisor' ? t('lvs_supervisor') : a.approver || t('lvs_left')}</strong></td>
                  <td>{covers(a)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title={t('edit')} aria-label={t('edit')} onClick={() => setStep({ ...a, approver_id: a.approver_id || '' })}><Icon name="pencil" size={14} /></button>
                    <button className="doc-icon-btn" style={{ display: 'inline-grid' }} title={t('remove')} aria-label={t('remove')} onClick={() => run(() => api.delete(`/people/leave/approvers/${a.id}`))}><Icon name="trash" size={14} /></button>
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
            <h2 style={{ marginTop: 0, marginBottom: 2 }}>{t('lvs_week')}</h2>
            <div className="small dim" style={{ marginBottom: 12 }}>{t('lvs_week_hint')}</div>
            <div className="lvs-week">{WEEK.map(([n, l]) => <label key={n} className={s.working_days.includes(n) ? 'on' : ''}><input type="checkbox" checked={s.working_days.includes(n)} onChange={(e) => run(() => api.put('/people/leave/settings', { working_days: e.target.checked ? [...s.working_days, n] : s.working_days.filter((x) => x !== n) }))} /> {t(l)}</label>)}</div>
          </div>
          <div className="card">
            <h2 style={{ marginTop: 0, marginBottom: 2 }}>{t('lvs_holidays')}</h2>
            <div className="small dim" style={{ marginBottom: 10 }}>{t('lvs_hol_hint')}</div>
            <form className="row" style={{ gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.post('/people/leave/holidays', hol))) setHol({ day: '', name: '' }) }}>
              <input type="date" style={{ width: 'auto' }} required value={hol.day} onChange={(e) => setHol({ ...hol, day: e.target.value })} />
              <input placeholder={t('lvs_hol_name')} required maxLength={120} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} />
              <button className="btn sm">{t('add')}</button>
            </form>
            {s.holidays.length === 0 && <div className="small dim" style={{ paddingTop: 10 }}>{t('lvs_no_hol')}</div>}
            {s.holidays.map((h) => <div className="ct-row" key={h.id}><div><strong>{h.name}</strong><div className="small dim">{when(h.day)}</div></div><button className="doc-icon-btn" title={t('remove')} aria-label={t('remove')} onClick={() => run(() => api.delete(`/people/leave/holidays/${h.id}`))}><Icon name="trash" size={14} /></button></div>)}
          </div>
        </div>
      )}

      {part === 'rules' && (
        <div className="lvs-rules">
          <Rule icon="calendar" title={t('lvs_r_plans')} text={t('lvs_r_plans_txt')} on={rules.plans?.enabled !== false} onToggle={(v) => saveRules({ plans: { ...rules.plans, enabled: v } })}>
            <div style={{ display: 'grid', gap: 8, width: '100%' }}>
              <div className="small"><strong>{t('lvs_plans_who')}</strong> <span className="dim">{t('lvs_plans_hr')}</span></div>
              <label className="doc-check"><input type="checkbox" checked={!!rules.plans?.everyone} onChange={(e) => saveRules({ plans: { ...rules.plans, everyone: e.target.checked } })} /> {t('lvs_plans_everyone')}</label>
              <label className="doc-check"><input type="checkbox" disabled={!!rules.plans?.everyone} checked={!!rules.plans?.everyone || rules.plans?.supervisors !== false} onChange={(e) => saveRules({ plans: { ...rules.plans, supervisors: e.target.checked } })} /> {t('lvs_plans_supervisors')}</label>
              <div>
                <div className="small" style={{ marginBottom: 4 }}>{t('lvs_plans_people')}</div>
                <PeoplePicker t={t} people={s.people} value={rules.plans?.people || []} disabled={!!rules.plans?.everyone} onChange={(people) => saveRules({ plans: { ...rules.plans, people } })} />
              </div>
              <div className="row" style={{ gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <label>{t('lvs_plans_remind')}<input type="number" min="0" max="90" value={rules.plans?.remind_days ?? 7} onChange={(e) => setRules({ ...rules, plans: { ...rules.plans, remind_days: e.target.value } })} /></label>
                <button className="btn sm" onClick={() => saveRules({ plans: rules.plans })}>{t('save')}</button>
                <span className="small dim" style={{ flex: 1, minWidth: 220 }}>{t('lvs_plans_remind_hint')}</span>
              </div>
            </div>
          </Rule>
          <div className="card lvs-rule">
            <span className="lvs-rule-icon"><Icon name="clock" size={18} /></span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{t('lvs_r_history')}</strong><div className="small dim">{t('lvs_r_history_txt')}</div>
              <div className="lvs-rule-fields">
                <div style={{ display: 'grid', gap: 8, width: '100%' }}>
                  <div className="small"><strong>{t('lvs_history_who')}</strong> <span className="dim">{t('lvs_history_hr')}</span></div>
                  <label className="doc-check"><input type="checkbox" checked={rules.history?.supervisors !== false} onChange={(e) => saveRules({ history: { ...rules.history, supervisors: e.target.checked } })} /> {t('lvs_history_supervisors')}</label>
                  <div>
                    <div className="small" style={{ marginBottom: 4 }}>{t('lvs_history_people')}</div>
                    <PeoplePicker t={t} id="lvs-pick-history" people={s.people} value={rules.history?.people || []} onChange={(people) => saveRules({ history: { ...rules.history, people } })} />
                  </div>
                </div>
              </div>
            </div>
          </div>
          <Rule icon="clock" title={t('lvs_r_remind')} text={t('lvs_r_remind_txt')} on={rules.reminders.enabled} onToggle={(v) => saveRules({ reminders: { ...rules.reminders, enabled: v } })}>
            <label>{t('lvs_days_ahead')}<input type="number" min="1" max="30" value={rules.reminders.days_before} onChange={(e) => setRules({ ...rules, reminders: { ...rules.reminders, days_before: e.target.value } })} /></label>
            <button className="btn sm" onClick={() => saveRules({ reminders: rules.reminders })}>{t('save')}</button>
          </Rule>
          <Rule icon="award" title={t('lvs_r_bonus')} text={t('lvs_r_bonus_txt')} on={rules.loyalty.enabled} onToggle={(v) => saveRules({ loyalty: { ...rules.loyalty, enabled: v } })}>
            <label>{t('lvs_bonus_days')}<input type="number" min="1" max="30" value={rules.loyalty.extra_days} onChange={(e) => setRules({ ...rules, loyalty: { ...rules.loyalty, extra_days: e.target.value } })} /></label>
            <label>{t('lvs_every_years')}<input type="number" min="1" max="40" value={rules.loyalty.every_years} onChange={(e) => setRules({ ...rules, loyalty: { ...rules.loyalty, every_years: e.target.value } })} /></label>
            <label>{t('lvs_up_to')}<input type="number" min="1" max="60" value={rules.loyalty.max_extra} onChange={(e) => setRules({ ...rules, loyalty: { ...rules.loyalty, max_extra: e.target.value } })} /></label>
            <button className="btn sm" onClick={() => saveRules({ loyalty: rules.loyalty })}>{t('save')}</button>
          </Rule>
          <Rule icon="calendar" title={t('lvs_r_back')} text={t('lvs_r_back_txt')} on={rules.past_requests} onToggle={(v) => saveRules({ past_requests: v })} />
          <Rule icon="timer" title={t('lvs_r_adv')} text={t('lvs_r_adv_txt')} on={rules.negative} onToggle={(v) => saveRules({ negative: v })}>
            <label>{t('lvs_adv_limit')}<input type="number" min="0" max="366" value={rules.borrow_days} onChange={(e) => setRules({ ...rules, borrow_days: e.target.value })} /></label>
            <button className="btn sm" onClick={() => saveRules({ borrow_days: rules.borrow_days })}>{t('save')}</button>
          </Rule>
          <Rule icon="hourglass" title={t('lvs_r_qual')} text={t('lvs_r_qual_txt')} on={rules.min_service_months > 0} onToggle={(v) => saveRules({ min_service_months: v ? 3 : 0 })}>
            <label>{t('lvs_months_service')}<input type="number" min="1" max="60" value={rules.min_service_months} onChange={(e) => setRules({ ...rules, min_service_months: e.target.value })} /></label>
            <button className="btn sm" onClick={() => saveRules({ min_service_months: rules.min_service_months })}>{t('save')}</button>
          </Rule>
          <Rule icon="edit" title={t('lvs_r_signed')} text={t('lvs_r_signed_txt')} on={rules.signature_on_report} onToggle={(v) => saveRules({ signature_on_report: v })} />
          <Rule icon="users" title={t('lvs_r_away')} text={t('lvs_r_away_txt')} on={rules.skip_away} onToggle={(v) => saveRules({ skip_away: v })} />
        </div>
      )}

      {policy && (
        <div className="modal-backdrop" onClick={() => setPolicy(null)}>
          <form className="card modal" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()} onSubmit={savePolicy}>
            <h2 style={{ marginTop: 0 }}>{policy.id ? t('lvs_edit_policy') : t('lvs_new_policy')}</h2>
            <div className="field"><label>{t('name')}</label><input list="lv-names" required maxLength={80} value={policy.name} onChange={(e) => setPolicy({ ...policy, name: e.target.value })} /><datalist id="lv-names">{NAMES.map((x) => <option key={x} value={x} />)}</datalist></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label>{t('lvs_granted')}</label><select value={policy.accrual} onChange={(e) => setPolicy({ ...policy, accrual: e.target.value })}><option value="constant">{t('lvs_upfront_long')}</option><option value="accrued">{t('lvs_earned')}</option></select></div>
              <div className="field"><label>{t('lvs_applies')}</label><select value={policy.employee_group} onChange={(e) => setPolicy({ ...policy, employee_group: e.target.value })}><option value="all">{t('lvs_everyone')}</option><option value="Local">{t('lvs_staff_local')}</option><option value="Expatriate">{t('lvs_staff_expat')}</option></select></div>
              <div className="field"><label>{t('lvs_allow_days')}</label><input type="number" min="0" max="366" step="0.25" required value={policy.days} onChange={(e) => setPolicy({ ...policy, days: e.target.value })} /></div>
              <div className="field"><label>{t('lvs_each')}</label>{policy.accrual === 'constant' ? <input value={t('lvs_year')} disabled /> : <select value={policy.frequency === 'week' ? 'week' : 'month'} onChange={(e) => setPolicy({ ...policy, frequency: e.target.value })}><option value="month">{t('lvs_month')}</option><option value="week">{t('lvs_week_unit')}</option></select>}</div>
            </div>
            <div className="small dim" style={{ marginBottom: 10 }}>{policy.accrual === 'constant' ? t('lvs_sum_upfront').replace('{n}', policy.days || 0) : policy.frequency === 'week' ? t('lvs_sum_week').replace('{n}', policy.days || 0) : t('lvs_sum_month').replace('{n}', policy.days || 0).replace('{total}', Math.round((Number(policy.days) || 0) * 12 * 100) / 100)}</div>
            <div className="field"><label>{t('lvs_colour_icon')}</label>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <input type="color" value={policy.color || '#0055ff'} onChange={(e) => setPolicy({ ...policy, color: e.target.value })} style={{ width: 46, height: 36, padding: 2 }} aria-label={t('lvs_colour')} />
                <div className="lvs-icons">{ICONS.map((ic) => <button type="button" key={ic} className={policy.icon === ic ? 'on' : ''} onClick={() => setPolicy({ ...policy, icon: ic })} aria-label={ic} aria-pressed={policy.icon === ic}><Icon name={ic} size={16} /></button>)}</div>
              </div>
            </div>
            <label className="doc-check"><input type="checkbox" checked={!!policy.carry_over} onChange={(e) => setPolicy({ ...policy, carry_over: e.target.checked })} /> {t('lvs_chk_roll')}</label>
            <label className="doc-check"><input type="checkbox" checked={!!policy.needs_attachment} onChange={(e) => setPolicy({ ...policy, needs_attachment: e.target.checked })} /> {t('lvs_chk_proof')}</label>
            {policy.id && <label className="doc-check"><input type="checkbox" checked={!!policy.active} onChange={(e) => setPolicy({ ...policy, active: e.target.checked })} /> {t('lvs_in_use')}</label>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}><button type="button" className="btn ghost" onClick={() => setPolicy(null)}>{t('cancel')}</button><button className="btn">{t('save')}</button></div>
          </form>
        </div>
      )}
      {step && (
        <div className="modal-backdrop" onClick={() => setStep(null)}>
          <form className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={saveStep}>
            <h2 style={{ marginTop: 0 }}>{step.id ? t('lvs_edit_step') : t('lvs_new_step')}</h2>
            <div className="field"><label>{t('lvs_who_signs')}</label><select value={step.kind} onChange={(e) => setStep({ ...step, kind: e.target.value })}><option value="supervisor">{t('lvs_supervisor')}</option><option value="person">{t('lvs_named')}</option></select></div>
            {step.kind === 'person' && <div className="field"><label>{t('lvs_person')}</label><select required value={step.approver_id} onChange={(e) => setStep({ ...step, approver_id: e.target.value })}><option value="">{t('lv_choose')}</option>{s.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
            <div className="grid" style={{ gridTemplateColumns: '1fr 120px', gap: 10 }}>
              <div className="field"><label>{t('lvs_covers')}</label><select value={step.scope} onChange={(e) => setStep({ ...step, scope: e.target.value, scope_ids: [] })}><option value="company">{t('lvs_everyone')}</option><option value="department">{t('lvs_sc_dept')}</option><option value="branch">{t('lvs_sc_branch')}</option><option value="employee">{t('lvs_sc_emp')}</option></select></div>
              <div className="field"><label>{t('lvs_step_no')}</label><input type="number" min="1" max="9" value={step.step} onChange={(e) => setStep({ ...step, step: e.target.value })} /></div>
            </div>
            {step.scope !== 'company' && (
              <div className="guest-scope-list" style={{ marginBottom: 10 }}>
                {pick.length === 0 && <span className="small dim">{t('lvs_none_yet')}</span>}
                {pick.map((x) => <label key={x.id} className="small row" style={{ gap: 6 }}><input type="checkbox" style={{ width: 'auto' }} checked={step.scope_ids.includes(x.id)} onChange={(e) => setStep({ ...step, scope_ids: e.target.checked ? [...step.scope_ids, x.id] : step.scope_ids.filter((y) => y !== x.id) })} /> {x.name}</label>)}
              </div>
            )}
            <div className="small dim">{t('lvs_step_hint')}</div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}><button type="button" className="btn ghost" onClick={() => setStep(null)}>{t('cancel')}</button><button className="btn">{t('save')}</button></div>
          </form>
        </div>
      )}
    </div>
  )
}
