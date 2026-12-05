import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { useDay } from './payrollCommon.jsx'

// Settings, Payroll: the statutory deductions (PAYE and the contributions, each
// with its rates and what it is a percentage of), dated so that a change in the
// law is entered ahead of the month it starts; and the organisation's own pay
// components (allowances, other deductions, reimbursements).
export default function PayrollSettings() {
  const { t } = useI18n()
  return (
    <>
      <div className="muted-note" style={{ marginBottom: 14, maxWidth: 760 }}>{t('pys_check')}</div>
      <Rules />
      <h2 className="cp-h" style={{ margin: '22px 0 4px' }}>{t('pys_components')}</h2>
      <div className="small dim" style={{ marginBottom: 10, maxWidth: 760 }}>{t('pys_components_d')}</div>
      <Components />
      <h2 className="cp-h" style={{ margin: '22px 0 4px' }}>{t('pys_approvers')}</h2>
      <div className="small dim" style={{ marginBottom: 10, maxWidth: 760 }}>{t('pys_approvers_d')}</div>
      <Approvers />
    </>
  )
}

// Who approves a month of pay before it is locked, in order. Chosen among the
// people who can open Payroll; only an administrator changes the list.
function Approvers() {
  const { t } = useI18n()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api('/people/payroll/approvers').then(setD).catch((e) => setError(e.message)) }, [])
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d) return <div className="dim">{t('loading')}</div>
  const save = async (approvers) => { setError(''); try { setD(await api.put('/people/payroll/approvers', { approvers })) } catch (e) { setError(e.message) } }
  const chosen = d.approvers.map((id) => d.people.find((p) => p.id === id)).filter(Boolean)
  const free = d.people.filter((p) => !d.approvers.includes(p.id))
  const move = (i, by) => { const next = [...d.approvers]; [next[i], next[i + by]] = [next[i + by], next[i]]; save(next) }
  return (
    <div className="card">
      {chosen.length === 0 && <div className="small dim" style={{ marginBottom: 10 }}>{t('pys_approvers_none')}</div>}
      {chosen.map((p, i) => (
        <div className="ct-row" key={p.id}>
          <div><strong>{i + 1}. {p.name}</strong><div className="small dim">{p.email}</div></div>
          {d.can_edit && (
            <div className="row" style={{ gap: 6 }}>
              {i > 0 && <button className="btn ghost sm" onClick={() => move(i, -1)}>{t('pys_earlier')}</button>}
              {i < chosen.length - 1 && <button className="btn ghost sm" onClick={() => move(i, 1)}>{t('pys_later')}</button>}
              <button className="btn ghost sm" onClick={() => save(d.approvers.filter((x) => x !== p.id))}>{t('remove')}</button>
            </div>
          )}
        </div>
      ))}
      {d.can_edit && free.length > 0 && chosen.length < 5 && (
        <select value="" aria-label={t('pys_approver_add')} style={{ marginTop: 12, maxWidth: 360 }} onChange={(e) => e.target.value && save([...d.approvers, Number(e.target.value)])}>
          <option value="">{t('pys_approver_add')}</option>
          {free.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
        </select>
      )}
      {!d.can_edit && <div className="small dim" style={{ marginTop: 10 }}>{t('pys_approvers_admin')}</div>}
      {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
    </div>
  )
}

function Rules() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const day = useDay()
  const [d, setD] = useState(null)
  const [at, setAt] = useState('')       // the start date of the set being looked at
  const [draft, setDraft] = useState(null) // its rules, as edited
  const [dirty, setDirty] = useState(false)
  const [month, setMonth] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const show = (sets, from) => { const s = sets.find((x) => x.effective_from === from) || sets[0]; setAt(s.effective_from); setDraft(structuredClone(s.rules)); setDirty(false) }
  useEffect(() => { api('/people/payroll/rules').then((r) => { setD(r); show(r.sets, r.in_force) }).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d || !draft) return <div className="dim">{t('loading')}</div>

  const current = d.sets.find((s) => s.effective_from === at)
  const isNew = !current
  const edit = (fn) => { const next = structuredClone(draft); fn(next); setDraft(next); setDirty(true) }
  const save = async () => {
    setBusy(true); setError('')
    try { const r = await api.put('/people/payroll/rules', { effective_from: at, rules: draft }); setD({ ...d, ...r }); show(r.sets, at) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const removeSet = async () => {
    if (!(await confirm(t('pys_remove_q').replace('{date}', day(at)), { confirmText: t('remove'), danger: true }))) return
    try { const r = await api.delete(`/people/payroll/rules/${at}`); setD({ ...d, ...r }); show(r.sets, r.in_force) } catch (e) { setError(e.message) }
  }
  // a change for a coming month starts as a copy of the rules shown
  const schedule = () => {
    if (!month) return
    const from = `${month}-01`
    if (d.sets.some((s) => s.effective_from === from)) { show(d.sets, from); setMonth(''); return }
    setAt(from); setDirty(true); setMonth(''); setError('')
  }
  const leave = async (fn) => { if (!dirty || await confirm(t('pys_leave_q'), { confirmText: t('pys_leave'), danger: false })) fn() }

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <strong>{t('pys_rules')}</strong>
          <div className="small dim" style={{ maxWidth: 620 }}>{t('pys_rules_d')}</div>
        </div>
        <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); leave(schedule) }}>
          <input type="month" value={month} aria-label={t('pys_schedule')} onChange={(e) => setMonth(e.target.value)} style={{ width: 170 }} />
          <button className="btn ghost sm" disabled={!month}>{t('pys_schedule')}</button>
        </form>
      </div>
      <div className="py-sets">
        {d.sets.map((s) => (
          <button type="button" key={s.effective_from} className={`py-set${s.effective_from === at ? ' on' : ''}`} onClick={() => leave(() => show(d.sets, s.effective_from))}>
            {t('py_from_date').replace('{date}', day(s.effective_from))}
            {s.effective_from === d.in_force && <span className="badge green">{t('py_in_force')}</span>}
            {s.effective_from > d.today && <span className="badge amber">{t('py_upcoming')}</span>}
          </button>
        ))}
        {isNew && <span className="py-set on">{t('py_from_date').replace('{date}', day(at))}<span className="badge blue">{t('pys_new')}</span></span>}
      </div>
      <div className="small dim" style={{ marginBottom: 14 }}>
        {isNew ? t('pys_new_d') : current.built_in ? t('pys_built_in') : t('pys_saved_by').replace('{name}', current.saved_by_name || '—')}
      </div>

      <div className="py-rule">
        <div className="py-rule-head">
          <div><strong>{t('py_c_paye')}</strong><div className="small dim">{t('pys_paye_d')}</div></div>
          <label className="switch"><input type="checkbox" checked={draft.paye.enabled} aria-label={t('py_c_paye')} onChange={(e) => edit((x) => { x.paye.enabled = e.target.checked })} /><span className="slider" /></label>
        </div>
        {draft.paye.enabled && (
          <div className="py-brackets">
            {draft.paye.brackets.map((b, i) => {
              const last = i === draft.paye.brackets.length - 1
              const from = i === 0 ? 0 : Number(draft.paye.brackets[i - 1].up_to) || 0
              return (
                <div className="py-bracket" key={i}>
                  <span className="small dim">{last ? t('pys_above').replace('{n}', from.toLocaleString()) : t('pys_up_to')}</span>
                  {last ? <span /> : <input inputMode="numeric" value={b.up_to ?? ''} aria-label={t('pys_up_to')} onChange={(e) => edit((x) => { x.paye.brackets[i].up_to = e.target.value })} />}
                  <span className="py-pct"><input inputMode="decimal" value={b.rate} aria-label={t('pys_rate')} onChange={(e) => edit((x) => { x.paye.brackets[i].rate = e.target.value })} /><i>%</i></span>
                  {!last && draft.paye.brackets.length > 1 ? <button type="button" className="doc-icon-btn" title={t('remove')} aria-label={t('remove')} onClick={() => edit((x) => { x.paye.brackets.splice(i, 1) })}><Icon name="trash" size={14} /></button> : <span />}
                </div>
              )
            })}
            {draft.paye.brackets.length < 8 && <button type="button" className="btn ghost sm" style={{ justifySelf: 'start' }} onClick={() => edit((x) => { const n = x.paye.brackets.length; const prev = n > 1 ? Number(x.paye.brackets[n - 2].up_to) || 0 : 0; x.paye.brackets.splice(n - 1, 0, { up_to: prev + 100000, rate: x.paye.brackets[n - 1].rate }) })}><Icon name="plus" size={13} /> {t('pys_add_bracket')}</button>}
          </div>
        )}
      </div>

      {d.contributions.map((key) => {
        const c = draft[key]
        return (
          <div className="py-rule" key={key}>
            <div className="py-rule-head">
              <div><strong>{t(`py_c_${key}`)}</strong><div className="small dim">{t(`pys_d_${key}`)}</div></div>
              <label className="switch"><input type="checkbox" checked={c.enabled} aria-label={t(`py_c_${key}`)} onChange={(e) => edit((x) => { x[key].enabled = e.target.checked })} /><span className="slider" /></label>
            </div>
            {c.enabled && (
              <div className="py-rates">
                <label><span className="small dim">{t('pys_employee')}</span><span className="py-pct"><input inputMode="decimal" value={c.employee} onChange={(e) => edit((x) => { x[key].employee = e.target.value })} /><i>%</i></span></label>
                <label><span className="small dim">{t('pys_employer')}</span><span className="py-pct"><input inputMode="decimal" value={c.employer} onChange={(e) => edit((x) => { x[key].employer = e.target.value })} /><i>%</i></span></label>
                <label><span className="small dim">{t('pys_base')}</span>
                  <select value={c.base} onChange={(e) => edit((x) => { x[key].base = e.target.value })}>
                    {d.bases.filter((b) => b !== 'net' || key === 'cbhi').map((b) => <option key={b} value={b}>{t(`pys_base_${b}`)}</option>)}
                  </select>
                </label>
              </div>
            )}
          </div>
        )
      })}

      {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 8 }}>
          {!isNew && !current.built_in && <button type="button" className="btn ghost sm danger-text" onClick={removeSet}>{t('pys_remove_set')}</button>}
          <button type="button" className="btn ghost sm" onClick={() => { setDraft(structuredClone(d.defaults)); setDirty(true) }}>{t('pys_reset')}</button>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {dirty && <button type="button" className="btn ghost sm" onClick={() => show(d.sets, isNew ? d.in_force : at)}>{t('cancel')}</button>}
          <button type="button" className="btn sm" disabled={busy || !dirty} onClick={save}>{t('save')}</button>
        </div>
      </div>
    </div>
  )
}

