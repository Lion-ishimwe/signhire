import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { Breakdown, useMoney, useDay } from './payrollCommon.jsx'

// The Pay tab of an employee: the pay in force today and what it comes to, the
// form to set or change it from a date, and the history of their pay.
export default function EmployeePay({ employee }) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const money = useMoney()
  const day = useDay()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [form, setForm] = useState(null) // { effective_from, base_salary, amounts: { [componentId]: '' }, note }
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const base = `/people/payroll/employees/${employee.id}`
  useEffect(() => { setD(null); setForm(null); api(base).then(setD).catch((e) => setError(e.message)) }, [employee.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const body = (f) => ({ effective_from: f.effective_from, base_salary: f.base_salary, note: f.note, items: Object.entries(f.amounts).map(([id, amount]) => ({ component_id: Number(id), amount })) })
  // what the form comes to, a moment after the last keystroke
  const timer = useRef(null)
  useEffect(() => {
    if (!form) { setPreview(null); return undefined }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      api('/people/payroll/preview', { method: 'POST', body: JSON.stringify(body(form)), quiet: true }).then((r) => setPreview(r)).catch(() => setPreview(null))
    }, 350)
    return () => clearTimeout(timer.current)
  }, [form])

  if (error && !d) return <div className="card muted-note">{error}</div>
  if (!d) return <div className="dim">{t('loading')}</div>

  const open = (row) => {
    setError('')
    const from = row || d.current
    const amounts = {}
    for (const it of from?.items || []) amounts[it.component_id] = String(it.amount)
    // editing a period keeps its date; a change starts today, or the first time from the date that suits
    setForm({ effective_from: row ? row.effective_from : d.today, base_salary: from ? String(from.base_salary) : '', amounts, note: row?.note || '' })
  }
  const save = async () => {
    setBusy(true); setError('')
    try { setD(await api.put(base, body(form))); setForm(null) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const remove = async (row) => {
    if (!(await confirm(t('py_remove_q').replace('{date}', day(row.effective_from)), { confirmText: t('remove'), danger: true }))) return
    try { setD(await api.delete(`${base}/pay/${row.id}`)) } catch (e) { setError(e.message) }
  }
  // the components of the form: the active ones, and any other that is already on this pay
  const shown = form ? d.components.filter((c) => c.active || form.amounts[c.id]) : []
  const group = (kind) => shown.filter((c) => c.kind === kind)
  const existing = form && d.history.find((p) => p.effective_from === form.effective_from)

  return (
    <div className="py-pay">
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {!form && (
        <div className="card">
          <div className="pp-section-head">
            <h2>{t('py_current')}</h2>
            <button className="btn sm" onClick={() => open(null)}><Icon name={d.current ? 'pencil' : 'plus'} size={13} /> {d.current ? t('py_change') : t('py_set')}</button>
          </div>
          {d.current ? (
            <>
              <div className="small dim" style={{ marginBottom: 12 }}>{t('py_since').replace('{date}', day(d.current.effective_from))}{d.current.note ? ` · ${d.current.note}` : ''} · {t('py_rules_of').replace('{date}', day(d.current.rules_from))}</div>
              <Breakdown calc={d.current.calc} />
            </>
          ) : <div className="dim">{t('py_none').replace('{name}', employee.name)}</div>}
        </div>
      )}
      {form && (
        <div className="card">
          <div className="pp-section-head"><h2>{d.current ? t('py_change') : t('py_set')}</h2></div>
          <div className="py-form">
            <div>
              <div className="pp-form">
                <div className="field"><label>{t('py_from')}</label><input type="date" value={form.effective_from} onChange={(e) => setForm({ ...form, effective_from: e.target.value })} /></div>
                <div className="field"><label>{t('py_basic')} (RWF)</label><input inputMode="numeric" value={form.base_salary} placeholder="0" onChange={(e) => setForm({ ...form, base_salary: e.target.value })} autoFocus /></div>
              </div>
              <div className="small dim" style={{ margin: '6px 0 12px' }}>{existing ? t('py_from_same').replace('{date}', day(form.effective_from)) : t('py_from_d')}</div>
              {['allowance', 'deduction', 'reimbursement'].map((kind) => group(kind).length > 0 && (
                <div key={kind} style={{ marginBottom: 12 }}>
                  <div className="stat-label" style={{ marginBottom: 6 }}>{t(`py_kind_${kind}_pl`)}</div>
                  <div className="pp-form">
                    {group(kind).map((c) => (
                      <div className="field" key={c.id}><label>{c.name}{c.transport ? ` · ${t('py_transport_tag')}` : ''}</label>
                        <input inputMode="numeric" value={form.amounts[c.id] || ''} placeholder="0" onChange={(e) => setForm({ ...form, amounts: { ...form.amounts, [c.id]: e.target.value } })} /></div>
                    ))}
                  </div>
                </div>
              ))}
              <div className="small dim" style={{ marginBottom: 12 }}>{t('py_components_where')} <Link to="/settings?tab=payroll">{t('settings')} → {t('set_payroll')}</Link></div>
              <div className="field"><label>{t('py_note')}</label><input value={form.note} maxLength={300} placeholder={t('py_note_ph')} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn ghost sm" onClick={() => { setForm(null); setError('') }}>{t('cancel')}</button>
                <button className="btn sm" disabled={busy} onClick={save}>{t('save')}</button>
              </div>
            </div>
            <div className="py-preview">
              <div className="stat-label" style={{ marginBottom: 8 }}>{t('py_comes_to')}</div>
              {preview ? <Breakdown calc={preview.calc} /> : <div className="small dim">{t('py_preview_empty')}</div>}
            </div>
          </div>
        </div>
      )}
      <div className="card" style={{ marginTop: 14 }}>
        <h2 className="cp-h">{t('py_history')}</h2>
        {d.history.length === 0 && <div className="small dim">{t('py_history_none')}</div>}
        {d.history.map((p) => (
          <div className="ct-row" key={p.id}>
            <div style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <strong>{t('py_from_date').replace('{date}', day(p.effective_from))}</strong>
                {p.in_force && <span className="badge green">{t('py_in_force')}</span>}
                {p.upcoming && <span className="badge amber">{t('py_upcoming')}</span>}
              </div>
              <div className="small dim">{t('py_row').replace('{basic}', money(p.base_salary)).replace('{gross}', money(p.gross)).replace('{net}', money(p.net_pay))}{p.note ? ` · ${p.note}` : ''}{p.saved_by_name ? ` · ${p.saved_by_name}` : ''}</div>
            </div>
            <div className="row" style={{ gap: 4 }}>
              <button className="doc-icon-btn" title={t('edit')} aria-label={t('edit')} onClick={() => open(p)}><Icon name="pencil" size={14} /></button>
              <button className="doc-icon-btn" title={t('remove')} aria-label={t('remove')} onClick={() => remove(p)}><Icon name="trash" size={14} /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
