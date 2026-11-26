import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// The list of surveys: a company's (admin, or assessor with the permission)
// or the platform's (superadmin). Each card carries a kebab with the actions.
export default function Surveys({ platform = false }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const base = platform ? '/super/surveys' : '/surveys'
  const [rows, setRows] = useState(null)
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false) // false | 'survey' | 'template'
  const [menuFor, setMenuFor] = useState(null)
  const [filter, setFilter] = useState('')

  const load = () => Promise.all([api('/surveys'), api('/surveys/status')])
    .then(([r, s]) => { setRows(r); setStatus(s) }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  useEffect(() => {
    if (menuFor == null) return
    const close = () => setMenuFor(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuFor])

  const canManage = !!status?.can_manage
  const run = async (fn) => { setError(''); try { await fn(); await load() } catch (e) { setError(e.message) } }
  const setSurveyStatus = (s, st) => run(() => api.put(`/surveys/${s.id}`, { status: st }))

  const templates = (rows || []).filter((s) => s.is_template)
  const shown = (rows || []).filter((s) => !s.is_template && (!filter || (filter === 'active' ? ['draft', 'open'].includes(s.status) : s.status === filter)))

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('surveys')}</h1>
          <div className="dim small">{platform ? t('sv_platform_hint') : t('sv_hint')}</div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 'auto' }}>
            <option value="">{t('all_statuses')}</option>
            <option value="active">{t('sv_active')}</option>
            <option value="closed">{t('sv_status_closed')}</option>
            <option value="archived">{t('sv_status_archived')}</option>
          </select>
          {canManage && platform && <button className="btn ghost" onClick={() => setCreating('template')}>+ {t('sv_new_template')}</button>}
          {canManage && <button className="btn" onClick={() => setCreating('survey')}>+ {t('sv_new')}</button>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {platform && rows && (
        <>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
            <h2>{t('sv_templates')} ({templates.length})</h2>
            <span className="small dim">{t('sv_templates_hint')}</span>
          </div>
          {templates.length === 0 && <div className="card muted-note" style={{ marginBottom: 14 }}>{t('sv_no_templates')}</div>}
          <div className="sv-grid" style={{ marginBottom: 22 }}>
            {templates.map((s) => (
              <div className="card sv-card" key={s.id} onClick={() => navigate(`${base}/${s.id}`)}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <span className="badge blue">{t('sv_template')}</span>
                    <span className="badge gray">{t(`sv_scope_${s.scope}`)}</span>
                    {s.anonymous && <span className="badge gray">{t('sv_anonymous')}</span>}
                  </div>
                  {canManage && (
                    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                      <button className="kebab" title={t('actions')} onClick={() => setMenuFor(menuFor === s.id ? null : s.id)}>⋮</button>
                      {menuFor === s.id && (
                        <div className="kebab-menu" style={{ minWidth: 220 }}>
                          <button onClick={() => navigate(`${base}/${s.id}`)}><Icon name="edit" size={14} /> {t('open')}</button>
                          <button onClick={() => { setMenuFor(null); run(async () => { const r = await api.post(`/surveys/${s.id}/duplicate`); navigate(`${base}/${r.id}`) }) }}><Icon name="copy" size={14} /> {t('sv_duplicate')}</button>
                          <div className="sep" />
                          <button className="danger" onClick={async () => { setMenuFor(null); if (await confirm(t('sv_delete_template_confirm'), { danger: true })) run(() => api.delete(`/surveys/${s.id}`)) }}>
                            <Icon name="trash" size={14} /> {t('delete')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <h2 style={{ margin: '10px 0 4px' }}>{s.title}</h2>
                <div className="small dim mono">{s.question_count} {t('sv_questions_word')}</div>
              </div>
            ))}
          </div>
          <h2 style={{ marginBottom: 8 }}>{t('sv_platform_surveys')} ({shown.length})</h2>
        </>
      )}
      {rows && rows.length === 0 && !platform && (
        <div className="card muted-note" style={{ textAlign: 'center', padding: 36 }}>
          <div style={{ marginBottom: 10 }}><Icon name="survey" size={28} /></div>
          {t('sv_none_yet')}
        </div>
      )}
      {rows && shown.length === 0 && (platform || rows.length > 0) && <div className="card muted-note">{platform ? t('sv_no_platform_surveys') : t('no_data_yet')}</div>}

      <div className="sv-grid">
        {shown.map((s) => {
          const rate = s.invite_count ? Math.round((s.submitted_count / s.invite_count) * 100) : 0
          return (
            <div className="card sv-card" key={s.id} onClick={() => navigate(`${base}/${s.id}`)}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <SurveyStatus s={s} t={t} />
                  {s.anonymous ? <span className="badge blue">{t('sv_anonymous')}</span> : <span className="badge gray">{t('sv_identified')}</span>}
                  {platform && <span className="badge gray">{t(`sv_scope_${s.scope}`)}</span>}
                </div>
                {canManage && (
                  <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                    <button className="kebab" title={t('actions')} onClick={() => setMenuFor(menuFor === s.id ? null : s.id)}>⋮</button>
                    {menuFor === s.id && (
                      <div className="kebab-menu" style={{ minWidth: 220 }}>
                        <button onClick={() => navigate(`${base}/${s.id}`)}><Icon name="edit" size={14} /> {t('open')}</button>
                        {s.status === 'draft' && <button onClick={() => { setMenuFor(null); navigate(`${base}/${s.id}?tab=recipients`) }}><Icon name="mail" size={14} /> {t('sv_send')}</button>}
                        {s.status === 'open' && <button onClick={() => { setMenuFor(null); setSurveyStatus(s, 'closed') }}><Icon name="lock" size={14} /> {t('sv_close')}</button>}
                        {s.status === 'closed' && <button onClick={() => { setMenuFor(null); setSurveyStatus(s, 'open') }}><Icon name="check" size={14} /> {t('sv_reopen')}</button>}
                        {s.submitted_count > 0 && <button onClick={() => { setMenuFor(null); downloadFile(`/surveys/${s.id}/results.xlsx`, `survey-${s.id}-results.xlsx`).catch((e) => setError(e.message)) }}><Icon name="download" size={14} /> {t('sv_export_xlsx')}</button>}
                        <button onClick={() => { setMenuFor(null); run(async () => { const r = await api.post(`/surveys/${s.id}/duplicate`); navigate(`${base}/${r.id}`) }) }}><Icon name="copy" size={14} /> {t('sv_duplicate')}</button>
                        {s.status !== 'archived'
                          ? <button onClick={() => { setMenuFor(null); setSurveyStatus(s, 'archived') }}><Icon name="folder" size={14} /> {t('archive')}</button>
                          : <button onClick={() => { setMenuFor(null); setSurveyStatus(s, s.sent_at ? 'closed' : 'draft') }}><Icon name="folder" size={14} /> {t('restore_draft')}</button>}
                        <div className="sep" />
                        <button className="danger" onClick={async () => { setMenuFor(null); if (await confirm(t('sv_delete_confirm'), { danger: true })) run(() => api.delete(`/surveys/${s.id}`)) }}>
                          <Icon name="trash" size={14} /> {t('delete')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <h2 style={{ margin: '10px 0 4px' }}>{s.title}</h2>
              <div className="small dim mono">
                {s.question_count} {t('sv_questions_word')} · {s.invite_count} {t('sv_sent_word')} · {s.submitted_count} {t('sv_answered_word')}
              </div>
              {s.closes_at && <div className="small dim" style={{ marginTop: 4 }}>{s.closed_by_date ? t('sv_closed_on') : t('sv_closes_on')} {new Date(s.closes_at).toLocaleDateString()}</div>}
              <div className="sv-rate" title={`${rate}%`}>
                <div className="sv-rate-bar"><div style={{ width: `${rate}%` }} /></div>
                <span className="small dim mono">{rate}%</span>
              </div>
            </div>
          )
        })}
      </div>

      {creating && <CreateModal t={t} platform={platform} asTemplate={creating === 'template'} onClose={() => setCreating(false)} onCreated={(id) => navigate(`${base}/${id}`)} />}
    </>
  )
}

export function SurveyStatus({ s, t }) {
  const st = s.status === 'open' && s.closed_by_date ? 'closed' : s.status
  const cls = st === 'open' ? 'green' : st === 'closed' ? 'amber' : st === 'archived' ? 'gray' : 'blue'
  return <span className={`badge ${cls}`}>{t(`sv_status_${st}`)}</span>
}

function CreateModal({ t, platform, asTemplate = false, onClose, onCreated }) {
  const [form, setForm] = useState({ title: '', intro: '', anonymous: false, keep_visible: true, closes_at: '', template: '', scope: asTemplate ? 'candidates' : 'admins' })
  const [templates, setTemplates] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { api('/surveys/templates').then(setTemplates).catch(() => {}) }, [])
  const tpls = templates.filter((x) => !platform || x.scope === form.scope)

  async function submit(e) {
    e.preventDefault(); setError(''); setBusy(true)
    try {
      const r = await api.post('/surveys', { ...form, is_template: asTemplate, template: form.template || null, closes_at: asTemplate ? null : (form.closes_at || null) })
      onCreated(r.id)
    } catch (err) { setError(err.message); setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ width: 600 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2>{asTemplate ? t('sv_new_template') : t('sv_new')}</h2>
          <button type="button" className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <div className="field"><label>{t('sv_title')} *</label>
          <input autoFocus required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
        {asTemplate && <div className="small dim" style={{ marginBottom: 10 }}>{t('sv_template_note')}</div>}
        {platform && (
          <div className="field"><label>{t('sv_audience')}</label>
            <select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value, template: '' })}>
              {asTemplate && <option value="candidates">{t('sv_scope_candidates')}</option>}
              <option value="admins">{t('sv_scope_admins')}</option>
              <option value="assessors">{t('sv_scope_assessors')}</option>
            </select></div>
        )}
        <div className="field"><label>{t('sv_start_from')}</label>
          <select value={form.template} onChange={(e) => setForm({ ...form, template: e.target.value })}>
            <option value="">{t('sv_blank')}</option>
            {tpls.map((x) => <option key={x.key} value={x.key}>{x.name} ({x.question_count})</option>)}
          </select>
          {form.template && <div className="small dim" style={{ marginTop: 4 }}>{tpls.find((x) => x.key === form.template)?.description}</div>}
        </div>
        <div className="field"><label>{t('sv_intro')}</label>
          <textarea rows="2" value={form.intro} onChange={(e) => setForm({ ...form, intro: e.target.value })} placeholder={t('sv_intro_ph')} /></div>
        <div className="grid grid-2">
          {!asTemplate && <div className="field"><label>{t('sv_closing_date')} <span className="dim">({t('optional_word')})</span></label>
            <input type="date" value={form.closes_at} onChange={(e) => setForm({ ...form, closes_at: e.target.value })} /></div>}
          <div className="field"><label>{t('sv_responses')}</label>
            <select value={form.anonymous ? 'anon' : 'ident'} onChange={(e) => setForm({ ...form, anonymous: e.target.value === 'anon' })}>
              <option value="ident">{t('sv_identified_opt')}</option>
              <option value="anon">{t('sv_anonymous_opt')}</option>
            </select></div>
        </div>
        <div className="small dim" style={{ marginTop: -6, marginBottom: 10 }}>{form.anonymous ? t('sv_anonymous_note') : t('sv_identified_note')}</div>
        <label className="row small" style={{ gap: 8, fontWeight: 400, marginBottom: 14 }}>
          <input type="checkbox" style={{ width: 16 }} checked={form.keep_visible} onChange={(e) => setForm({ ...form, keep_visible: e.target.checked })} />
          {t('sv_keep_visible')}
        </label>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy || !form.title.trim()}>{asTemplate ? t('sv_create_template') : t('sv_create')}</button>
        </div>
      </form>
    </div>
  )
}
