import { useI18n } from '../../i18n.jsx'

// Payroll: what the payroll pages share. Amounts are whole francs, written the
// way the reader's language writes them.
export function useMoney() {
  const { lang } = useI18n()
  const f = new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 0 })
  return (n) => (n == null ? '—' : f.format(n))
}
export function useDay() {
  const { lang } = useI18n()
  return (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
}
// "2026-11" as "November 2026"
export function useMonth() {
  const { lang } = useI18n()
  return (p) => (p ? new Date(`${p}-01T00:00:00`).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' }) : '—')
}
// where a month of pay stands
export function RunStatus({ run }) {
  const { t } = useI18n()
  return <span className={`badge ${run.status === 'approved' ? 'green' : run.status === 'pending' ? 'amber' : ''}`}>{t(`pr_s_${run.status}`)}</span>
}
const rate = (n) => `${String(n).replace('.', ',')}`
export const pctText = (n, lang) => `${lang === 'fr' ? rate(n) + ' %' : n + '%'}`

// What a pay comes to, laid out like a payslip: what is earned, what is withheld,
// what is paid, and what the employer pays on top.
export function Breakdown({ calc }) {
  const { t, lang } = useI18n()
  const money = useMoney()
  const Line = ({ label, value, strong, minus, hint }) => (
    <div className={`py-line${strong ? ' strong' : ''}`}><span>{label}{hint && <small>{hint}</small>}</span><b>{minus && value ? '− ' : ''}{money(value)}</b></div>
  )
  const withheld = calc.contributions.filter((l) => l.employee > 0 || l.employee_rate > 0)
  const employer = calc.contributions.filter((l) => l.employer > 0 || l.employer_rate > 0)
  return (
    <div className="py-break">
      <div className="py-block">
        <h3>{t('py_earnings')}</h3>
        <Line label={t('py_basic')} value={calc.basic} />
        {calc.allowances.map((a, i) => <Line key={i} label={a.name} value={a.amount} hint={a.transport ? t('py_transport_tag') : ''} />)}
        <Line label={t('py_gross')} value={calc.gross} strong />
      </div>
      <div className="py-block">
        <h3>{t('py_withheld')}</h3>
        <Line label={t('py_c_paye')} value={calc.paye} minus />
        {withheld.map((l) => <Line key={l.key} label={t(`py_c_${l.key}`)} hint={pctText(l.employee_rate, lang)} value={l.employee} minus />)}
        <Line label={t('py_total_withheld')} value={calc.total_statutory} strong minus />
      </div>
      {(calc.deductions.length > 0 || calc.reimbursements.length > 0) && (
        <div className="py-block">
          <h3>{t('py_other')}</h3>
          <Line label={t('py_net_salary')} value={calc.net_salary} />
          {calc.deductions.map((a, i) => <Line key={`d${i}`} label={a.name} value={a.amount} minus />)}
          {calc.reimbursements.map((a, i) => <Line key={`r${i}`} label={a.name} value={a.amount} hint={t('py_not_taxed')} />)}
        </div>
      )}
      <div className={`py-net${calc.negative ? ' bad' : ''}`}><span>{t('py_net_pay')}</span><b>{money(calc.net_pay)} RWF</b></div>
      {calc.negative && <div className="error-text" style={{ marginTop: 6 }}>{t('py_negative')}</div>}
      <div className="py-block" style={{ marginTop: 14 }}>
        <h3>{t('py_employer')}</h3>
        {employer.map((l) => <Line key={l.key} label={t(`py_c_${l.key}`)} hint={pctText(l.employer_rate, lang)} value={l.employer} />)}
        <Line label={t('py_employer_total')} value={calc.employer_contributions} strong />
        <Line label={t('py_employer_cost')} value={calc.employer_cost} />
      </div>
    </div>
  )
}
