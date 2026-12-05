import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { useMoney, useMonth, RunStatus } from './payrollCommon.jsx'

// The months of pay of the organisation, the latest first, and the button that starts one.
export default function PayrollRuns() {
  const { t } = useI18n()
  const money = useMoney()
  const month = useMonth()
  const navigate = useNavigate()
  const [runs, setRuns] = useState(null)
  const [error, setError] = useState('')
  const [form, setForm] = useState(null) // { period, pay_date }
  const [busy, setBusy] = useState(false)
  useEffect(() => { api('/people/payroll/runs').then((r) => setRuns(r.runs)).catch((e) => setError(e.message)) }, [])

  // the month to offer: the one after the latest payroll, or this month
  const next = () => {
    const now = new Date()
    let y = now.getFullYear(), m = now.getMonth() + 1
    if (runs?.length) { [y, m] = runs[0].period.split('-').map(Number); m += 1; if (m > 12) { m = 1; y += 1 } }
    return `${y}-${String(m).padStart(2, '0')}`
  }
  const start = async (e) => {
    e.preventDefault()
    setBusy(true); setError('')
    try { const r = await api.post('/people/payroll/runs', form); navigate(`/people/payroll/runs/${r.run.id}`) } catch (err) { setError(err.message); setBusy(false) }
  }
  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="pp-section-head">
        <h2>{t('pr_months')}</h2>
        <button className="btn sm" onClick={() => { setError(''); setForm({ period: next(), pay_date: '' }) }}><Icon name="plus" size={13} /> {t('pr_start')}</button>
      </div>
      {error && !form && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
      {!runs ? <div className="dim">{t('loading')}</div> : runs.length === 0 ? <div className="small dim">{t('pr_none')}</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="py-table">
            <thead><tr><th>{t('pr_month')}</th><th>{t('pr_status')}</th><th className="num">{t('py_st_people')}</th><th className="num">{t('py_gross')}</th><th className="num">{t('py_net_pay')}</th><th className="num">{t('py_employer_cost')}</th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/people/payroll/runs/${r.id}`}><strong>{month(r.period)}</strong></Link></td>
                  <td><RunStatus run={r} /></td>
                  <td className="num">{r.totals.people ?? 0}</td>
                  <td className="num">{money(r.totals.gross)}</td>
                  <td className="num"><strong>{money(r.totals.net_pay)}</strong></td>
                  <td className="num">{money(r.totals.employer_cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && (
        <div className="modal-backdrop" onClick={() => setForm(null)}>
          <form className="card modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()} onSubmit={start}>
            <h2 style={{ marginTop: 0 }}>{t('pr_start')}</h2>
            <div className="small dim" style={{ marginBottom: 14 }}>{t('pr_start_d')}</div>
            <div className="field"><label htmlFor="pr-period">{t('pr_month')}</label><input id="pr-period" type="month" required value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })} /></div>
            <div className="field"><label htmlFor="pr-date">{t('pr_pay_date')} <span className="dim">({t('pr_optional')})</span></label><input id="pr-date" type="date" value={form.pay_date} onChange={(e) => setForm({ ...form, pay_date: e.target.value })} /></div>
            {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn ghost sm" onClick={() => setForm(null)}>{t('cancel')}</button>
              <button className="btn sm" disabled={busy || !form.period}>{t('pr_start_go')}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
