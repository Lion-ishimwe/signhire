import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, auth, downloadFile } from '../../api.js'
import { TYPE_KEYS } from './ItemBank.jsx'
import { AIDraftModal } from './Exams.jsx'
import Icon from '../../components/icons.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import { useI18n } from '../../i18n.jsx'
import { parseCsv, downloadText } from '../../csv.js'
import { useBulkProgress } from '../../components/BulkProgress.jsx'

function toLocalInput(dt) {
  if (!dt) return ''
  const d = new Date(dt)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const toSql = (local) => local ? local.replace('T', ' ') + ':00' : ''

function windowMinutes(s) {
  if (!s.opens_at || !s.closes_at) return null
  const mins = Math.round((new Date(s.closes_at) - new Date(s.opens_at)) / 60000)
  return Number.isFinite(mins) ? mins : null
}
const hhmm = (mins) => mins == null ? ''
  : `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`

function lifeState(exam, t) {
  if (exam.status === 'draft') return { label: t('status_draft'), cls: 'gray' }
  const now = new Date()
  if (exam.status === 'closed') return { label: t('life_closed_legacy'), cls: 'red' }
  if (exam.opens_at && new Date(exam.opens_at) > now) return { label: t('status_scheduled'), cls: 'blue' }
  if (exam.closes_at && new Date(exam.closes_at) < now) return { label: t('life_closed_ended'), cls: 'red' }
  return { label: t('status_open'), cls: 'green' }
}


const Sec = ({ n, title, children }) => (
  <div className="sec-head">
    <span className="secnum">{n}</span>
    <h2>{title}</h2>
    {children}
  </div>
)

// Share the exam with guest reviewers (comment and/or edit rights) and read
// the review comment thread.
function Reviewers({ examId, t }) {
  const [reviewers, setReviewers] = useState([])
  const [guests, setGuests] = useState([])
  const [comments, setComments] = useState([])
  const [pick, setPick] = useState({ guest_id: '', can_comment: true, can_edit: false })
  const [reply, setReply] = useState('')
  const [error, setError] = useState('')

  const load = () => Promise.all([
    api(`/exams/${examId}/reviewers`).then(setReviewers),
    api(`/exams/${examId}/comments`).then(setComments),
  ]).catch((e) => setError(e.message))
  useEffect(() => {
    load()
    api('/users').then((u) => setGuests(u.filter((x) => x.role === 'guest' && x.is_active))).catch(() => {})
  }, [examId])

  async function share(e) {
    e.preventDefault(); setError('')
    if (!pick.guest_id) return
    try {
      await api.post(`/exams/${examId}/reviewers`, pick)
      setPick({ guest_id: '', can_comment: true, can_edit: false }); load()
    } catch (err) { setError(err.message) }
  }
  async function remove(g) {
    try { await api.delete(`/exams/${examId}/reviewers/${g.id}`); load() }
    catch (err) { setError(err.message) }
  }
  async function sendReply(e) {
    e.preventDefault()
    if (!reply.trim()) return
    try { await api.post(`/exams/${examId}/comments`, { body: reply }); setReply(''); load() }
    catch (err) { setError(err.message) }
  }

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <Sec n="R" title={t('reviewers_title')} />
      <div className="small dim" style={{ margin: '4px 0 10px' }}>{t('reviewers_hint')}</div>
      {error && <div className="error-text" style={{ marginBottom: 8 }}>{error}</div>}

      <form className="row" style={{ flexWrap: 'wrap', marginBottom: 10 }} onSubmit={share}>
        <select style={{ width: 220 }} value={pick.guest_id} onChange={(e) => setPick({ ...pick, guest_id: e.target.value })}>
          <option value="">{t('select_guest')}</option>
          {guests.map((g) => <option key={g.id} value={g.id}>{g.name || g.email}</option>)}
        </select>
        <label className="row small" style={{ margin: 0, fontWeight: 400, gap: 6 }}>
          <input type="checkbox" style={{ width: 16 }} checked={pick.can_comment}
            onChange={(e) => setPick({ ...pick, can_comment: e.target.checked })} /> {t('can_comment_label')}
        </label>
        <label className="row small" style={{ margin: 0, fontWeight: 400, gap: 6 }}>
          <input type="checkbox" style={{ width: 16 }} checked={pick.can_edit}
            onChange={(e) => setPick({ ...pick, can_edit: e.target.checked })} /> {t('can_edit_label')}
        </label>
        <button className="btn sm" disabled={!pick.guest_id}>{t('share_for_review')}</button>
      </form>

      {reviewers.map((g) => (
        <div className="list-item" key={g.id}>
          <span>{g.name || g.email} <span className="dim small">{g.email}</span></span>
          <span style={{ whiteSpace: 'nowrap' }}>
            {!!g.can_comment && <span className="badge blue">{t('can_comment_label')}</span>}{' '}
            {!!g.can_edit && <span className="badge amber">{t('can_edit_label')}</span>}{' '}
            <button className="btn ghost sm" onClick={() => remove(g)}>✕</button>
          </span>
        </div>
      ))}
      {reviewers.length === 0 && <div className="muted-note">{t('no_reviewers_yet')}</div>}

      {comments.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="stat-label" style={{ marginBottom: 6 }}>{t('review_comments')} ({comments.length})</div>
          <div style={{ maxHeight: 260, overflowY: 'auto' }}>
            {comments.map((c) => (
              <div className="small" key={c.id} style={{ marginBottom: 8 }}>
                <strong>{c.user_name || c.role}</strong>
                {c.role === 'guest' && <span className="badge green" style={{ marginLeft: 6 }}>{t('role_guest')}</span>}
                {c.question_prompt && <span className="dim" style={{ marginLeft: 6 }}>· {c.question_prompt}…</span>}
                <span className="dim mono" style={{ marginLeft: 6 }}>{new Date(c.created_at).toLocaleString()}</span>
                <div style={{ whiteSpace: 'pre-wrap' }}>{c.body}</div>
              </div>
            ))}
          </div>
          <form className="row" style={{ alignItems: 'flex-start', marginTop: 6 }} onSubmit={sendReply}>
            <textarea rows="1" placeholder={t('review_comment_ph')} value={reply} onChange={(e) => setReply(e.target.value)} />
            <button className="btn ghost sm">{t('send')}</button>
          </form>
        </div>
      )}
    </div>
  )
}

