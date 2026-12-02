import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// Documents home for people who send documents for signature:
//   quick actions  ->  what is waiting for my own signature  ->  documents / templates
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
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'templates' ? 'templates' : 'documents'
  const [rows, setRows] = useState(null)
  const [templates, setTemplates] = useState(null)
  const [mine, setMine] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false) // opened by address without the right to send documents
  const [scope, setScope] = useState('full') // 'recruitment': only offers and contracts, sent from Careers
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [sender, setSender] = useState('')
  const input = useRef(null)
  const purpose = useRef({ kind: 'send' }) // what the chosen file is for

  const load = () => {
    api('/documents').then(setRows).catch((e) => { if (e.status === 403) setDenied(true); else setError(e.message) })
    api('/documents/templates').then(setTemplates).catch(() => setTemplates([]))
    api('/documents/mine').then((m) => setMine(m.filter((x) => x.my_turn))).catch(() => {})
    api('/documents/status').then((s) => setScope(s?.scope === 'recruitment' ? 'recruitment' : 'full')).catch(() => {})
  }
  useEffect(load, [])

  const pick = (p) => { purpose.current = p; setError(''); input.current?.click() }
  async function onFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!/\.(pdf|docx?|xlsx?)$/i.test(file.name) && file.type !== 'application/pdf') return setError(t('doc_only_pdf'))
    if (file.size > MAX) return setError(t('doc_too_big'))
    setBusy(true)
    try {
      const data = await readFile(file)
      const p = purpose.current
      if (p.kind === 'use') {
        const r = await api.post(`/documents/templates/${p.id}/use`, { file: data, file_name: file.name })
        navigate(`/documents/${r.id}`)
      } else {
        const r = await api.post('/documents', { file: data, file_name: file.name, template: p.kind === 'template' })
        navigate(`/documents/${r.id}${p.kind === 'self' ? '?self=1' : ''}`)
      }
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const startFromTemplate = async (id) => {
    setBusy(true); setError('')
    try { const r = await api.post(`/documents/templates/${id}/use`, {}); navigate(`/documents/${r.id}`) }
    catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const removeTemplate = async (tp) => {
    if (!(await confirm(t('doc_tpl_delete_body'), { title: t('doc_tpl_delete_title').replace('{name}', tp.title), confirmText: t('delete') }))) return
    try { await api(`/documents/${tp.id}`, { method: 'DELETE' }); load() } catch (err) { setError(err.message) }
  }

  const senders = useMemo(() => [...new Set((rows || []).map((r) => r.created_by_name).filter(Boolean))].sort(), [rows])
  const needle = q.trim().toLowerCase()
  const shown = (rows || []).filter((r) => (!status || r.status === status) && (!sender || r.created_by_name === sender)
    && (!needle || `${r.title} ${r.people || ''}`.toLowerCase().includes(needle)))
  const count = (s) => (rows || []).filter((r) => r.status === s).length
  const day = (d) => (d ? new Date(d).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '–')
  const go = (v) => setParams(v === 'templates' ? { view: 'templates' } : {})

  if (denied) {
    return (
      <>
        <div className="page-head"><h1>{t('documents')}</h1></div>
        <div className="card doc-empty">
          <span><Icon name="lock" size={22} /></span>
          <strong>{t('doc_no_access')}</strong>
          <p className="dim small">{t('doc_no_access_hint')}</p>
          <Link className="btn ghost sm" to="/my/documents" style={{ marginTop: 12 }}>{t('my_documents')}</Link>
        </div>
      </>
    )
  }

  return (
    <>
      <input ref={input} type="file" accept="application/pdf,.pdf,.doc,.docx,.xls,.xlsx" hidden onChange={onFile} />
      <div className="page-head">
        <div>
          <h1>{t('documents')}</h1>
          <div className="dim small">{t('doc_intro')}</div>
        </div>
      </div>

      {scope === 'recruitment' && <div className="card muted-note" style={{ marginBottom: 12 }}>{t('doc_recruitment_only')}</div>}
      <div className="doc-actions" style={scope === 'recruitment' ? { display: 'none' } : undefined}>
        <button type="button" className="card doc-action" disabled={busy} onClick={() => pick({ kind: 'send' })}>
          <span><Icon name="send" size={20} /></span><strong>{t('doc_act_send')}</strong><small>{t('doc_act_send_d')}</small>
        </button>
        <button type="button" className="card doc-action" disabled={busy} onClick={() => pick({ kind: 'self' })}>
          <span><Icon name="edit" size={20} /></span><strong>{t('doc_act_self')}</strong><small>{t('doc_act_self_d')}</small>
        </button>
        <button type="button" className="card doc-action" disabled={busy} onClick={() => go('templates')}>
          <span><Icon name="copy" size={20} /></span><strong>{t('doc_act_template')}</strong><small>{t('doc_act_template_d')}</small>
        </button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 12 }}>{error}</div>}

      {mine.length > 0 && (
        <section className="doc-todo">
          <h2 className="dash-title">{t('doc_todo')} <span className="dash-count">{mine.length}</span></h2>
          <div className="doc-todo-grid">
            {mine.map((m) => (
              <Link key={m.token} to={`/sign/${m.token}`} className="card doc-todo-card">
                <span className="doc-todo-tag">{t('doc_my_turn')}</span>
                <strong>{m.title}</strong>
                <small>{t('doc_col_from')}: {m.created_by_name}</small>
                <span className="btn sm">{t('doc_sign_now')}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button className={view === 'documents' ? 'active' : ''} onClick={() => go('documents')}>{t('documents')} ({rows?.length || 0})</button>
        <button className={view === 'templates' ? 'active' : ''} onClick={() => go('templates')}>{t('doc_templates')} ({templates?.length || 0})</button>
      </div>

      {view === 'documents' ? (
        <>
          <div className="doc-filters">
            <div className="input-icon"><Icon name="search" size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('doc_search')} aria-label={t('doc_search')} /></div>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t('status')}>
              <option value="">{t('doc_all')} ({rows?.length || 0})</option>
              {['draft', 'sent', 'completed', 'declined', 'cancelled'].map((s) => <option key={s} value={s}>{t(`doc_st_${s}`)} ({count(s)})</option>)}
            </select>
            {senders.length > 1 && (
              <select value={sender} onChange={(e) => setSender(e.target.value)} aria-label={t('doc_sender')}>
                <option value="">{t('doc_any_sender')}</option>
                {senders.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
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
      ) : (
        <>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap' }}>
            <div className="dim small" style={{ maxWidth: 640 }}>{t('doc_tpl_intro')}</div>
            <button className="btn" disabled={busy} onClick={() => pick({ kind: 'template' })}><Icon name="plus" size={15} /> {t('doc_tpl_new')}</button>
          </div>
          <div className="card">
            {!templates ? <div className="dim">{t('loading')}</div> : templates.length === 0 ? (
              <div className="doc-empty">
                <span><Icon name="copy" size={22} /></span>
                <strong>{t('doc_tpl_none')}</strong>
                <p className="dim small">{t('doc_tpl_none_hint')}</p>
              </div>
            ) : (
              <table>
                <thead><tr><th>{t('doc_tpl_name')}</th><th>{t('doc_signers')}</th><th>{t('doc_tpl_used')}</th><th /></tr></thead>
                <tbody>
                  {templates.map((tp) => (
                    <tr key={tp.id}>
                      <td><Link to={`/documents/${tp.id}`} className="dash-job">{tp.title}</Link><div className="small dim">{tp.file_name} · {t('doc_pages').replace('{n}', tp.page_count)}</div></td>
                      <td>{tp.signers} · <span className="dim">{t('doc_tpl_fields_n').replace('{n}', tp.fields)}</span></td>
                      <td className="dim">{tp.used}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {scope !== 'recruitment' && <><button className="btn sm" disabled={busy} onClick={() => startFromTemplate(tp.id)}>{t('doc_tpl_use')}</button>{' '}
                        <button className="btn ghost sm" disabled={busy} title={t('doc_tpl_use_new_d')} onClick={() => pick({ kind: 'use', id: tp.id })}><Icon name="upload" size={13} /> {t('doc_tpl_use_new')}</button>{' '}</>}
                        <Link className="btn ghost sm" to={`/documents/${tp.id}`}>{t('edit')}</Link>{' '}
                        <button className="btn ghost sm" aria-label={t('delete')} onClick={() => removeTemplate(tp)}><Icon name="trash" size={13} /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </>
  )
}
