import { useEffect, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { useMoney, useDay, useMonth } from './payrollCommon.jsx'

// My payslips: the employee's own payslips of the months that were approved.
export default function MyPayslips() {
  const { t, lang } = useI18n()
  const money = useMoney()
  const day = useDay()
  const month = useMonth()
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api('/people/payslips').then((r) => setList(r.payslips)).catch((e) => setError(e.message)) }, [])
  if (error && !list) return <div className="card muted-note">{error}</div>
  if (!list) return <div className="dim">{t('loading')}</div>
  return (
    <>
      <div className="page-head"><div><h1>{t('my_payslips')}</h1><div className="small dim">{t('ps_intro')}</div></div></div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      <div className="card">
        {list.length === 0 ? <div className="dim">{t('ps_none')}</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="py-table">
              <thead><tr><th>{t('pr_month')}</th><th>{t('pr_pay_date')}</th><th className="num">{t('py_gross')}</th><th className="num">{t('py_withheld')}</th><th className="num">{t('py_net_pay')}</th><th /></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id}>
                    <td><strong>{month(p.period)}</strong></td>
                    <td>{day(p.pay_date)}</td>
                    <td className="num">{money(p.gross)}</td>
                    <td className="num">{money(p.withheld)}</td>
                    <td className="num"><strong>{money(p.net_pay)}</strong> <small className="dim">RWF</small></td>
                    <td className="num"><button className="btn ghost sm" onClick={() => { setError(''); downloadFile(`/people/payslips/${p.id}/pdf?lang=${lang}`, `Payslip ${p.period}.pdf`).catch((e) => setError(e.message)) }}><Icon name="download" size={14} /> {t('ps_download')}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}