// Pick one of the organisation's surveys as the exam's feedback form. Nobody
// replies to feedback: candidates fill it in once, staff see the charts.
function FeedbackSurveyPicker({ value, onChange }) {
  const [surveys, setSurveys] = useState(null)
  useEffect(() => { api('/surveys').then((rows) => setSurveys(rows.filter((s) => !s.is_template && s.status !== 'archived'))).catch(() => setSurveys([])) }, [])
  if (surveys === null) return <div className="small dim">…</div>
  return (
    <>
      <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">— no feedback form —</option>
        {surveys.map((s) => <option key={s.id} value={s.id}>{s.title}{s.anonymous ? ' (anonymous)' : ''}</option>)}
      </select>
      <div className="small dim" style={{ marginTop: 4 }}>
        {surveys.length === 0
          ? 'No survey yet. In Surveys, create one from the "Exam experience" template, then choose it here.'
          : 'Each candidate is invited to it the moment they submit this exam, answers it once and cannot see it afterwards: it is the organisation\'s evaluation. To compare exams, use one feedback survey per exam.'}
      </div>
    </>
  )
}

export default function ExamDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const { t } = useI18n()
  const [exam, setExam] = useState(null)
  const [users, setUsers] = useState([])
  const [bank, setBank] = useState([])
  const [showPicker, setShowPicker] = useState(false)
  const [qMenu, setQMenu] = useState(false) // Questions section kebab
  const [aiOn, setAiOn] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)

  useEffect(() => {
    api('/ai/status').then((s) => setAiOn(s.configured && s.enabled)).catch(() => {})
  }, [])
  useEffect(() => {
    if (!qMenu) return
    const close = () => setQMenu(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [qMenu])
  const [settings, setSettings] = useState(null)
  const [candSearch, setCandSearch] = useState('')
  const [rejected, setRejected] = useState(null) // bulk-upload rows without candidate accounts
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const qFileRef = useRef(null)
  const cFileRef = useRef(null)
  const canManageUsers = ['admin', 'assessor'].includes(auth.user?.role)

  const bulk = useBulkProgress()
  const flash = (m) => { setNote(m); setTimeout(() => setNote(''), 3500) }

  const load = () => api(`/exams/${id}`).then((e) => {
    setExam(e)
    setSettings({
      title: e.title, description: e.description || '', instructions: e.instructions || '',
      duration_minutes: e.duration_minutes, pass_mark: e.pass_mark,
      opens_at: toLocalInput(e.opens_at), closes_at: toLocalInput(e.closes_at),
      shuffle_questions: !!e.shuffle_questions, shuffle_options: !!e.shuffle_options,
      results_release: e.results_release, show_answers: !!e.show_answers,
      ai_auto_mark: e.ai_auto_mark !== 0 && e.ai_auto_mark !== false,
      appeals_enabled: !!e.appeals_enabled, appeals_days: e.appeals_days ?? 7,
      feedback_survey_id: e.feedback_survey_id || '',
    })
  }).catch((e) => setError(e.message))

  useEffect(() => {
    load()
    api('/users').then(setUsers).catch(() => {})
  }, [id])

  useEffect(() => {
    if (showPicker) api('/bank/questions').then(setBank).catch((e) => setError(e.message))
  }, [showPicker])

  if (error && !exam) return <div className="error-text">{error}</div>
  if (!exam || !settings) return <div className="dim">{t('loading')}</div>

  const candidates = users.filter((u) => u.role === 'candidate' && u.is_active)
  const unassigned = candidates.filter((u) => !exam.assignments.some((a) => a.candidate_id === u.id))
  const searched = candSearch
    ? unassigned.filter((u) => (u.name + ' ' + u.email + ' ' + (u.candidate_no || '')).toLowerCase().includes(candSearch.toLowerCase()))
    : []
  // Full email typed with no match: either the account exists but is not an
  // assignable candidate, or it does not exist and can be created on the spot.
  const searchEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candSearch.trim()) ? candSearch.trim().toLowerCase() : null
  const searchExisting = searchEmail ? users.find((u) => u.email.toLowerCase() === searchEmail) : null
  const existingNote = searchExisting && (
    searchExisting.role !== 'candidate' ? t('exists_as_cannot').replace('{email}', searchExisting.email).replace('{role}', t('role_' + searchExisting.role))
    : !searchExisting.is_active ? t('suspended_activate').replace('{email}', searchExisting.email)
    : exam.assignments.some((a) => a.candidate_id === searchExisting.id) ? t('already_assigned').replace('{email}', searchExisting.email)
    : null)
  const available = bank.filter((b) => !exam.questions.some((q) => q.id === b.id))
  const totalMarks = exam.questions.reduce((s, q) => s + q.marks, 0)
  // Sub-questions are listed under their question: Q1 with (a), (b), (c) ...
  const groups = []
  for (const q of exam.questions) {
    const last = groups[groups.length - 1]
    if (q.parent_id && last?.parent_id === q.parent_id) last.parts.push(q)
    else groups.push(q.parent_id ? { parent_id: q.parent_id, prompt: q.section_prompt, kind: q.section_kind, parts: [q] } : { single: q })
  }
  const partText = (q, i) => (/^\(?[a-z0-9]{1,2}[).:]\s/i.test(q.prompt) ? q.prompt : `(${'abcdefghijklmnopqrstuvwxyz'[i] || i + 1}) ${q.prompt}`)
  const autoDur = windowMinutes(settings)
  const life = lifeState(exam, t)

  // An exam goes live automatically once these are in place
  const missing = []
  if (exam.questions.length === 0) missing.push(t('missing_question'))
  if (!settings.opens_at || !settings.closes_at) missing.push(t('missing_window'))

  async function saveSettings(e) {
    e?.preventDefault?.(); setError('')
    try {
      await api.put(`/exams/${id}`, {
        ...settings,
        duration_minutes: autoDur ?? settings.duration_minutes,
        opens_at: toSql(settings.opens_at),
        closes_at: toSql(settings.closes_at),
        shuffle_questions: settings.shuffle_questions ? 1 : 0,
        shuffle_options: settings.shuffle_options ? 1 : 0,
        show_answers: settings.show_answers ? 1 : 0,
        ai_auto_mark: settings.ai_auto_mark ? 1 : 0,
        appeals_enabled: settings.appeals_enabled ? 1 : 0,
        appeals_days: Math.max(1, Math.min(90, Number(settings.appeals_days) || 7)),
        feedback_survey_id: settings.feedback_survey_id ? Number(settings.feedback_survey_id) : null,
      })
      flash(t('settings_saved'))
      load()
    } catch (err) { setError(err.message) }
  }

  async function addQ(qid) { await api.post(`/exams/${id}/questions`, { question_id: qid }); load() }
  // whole: the question has sub-questions, which leave the exam with it
  async function removeQ(qid, whole) {
    if (!await confirm(t(whole ? 'remove_question_parts_confirm' : 'remove_question_confirm'), { confirmText: t('remove') })) return
    await api.delete(`/exams/${id}/questions/${qid}${whole ? '?whole=1' : ''}`); load()
  }
  async function move(qid, direction) { await api.post(`/exams/${id}/questions/${qid}/move`, { direction }); load() }
  // The searched email has no candidate account: create it, then assign —
  // the new candidate gets credentials by email plus the exam notification.
  async function createAndAssign(email) {
    setError('')
    try {
      const u = await api.post('/users', { name: '', email, role: 'candidate' })
      await api.post(`/exams/${id}/assignments`, { candidate_id: u.id })
      flash(t('created_assigned_flash').replace('{email}', email))
      setCandSearch('')
      api('/users').then(setUsers).catch(() => {})
      load()
    } catch (err) { setError(err.message) }
  }

  async function assign(candidateId) {
    await api.post(`/exams/${id}/assignments`, { candidate_id: candidateId })
    setCandSearch(''); load()
  }
  async function unassign(cid) {
    if (!await confirm(t('unassign_confirm'), { confirmText: t('unassign') })) return
    await api.delete(`/exams/${id}/assignments/${cid}`); load()
  }

  // ---------- bulk question upload ----------
  // The template is an Excel file made by the API (Questions sheet + Examples sheet)
  async function questionTemplate() {
    try { await downloadFile('/bank/question-template.xlsx', 'question-template.xlsx') }
    catch (err) { setError(err.message) }
  }

  // The API reads the file (Excel or CSV) and returns the questions it holds; they
  // are then sent one by one. A question with sub-questions (a, b, c ...) is
  // created with its parts and attached to the exam as a whole.
  async function uploadQuestions(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setError('')
    let parsed
    try {
      parsed = await api('/bank/question-file', { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' } })
    } catch (err) { return setError(err.message) }
    if (!parsed || parsed.invalid) return setError(t('invalid_question_file'))
    if (!parsed.questions.length && !parsed.problems.length) return setError(t('qi_no_questions'))
    const p = bulk.start(t('bulk_title_questions'), parsed.questions.length, { okWord: t('bulk_word_imported') })
    // lines the file reader refused: listed at once, nothing is sent for them
    for (const x of parsed.problems) p.reject(`${t('row_word')} ${x.row}`, `${t(x.code)}${x.detail ? ` (${x.detail})` : ''}`)
    for (const { row, body } of parsed.questions) {
      if (p.stopped) break
      const text = body.prompt.length > 70 ? `${body.prompt.slice(0, 70)}…` : body.prompt
      p.step(`${t('row_word')} ${row} · ${body.subs?.length ? `${t('bulk_with_parts').replace('{n}', body.subs.length)} · ` : ''}${text}`)
      try {
        const q = await api.post('/bank/questions', body)
        await api.post(`/exams/${id}/questions`, { question_id: q.id })
        p.ok()
      } catch (err) { p.skip(err.message, `${t('row_word')} ${row}`) }
    }
    load()
    await p.finish()
  }

  // ---------- bulk candidate upload ----------
  function candidateTemplate() {
    downloadText('candidate-template.csv', 'name,email\nJane Doe,jane@example.com\nJohn Smith,john@example.com\n')
  }

  // Bulk upload assigns EXISTING candidate accounts only. Unknown emails are
  // collected and shown in a review modal  the user decides whether to
  // create them.
  async function uploadCandidates(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setError('')
    const rows = parseCsv(await f.text())
    const header = rows.shift()?.map((h) => h.trim().toLowerCase())
    if (!header || !header.includes('email')) return setError(t('invalid_candidate_file'))
    const emailIdx = header.indexOf('email')
    const nameIdx = header.indexOf('name')
    const list = rows.map((r) => ({ email: r[emailIdx]?.trim(), name: nameIdx >= 0 ? r[nameIdx]?.trim() : '' })).filter((x) => x.email)
    const rejectedRows = []
    const freshUsers = await api('/users')
    const p = bulk.start(t('bulk_title_assign'), list.length, { okWord: t('bulk_word_assigned') })
    for (const { email, name } of list) {
      if (p.stopped) break
      p.step(email)
      const existing = freshUsers.find((u) => u.email.toLowerCase() === email.toLowerCase())
      if (existing && existing.role === 'candidate') {
        try { await api.post(`/exams/${id}/assignments`, { candidate_id: existing.id }) } catch { /* already assigned */ }
        p.ok()
      } else if (existing) {
        rejectedRows.push({ name: name || existing.name, email, reason: `exists as ${existing.role} — cannot be assigned`, code: 'exists', role: existing.role })
        p.skip(t('bulk_reason_role').replace('{role}', t('role_' + existing.role)))
      } else {
        rejectedRows.push({ name, email, reason: 'no candidate account in the system', code: 'missing' })
        p.skip(t('bulk_reason_no_account'))
      }
    }
    load()
    await p.finish({ next: rejectedRows.length ? t('bulk_review_skipped') : null })
    if (rejectedRows.length) setRejected(rejectedRows)
  }

  // From the review modal: create the missing accounts, then assign them
  async function createRejected() {
    const creatable = rejected.filter((r) => r.reason.startsWith('no candidate account'))
    setRejected(null)
    const p = bulk.start(t('bulk_title_create'), creatable.length, { okWord: t('bulk_word_created_assigned') })
    for (const r of creatable) {
      if (p.stopped) break
      p.step(r.email)
      try {
        const u = await api.post('/users', { name: r.name, email: r.email, role: 'candidate' })
        await api.post(`/exams/${id}/assignments`, { candidate_id: u.id })
        p.ok()
      } catch (err) { p.skip(err.message) }
    }
    api('/users').then(setUsers).catch(() => {})
    load()
    await p.finish()
  }

  return (
    <>
      {bulk.element}
      <div className="page-head">
        <div>
          <h1><span className="mono">{exam.code}</span> — {exam.title}</h1>
          <div className="dim small">{t('exam_meta').replace('{q}', groups.length).replace('{m}', totalMarks).replace('{p}', exam.pass_mark)}</div>
        </div>
        <div className="row">
          <span className={`badge ${life.cls}`}>{life.label}</span>
          <button className="btn danger sm" onClick={async () => {
            if (!await confirm(t('delete_exam_confirm').replace('{code}', exam.code).replace('{title}', exam.title), { title: t('delete_exam'), confirmText: t('delete_exam') })) return
            await api.delete(`/exams/${id}`)
            navigate('/exams')
          }}>{t('delete')}</button>
        </div>
      </div>
      {note && <div className="small" style={{ color: 'var(--success)', marginBottom: 10 }}>{note}</div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {/* ① Exam Details */}
      <form className="card" style={{ marginBottom: 16 }} onSubmit={saveSettings}>
        <Sec n="1" title={t('exam_details')} />
        <div className="grid grid-4">
          <div style={{ gridColumn: 'span 2' }}><label>{t('exam_title_label')} *</label>
            <input value={settings.title} onChange={(e) => setSettings({ ...settings, title: e.target.value })} placeholder={t('enter_exam_title')} required /></div>
          <div><label>{t('duration_hhmm')}</label>
            {autoDur != null
              ? <><input value={hhmm(autoDur)} disabled className="mono" />
                  <div className="small dim" style={{ marginTop: 4 }}>⧗ {t('pulled_from_window')}</div></>
              : <><input type="number" min="1" value={settings.duration_minutes}
                  onChange={(e) => setSettings({ ...settings, duration_minutes: Number(e.target.value) })} />
                  <div className="small dim" style={{ marginTop: 4 }}>{t('minutes_set_window')}</div></>}
          </div>
          <div><label>{t('pass_mark_pct')} *</label>
            <input type="number" min="0" max="100" value={settings.pass_mark}
              onChange={(e) => setSettings({ ...settings, pass_mark: Number(e.target.value) })} />
            <div className="small dim" style={{ marginTop: 4 }}>{t('eg_50')}</div></div>
          <div><label>{t('window_open')} *</label>
            <input type="datetime-local" value={settings.opens_at} onChange={(e) => setSettings({ ...settings, opens_at: e.target.value })} />
            <div className="small dim" style={{ marginTop: 4 }}>{t('select_start_dt')}</div></div>
          <div><label>{t('window_close')} *</label>
            <input type="datetime-local" value={settings.closes_at} onChange={(e) => setSettings({ ...settings, closes_at: e.target.value })} />
            <div className="small dim" style={{ marginTop: 4 }}>{t('closes_auto')}</div></div>
          <div style={{ gridColumn: 'span 2' }}><label>{t('candidate_instructions')}</label>
            <textarea rows="1" value={settings.instructions} onChange={(e) => setSettings({ ...settings, instructions: e.target.value })} /></div>
        </div>
        <details style={{ margin: '10px 0' }}>
          <summary className="small dim" style={{ cursor: 'pointer' }}>{t('more_options')}</summary>
          <div className="grid grid-4" style={{ marginTop: 10 }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label className="row" style={{ gap: 10, alignItems: 'center', fontWeight: 600 }}>
                <input type="checkbox" style={{ width: 16 }} checked={!!settings.ai_auto_mark} onChange={(e) => setSettings({ ...settings, ai_auto_mark: e.target.checked })} />
                Mark written answers with AI automatically after submission
              </label>
              <div className="small dim" style={{ marginTop: 4 }}>The AI proposes a mark and feedback for each written answer as soon as the candidate submits. Nothing is released until an admin or assessor approves the marks or re-marks the paper. Needs the organisation's AI to be enabled.</div>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label className="row" style={{ gap: 10, alignItems: 'center', fontWeight: 600 }}>
                <input type="checkbox" style={{ width: 16 }} checked={!!settings.appeals_enabled} onChange={(e) => setSettings({ ...settings, appeals_enabled: e.target.checked })} />
                Allow appeals against results
              </label>
              <div className="row small dim" style={{ marginTop: 4, gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                Candidates can appeal a released result once, within
                <input type="number" min="1" max="90" value={settings.appeals_days} disabled={!settings.appeals_enabled} onChange={(e) => setSettings({ ...settings, appeals_days: e.target.value })} style={{ width: 70 }} />
                days of the release. The appeal form is set up in Settings → Appeals.
              </div>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label>Exam feedback survey <span className="dim">(shown to candidates right after they submit; results as charts)</span></label>
              <FeedbackSurveyPicker value={settings.feedback_survey_id} onChange={(v) => setSettings({ ...settings, feedback_survey_id: v })} />
            </div>
            <div><label>{t('results_release')}</label>
              <select value={settings.results_release} onChange={(e) => setSettings({ ...settings, results_release: e.target.value })}>
                <option value="immediate">{t('release_immediate')}</option>
                <option value="after_marking">{t('release_after_marking')}</option>
                <option value="none">{t('release_never')}</option>
              </select></div>
            <div><label>{t('candidates_see_answers')}</label>
              <label className="row small" style={{ paddingTop: 8, fontWeight: 400 }}>
                <input type="checkbox" style={{ width: 15 }} checked={settings.show_answers}
                  onChange={(e) => setSettings({ ...settings, show_answers: e.target.checked })} /> {t('answers_feedback')}
              </label></div>
            <div><label>{t('randomization')}</label>
              <div className="row" style={{ paddingTop: 8 }}>
                <label className="row small" style={{ margin: 0, fontWeight: 400 }}>
                  <input type="checkbox" style={{ width: 15 }} checked={settings.shuffle_questions}
                    onChange={(e) => setSettings({ ...settings, shuffle_questions: e.target.checked })} /> {t('questions_word')}
                </label>
                <label className="row small" style={{ margin: 0, fontWeight: 400 }}>
                  <input type="checkbox" style={{ width: 15 }} checked={settings.shuffle_options}
                    onChange={(e) => setSettings({ ...settings, shuffle_options: e.target.checked })} /> {t('options_lc')}
                </label>
              </div></div>
          </div>
        </details>
        <button className="btn">{t('save_settings')}</button>
      </form>

      {/* ② Enrollment Key */}
      <div className="card" style={{ marginBottom: 16 }}>
        <Sec n="2" title={t('enrollment_key')} />
        <div className="muted-note" style={{ marginBottom: 10 }}>
          {t('enrollment_key_note')}
        </div>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div>
            {exam.enrollment_key && (
              <span className="mono" style={{
                fontSize: 20, fontWeight: 600, letterSpacing: 2, color: 'var(--accent)',
                background: 'var(--bg)', border: '1px dashed var(--accent)', borderRadius: 8, padding: '6px 14px',
              }}>{exam.enrollment_key}</span>
            )}
          </div>
          <div className="row">
            {exam.enrollment_key ? (
              <>
                <button className="btn ghost sm" onClick={() => navigator.clipboard?.writeText(exam.enrollment_key).then(() => flash(t('key_copied')))}>{t('copy')}</button>
                <button className="btn danger sm" onClick={async () => {
                  if (!await confirm(t('disable_key_confirm'), { confirmText: t('disable') })) return
                  await api.delete(`/exams/${id}/enrollment-key`); load()
                }}>{t('disable')}</button>
                <button className="btn ghost sm" onClick={async () => {
                  if (!await confirm(t('regen_key_confirm'), { confirmText: t('regenerate') })) return
                  await api.post(`/exams/${id}/enrollment-key`); load()
                }}>⟳ {t('regenerate')}</button>
              </>
            ) : (
              <button className="btn sm" onClick={async () => { await api.post(`/exams/${id}/enrollment-key`); load() }}>
                {t('generate_key')}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ③ Questions */}
      <div className="card" style={{ marginBottom: 16 }}>
        <Sec n="3" title={t('questions_word').charAt(0).toUpperCase() + t('questions_word').slice(1)} />
        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 300 }}>
            <div className="row" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
              <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                <button className="btn sm" onClick={() => setQMenu((m) => !m)}>
                  + {t('add_questions')} <span style={{ marginLeft: 4 }}>▾</span>
                </button>
                {qMenu && (
                  <div className="kebab-menu" style={{ left: 0, right: 'auto', minWidth: 230 }}>
                    <button onClick={() => { setQMenu(false); setShowPicker((s) => !s) }}>
                      <Icon name="bank" size={14} /> {showPicker ? t('close_bank') : t('add_from_bank')}
                    </button>
                    <button onClick={() => { setQMenu(false); qFileRef.current?.click() }}>
                      <Icon name="copy" size={14} /> {t('bulk_upload_questions')}
                    </button>
                    <button onClick={() => { setQMenu(false); questionTemplate() }}>
                      <Icon name="reports" size={14} /> {t('download_question_template')}
                    </button>
                    {aiOn && (
                      <>
                        <div className="sep" />
                        <button onClick={() => { setQMenu(false); setAiOpen(true) }}>
                          <Icon name="sparkles" size={14} /> {t('ai_draft_exam')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <input ref={qFileRef} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style={{ display: 'none' }} onChange={uploadQuestions} />
            </div>
            {aiOpen && <AIDraftModal t={t} examId={id} onClose={() => { setAiOpen(false); load() }} />}
            {groups.map((g, i) => {
              const first = g.single || g.parts[0]
              return (
                <div className="list-item" key={first.id}>
                  <span style={{ flex: 1 }}>
                    <span className="mono dim">Q{i + 1}.</span>{' '}
                    {g.single ? (
                      <>
                        {g.single.prompt}{' '}
                        <span className="badge blue">{t(TYPE_KEYS[g.single.type])}</span>{' '}
                        <span className="badge gray">{t('n_marks').replace('{n}', g.single.marks)}</span>
                      </>
                    ) : (
                      <>
                        <span style={{ whiteSpace: 'pre-wrap' }}>{g.prompt}</span>{' '}
                        <span className="badge blue">{t(g.kind === 'essay' ? 'type_essay' : 'type_section')}</span>{' '}
                        <span className="badge gray">{t('n_marks').replace('{n}', g.parts.reduce((s, x) => s + x.marks, 0))}</span>
                        <div className="q-parts">
                          {g.parts.map((p, k) => (
                            <div key={p.id}>
                              {partText(p, k)}{' '}
                              {g.kind !== 'essay' && <><span className="badge blue">{t(TYPE_KEYS[p.type])}</span>{' '}</>}
                              <span className="badge gray">{t('n_marks').replace('{n}', p.marks)}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </span>
                  <span style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn ghost sm" disabled={i === 0} onClick={() => move(first.id, 'up')}>↑</button>{' '}
                    <button className="btn ghost sm" disabled={i === groups.length - 1} onClick={() => move(first.id, 'down')}>↓</button>{' '}
                    <button className="btn ghost sm" onClick={() => removeQ(first.id, !g.single)}>{t('remove')}</button>
                  </span>
                </div>
              )
            })}
            {exam.questions.length === 0 && <div className="muted-note">{t('no_questions_yet')}</div>}
            {showPicker && (
              <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div className="stat-label" style={{ marginBottom: 8 }}>{t('item_bank')}</div>
                {available.map((b) => (
                  <div className="list-item" key={b.id}>
                    <span style={{ flex: 1 }}>{b.prompt}{' '}
                      <span className="badge blue">{t(TYPE_KEYS[b.type])}</span>{' '}
                      <span className="badge gray">{b.marks}</span></span>
                    <button className="btn sm" onClick={() => addQ(b.id)}>{t('add')}</button>
                  </div>
                ))}
                {available.length === 0 && <div className="muted-note">{t('every_bank_used')}</div>}
              </div>
            )}
          </div>
          <div className="totals-tile">
            <div><div className="stat-label">{t('total_questions')}</div><div className="stat-value" style={{ fontSize: 24 }}>{groups.length}</div>{groups.length !== exam.questions.length && <div className="small dim">{t('n_counting_subs').replace('{n}', exam.questions.length)}</div>}</div>
            <div><div className="stat-label">{t('total_marks')}</div><div className="stat-value" style={{ fontSize: 24 }}>{totalMarks}</div></div>
          </div>
        </div>
      </div>

      {/* ④ Candidate Management */}
      <div className="card" style={{ marginBottom: 16 }}>
        <Sec n="4" title={t('candidate_management')} />
        <div className="grid grid-2">
          <div>
            <label>{t('assign_individually')}</label>
            <input placeholder={t('search_candidates')} value={candSearch}
              onChange={(e) => setCandSearch(e.target.value)} />
            {candSearch && (
              <div style={{ marginTop: 6 }}>
                {searched.slice(0, 6).map((u) => (
                  <div className="list-item" key={u.id}>
                    <span>{u.name || u.email} <span className="dim small">{u.candidate_no}</span></span>
                    <button className="btn sm" onClick={() => assign(u.id)}>+ {t('assign')}</button>
                  </div>
                ))}
                {searched.length === 0 && (
                  searchEmail && !searchExisting && canManageUsers
                    ? <div className="muted-note" style={{ padding: '8px 0' }}>
                        <div style={{ marginBottom: 8 }}>
                          <Icon name="alert" size={14} /> <strong>{searchEmail}</strong> {t('not_in_system')}
                        </div>
                        <button className="btn sm" onClick={() => createAndAssign(searchEmail)}>
                          + {t('create_candidate_assign')}
                        </button>
                      </div>
                    : <div className="muted-note" style={{ padding: '8px 0' }}>
                        {existingNote || t('no_matching_hint')}
                      </div>
                )}
              </div>
            )}
            <div className="stat-label" style={{ margin: '14px 0 6px' }}>{t('assigned_candidates')} ({exam.assignments.length})</div>
            {exam.assignments.map((a) => (
              <div className="list-item" key={a.candidate_id}>
                <span>{a.name || a.email} <span className="dim small">{a.candidate_no || a.email}</span></span>
                <button className="btn ghost sm" onClick={() => unassign(a.candidate_id)}>{t('unassign')}</button>
              </div>
            ))}
            {exam.assignments.length === 0 && (
              <div className="muted-note" style={{ background: 'var(--bg)', borderRadius: 8, padding: '8px 12px' }}>
                ⓘ {t('no_assigned_note')}
              </div>
            )}
          </div>
          {canManageUsers && (
            <div>
              <label>{t('bulk_assign')}</label>
              <div className="row" style={{ flexWrap: 'wrap', marginTop: 4 }}>
                <button className="btn ghost sm" onClick={candidateTemplate}><Icon name="download" size={14} /> {t('download_candidate_template')}</button>
                <button className="btn sm" onClick={() => cFileRef.current?.click()}><Icon name="upload" size={14} /> {t('upload_filled_template')}</button>
                <input ref={cFileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={uploadCandidates} />
              </div>
              <div className="small dim" style={{ marginTop: 6 }}>{t('csv_format')}</div>
            </div>
          )}
        </div>
      </div>

      {/* ⑤ Exam Summary */}
      <Reviewers examId={id} t={t} />

      <div className="card">
        <Sec n="5" title={t('exam_summary')} />
        <div className="summary-strip small">
          <div><div className="stat-label">{t('total_questions')}</div><strong>{groups.length}</strong></div>
          <div><div className="stat-label">{t('total_marks')}</div><strong>{totalMarks}</strong></div>
          <div><div className="stat-label">{t('duration')}</div><strong className="mono">{hhmm(autoDur ?? exam.duration_minutes)}</strong></div>
          <div><div className="stat-label">{t('pass_mark')}</div><strong>{settings.pass_mark}%</strong></div>
          <div><div className="stat-label">{t('enrollment_key')}</div><strong className="mono">{exam.enrollment_key || t('not_set')}</strong></div>
          <div><div className="stat-label">{t('assigned_candidates')}</div><strong>{exam.assignments.length}</strong></div>
          <div><div className="stat-label">{t('exam_window')}</div>
            <strong>{settings.opens_at ? new Date(settings.opens_at).toLocaleString() : t('not_set')}
              {' '}{t('to_word')} {settings.closes_at ? new Date(settings.closes_at).toLocaleString() : t('not_set')}</strong></div>
        </div>
        {exam.status === 'draft' && missing.length > 0 && (
          <div className="warn-box" style={{ marginTop: 14 }}>
            <Icon name="alert" size={14} /> {t('goes_live_once')} {missing.join(' · ')}
          </div>
        )}
      </div>

      {rejected && (
        <div className="modal-backdrop" onClick={() => setRejected(null)}>
          <div className="card modal" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <h2 style={{ color: 'var(--warn)' }}><Icon name="alert" size={16} /> {t('n_not_assigned').replace('{n}', rejected.length)}</h2>
              <button className="btn ghost sm" onClick={() => setRejected(null)}>✕</button>
            </div>
            <p className="dim small" style={{ marginBottom: 12 }}>
              {t('rejected_hint')}
            </p>
            <div style={{ maxHeight: '40vh', overflowY: 'auto', marginBottom: 12 }}>
              {rejected.map((r, i) => (
                <div className="list-item" key={i}>
                  <span>
                    {r.name || ''}
                    <div className="small dim">{r.email}</div>
                  </span>
                  <span className={`badge ${r.reason.startsWith('no candidate') ? 'amber' : 'red'}`}>
                    {r.code === 'missing' ? t('reason_no_account') : t('reason_exists_as').replace('{role}', t('role_' + r.role))}
                  </span>
                </div>
              ))}
            </div>
            {rejected.some((r) => r.reason.startsWith('no candidate')) ? (
              <>
                <div className="muted-note" style={{ marginBottom: 12 }}>
                  {t('creating_accounts_note')}
                </div>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn ghost" onClick={() => setRejected(null)}>{t('not_now')}</button>
                  <button className="btn" onClick={createRejected}>
                    + {t('create_n_assign').replace('{n}', rejected.filter((r) => r.reason.startsWith('no candidate')).length)}
                  </button>
                </div>
              </>
            ) : (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn ghost" onClick={() => setRejected(null)}>{t('close')}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
