import { useEffect, useState } from 'react'
import DOMPurify from 'dompurify'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import RichEditor from '../../components/RichEditor.jsx'

const isBlank = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim() === ''

// One message editor with its live preview of the pop-up
function MessageEditor({ t, title, hint, heading, field, initial }) {
  const [value, setValue] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    setBusy(true); setError(''); setMsg('')
    try {
      const r = await api.put('/company/end-message', { [field]: value })
      setSaved(r[field]); setMsg(t('saved')); setTimeout(() => setMsg(''), 2500)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const empty = isBlank(value)
  return (
    <div className="grid grid-2" style={{ marginBottom: 16 }}>
      <div className="card">
        <h2 style={{ marginBottom: 4 }}>{title}</h2>
        <p className="small dim" style={{ marginBottom: 12 }}>{hint}</p>
        <RichEditor value={value} onChange={setValue} minHeight={200} />
        {error && <div className="error-text">{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
          {msg && <span className="small" style={{ color: 'var(--success)' }}>{msg}</span>}
          {!empty && <button className="btn ghost sm" onClick={() => setValue('')} disabled={busy}>{t('clear')}</button>}
          <button className="btn sm" onClick={save} disabled={busy || value === saved}>{t('save')}</button>
        </div>
      </div>
      <div className="card">
        <div className="stat-label" style={{ marginBottom: 8 }}>{t('preview')}</div>
        {empty
          ? <div className="muted-note">{t('end_message_empty')}</div>
          : (
            <div className="end-modal-preview">
              <h2 style={{ marginBottom: 8, color: 'var(--success)' }}>✓ {heading}</h2>
              <div className="end-message-body" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(value, { FORBID_ATTR: ['style', 'class', 'color', 'face', 'size'], FORBID_TAGS: ['font'] }) }} />
              <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
                <button className="btn" type="button">{t('go_home')}</button>
              </div>
            </div>
          )}
      </div>
    </div>
  )
}

// The messages candidates see right after they submit: one for exams, one
// for psychometric assessment (only offered when that module is on for the company).
export default function EndMessageTab() {
  const { t } = useI18n()
  const [data, setData] = useState(null)
  const [talentOn, setTalentOn] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    api('/company/end-message').then(setData).catch((e) => setError(e.message))
    api('/psychometric/status').then((s) => setTalentOn(!!s?.enabled)).catch(() => {})
  }, [])

  if (error) return <div className="error-text">{error}</div>
  if (!data) return <div className="dim">{t('loading')}</div>

  return (
    <>
      <MessageEditor t={t} field="end_message" initial={data.end_message || ''}
        title={t('end_message_exam')} hint={t('end_message_hint')} heading={t('exam_submitted')} />
      {talentOn && (
        <MessageEditor t={t} field="talent_end_message" initial={data.talent_end_message || ''}
          title={t('end_message_talent')} hint={t('end_message_talent_hint')} heading={t('assessment_done_title')} />
      )}
    </>
  )
}
