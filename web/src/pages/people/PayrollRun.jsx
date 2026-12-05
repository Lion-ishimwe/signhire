import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { Breakdown, RunStatus, useMoney, useDay, useMonth } from './payrollCommon.jsx'

// One month of pay. As a draft: who is in it, what each person is paid this
// month, and the button that sends it to the approvers. Waiting: the approver
// whose turn it is approves it or sends it back. Approved: locked, with the
// payslips and the report to download.
export default function PayrollRun() {
  const { id } = useParams()
  const { t, lang } = useI18n()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const money = useMoney()
  const day = useDay()
  const month = useMonth()
  const [d, setD] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState(null)     // the line being adjusted
  const [refuse, setRefuse] = useState(null) // the reason being written
  const base = `/people/payroll/runs/${id}`
  useEffect(() => { setD(null); api(base).then(setD).catch((e) => setError(e.message)) }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error && !d) return <div className="card muted-note">{error} <Link to="/people/payroll">{t('pr_back')}</Link></div>
  if (!d) return <div className="dim">{t('loading')}</div>
  const { run, lines } = d
  const T = run.totals
  const name = month(run.period)
  const draft = run.status === 'draft'
  const act = async (fn) => { setBusy(true); setError(''); try { const r = await fn(); if (r?.run) setD(r) } catch (e) { setError(e.message) } finally { setBusy(false) } }
  const post = (path, body) => act(() => api.post(`${base}/${path}`, body))
  const file = (path, filename) => act(() => downloadFile(`${base}/${path}${path.includes('?') ? '&' : '?'}lang=${lang}`, filename))

  const submit = async () => {
    const who = d.approvers.map((a) => a.name).join(', ')
    const text = d.approvers.length ? t('pr_send_q').replace('{month}', name).replace('{who}', who) : t('pr_lock_q').replace('{month}', name)
    if (await confirm(text, { confirmText: d.approvers.length ? t('pr_send') : t('pr_lock'), danger: false })) post('submit')
  }
  const approve = async () => {
    const last = run.step + 1 >= d.approvers.length
    if (await confirm((last ? t('pr_approve_last_q') : t('pr_approve_q')).replace('{month}', name), { confirmText: t('prn_approve'), danger: false })) post('approve')
  }
  const remove = async () => {
    if (!(await confirm(t('pr_delete_q').replace('{month}', name), { confirmText: t('pr_delete'), danger: true }))) return
    act(async () => { await api.delete(base); navigate('/people/payroll') })
  }
  const setLine = (line, body) => act(() => api.put(`${base}/lines/${line.id}`, body))
  const needle = q.trim().toLowerCase()
  const shown = lines.filter((l) => !needle || `${l.name} ${l.employee_no || ''} ${l.department || ''} ${l.job_title || ''}`.toLowerCase().includes(needle))

  return (
    <>
      <div className="small" style={{ marginBottom: 8 }}><Link to="/people/payroll">← {t('pr_back')}</Link></div>
      <div className="page-head">
        <div>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>{t('pr_title').replace('{month}', name)} <RunStatus run={run} /></h1>
          <div className="small dim">{t('pr_rules_of').replace('{date}', day(run.rules_from))}{run.created_by_name ? ` · ${t('pr_prepared_by').replace('{name}', run.created_by_name)}` : ''}</div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn ghost sm" disabled={busy} onClick={() => file('export', `payroll-${run.period}.xlsx`)}><Icon name="download" size={14} /> {t('pr_export')}</button>
          <button className="btn ghost sm" disabled={busy} onClick={() => file('payments', `payments-${run.period}.xlsx`)}><Icon name="download" size={14} /> {t('pr_payments')}</button>
          {run.status === 'approved' && <button className="btn sm" disabled={busy} onClick={() => file('payslips', `payslips-${run.period}.zip`)}><Icon name="download" size={14} /> {t('pr_all_payslips')}</button>}
          {draft && <button className="btn ghost sm" disabled={busy} title={t('pr_refresh_d')} onClick={() => post('refresh')}>{t('pr_refresh')}</button>}
          {draft && <button className="btn ghost sm" disabled={busy} onClick={remove}>{t('pr_delete')}</button>}
          {draft && <button className="btn sm" disabled={busy || T.people === 0 || T.negative > 0} onClick={submit}>{d.approvers.length ? t('pr_send') : t('pr_lock')}</button>}
          {run.status === 'pending' && !d.mine && <button className="btn ghost sm" disabled={busy} onClick={() => post('withdraw')}>{t('prn_withdraw')}</button>}
          {d.mine && <button className="btn ghost sm" disabled={busy} onClick={() => setRefuse('')}>{t('prn_decline')}</button>}
          {d.mine && <button className="btn sm" disabled={busy} onClick={approve}>{t('prn_approve')}</button>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {draft && run.declined_reason && (
        <div className="card as-warn" style={{ display: 'block' }}><strong>{t('pr_declined_by').replace('{name}', run.declined_by_name || '')}</strong><div style={{ marginTop: 4 }}>{run.declined_reason}</div></div>
      )}
      {run.status === 'pending' && (
        <div className="card as-warn"><span>{d.mine ? t('pr_wait_you') : t('pr_wait_for').replace('{name}', d.turn?.name || '')}</span></div>
      )}
      {run.status === 'approved' && <div className="muted-note" style={{ marginBottom: 14 }}>{t('pr_locked_d')}</div>}

      <div className="py-stats">
        <div className="card"><div className="stat-label">{t('py_st_people')}</div><div className="py-stat">{T.people}</div></div>
        <div className="card"><div className="stat-label">{t('py_gross')}</div><div className="py-stat">{money(T.gross)} <small>RWF</small></div></div>
        <div className="card"><div className="stat-label">{t('py_withheld')}</div><div className="py-stat">{money(T.statutory)} <small>RWF</small></div></div>
        <div className="card"><div className="stat-label">{t('py_net_pay')}</div><div className="py-stat">{money(T.net_pay)} <small>RWF</small></div></div>
        <div className="card"><div className="stat-label">{t('py_employer_cost')}</div><div className="py-stat">{money(T.employer_cost)} <small>RWF</small></div></div>
      </div>

      <div className="card pr-meta">
        <div>
          <div className="stat-label">{t('pr_pay_date')}</div>
          {draft ? <input type="date" aria-label={t('pr_pay_date')} value={run.pay_date || ''} disabled={busy} onChange={(e) => act(() => api.put(base, { pay_date: e.target.value }))} /> : <strong>{day(run.pay_date)}</strong>}
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="stat-label">{t('pr_approval')}</div>
          {d.approvers.length === 0 ? <div className="small dim">{draft ? t('pr_no_approvers') : t('pr_no_approvers_was').replace('{name}', run.submitted_by_name || '')}</div> : (
            <div className="pr-chain">
              {d.approvers.map((a, i) => (
                <span key={a.user_id} className={`pr-step${a.decision === 'approved' ? ' done' : run.status === 'pending' && i === run.step ? ' now' : ''}`}>
                  <i>{a.decision === 'approved' ? '✓' : i + 1}</i>{a.name}
                </span>
              ))}
            </div>
          )}
          {draft && <div className="small dim" style={{ marginTop: 4 }}><Link to="/settings?tab=payroll">{t('pr_approvers_where')}</Link></div>}
        </div>
      </div>

      {draft && d.missing.length > 0 && (
        <div className="card as-warn" style={{ display: 'block' }}>
          {t(d.missing.length === 1 ? 'pr_missing_one' : 'pr_missing').replace('{n}', d.missing.length)}{' '}
          {d.missing.slice(0, 8).map((m, i) => <span key={m.id}>{i > 0 && ', '}<Link to={`/people/employees/${m.id}?tab=pay`}>{m.name}</Link></span>)}{d.missing.length > 8 ? '…' : ''}
          <div className="small dim" style={{ marginTop: 4 }}>{t('pr_missing_d')}</div>
        </div>
      )}
      {draft && T.negative > 0 && <div className="card as-warn"><span>{t('pr_negative')}</span></div>}

      <div className="card">
        <div className="row" style={{ marginBottom: 12 }}><input type="search" value={q} placeholder={t('py_search')} aria-label={t('py_search')} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} /></div>
        <div style={{ overflowX: 'auto' }}>
          <table className="py-table">
            <thead><tr>{draft && <th>{t('pr_in')}</th>}<th>{t('py_employee')}</th><th className="num">{t('py_basic')}</th><th className="num">{t('py_gross')}</th><th className="num">{t('py_withheld')}</th><th className="num">{t('pr_after')}</th><th className="num">{t('py_net_pay')}</th><th /></tr></thead>
            <tbody>
              {shown.map((l) => {
                const c = l.calc, after = c.total_reimbursements - c.total_deductions
                return (
                  <tr key={l.id} style={{ opacity: l.included ? 1 : 0.5 }}>
                    {draft && <td><input type="checkbox" checked={l.included} disabled={busy} aria-label={t('pr_in_label').replace('{name}', l.name)} onChange={(e) => setLine(l, { included: e.target.checked })} style={{ width: 16, height: 16 }} /></td>}
                    <td>
                      <Link to={`/people/employees/${l.employee_id}?tab=pay`}><strong>{l.name}</strong></Link>
                      <div className="small dim">{[l.employee_no, l.job_title, l.department].filter(Boolean).join(' · ')}</div>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                        {l.adjusted && <span className="badge amber">{t('pr_adjusted')}</span>}
                        {!l.included && <span className="badge">{t('pr_left_out')}</span>}
                        {l.note && <span className="small dim">{l.note}</span>}
                      </div>
                    </td>
                    <td className="num">{money(c.basic)}</td>
                    <td className="num">{money(c.gross)}</td>
                    <td className="num">{money(c.total_statutory)}</td>
                    <td className="num">{after === 0 ? '—' : `${after > 0 ? '+' : '−'} ${money(Math.abs(after))}`}</td>
                    <td className="num"><strong style={c.negative ? { color: 'var(--error)' } : undefined}>{money(c.net_pay)}</strong></td>
                    <td className="num">
                      <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                        <button className="doc-icon-btn" title={draft ? t('pr_adjust') : t('pr_details')} aria-label={`${draft ? t('pr_adjust') : t('pr_details')}: ${l.name}`} onClick={() => setEdit(l)}><Icon name={draft ? 'pencil' : 'eye'} size={14} /></button>
                        <button className="doc-icon-btn" title={t('pr_payslip')} aria-label={`${t('pr_payslip')}: ${l.name}`} disabled={busy} onClick={() => file(`lines/${l.id}/payslip`, `Payslip ${run.period} - ${l.name}.pdf`)}><Icon name="download" size={14} /></button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {shown.length === 0 && <div className="dim" style={{ marginTop: 10 }}>{t('py_no_match')}</div>}
      </div>

      {edit && <LineModal run={run} line={edit} components={d.components} editable={draft} onClose={() => setEdit(null)}
        onSave={async (body) => { const r = await api.put(`${base}/lines/${edit.id}`, body); setD(r); setEdit(null) }} />}
      {refuse != null && (
        <div className="modal-backdrop" onClick={() => setRefuse(null)}>
          <form className="card modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); const reason = refuse; setRefuse(null); post('decline', { reason }) }}>
            <h2 style={{ marginTop: 0 }}>{t('prn_decline')}</h2>
            <div className="field"><label htmlFor="pr-reason">{t('pr_decline_why')}</label><textarea id="pr-reason" rows={4} maxLength={500} value={refuse} autoFocus onChange={(e) => setRefuse(e.target.value)} /></div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn ghost sm" onClick={() => setRefuse(null)}>{t('cancel')}</button>
              <button className="btn sm" disabled={refuse.trim().length < 3}>{t('pr_decline_go')}</button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

// One person in a month: what they are paid, and in a draft the form that changes it for this month only.
function LineModal({ run, line, components, editable, onClose, onSave }) {
  const { t } = useI18n()
  const money = useMoney()
  const [form, setForm] = useState(() => ({ base_salary: String(line.base_salary), note: line.note || '', amounts: Object.fromEntries(line.items.map((i) => [i.component_id, String(i.amount)])), dues: Object.fromEntries((line.dues || []).map((x) => [x.due_id, String(x.amount)])) }))
  const [preview, setPreview] = useState(line.calc)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const body = (f) => ({ base_salary: f.base_salary, note: f.note, items: Object.entries(f.amounts).map(([id, amount]) => ({ component_id: Number(id), amount })), dues: (line.dues || []).map((x) => ({ due_id: x.due_id, amount: f.dues[x.due_id] })) })
  const timer = useRef(null), first = useRef(true)
  useEffect(() => {
    if (!editable) return undefined
    if (first.current) { first.current = false; return undefined } // the stored result is shown until something is typed
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      api('/people/payroll/preview', { method: 'POST', body: JSON.stringify({ ...body(form), dues: undefined, effective_from: `${run.period}-01`, extra: (line.dues || []).map((x) => ({ name: x.label, kind: x.kind === 'advance' ? 'deduction' : 'reimbursement', amount: form.dues[x.due_id] })) }), quiet: true }).then((r) => setPreview(r.calc)).catch(() => {})
    }, 350)
    return () => clearTimeout(timer.current)
  }, [form]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (b) => { setBusy(true); setError(''); try { await onSave(b) } catch (e) { setError(e.message); setBusy(false) } }
  const shown = components.filter((c) => c.active || form.amounts[c.id])
  const group = (kind) => shown.filter((c) => c.kind === kind)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal pr-line-modal" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{line.name}</h2>
        <div className="small dim" style={{ marginBottom: 14 }}>{[line.employee_no, line.job_title, line.department].filter(Boolean).join(' · ')}</div>
        <div className={editable ? 'py-form' : ''}>
          {editable && (
            <div>
              <div className="small dim" style={{ marginBottom: 12 }}>{t('pr_adjust_d')}</div>
              <div className="field"><label>{t('py_basic')} (RWF)</label><input inputMode="numeric" value={form.base_salary} placeholder="0" onChange={(e) => setForm({ ...form, base_salary: e.target.value })} /></div>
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
              {(line.dues || []).length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <div className="stat-label" style={{ marginBottom: 6 }}>{t('pd_title')}</div>
                  <div className="pp-form">
                    {line.dues.map((x) => (
                      <div className="field" key={x.due_id}><label>{x.label} · {t(`pd_kind_${x.kind}`)}</label>
                        <input inputMode="numeric" value={form.dues[x.due_id] ?? ''} placeholder="0" onChange={(e) => setForm({ ...form, dues: { ...form.dues, [x.due_id]: e.target.value } })} />
                        <div className="small dim" style={{ marginTop: 3 }}>{t('pd_left_n').replace('{n}', money(x.left))}</div></div>
                    ))}
                  </div>
                </div>
              )}
              <div className="field"><label>{t('py_note')}</label><input value={form.note} maxLength={300} placeholder={t('pr_note_ph')} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
            </div>
          )}
          <div className={editable ? 'py-preview' : ''}><Breakdown calc={preview} /></div>
        </div>
        {error && <div className="error-text" style={{ marginTop: 8 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
          {editable && line.adjusted && <button className="btn ghost sm" disabled={busy} onClick={() => save({ reset: true })} style={{ marginRight: 'auto' }}>{t('pr_reset')}</button>}
          <button className="btn ghost sm" onClick={onClose}>{editable ? t('cancel') : t('pr_close')}</button>
          {editable && <button className="btn sm" disabled={busy} onClick={() => save(body(form))}>{t('pr_save_month')}</button>}
        </div>
      </div>
    </div>
  )
}