const KINDS = ['allowance', 'deduction', 'reimbursement']
function Components() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const [add, setAdd] = useState({ name: '', kind: 'allowance', transport: false })
  const [edit, setEdit] = useState(null) // { id, name }
  const load = () => api('/people/payroll/components').then((r) => setList(r.components)).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  const run = async (fn) => { setError(''); try { await fn(); await load() } catch (e) { setError(e.message) } }
  if (error && !list) return <div className="card muted-note">{error}</div>
  if (!list) return <div className="dim">{t('loading')}</div>
  return (
    <div className="card">
      <form className="row py-add" onSubmit={(e) => { e.preventDefault(); if (add.name.trim()) run(async () => { await api.post('/people/payroll/components', add); setAdd({ name: '', kind: add.kind, transport: false }) }) }}>
        <input value={add.name} maxLength={80} placeholder={t('pys_comp_ph')} aria-label={t('name')} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
        <select value={add.kind} aria-label={t('pys_kind')} onChange={(e) => setAdd({ ...add, kind: e.target.value, transport: false })}>{KINDS.map((k) => <option key={k} value={k}>{t(`py_kind_${k}`)}</option>)}</select>
        {add.kind === 'allowance' && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={add.transport} onChange={(e) => setAdd({ ...add, transport: e.target.checked })} /> {t('pys_is_transport')}</label>}
        <button className="btn sm" disabled={!add.name.trim()}><Icon name="plus" size={14} /> {t('add')}</button>
      </form>
      {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
      {KINDS.map((kind) => (
        <div key={kind} style={{ marginTop: 14 }}>
          <div className="stat-label">{t(`py_kind_${kind}_pl`)}</div>
          <div className="small dim" style={{ marginBottom: 2 }}>{t(`pys_kind_${kind}_d`)}</div>
          {list.filter((c) => c.kind === kind).length === 0 && <div className="small dim" style={{ padding: '8px 0' }}>{t('pys_none')}</div>}
          {list.filter((c) => c.kind === kind).map((c) => (
            <div className="ct-row" key={c.id}>
              {edit?.id === c.id ? (
                <form className="row" style={{ gap: 8, flex: 1 }} onSubmit={(e) => { e.preventDefault(); run(async () => { await api.put(`/people/payroll/components/${c.id}`, { name: edit.name }); setEdit(null) }) }}>
                  <input autoFocus value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  <button className="btn sm">{t('save')}</button><button type="button" className="btn ghost sm" onClick={() => setEdit(null)}>{t('cancel')}</button>
                </form>
              ) : (
                <>
                  <div style={{ opacity: c.active ? 1 : 0.55 }}><strong>{c.name}</strong>{c.transport && <span className="badge blue" style={{ marginLeft: 8 }}>{t('py_transport_tag')}</span>}{!c.active && <span className="badge gray" style={{ marginLeft: 8 }}>{t('pys_off')}</span>}</div>
                  <div className="row" style={{ gap: 6 }}>
                    <label className="switch" title={t('pys_active')}><input type="checkbox" checked={c.active} aria-label={`${t('pys_active')} ${c.name}`} onChange={(e) => run(() => api.put(`/people/payroll/components/${c.id}`, { active: e.target.checked }))} /><span className="slider" /></label>
                    <button className="doc-icon-btn" title={t('edit')} aria-label={t('edit')} onClick={() => setEdit({ id: c.id, name: c.name })}><Icon name="pencil" size={14} /></button>
                    <button className="doc-icon-btn" title={t('delete')} aria-label={t('delete')} onClick={async () => { if (await confirm(t('pys_delete_q').replace('{name}', c.name), { confirmText: t('delete') })) run(() => api.delete(`/people/payroll/components/${c.id}`)) }}><Icon name="trash" size={14} /></button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
