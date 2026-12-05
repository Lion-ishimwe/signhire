import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { useMoney, useMonth } from './payrollCommon.jsx'

// Advances and reimbursements: what payroll takes back from, or pays with, the
// salary. They come from approved requests of a type marked for payroll, or are
// entered here by hand (a staff loan, an advance given outside Requests).
export default function PayrollDues({ employees }) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const money = useMoney()
  const month = useMonth()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const [show, setShow] = useState('open') // open | all
  const [form, setForm] = useState(null)
  const [open, setOpen] = useState(null)   // one of them, with the months that took it
  const [busy, setBusy] = useState(false)
  const load = () => api('/people/payroll/dues').then((r) => setList(r.dues)).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  if (error && !list) return <div className="card muted-note">{error}</div>
  if (!list) return <div className="dim">{t('loading')}</div>

  const now = new Date()
  const blank = { employee_id: '', kind: 'advance', label: '', total: '', months: '1', start_period: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, note: '' }
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const body = { ...form, employee_id: Number(form.employee_id), months: Number(form.months) }
      if (form.id) await api.put(`/people/payroll/dues/${form.id}`, body); else await api.post('/people/payroll/dues', body)
      setForm(null); await load()
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const close = async (d) => {
    if (!(await confirm(t(d.kind === 'advance' ? 'pd_close_q_advance' : 'pd_close_q_refund').replace('{name}', d.employee).replace('{left}', money(d.balance)), { confirmText: t('pd_close'), danger: true }))) return
    setError('')
    try { await api.post(`/people/payroll/dues/${d.id}/close`); setOpen(null); await load() } catch (e) { setError(e.message) }
  }
  const rows = list.filter((d) => show === 'all' || d.status === 'open')
  const owed = list.filter((d) => d.status === 'open' && d.kind === 'advance').reduce((a, d) => a + d.balance, 0)
  const toPay = list.filter((d) => d.status === 'open' && d.kind === 'reimbursement').reduce((a, d) => a + d.balance, 0)
  return (
    <>
      <div className="py-stats">
        <div className="card"><div className="stat-label">{t('pd_st_owed')}</div><div className="py-stat">{money(owed)} <small>RWF</small></div></div>
        <div className="card"><div className="stat-label">{t('pd_st_to_pay')}</div><div className="py-stat">{money(toPay)} <small>RWF</small></div></div>
      </div>
      <div className="small dim" style={{ margin: '0 0 14px', maxWidth: 780 }}>{t('pd_intro')} <Link to="/settings?tab=requests">{t('pd_intro_where')}</Link></div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
          <select value={show} aria-label={t('pd_show')} onChange={(e) => setShow(e.target.value)} style={{ width: 'auto' }}><option value="open">{t('pd_show_open')}</option><option value="all">{t('pd_show_all')}</option></select>
          <button className="btn sm" onClick={() => { setError(''); setForm(blank) }}><Icon name="plus" size={13} /> {t('pd_add')}</button>
        </div>
        {error && !form && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
        {rows.length === 0 ? <div className="small dim">{list.length === 0 ? t('pd_none') : t('pd_none_open')}</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="py-table">
              <thead><tr><th>{t('py_employee')}</th><th>{t('pd_what')}</th><th className="num">{t('pd_total')}</th><th className="num">{t('pd_per_month')}</th><th className="num">{t('pd_settled')}</th><th className="num">{t('pd_remaining')}</th><th /></tr></thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id} style={{ opacity: d.status === 'open' ? 1 : 0.6 }}>
                    <td><Link to={`/people/employees/${d.employee_id}?tab=pay`}><strong>{d.employee}</strong></Link><div className="small dim">{d.employee_no}</div></td>
                    <td>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{d.label} <span className={`badge ${d.kind === 'advance' ? 'amber' : 'blue'}`}>{t(`pd_kind_${d.kind}`)}</span>{d.status !== 'open' && <span className="badge gray">{t(`pd_s_${d.status}`)}</span>}</div>
                      <div className="small dim">{[d.note, d.request_id ? t('pd_from_request') : t('pd_by_hand'), t('pd_from_month').replace('{month}', month(d.start_period))].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="num">{money(d.total)}</td>
                    <td className="num">{d.kind === 'advance' ? <>{money(d.instalment)}<div className="small dim">{t('pd_months_n').replace('{n}', d.months)}</div></> : '—'}</td>
                    <td className="num">{money(d.settled)}{d.planned > 0 && <div className="small dim">{t('pd_planned').replace('{n}', money(d.planned))}</div>}</td>
                    <td className="num"><strong>{money(d.balance)}</strong></td>
                    <td className="num">
                      <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                        <button className="doc-icon-btn" title={t('pd_history')} aria-label={`${t('pd_history')}: ${d.employee}`} onClick={() => api(`/people/payroll/dues/${d.id}`).then(setOpen).catch((e) => setError(e.message))}><Icon name="eye" size={14} /></button>
                        {d.status === 'open' && <button className="doc-icon-btn" title={t('edit')} aria-label={`${t('edit')}: ${d.employee}`} onClick={() => { setError(''); setForm({ id: d.id, employee_id: d.employee_id, kind: d.kind, label: d.label, total: String(d.total), months: String(d.months), start_period: d.start_period, note: d.note || '', settled: d.settled }) }}><Icon name="pencil" size={14} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {form && (
        <div className="modal-backdrop" onClick={() => setForm(null)}>
          <form className="card modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2 style={{ marginTop: 0 }}>{form.id ? t('pd_edit') : t('pd_add')}</h2>
            {!form.id && (
              <>
                <div className="field"><label htmlFor="pd-emp">{t('py_employee')}</label>
                  <select id="pd-emp" required value={form.employee_id} onChange={(e) => setForm({ ...form, employee_id: e.target.value })}>
                    <option value="">{t('pd_pick')}</option>
                    {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.employee_no ? ` (${e.employee_no})` : ''}</option>)}
                  </select></div>
                <div className="field"><label htmlFor="pd-kind">{t('pd_what')}</label>
                  <select id="pd-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="advance">{t('pd_kind_advance_long')}</option><option value="reimbursement">{t('pd_kind_reimbursement_long')}</option></select></div>
              </>
            )}
            <div className="field"><label htmlFor="pd-label">{t('pd_label')}</label><input id="pd-label" maxLength={80} value={form.label} placeholder={form.kind === 'advance' ? t('pd_label_ph_advance') : t('pd_label_ph_refund')} onChange={(e) => setForm({ ...form, label: e.target.value })} /><div className="small dim" style={{ marginTop: 4 }}>{t('pd_label_d')}</div></div>
            <div className="pp-form">
              <div className="field"><label htmlFor="pd-total">{t('pd_total')} (RWF)</label><input id="pd-total" required inputMode="numeric" value={form.total} disabled={form.settled > 0} onChange={(e) => setForm({ ...form, total: e.target.value })} /></div>
              {form.kind === 'advance' && <div className="field"><label htmlFor="pd-months">{t('pd_months')}</label><input id="pd-months" required type="number" min="1" max="120" value={form.months} onChange={(e) => setForm({ ...form, months: e.target.value })} /></div>}
              <div className="field"><label htmlFor="pd-start">{t('pd_start')}</label><input id="pd-start" required type="month" value={form.start_period} onChange={(e) => setForm({ ...form, start_period: e.target.value })} /></div>
            </div>
            <div className="field"><label htmlFor="pd-note">{t('py_note')}</label><input id="pd-note" maxLength={300} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn ghost sm" onClick={() => setForm(null)}>{t('cancel')}</button>
              <button className="btn sm" disabled={busy}>{t('save')}</button>
            </div>
          </form>
        </div>
      )}

      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(null)}>
          <div className="card modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>{open.label}</h2>
            <div className="small dim" style={{ marginBottom: 12 }}>{open.employee} · {t('pd_of_total').replace('{left}', money(open.balance)).replace('{total}', money(open.total))}</div>
            {open.history.length === 0 ? <div className="small dim">{t('pd_history_none')}</div> : open.history.map((h) => (
              <div className="py-line" key={h.run_id}><span><Link to={`/people/payroll/runs/${h.run_id}`}>{month(h.period)}</Link>{h.status !== 'approved' && <small>{t('pd_not_locked')}</small>}</span><b>{money(h.amount)}</b></div>
            ))}
            {open.closed_by_name && <div className="small dim" style={{ marginTop: 10 }}>{t('pd_closed_by').replace('{name}', open.closed_by_name)}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              {open.status === 'open' && <button className="btn ghost sm" style={{ marginRight: 'auto' }} onClick={() => close(open)}>{t('pd_close')}</button>}
              <button className="btn sm" onClick={() => setOpen(null)}>{t('pr_close')}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
