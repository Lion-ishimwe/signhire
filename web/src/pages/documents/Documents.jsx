import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Documents sent for signature: the sender's list, and uploading a new PDF.
export const DOC_STATUS = { draft: 'gray', sent: 'amber', completed: 'green', declined: 'red', cancelled: 'gray' }
const MAX = 5 * 1024 * 1024

const readFile = (file) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(new Error('The file could not be read'))
  r.readAsDataURL(file)
})

export default function Documents() {
  const { t, lang } = useI18n()
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState('')
  const input = useRef(null)

  useEffect(() => { api('/documents').then(setRows).catch((e) => setError(e.message)) }, [])

  async function upload(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return setError(t('doc_only_pdf'))
    if (file.size > MAX) return setError(t('doc_too_big'))
    setBusy(true)
    try {
      const r = await api.post('/documents', { file: await readFile(file), file_name: file.name })
      navigate(`/documents/${r.id}`)
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  const shown = (rows || []).filter((r) => !filter || r.status === filter)
  const count = (s) => (rows || []).filter((r) => r.status === s).length
  const day = (d) => (d ? new Date(d).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '–')

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('documents')}</h1>
          <div className="dim small">{t('doc_intro')}</div>
        </div>
        <div className="row">
          <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={upload} />
          <button className="btn" disabled={busy} onClick={() => input.current?.click()}>
            <Icon name="upload" size={15} /> {busy ? '…' : t('doc_new')}
          </button>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 12 }}>{error}</div>}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button className={!filter ? 'active' : ''} onClick={() => setFilter('')}>{t('doc_all')} ({rows?.length || 0})</button>
        {['draft', 'sent', 'completed', 'declined'].map((s) => (
          <button key={s} className={filter === s ? 'active' : ''} onClick={() => setFilter(s)}>{t(`doc_st_${s}`)} ({count(s)})</button>
        ))}
      </div>

      <div className="card">
        {!rows ? <div className="dim">{t('loading')}</div> : shown.length === 0 ? (
          <div className="doc-empty">
            <span><Icon name="file-text" size={22} /></span>
            <strong>{rows.length ? t('doc_none_filter') : t('doc_none')}</strong>
            {!rows.length && <p className="dim small">{t('doc_none_hint')}</p>}
          </div>
        ) : (
          <table>
            <thead><tr><th>{t('doc_col_document')}</th><th>{t('doc_col_progress')}</th><th>{t('status')}</th><th>{t('doc_col_sent')}</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/documents/${r.id}`} className="dash-job">{r.title}</Link><div className="small dim">{r.created_by_name}</div></td>
                  <td>
                    {r.signers ? (
                      <div className="doc-progress">
                        <div className="dash-track"><div style={{ width: `${(r.signed / r.signers) * 100}%` }} /></div>
                        <span>{r.signed}/{r.signers}</span>
                      </div>
                    ) : <span className="dim small">{t('doc_no_signers')}</span>}
                  </td>
                  <td><span className={`badge ${DOC_STATUS[r.status]}`}>{t(`doc_st_${r.status}`)}</span></td>
                  <td className="dim">{day(r.sent_at)}</td>
                  <td style={{ textAlign: 'right' }}><Link className="btn ghost sm" to={`/documents/${r.id}`}>{r.status === 'draft' ? t('doc_continue') : t('doc_open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
