import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Everything the signed-in person has been asked to sign, whatever their role.
// The ones waiting for their signature come first.
export default function MyDocuments() {
  const { t, lang } = useI18n()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api('/documents/mine').then(setRows).catch((e) => setError(e.message)) }, [])
  const day = (d) => (d ? new Date(d).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '–')
  const state = (r) => (r.status === 'completed' ? ['green', t('doc_st_completed')]
    : r.status === 'declined' ? ['red', t('doc_st_declined')]
      : r.my_status === 'signed' ? ['blue', t('doc_my_signed')]
        : r.my_turn ? ['amber', t('doc_my_turn')] : ['gray', t('doc_my_waiting')])

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('my_documents')}</h1>
          <div className="dim small">{t('doc_my_intro')}</div>
        </div>
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="card">
        {!rows ? <div className="dim">{t('loading')}</div> : rows.length === 0 ? (
          <div className="doc-empty"><span><Icon name="file-text" size={22} /></span><strong>{t('doc_my_none')}</strong></div>
        ) : (
          <table>
            <thead><tr><th>{t('doc_col_document')}</th><th>{t('doc_col_from')}</th><th>{t('doc_col_sent')}</th><th>{t('status')}</th><th /></tr></thead>
            <tbody>
              {rows.map((r) => {
                const [tone, label] = state(r)
                return (
                  <tr key={r.token}>
                    <td><Link to={`/sign/${r.token}`} className="dash-job">{r.title}</Link></td>
                    <td className="dim">{r.created_by_name}</td>
                    <td className="dim">{day(r.sent_at)}</td>
                    <td><span className={`badge ${tone}`}>{label}</span></td>
                    <td style={{ textAlign: 'right' }}>
                      <Link className={`btn sm${r.my_turn ? '' : ' ghost'}`} to={`/sign/${r.token}`}>{r.my_turn ? t('doc_sign_now') : t('doc_open')}</Link>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
