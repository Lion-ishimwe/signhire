import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom'
import { api, auth } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import PdfPages from '../../components/PdfPages.jsx'
import { DOC_STATUS } from './Documents.jsx'

// One document. As a draft: choose the signers and their order, place their
// fields on the pages, send. Once sent: who has signed, the history, reminders,
// cancelling, and the signed PDF when everyone is done.
const API = import.meta.env.VITE_API_URL || ''
export const SIGNER_COLORS = ['#0055FF', '#0AA77D', '#B45BD6', '#D9860B', '#D6457A', '#0E8FB0', '#6B7699', '#8A6D3B']
const TYPES = ['signature', 'initials', 'name', 'date', 'text']
// what a text field can be filled in with by the sender (offers write these for you)
const FILLS = ['candidate_name', 'position', 'salary', 'start_date', 'company_name']
const TYPE_ICON = { signature: 'edit', initials: 'award', name: 'guest', date: 'calendar', text: 'file-text' }
// default size of a new field, as a fraction of the page
const SIZE = { signature: [0.26, 0.06], initials: [0.1, 0.05], name: [0.24, 0.032], date: [0.16, 0.032], text: [0.26, 0.032] }
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
let nextKey = 1

function Field({ f, color, label, selected, editable, onSelect, onChange, onRemove }) {
  const start = useRef(null)
  const drag = (mode) => (e) => {
    if (!editable) return
    e.preventDefault(); e.stopPropagation(); onSelect()
    const layer = e.currentTarget.closest('.pdf-layer').getBoundingClientRect()
    start.current = { mode, px: e.clientX, py: e.clientY, f: { ...f }, lw: layer.width, lh: layer.height }
    const move = (ev) => {
      const s = start.current
      const dx = (ev.clientX - s.px) / s.lw, dy = (ev.clientY - s.py) / s.lh
      if (s.mode === 'move') onChange({ x: clamp(s.f.x + dx, 0, 1 - s.f.w), y: clamp(s.f.y + dy, 0, 1 - s.f.h) })
      else onChange({ w: clamp(s.f.w + dx, 0.04, 1 - s.f.x), h: clamp(s.f.h + dy, 0.018, 1 - s.f.y) })
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  return (
    <div className={`doc-field${selected ? ' selected' : ''}${editable ? ' editable' : ''}`}
      style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%`, width: `${f.w * 100}%`, height: `${f.h * 100}%`, '--c': color }}
      onPointerDown={drag('move')}>
      <span className="doc-field-label"><Icon name={TYPE_ICON[f.type]} size={11} /> {label}</span>
      {editable && selected && <button type="button" className="doc-field-x" aria-label="Remove" onPointerDown={(e) => e.stopPropagation()} onClick={onRemove}><Icon name="x" size={11} /></button>}
      {editable && <span className="doc-field-grip" onPointerDown={drag('size')} />}
    </div>
  )
}

export default function DocumentEditor() {
  const { id } = useParams()
  const { t, lang } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [doc, setDoc] = useState(null)
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [signers, setSigners] = useState([])
  const [fields, setFields] = useState([])
  const [who, setWho] = useState(0)        // signer the next field is for
  const [armed, setArmed] = useState(null) // field type waiting to be placed
  const [sel, setSel] = useState(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [dirty, setDirty] = useState(false)
  const [params] = useSearchParams()
  const self = params.get('self') === '1' // "Sign myself": I am the only signer and sign straight after
  const [menu, setMenu] = useState(false)
  const menuRef = useRef(null)
  useEffect(() => {
    if (!menu) return
    const out = (e) => { if (!menuRef.current?.contains(e.target)) setMenu(false) }
    const esc = (e) => { if (e.key === 'Escape') setMenu(false) }
    document.addEventListener('mousedown', out); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc) }
  }, [menu])
  const [fixing, setFixing] = useState(null) // a signer being corrected after sending: { id, name, email }

  const load = () => api(`/documents/${id}`).then((d) => {
    setDoc(d); setTitle(d.title); setMessage(d.message || '')
    let list = d.signers.map((s) => ({ key: nextKey++, id: s.id, name: s.name, email: s.email, role: s.role || '', level: s.level }))
    const mine = self && d.status === 'draft' && !d.is_template && list.length === 0
    if (mine) list = [{ key: nextKey++, name: auth.user?.name || '', email: auth.user?.email || '', role: '', level: 1 }]
    setSigners(list)
    setFields(d.fields.map((f) => ({ key: nextKey++, signer: list.findIndex((s) => s.id === f.signer_id), type: f.type, page: f.page, x: f.x, y: f.y, w: f.w, h: f.h, required: f.required, label: f.label || '', fill: f.fill || null, value: f.value || '' })))
    setDirty(mine)
  }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  const draft = doc?.status === 'draft'
  const isTpl = !!doc?.is_template
  const headers = useMemo(() => ({ Authorization: `Bearer ${auth.token}` }), [])
  const touch = () => { setDirty(true); setNote('') }

  // ---- signers
  const addSigner = () => { setSigners((s) => [...s, { key: nextKey++, name: '', email: '', role: '', level: (s.length ? Math.max(...s.map((x) => Number(x.level) || 1)) : 0) + 1 }]); setWho(signers.length); touch() }
  const setSigner = (i, patch) => { setSigners((s) => s.map((x, k) => (k === i ? { ...x, ...patch } : x))); touch() }
  const removeSigner = (i) => {
    setSigners((s) => s.filter((_, k) => k !== i))
    setFields((fs) => fs.filter((f) => f.signer !== i).map((f) => (f.signer > i ? { ...f, signer: f.signer - 1 } : f)))
    setWho(0); touch()
  }

  // ---- fields
  const place = (page, at) => {
    if (!draft || !armed || !signers[who]) return
    const [w, h] = SIZE[armed]
    const f = { key: nextKey++, signer: who, type: armed, page, x: clamp(at.x - w / 2, 0, 1 - w), y: clamp(at.y - h / 2, 0, 1 - h), w, h, required: true, label: '' }
    setFields((fs) => [...fs, f]); setSel(f.key); setArmed(null); touch()
  }
  const patchField = (key, patch) => { setFields((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f))); touch() }
  const selected = fields.find((f) => f.key === sel)

  const payload = () => ({ title, message, signers: signers.map((s) => ({ name: s.name, email: s.email, role: s.role, level: s.level })), fields: fields.map(({ key, ...f }) => f) }) // eslint-disable-line no-unused-vars
  async function save(quiet) {
    setBusy('save'); setError('')
    try { await api.put(`/documents/${id}`, payload()); setDirty(false); if (!quiet) setNote(t('doc_saved')); return true }
    catch (e) { setError(e.message); return false } finally { setBusy('') }
  }
  async function send() {
    if (!(await save(true))) return
    if (!self && !(await confirm(t('doc_send_body').replace('{n}', signers.length), { title: t('doc_send_title'), confirmText: t('doc_send'), danger: false }))) return
    setBusy('send')
    try {
      await api.post(`/documents/${id}/send`)
      if (self) {
        const mineNow = (await api('/documents/mine')).find((m) => m.id === Number(id) && m.my_turn)
        if (mineNow) return navigate(`/sign/${mineNow.token}`)
      }
      await load(); setNote(t('doc_sent_note'))
    } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const act = async (name, fn, ask) => {
    if (ask && !(await confirm(ask.body, ask))) return
    setBusy(name); setError(''); setNote('')
    try { await fn() } catch (e) { setError(e.message) } finally { setBusy('') }
  }
  const download = async (kind) => {
    const r = await fetch(`${API}/api/documents/${id}/${kind}`, { headers })
    if (!r.ok) throw new Error(t('doc_download_failed'))
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await r.blob()); a.download = `${title}${kind === 'signed' ? '-signed' : ''}.pdf`; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }

  if (error && !doc) return <div className="error-text">{error}</div>
  if (!doc) return <div className="dim">{t('loading')}</div>

  const when = (d) => (d ? new Date(d).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
  const levels = [...new Set(doc.signers.map((s) => s.level))].sort((a, b) => a - b)
  const fieldLabel = (f) => { if (f.fill) return f.value || t(`doc_fill_${f.fill}`); const who = signers[f.signer]?.name?.split(' ')[0] || signers[f.signer]?.role; return `${t(`doc_f_${f.type}`)}${who ? ` · ${who}` : ''}` }

  return (
    <div className="doc-editor">
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <button className="btn ghost sm" onClick={() => navigate(isTpl ? '/documents?view=templates' : '/documents')}>← {isTpl ? t('doc_templates') : t('documents')}</button>
          <h1 style={{ marginTop: 6 }}>{draft ? (title || t('doc_untitled')) : doc.title} <span className={`badge ${isTpl ? 'blue' : DOC_STATUS[doc.status]}`} style={{ verticalAlign: 'middle' }}>{isTpl ? t('doc_template') : t(`doc_st_${doc.status}`)}</span></h1>
          <div className="small dim">{doc.file_name} · {t('doc_pages').replace('{n}', doc.page_count)}</div>
          {doc.offer && <div className="small" style={{ marginTop: 4 }}><Icon name="briefcase" size={13} /> {t('doc_offer_for')} <Link to={doc.offer.job_id ? `/careers/positions/${doc.offer.job_id}` : '/careers'}>{doc.offer.applicant_name}{doc.offer.job_title ? ` · ${doc.offer.job_title}` : ''}</Link></div>}
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {isTpl && <button className="btn ghost" disabled={busy === 'save' || !dirty} onClick={() => save()}>{busy === 'save' ? '…' : t('doc_tpl_save')}</button>}
          {isTpl && <button className="btn" disabled={!!busy} onClick={() => act('use', async () => { if (dirty && !(await save(true))) return; const r = await api.post(`/documents/templates/${id}/use`, {}); navigate(`/documents/${r.id}`) })}><Icon name="copy" size={15} /> {t('doc_tpl_use')}</button>}
          {/* everything that is not the main action sits in the three-dots menu */}
          <div className="kebab-wrap" ref={menuRef}>
            <button type="button" className="kebab doc-kebab" aria-label={t('actions')} title={t('actions')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>⋮</button>
            {menu && (
              <div className="kebab-menu" role="menu" style={{ minWidth: 230 }} onClick={() => setMenu(false)}>
                {doc.status === 'completed' && <button onClick={() => act('dl', () => download('signed'))}><Icon name="download" size={14} /> {t('doc_download_signed')}</button>}
                {!draft && <button onClick={() => act('dl', () => download('file'))}><Icon name="file-text" size={14} /> {t('doc_download_original_full')}</button>}
                {doc.status === 'sent' && <button disabled={!!busy} onClick={() => act('remind', async () => { const r = await api.post(`/documents/${id}/remind`); setNote(r.reminded ? t('doc_reminded').replace('{n}', r.reminded) : t('doc_reminded_none')) })}><Icon name="bell" size={14} /> {t('doc_remind')}</button>}
                {!isTpl && (signers.length > 0 || doc.signers.length > 0) && <button disabled={!!busy} onClick={() => act('tpl', async () => { if (draft && dirty && !(await save(true))) return; const r = await api.post(`/documents/${id}/template`, {}); navigate(`/documents/${r.id}`) })}><Icon name="copy" size={14} /> {t('doc_save_as_template')}</button>}
                {(doc.status === 'sent' || ['draft', 'declined', 'cancelled'].includes(doc.status)) && <div className="sep" />}
                {doc.status === 'sent' && <button className="danger" disabled={!!busy} onClick={() => act('cancel', async () => { await api.post(`/documents/${id}/cancel`); await load() }, { title: t('doc_cancel_title'), body: t('doc_cancel_body'), confirmText: t('doc_cancel'), danger: true })}><Icon name="x-circle" size={14} /> {t('doc_cancel')}</button>}
                {['draft', 'declined', 'cancelled'].includes(doc.status) && <button className="danger" disabled={!!busy} onClick={() => act('del', async () => { await api(`/documents/${id}`, { method: 'DELETE' }); navigate(isTpl ? '/documents?view=templates' : '/documents') }, { title: t('doc_delete_title'), body: t('doc_delete_body'), confirmText: t('delete'), danger: true })}><Icon name="trash" size={14} /> {t('delete')}</button>}
              </div>
            )}
          </div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {note && <div className="doc-note"><Icon name="check-circle" size={15} /> {note}</div>}

      <div className="doc-layout">
        <div className={`doc-canvas${armed ? ' placing' : ''}`}>
          {draft && armed && <div className="doc-placing-tip">{t('doc_click_to_place').replace('{type}', t(`doc_f_${armed}`)).replace('{name}', signers[who]?.name || t('doc_signer_n').replace('{n}', who + 1))}</div>}
          <PdfPages url={`${API}/api/documents/${id}/file`} headers={headers} onPageClick={draft ? place : undefined}
            renderLayer={(page) => fields.filter((f) => f.page === page).map((f) => (
              <Field key={f.key} f={f} color={SIGNER_COLORS[f.signer % SIGNER_COLORS.length]} label={fieldLabel(f)} editable={draft} selected={sel === f.key}
                onSelect={() => setSel(f.key)} onChange={(p) => patchField(f.key, p)} onRemove={() => { setFields((fs) => fs.filter((x) => x.key !== f.key)); setSel(null); touch() }} />
            ))} />
        </div>

        <aside className="doc-side">
          {draft ? (
            <>
              <div className="card">
                <div className="field"><label>{t('doc_title')}</label><input value={title} maxLength={190} onChange={(e) => { setTitle(e.target.value); touch() }} /></div>
                <div className="field" style={{ marginBottom: 0 }}><label>{t('doc_message')}</label><textarea rows={3} value={message} maxLength={2000} placeholder={t('doc_message_ph')} onChange={(e) => { setMessage(e.target.value); touch() }} /></div>
              </div>

              <div className="card">
                <h2 className="dash-card-title">1. {t('doc_signers')}</h2>
                <div className="small dim" style={{ marginBottom: 10 }}>{isTpl ? t('doc_tpl_signers_hint') : t('doc_signers_hint')}</div>
                {signers.map((s, i) => (
                  <div key={s.key} className={`doc-signer${who === i ? ' on' : ''}`} style={{ '--c': SIGNER_COLORS[i % SIGNER_COLORS.length] }} onClick={() => setWho(i)}>
                    <div className="doc-signer-top">
                      <span className="doc-dot" />
                      <input className="doc-level" type="number" min={1} max={20} value={s.level} aria-label={t('doc_level')} title={t('doc_level')} onChange={(e) => setSigner(i, { level: e.target.value })} />
                      {isTpl || s.role
                        ? <input value={s.role} placeholder={t('doc_role_ph')} maxLength={80} aria-label={t('doc_role')} onChange={(e) => setSigner(i, { role: e.target.value })} />
                        : <input value={s.name} placeholder={t('doc_signer_name')} maxLength={120} onChange={(e) => setSigner(i, { name: e.target.value })} />}
                      <button type="button" className="doc-icon-btn" aria-label={t('delete')} onClick={(e) => { e.stopPropagation(); removeSigner(i) }}><Icon name="trash" size={14} /></button>
                    </div>
                    {(isTpl || s.role) && <input value={s.name} placeholder={isTpl ? t('doc_tpl_name_opt') : t('doc_signer_name')} maxLength={120} onChange={(e) => setSigner(i, { name: e.target.value })} />}
                    <input type="email" value={s.email} placeholder={isTpl ? t('doc_tpl_email_opt') : t('doc_signer_email')} maxLength={190} onChange={(e) => setSigner(i, { email: e.target.value })} />
                  </div>
                ))}
                <button type="button" className="btn ghost sm" onClick={addSigner}><Icon name="plus" size={14} /> {t('doc_add_signer')}</button>
              </div>

              <div className="card">
                <h2 className="dash-card-title">2. {t('doc_fields')}</h2>
                {signers.length === 0 ? <div className="muted-note">{t('doc_fields_need_signer')}</div> : (
                  <>
                    <div className="small dim" style={{ marginBottom: 10 }}>{t('doc_fields_hint').replace('{name}', signers[who]?.name || signers[who]?.role || t('doc_signer_n').replace('{n}', who + 1))}</div>
                    <div className="doc-palette" style={{ '--c': SIGNER_COLORS[who % SIGNER_COLORS.length] }}>
                      {TYPES.map((ty) => (
                        <button key={ty} type="button" className={armed === ty ? 'on' : ''} onClick={() => setArmed(armed === ty ? null : ty)}>
                          <Icon name={TYPE_ICON[ty]} size={14} /> {t(`doc_f_${ty}`)}
                        </button>
                      ))}
                    </div>
                    {selected && (
                      <div className="doc-selected">
                        <strong>{t(`doc_f_${selected.type}`)}</strong> · {t('doc_page_n').replace('{n}', selected.page)}
                        <select value={selected.signer} onChange={(e) => patchField(selected.key, { signer: Number(e.target.value) })} aria-label={t('doc_signers')}>
                          {signers.map((s, i) => <option key={s.key} value={i}>{s.name || s.role || t('doc_signer_n').replace('{n}', i + 1)}</option>)}
                        </select>
                        {selected.type === 'text' && (
                          <select value={selected.fill || ''} aria-label={t('doc_fill_label')} onChange={(e) => patchField(selected.key, { fill: e.target.value || null })}>
                            <option value="">{t('doc_fill_signer')}</option>
                            {FILLS.map((k) => <option key={k} value={k}>{t('doc_fill_us')}: {t(`doc_fill_${k}`)}</option>)}
                          </select>
                        )}
                        {selected.type === 'text' && !selected.fill && <input value={selected.label} maxLength={80} placeholder={t('doc_field_label')} onChange={(e) => patchField(selected.key, { label: e.target.value })} />}
                        {selected.type === 'text' && selected.fill && !isTpl && <input value={selected.value} maxLength={300} placeholder={t(`doc_fill_${selected.fill}`)} aria-label={t(`doc_fill_${selected.fill}`)} onChange={(e) => patchField(selected.key, { value: e.target.value })} />}
                        {selected.type === 'text' && selected.fill && <div className="small dim">{t(isTpl ? 'doc_fill_hint_tpl' : 'doc_fill_hint')}</div>}
                        {((selected.type === 'text' && !selected.fill) || selected.type === 'initials') && (
                          <label className="doc-check"><input type="checkbox" checked={selected.required} onChange={(e) => patchField(selected.key, { required: e.target.checked })} /> {t('doc_required')}</label>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              {!isTpl && (
                <div className="card doc-finish">
                  <h2 className="dash-card-title">3. {self ? t('doc_continue_sign') : t('doc_send')}</h2>
                  <div className="small dim" style={{ marginBottom: 12 }}>{self ? t('doc_finish_self_hint') : t('doc_finish_hint')}</div>
                  <button className="btn doc-finish-main" disabled={!!busy} onClick={send}>
                    <Icon name={self ? 'edit' : 'send'} size={15} /> {busy === 'send' ? '…' : self ? t('doc_continue_sign') : t('doc_send')}
                  </button>
                  <button className="btn ghost doc-finish-main" disabled={busy === 'save' || !dirty} onClick={() => save()}>{busy === 'save' ? '…' : t('doc_save')}</button>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="card">
                <h2 className="dash-card-title">{t('doc_signers')}</h2>
                {levels.map((lv) => (
                  <div key={lv} className="doc-level-block">
                    <div className={`doc-level-head${doc.current_level === lv ? ' now' : ''}`}>{t('doc_level_n').replace('{n}', lv)}{doc.current_level === lv ? ` · ${t('doc_signing_now')}` : ''}</div>
                    {doc.signers.filter((s) => s.level === lv).map((s) => (
                      <div key={s.id} className="doc-person">
                        <span className={`doc-state ${s.status}`}><Icon name={s.status === 'signed' ? 'check' : s.status === 'declined' ? 'x' : 'clock'} size={12} /></span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <strong>{s.name}</strong>
                          <div className="small dim">{s.email}</div>
                          {s.status === 'declined' && <div className="small" style={{ color: 'var(--error)' }}>{s.decline_reason}</div>}
                          {fixing?.id === s.id && (
                            <form className="doc-fix" onSubmit={(e) => { e.preventDefault(); act('fix', async () => { const r = await api.put(`/documents/${id}/signers/${s.id}`, { name: fixing.name, email: fixing.email }); setFixing(null); await load(); setNote(r.invited ? t('doc_fixed_invited') : t('doc_fixed')) }) }}>
                              <input value={fixing.name} maxLength={120} placeholder={t('doc_signer_name')} onChange={(e) => setFixing({ ...fixing, name: e.target.value })} required />
                              <input type="email" value={fixing.email} maxLength={190} placeholder={t('doc_signer_email')} onChange={(e) => setFixing({ ...fixing, email: e.target.value })} required />
                              <div className="row"><button className="btn sm" disabled={busy === 'fix'}>{t('save')}</button><button type="button" className="btn ghost sm" onClick={() => setFixing(null)}>{t('cancel')}</button></div>
                            </form>
                          )}
                        </div>
                        {doc.status === 'sent' && s.status !== 'signed' && fixing?.id !== s.id && (
                          <button type="button" className="doc-icon-btn" title={t('doc_fix')} aria-label={t('doc_fix')} onClick={() => setFixing({ id: s.id, name: s.name, email: s.email })}><Icon name="edit" size={13} /></button>
                        )}
                        <span className="small dim" style={{ whiteSpace: 'nowrap' }}>
                          {s.status === 'signed' ? when(s.signed_at) : s.status === 'declined' ? t('doc_p_declined') : s.status === 'notified' ? (s.viewed_at ? t('doc_p_viewed') : t('doc_p_invited')) : t('doc_p_waiting')}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
              <div className="card">
                <h2 className="dash-card-title">{t('doc_history')}</h2>
                <ul className="dash-list">
                  {doc.events.map((e, i) => (
                    <li key={i}><i className="dash-bullet" /><span className="dash-list-main"><strong>{e.detail}</strong>{e.actor && <small>{e.actor}</small>}</span><span className="dash-list-side">{when(e.created_at)}</span></li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  )
}
