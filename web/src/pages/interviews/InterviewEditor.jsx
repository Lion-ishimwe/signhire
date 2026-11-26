import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { answerTypeLabel, ATTENDANCE, attendanceLabel } from './Interviews.jsx'
import { PanelCard } from './Panel.jsx'

// Build an interview in four steps (job description -> questions ->
// competencies & scoring -> review & publish), then invite candidates and
// review the people who answered. The wizard is a UI over the same tables the
// candidate runner and the review page use.

const toInput = (iso) => {
  if (!iso) return ''
  const d = new Date(iso); const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const toIso = (v) => (v ? new Date(v).toISOString() : null)
const DEFAULT_LIMIT = 120
const limitOf = (q) => (Number(q.time_limit_sec) > 0 ? Number(q.time_limit_sec) : DEFAULT_LIMIT)
const fmtMin = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ''}` : `${sec} s`)
const STEPS = ['Job Details & JD', 'Interview Questions', 'Competencies & Scoring', 'Review & Publish']

// Read a picked file into an attachment the API understands
function fileToAttachment(file) {
  return new Promise((resolve, reject) => {
    const textLike = /\.(txt|md|csv|log)$/i.test(file.name) || /^text\//.test(file.type)
    const r = new FileReader()
    r.onerror = reject
    if (textLike) { r.onload = () => resolve({ name: file.name, text: String(r.result) }); r.readAsText(file) }
    else { r.onload = () => resolve({ name: file.name, media_type: file.type || '', data: String(r.result).split(',')[1] || '' }); r.readAsDataURL(file) }
  })
}

export default function InterviewEditor() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t } = useI18n()
  const [sp, setSp] = useSearchParams()
  const [iv, setIv] = useState(null)
  const [error, setError] = useState('')
  const tab = sp.get('tab') || 'build'
  const setTab = (x) => setSp(x === 'build' ? {} : { tab: x }, { replace: true })

  const load = () => api(`/interviews/${id}`).then(setIv).catch((e) => setError(e.message))
  useEffect(() => { load() }, [id])
  if (error && !iv) return <div className="error-text">{error}</div>
  if (!iv) return <div className="dim" style={{ padding: 24 }}>…</div>

  return (
    <>
      <div className="page-head">
        <div>
          <button className="btn ghost sm" onClick={() => navigate('/interviews')}>← {t('back')}</button>
          <h1 style={{ marginTop: 6 }}>{iv.title}</h1>
          <div className="row small dim" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="badge gray">{iv.mode === 'live' ? 'Live interview' : 'AI interview'}</span>
            {iv.attendance !== 'anytime' && <span className="badge gray">{attendanceLabel(iv.attendance)}</span>}
            <span className={`badge ${iv.status === 'open' ? 'green' : iv.status === 'closed' ? 'amber' : iv.status === 'archived' ? 'gray' : 'blue'}`}>{iv.status}</span>
            {iv.job_title && <span>{iv.job_title}{iv.department ? ` · ${iv.department}` : ''}</span>}
            {iv.has_answers && <span className="badge amber" title="Edits apply to candidates who open it from now on; earlier answers keep their wording">{iv.submitted_count || 'Some'} answered</span>}
            {iv.status === 'draft' && iv.sent_at && <span className="badge amber">Unpublished — candidates cannot open it until you republish</span>}
          </div>
        </div>
        {iv.can_manage && <StatusControl iv={iv} onDone={load} setError={setError} />}
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="tabs" style={{ marginBottom: 16 }}>
        <button className={`tab${tab === 'build' ? ' active' : ''}`} onClick={() => setTab('build')}>Build</button>
        <button className={`tab${tab === 'invite' ? ' active' : ''}`} onClick={() => setTab('invite')}>Invite</button>
        {iv.attendance === 'slots' && <button className={`tab${tab === 'slots' ? ' active' : ''}`} onClick={() => setTab('slots')}>Schedule{iv.slot_count ? ` (${iv.slot_count})` : ''}</button>}
        <button className={`tab${tab === 'candidates' ? ' active' : ''}`} onClick={() => setTab('candidates')}>Candidates</button>
      </div>

      {tab === 'build' && <Wizard iv={iv} canManage={iv.can_manage} onChange={load} setError={setError} goInvite={() => setTab('invite')} goSlots={() => setTab('slots')} />}
      {tab === 'invite' && <InviteTab iv={iv} canManage={iv.can_manage} onChange={load} setError={setError} />}
      {tab === 'slots' && <SlotsTab iv={iv} canManage={iv.can_manage} onChange={load} setError={setError} />}
      {tab === 'candidates' && <CandidatesTab iv={iv} setError={setError} />}
    </>
  )
}

function StatusControl({ iv, onDone, setError }) {
  const confirm = useConfirm()
  const run = async (st) => { setError(''); try { await api.put(`/interviews/${iv.id}`, { status: st }); onDone() } catch (e) { setError(e.message) } }
  const unpublish = async () => {
    const msg = iv.has_answers
      ? 'Candidates cannot open it until you republish. Those who answered keep their answers.'
      : 'Candidates cannot open it until you republish. Invitations stay valid.'
    if (await confirm(msg, { title: 'Unpublish this interview?', confirmText: 'Unpublish', danger: false })) run('draft')
  }
  if (iv.status === 'draft') return null
  return (
    <div className="row" style={{ gap: 8 }}>
      {iv.status === 'open' && <button className="btn ghost" onClick={() => run('closed')}><Icon name="lock" size={14} /> Close</button>}
      {iv.status === 'closed' && <button className="btn" onClick={() => run('open')}>Reopen</button>}
      <button className="btn ghost" title="Take it offline to edit, then republish" onClick={unpublish}>Unpublish</button>
    </div>
  )
}

// ================= The wizard =================
function Wizard({ iv, canManage, onChange, setError, goInvite, goSlots }) {
  const [sp, setSp] = useSearchParams()
  const step = Math.min(4, Math.max(1, Number(sp.get('step')) || 1))
  const setStep = (s) => setSp({ step: String(s) }, { replace: true })
  const saveRef = useRef(async () => true) // the current step publishes its save() here
  const [busy, setBusy] = useState(false)

  const saveAnd = async (next) => {
    setBusy(true); setError('')
    try { const ok = await saveRef.current(); if (ok !== false) { await onChange(); if (next) next() } }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const done = [!!iv.job_title || !!iv.job_description, iv.questions.length > 0, iv.checks.competency_count > 0 && iv.checks.weights_total === 100, iv.status !== 'draft']

  return (
    <div>
      <div className="row" style={{ gap: 0, marginBottom: 18, flexWrap: 'wrap' }}>
        {STEPS.map((label, k) => {
          const n = k + 1, active = n === step, complete = done[k]
          return (
            <button key={n} onClick={() => saveAnd(() => setStep(n))} disabled={busy} className="row"
              style={{ gap: 10, background: 'none', border: 0, cursor: 'pointer', padding: '6px 10px', flex: '1 1 200px', alignItems: 'center', color: 'inherit' }}>
              <span style={{ width: 28, height: 28, borderRadius: 999, display: 'grid', placeItems: 'center', fontWeight: 700, background: active ? 'var(--accent)' : complete ? '#1f2937' : 'rgba(120,130,160,.18)', color: active || complete ? '#fff' : 'inherit' }}>{complete && !active ? '✓' : n}</span>
              <span style={{ fontWeight: active ? 700 : 500, color: active ? 'var(--accent)' : 'inherit' }}>{label}</span>
              {n < 4 && <span style={{ flex: 1, height: 2, background: 'rgba(120,130,160,.2)', marginLeft: 6 }} />}
            </button>
          )
        })}
      </div>

      {step === 1 && <JobStep iv={iv} canManage={canManage} saveRef={saveRef} onChange={onChange} setError={setError} />}
      {step === 2 && <QuestionsStep iv={iv} canManage={canManage} saveRef={saveRef} onChange={onChange} setError={setError} goStep={setStep} />}
      {step === 3 && <CompetenciesStep iv={iv} canManage={canManage} saveRef={saveRef} onChange={onChange} setError={setError} />}
      {step === 4 && <ReviewStep iv={iv} canManage={canManage} saveRef={saveRef} onChange={onChange} setError={setError} goStep={setStep} goInvite={goInvite} goSlots={goSlots} />}

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 18, flexWrap: 'wrap', gap: 10 }}>
        <div>{step > 1 && <button className="btn ghost" disabled={busy} onClick={() => saveAnd(() => setStep(step - 1))}>← Back</button>}</div>
        {canManage && (
          <div className="row" style={{ gap: 10 }}>
            <button className="btn ghost" disabled={busy} onClick={() => saveAnd(null)}>Save Draft</button>
            {step < 4 && <button className="btn" disabled={busy} onClick={() => saveAnd(() => setStep(step + 1))}>Continue →</button>}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------- Step 1: job details + JD + AI analysis ----------------
function JobStep({ iv, canManage, saveRef, onChange, setError }) {
  const [f, setF] = useState({ title: iv.title, job_title: iv.job_title || '', department: iv.department || '', job_description: iv.job_description || '' })
  const [source, setSource] = useState(iv.jd_file_name ? 'upload' : 'type')
  const [att, setAtt] = useState(null)
  const [fileName, setFileName] = useState(iv.jd_file_name || '')
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [saveState, setSaveState] = useState('')
  const a = iv.jd_analysis
  const dirty = useRef(false)
  const latest = useRef(f)
  latest.current = f

  const save = async () => {
    if (!canManage) return true
    if (!latest.current.title.trim()) { setError('Title is required'); return false }
    await api.put(`/interviews/${iv.id}`, latest.current)
    dirty.current = false
    return true
  }
  saveRef.current = save

  // Everything typed here is saved by itself shortly after typing stops, and
  // once more when leaving the step, so nothing is lost by navigating away.
  useEffect(() => {
    if (!canManage || !dirty.current) return
    setSaveState('saving')
    const t = setTimeout(async () => {
      try { if (await save()) setSaveState('saved') } catch (e) { setSaveState(''); setError(e.message) }
    }, 800)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f])
  useEffect(() => () => { if (dirty.current && canManage) save().catch(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const edit = (patch) => { dirty.current = true; setF((x) => ({ ...x, ...patch })) }

  // A file becomes the job description the moment it is chosen: its text is
  // extracted and stored, whether or not the AI analysis is run afterwards.
  const upload = async (file) => {
    if (!file) return
    setUploading(true); setError('')
    try {
      const attachment = await fileToAttachment(file)
      setAtt(attachment)
      const r = await api.post(`/interviews/${iv.id}/jd-file`, { attachment })
      setFileName(r.jd_file_name || file.name)
      setF((x) => ({ ...x, job_description: r.job_description || '' }))
      dirty.current = false
      setSaveState('saved')
      await onChange()
    } catch (e) { setError(e.message) } finally { setUploading(false) }
  }

  const analyze = async () => {
    setBusy(true); setError('')
    try {
      await save()
      const body = source === 'upload' && att ? { attachment: att } : { job_description: f.job_description }
      const r = await api.post(`/interviews/${iv.id}/analyze-jd`, body)
      if (r.job_description && !f.job_description) setF((x) => ({ ...x, job_description: r.job_description }))
      await onChange()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: 18, alignItems: 'start' }}>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Job Description</h2>
        <div className="small dim" style={{ marginBottom: 12 }}>Provide the job description and let AI extract the key skills and competencies. Everything that follows (questions, scoring, AI evaluation) is grounded in it.</div>
        <div className="field"><label>Interview title *</label><input value={f.title} disabled={!canManage} onChange={(e) => edit({ title: e.target.value })} /></div>
        <div className="grid grid-2">
          <div className="field"><label>Job title *</label><input value={f.job_title} disabled={!canManage} onChange={(e) => edit({ job_title: e.target.value })} placeholder="e.g. Customer Support Specialist" /></div>
          <div className="field"><label>Department</label><input value={f.department} disabled={!canManage} onChange={(e) => edit({ department: e.target.value })} placeholder="e.g. Customer Service" /></div>
        </div>
        <div className="tabs" style={{ marginBottom: 10 }}>
          <button className={`tab${source === 'type' ? ' active' : ''}`} onClick={() => setSource('type')}>Type or paste</button>
          <button className={`tab${source === 'upload' ? ' active' : ''}`} onClick={() => setSource('upload')}>Upload file</button>
        </div>
        {source === 'type' ? (
          <div className="field"><label>Job description *</label>
            <textarea rows="9" value={f.job_description} disabled={!canManage} maxLength={60000} onChange={(e) => edit({ job_description: e.target.value })} placeholder="Paste the full job description here…" />
            <div className="row small dim" style={{ justifyContent: 'space-between' }}>
              <span>{saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? '✓ Saved' : fileName ? `From file: ${fileName}` : ''}</span>
              <span>{f.job_description.length}/60000</span>
            </div>
          </div>
        ) : (
          <div className="field"><label>Job description file</label>
            {fileName && (
              <div className="muted-note" style={{ marginBottom: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'nowrap' }}>
                  <span><Icon name="file-text" size={14} /> <strong>{fileName}</strong></span>
                  {canManage && <button type="button" className="btn ghost sm" style={{ flexShrink: 0 }} onClick={() => setSource('type')}>Edit</button>}
                </div>
                <div className="jd-preview">{f.job_description}</div>
              </div>
            )}
            <input type="file" accept=".pdf,.docx,.xlsx,.txt,.md,.csv" disabled={!canManage || uploading} onChange={(e) => upload(e.target.files?.[0])} />
            <div className="small dim" style={{ marginTop: 4 }}>{uploading ? 'Reading the file…' : 'PDF, Word (.docx), Excel (.xlsx) or text. The text is extracted and stored as the job description as soon as you choose the file.'}</div>
          </div>
        )}
        {canManage && (
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', background: 'rgba(200,45,52,.06)', borderRadius: 10, flexWrap: 'wrap', gap: 10 }}>
            <div><strong><Icon name="sparkles" size={14} /> Analyze with AI</strong><div className="small dim">Extract key competencies, skills and suggested question themes.</div></div>
            <button className="btn" disabled={busy || !iv.ai_available || (!f.job_description.trim() && !att)} onClick={analyze} title={!iv.ai_available ? 'AI is not configured' : ''}>{busy ? 'Analyzing…' : a ? 'Re-analyze JD' : 'Analyze JD'}</button>
          </div>
        )}
        {!iv.ai_available && <div className="small dim" style={{ marginTop: 8 }}>AI is not available right now; you can still write the questions and competencies yourself.</div>}
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}><Icon name="sparkles" size={16} /> AI Analysis Preview</h2>
        {!a ? (
          <>
            <div className="muted-note" style={{ textAlign: 'center', padding: 24 }}>
              <div style={{ fontSize: 28, marginBottom: 6 }}><Icon name="file-text" size={14} /></div>
              <strong>No analysis yet</strong>
              <div className="small dim">Click "Analyze JD" to extract key information from the job description.</div>
            </div>
            <div className="small" style={{ marginTop: 12 }}><strong>What AI will extract:</strong>
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }} className="dim">
                <li>Key responsibilities</li><li>Required skills and competencies</li><li>Suitable question themes</li><li>Suggested evaluation criteria</li>
              </ul>
            </div>
          </>
        ) : (
          <div className="small">
            {a.summary && <p style={{ marginTop: 0 }}>{a.summary}</p>}
            <Block title="Key competencies">{a.competencies?.map((c) => <span key={c.name} className="badge gray" style={{ marginRight: 6, marginBottom: 6 }}>{c.name}{c.weight ? ` ${c.weight}%` : ''}</span>)}</Block>
            <Block title="Key responsibilities"><ul style={{ margin: '4px 0 0 18px' }}>{a.responsibilities?.map((r, k) => <li key={k}>{r}</li>)}</ul></Block>
            <Block title="Required skills">{a.skills?.join(', ')}</Block>
            <Block title="Question themes"><ul style={{ margin: '4px 0 0 18px' }}>{a.question_themes?.map((r, k) => <li key={k}>{r}</li>)}</ul></Block>
            <Block title="Evaluation criteria"><ul style={{ margin: '4px 0 0 18px' }}>{a.evaluation_criteria?.map((r, k) => <li key={k}>{r}</li>)}</ul></Block>
            <div className="dim" style={{ marginTop: 8 }}>Analyzed {iv.jd_analyzed_at ? new Date(iv.jd_analyzed_at).toLocaleString() : ''}{iv.jd_model ? ` · ${iv.jd_model}` : ''}. The competencies are proposed in step 3.</div>
          </div>
        )}
      </div>
    </div>
  )
}
const Block = ({ title, children }) => <div style={{ marginTop: 10 }}><div style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div><div>{children || <span className="dim">—</span>}</div></div>

// Shown on the Questions and Competencies steps once candidates have answered:
// they keep what they answered, edits reach whoever opens the interview from now on.
function AnsweredNotice({ iv, what }) {
  const n = Number(iv.submitted_count || 0)
  const who = n > 0 ? `${n} candidate${n === 1 ? ' has' : 's have'} already answered` : 'A candidate has already started'
  return (
    <div className="muted-note" style={{ marginBottom: 12, borderLeft: '4px solid var(--accent)' }}>
      <strong>{who}.</strong> They keep the {what.toLowerCase()} exactly as they answered them; your changes apply to candidates who open the interview from now on.
      {what === 'Questions' && ' A question that was already answered is retired rather than deleted, so reviewers still see it.'}
    </div>
  )
}

// ---------------- Step 2: questions (write / AI generate / import / refine) ----------------
function QuestionsStep({ iv, canManage, saveRef, onChange, setError, goStep }) {
  saveRef.current = async () => true
  const confirm = useConfirm()
  const [source, setSource] = useState('write')
  const [refining, setRefining] = useState(false)
  const [showJd, setShowJd] = useState(false)
  const a = iv.jd_analysis
  const locked = false // editing stays open after answers: earlier answers keep their own wording

  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)', gap: 18, alignItems: 'start' }}>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>Job Profile</h2>{a && <span className="badge green">Analyzed</span>}</div>
        <div style={{ marginTop: 8 }}><strong>{iv.job_title || iv.title}</strong>{iv.department && <div className="small dim">{iv.department}</div>}</div>
        {iv.job_description && <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setShowJd(!showJd)}>{showJd ? 'Hide JD' : 'View full JD'}</button>}
        {showJd && <div className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', marginTop: 8, padding: 8, background: 'var(--bg-soft,#fafafa)', borderRadius: 8 }}>{iv.job_description}</div>}
        {a ? (
          <div className="small">
            <Block title="Key competencies">{(iv.competencies.length ? iv.competencies : a.competencies || []).map((c) => <span key={c.name} className="badge gray" style={{ marginRight: 6, marginBottom: 6 }}>{c.name}</span>)}</Block>
            <Block title="Key responsibilities"><ul style={{ margin: '4px 0 0 18px' }}>{a.responsibilities?.slice(0, 6).map((r, k) => <li key={k}>{r}</li>)}</ul></Block>
            <Block title="Question themes"><ul style={{ margin: '4px 0 0 18px' }}>{a.question_themes?.slice(0, 6).map((r, k) => <li key={k}>{r}</li>)}</ul></Block>
          </div>
        ) : <div className="muted-note" style={{ marginTop: 10 }}>No AI analysis yet. Go back to step 1 to analyze the job description, or write the questions yourself.</div>}
        <button className="btn ghost sm" style={{ marginTop: 10 }} onClick={() => goStep(1)}>{a ? 'Re-analyze JD' : 'Back to job description'}</button>
      </div>

      <div className="grid" style={{ gap: 14 }}>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div><h2 style={{ margin: 0 }}>Interview Questions</h2><div className="small dim">Write your questions below or generate them with AI. Drag to reorder; edit or refine all at once.</div></div>
          </div>
          {canManage && iv.has_answers && <AnsweredNotice iv={iv} what="Questions" />}
          {canManage && !locked && (
            <>
              <div className="tabs" style={{ margin: '10px 0' }}>
                <button className={`tab${source === 'write' ? ' active' : ''}`} onClick={() => setSource('write')}>Write questions</button>
                <button className={`tab${source === 'ai' ? ' active' : ''}`} onClick={() => setSource('ai')}>AI generate</button>
                <button className={`tab${source === 'import' ? ' active' : ''}`} onClick={() => setSource('import')}>Import from file</button>
              </div>
              {source === 'write' && <WriteQuestion iv={iv} onChange={onChange} setError={setError} />}
              {source === 'ai' && <AiGenerate iv={iv} onChange={onChange} setError={setError} />}
              {source === 'import' && <ImportQuestions iv={iv} onChange={onChange} setError={setError} />}
            </>
          )}
          <Questions iv={iv} canManage={canManage && !locked} onChange={onChange} setError={setError} confirm={confirm} />
          {canManage && !locked && iv.questions.length > 0 && (
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 12, alignItems: 'center' }}>
              <span className="small dim">{iv.questions.length} question{iv.questions.length === 1 ? '' : 's'}</span>
              <button className="btn" disabled={!iv.ai_available} onClick={() => setRefining(true)}><Icon name="sparkles" size={14} /> Refine All with AI</button>
            </div>
          )}
        </div>
      </div>
      {refining && <RefineModal iv={iv} onClose={() => setRefining(false)} onChange={onChange} setError={setError} />}
    </div>
  )
}

function WriteQuestion({ iv, onChange, setError }) {
  const [open, setOpen] = useState(false)
  if (!open) return <button className="btn ghost sm" onClick={() => setOpen(true)}>+ Add question</button>
  return <EditQuestion competencies={iv.competencies} isNew onCancel={() => setOpen(false)}
    onSave={async (payload) => { setError(''); try { await api.post(`/interviews/${iv.id}/questions`, { questions: [payload] }); setOpen(false); onChange() } catch (e) { setError(e.message) } }} />
}

// Adds proposals, creating any competency they name that does not exist yet
async function addProposals(iv, list) {
  const existing = new Map(iv.competencies.map((c) => [c.name.toLowerCase(), c.id]))
  const names = [...new Set(list.map((q) => String(q.competency || '').trim()).filter((n) => n && !existing.has(n.toLowerCase())))]
  if (names.length) {
    const r = await api.post(`/interviews/${iv.id}/competencies`, { competencies: names.map((name) => ({ name })) })
    names.forEach((n, k) => existing.set(n.toLowerCase(), r.ids[k]))
  }
  await api.post(`/interviews/${iv.id}/questions`, { questions: list.map((q) => ({ prompt: q.prompt, help: q.help || '', competency_id: existing.get(String(q.competency || '').toLowerCase()) || null })) })
}

function AiGenerate({ iv, onChange, setError }) {
  const [form, setForm] = useState({ count: 6, focus: '' })
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState(null)
  const [picked, setPicked] = useState(new Set())
  const generate = async () => {
    setBusy(true); setError(''); setDraft(null)
    try { const r = await api.post(`/interviews/${iv.id}/ai-draft`, form); setDraft(r); setPicked(new Set(r.questions.map((_, k) => k))) }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const add = async () => {
    setBusy(true); setError('')
    try { await addProposals(iv, draft.questions.filter((_, k) => picked.has(k))); setDraft(null); onChange() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  if (!iv.ai_available) return <div className="muted-note">AI is not available right now.</div>
  return (
    <div style={{ border: '1px dashed var(--border,#ddd)', borderRadius: 10, padding: 12 }}>
      <div className="small dim" style={{ marginBottom: 8 }}>Questions are generated from the job profile{iv.competencies.length ? ' and mapped to your competencies' : ''}. Nothing is added until you choose.</div>
      <div className="grid grid-2">
        <div className="field" style={{ maxWidth: 160 }}><label>How many</label><input type="number" min="3" max="15" value={form.count} onChange={(e) => setForm({ ...form, count: Number(e.target.value) })} /></div>
        <div className="field"><label>Focus <span className="dim">(optional)</span></label><input value={form.focus} onChange={(e) => setForm({ ...form, focus: e.target.value })} placeholder="e.g. handling difficult customers" /></div>
      </div>
      <button className="btn" disabled={busy} onClick={generate}>{busy ? 'Generating…' : draft ? 'Generate again' : 'Generate with AI'}</button>
      {draft && (
        <div style={{ marginTop: 12 }}>
          {draft.questions.map((q, k) => (
            <label key={k} className="row" style={{ gap: 8, alignItems: 'flex-start', padding: '6px 0', borderBottom: '1px solid var(--border,#eee)' }}>
              <input type="checkbox" style={{ width: 16, marginTop: 3 }} checked={picked.has(k)} onChange={() => { const n = new Set(picked); n.has(k) ? n.delete(k) : n.add(k); setPicked(n) }} />
              <span>{q.prompt}{q.competency && <span className="dim small"> · {q.competency}</span>}</span>
            </label>
          ))}
          <button className="btn" style={{ marginTop: 10 }} disabled={busy || picked.size === 0} onClick={add}>Add {picked.size} question{picked.size === 1 ? '' : 's'}</button>
        </div>
      )}
    </div>
  )
}

function ImportQuestions({ iv, onChange, setError }) {
  const [busy, setBusy] = useState(false)
  const [list, setList] = useState(null)
  const [picked, setPicked] = useState(new Set())
  const pick = async (file) => {
    if (!file) return
    setBusy(true); setError(''); setList(null)
    try { const r = await api.post(`/interviews/${iv.id}/import-questions`, { attachment: await fileToAttachment(file) }); setList(r.questions); setPicked(new Set(r.questions.map((_, k) => k))) }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const add = async () => {
    setBusy(true); setError('')
    try { await api.post(`/interviews/${iv.id}/questions`, { questions: list.filter((_, k) => picked.has(k)).map((q) => ({ prompt: q.prompt })) }); setList(null); onChange() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <div style={{ border: '1px dashed var(--border,#ddd)', borderRadius: 10, padding: 12 }}>
      <div className="small dim" style={{ marginBottom: 8 }}>One question per line (text, CSV, Word or Excel); PDF is read by AI. Review the list before adding.</div>
      <input type="file" accept=".txt,.md,.csv,.docx,.xlsx,.pdf" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
      {list && (
        <div style={{ marginTop: 12 }}>
          {list.length === 0 && <div className="muted-note">No question found in that file.</div>}
          {list.map((q, k) => (
            <label key={k} className="row" style={{ gap: 8, alignItems: 'flex-start', padding: '6px 0', borderBottom: '1px solid var(--border,#eee)' }}>
              <input type="checkbox" style={{ width: 16, marginTop: 3 }} checked={picked.has(k)} onChange={() => { const n = new Set(picked); n.has(k) ? n.delete(k) : n.add(k); setPicked(n) }} />
              <span>{q.prompt}</span>
            </label>
          ))}
          {list.length > 0 && <button className="btn" style={{ marginTop: 10 }} disabled={busy || picked.size === 0} onClick={add}>Add {picked.size} question{picked.size === 1 ? '' : 's'}</button>}
        </div>
      )}
    </div>
  )
}

function RefineModal({ iv, onClose, onChange, setError }) {
  const [opts, setOpts] = useState({ clarity: true, align: true, dedupe: true, structure: true })
  const [busy, setBusy] = useState(false)
  const [items, setItems] = useState(null)
  const [accept, setAccept] = useState(new Set())
  const run = async () => {
    setBusy(true); setError('')
    try { const r = await api.post(`/interviews/${iv.id}/ai-refine`, { options: opts }); setItems(r.items); setAccept(new Set(r.items.filter((x) => x.refined !== x.original || x.drop).map((x) => x.id))) }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const apply = async () => {
    setBusy(true); setError('')
    try { await api.put(`/interviews/${iv.id}/questions/bulk`, { questions: items.filter((x) => accept.has(x.id)).map((x) => ({ id: x.id, prompt: x.refined, drop: x.drop })) }); onChange(); onClose() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const Opt = ({ k, label }) => <label className="row small" style={{ gap: 8, fontWeight: 400, marginBottom: 6 }}><input type="checkbox" style={{ width: 16 }} checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} />{label}</label>
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ width: items ? 960 : 520, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}><h2>{items ? 'AI Refined Questions' : 'Refine Interview Questions with AI'}</h2><button className="btn ghost sm" onClick={onClose}>✕</button></div>
        {!items ? (
          <>
            <div className="small dim" style={{ marginBottom: 10 }}>AI will review all your questions and improve them based on the job description.</div>
            <Opt k="clarity" label="Improve clarity and professionalism" />
            <Opt k="align" label="Align with job requirements and competencies" />
            <Opt k="dedupe" label="Remove duplicates and overlapping questions" />
            <Opt k="structure" label="Suggest better structure and wording" />
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy} onClick={run}>{busy ? 'Refining…' : 'Refine Questions'}</button></div>
          </>
        ) : (
          <>
            <div className="small dim" style={{ marginBottom: 10 }}>Review the refined questions. Tick the ones to keep; unticked rows keep your original wording.</div>
            <div style={{ overflowX: 'auto' }}>
              <table className="table">
                <thead><tr><th style={{ width: 36 }}></th><th>Your original</th><th>AI refined</th></tr></thead>
                <tbody>
                  {items.map((x) => (
                    <tr key={x.id} style={{ opacity: x.drop ? 0.7 : 1 }}>
                      <td><input type="checkbox" style={{ width: 16 }} checked={accept.has(x.id)} onChange={() => { const n = new Set(accept); n.has(x.id) ? n.delete(x.id) : n.add(x.id); setAccept(n) }} /></td>
                      <td className="small">{x.original}</td>
                      <td className="small">{x.drop ? <span className="badge amber">Remove (duplicate)</span> : x.refined}{x.note && <div className="dim">{x.note}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 12 }}><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={busy || accept.size === 0} onClick={apply}>Use Refined Questions ({accept.size})</button></div>
          </>
        )}
      </div>
    </div>
  )
}

function Questions({ iv, canManage, onChange, setError, confirm }) {
  const [editId, setEditId] = useState(null)
  const dragId = useRef(null)
  const [order, setOrder] = useState(iv.questions.map((q) => q.id))
  useEffect(() => { setOrder(iv.questions.map((q) => q.id)) }, [iv.questions])
  const run = async (fn) => { setError(''); try { await fn(); onChange() } catch (e) { setError(e.message) } }
  const qById = Object.fromEntries(iv.questions.map((q) => [q.id, q]))
  const compName = (cid) => iv.competencies.find((c) => c.id === cid)?.name
  const onDrop = (targetId) => {
    if (dragId.current == null || dragId.current === targetId) return
    const next = order.filter((x) => x !== dragId.current)
    next.splice(next.indexOf(targetId), 0, dragId.current)
    dragId.current = null; setOrder(next)
    run(() => api.put(`/interviews/${iv.id}/order`, { ids: next }))
  }
  return (
    <div style={{ marginTop: 10 }}>
      {iv.questions.length === 0 && <div className="muted-note">No question yet.</div>}
      {order.map((qid, idx) => {
        const q = qById[qid]; if (!q) return null
        return (
          <div key={q.id} draggable={canManage && editId == null} onDragStart={() => { dragId.current = q.id }} onDragOver={(e) => e.preventDefault()} onDrop={() => onDrop(q.id)}
            className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', padding: '10px 0', borderBottom: '1px solid var(--border, #eee)', cursor: canManage ? 'grab' : 'default' }}>
            {editId === q.id ? (
              <EditQuestion q={q} competencies={iv.competencies} onCancel={() => setEditId(null)} onSave={(payload) => run(async () => { await api.put(`/interviews/${iv.id}/questions/${q.id}`, payload); setEditId(null) })} />
            ) : (
              <>
                <div style={{ flex: 1 }}>
                  <div className="row" style={{ gap: 8, alignItems: 'baseline' }}><span className="dim mono small">{idx + 1}.</span><strong>{q.prompt}</strong>{!q.required && <span className="badge gray">Optional</span>}</div>
                  <div className="small dim" style={{ marginLeft: 22 }}>
                    {compName(q.competency_id) ? `Competency: ${compName(q.competency_id)}` : <span style={{ color: 'var(--warn,#b45309)' }}>No competency</span>}
                    {iv.timed ? ` · ${fmtMin(limitOf(q))}` : ''}{q.help ? ` · Hint: ${q.help}` : ''}
                  </div>
                </div>
                {canManage && (
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn ghost sm" onClick={() => setEditId(q.id)}><Icon name="edit" size={13} /></button>
                    <button className="btn ghost sm danger" onClick={async () => { if (await confirm('Remove this question?', { danger: true })) run(() => api.delete(`/interviews/${iv.id}/questions/${q.id}`)) }}><Icon name="trash" size={13} /></button>
                  </div>
                )}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

function EditQuestion({ q, competencies, isNew = false, onSave, onCancel }) {
  const [f, setF] = useState({ prompt: q?.prompt || '', help: q?.help || '', competency_id: q?.competency_id || '', required: q ? q.required : true, time_limit_min: q?.time_limit_sec ? q.time_limit_sec / 60 : '' })
  const payload = () => { const { time_limit_min, ...rest } = f; return { ...rest, competency_id: f.competency_id || null, time_limit_sec: Number(time_limit_min) > 0 ? Math.round(Number(time_limit_min) * 60) : null } }
  return (
    <div style={{ flex: 1, ...(isNew ? { marginTop: 10 } : {}) }}>
      <div className="field"><label>Question *</label><textarea autoFocus rows="2" value={f.prompt} onChange={(e) => setF({ ...f, prompt: e.target.value })} placeholder="Ask for a specific example…" /></div>
      <div className="grid grid-2">
        <div className="field"><label>Competency</label>
          <select value={f.competency_id} onChange={(e) => setF({ ...f, competency_id: e.target.value })}><option value="">— none —</option>{competencies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="field"><label>Time limit <span className="dim">(minutes, when timed)</span></label><input type="number" min="0.5" max="30" step="0.5" placeholder={String(DEFAULT_LIMIT / 60)} value={f.time_limit_min} onChange={(e) => setF({ ...f, time_limit_min: e.target.value })} /></div>
      </div>
      <div className="field"><label>Hint <span className="dim">(optional)</span></label><input value={f.help} onChange={(e) => setF({ ...f, help: e.target.value })} /></div>
      <label className="row small" style={{ gap: 8, fontWeight: 400, marginBottom: 10 }}><input type="checkbox" style={{ width: 16 }} checked={f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} /> Required</label>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button className="btn ghost" onClick={onCancel}>Cancel</button><button className="btn" disabled={!f.prompt.trim()} onClick={() => onSave(payload())}>{isNew ? 'Add' : 'Save'}</button></div>
    </div>
  )
}

// ---------------- Step 3: competencies, weights, rating scale, settings ----------------
function CompetenciesStep({ iv, canManage, saveRef, onChange, setError }) {
  const confirm = useConfirm()
  const editable = canManage
  const [weights, setWeights] = useState(Object.fromEntries(iv.competencies.map((c) => [c.id, c.weight ?? ''])))
  const [scale, setScale] = useState(iv.scale_labels)
  const [flags, setFlags] = useState({ require_competency_feedback: iv.require_competency_feedback, show_weights: iv.show_weights })
  const [adding, setAdding] = useState(false)
  const [editId, setEditId] = useState(null)
  const [suggest, setSuggest] = useState(null)
  const [busy, setBusy] = useState(false)
  const dragId = useRef(null)
  const [order, setOrder] = useState(iv.competencies.map((c) => c.id))
  useEffect(() => { setOrder(iv.competencies.map((c) => c.id)); setWeights(Object.fromEntries(iv.competencies.map((c) => [c.id, c.weight ?? '']))) }, [iv.competencies])
  const total = Object.values(weights).reduce((s, w) => s + (Number(w) || 0), 0)

  const save = async () => {
    if (!canManage) return true
    if (iv.competencies.length) await api.put(`/interviews/${iv.id}/competencies/weights`, { weights })
    await api.put(`/interviews/${iv.id}`, { scale_labels: scale, ...flags })
    return true
  }
  saveRef.current = save
  const run = async (fn) => { setError(''); try { await fn(); await onChange() } catch (e) { setError(e.message) } }
  const byId = Object.fromEntries(iv.competencies.map((c) => [c.id, c]))
  const onDrop = (targetId) => {
    if (dragId.current == null || dragId.current === targetId) return
    const next = order.filter((x) => x !== dragId.current); next.splice(next.indexOf(targetId), 0, dragId.current)
    dragId.current = null; setOrder(next); run(() => api.put(`/interviews/${iv.id}/competencies/order`, { ids: next }))
  }
  const suggestAi = async () => { setBusy(true); setError(''); try { setSuggest(await api.post(`/interviews/${iv.id}/ai-competencies`)) } catch (e) { setError(e.message) } finally { setBusy(false) } }
  const applySuggestion = async (replace) => {
    setBusy(true); setError('')
    try {
      if (replace) for (const c of iv.competencies) await api.delete(`/interviews/${iv.id}/competencies/${c.id}`)
      await api.post(`/interviews/${iv.id}/competencies`, { competencies: suggest.competencies })
      setSuggest(null); await onChange()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', gap: 18, alignItems: 'start' }}>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
          <div><h2 style={{ margin: 0 }}>Competencies ({iv.competencies.length})</h2><div className="small dim">Add the competencies this interview measures. They are used for scoring and feedback; weight is per competency, not per question.</div></div>
          {editable && !adding && <button className="btn ghost sm" onClick={() => setAdding(true)}>+ Add competency</button>}
        </div>
        {canManage && iv.has_answers && <AnsweredNotice iv={iv} what="Competencies" />}
        {iv.competencies.length === 0 && <div className="muted-note" style={{ marginTop: 10 }}>No competency yet. Add one, or let AI suggest a set from the job description.</div>}
        {order.map((cid) => {
          const c = byId[cid]; if (!c) return null
          const mapped = iv.questions.filter((q) => q.competency_id === c.id).length
          return (
            <div key={c.id} draggable={editable && editId == null} onDragStart={() => { dragId.current = c.id }} onDragOver={(e) => e.preventDefault()} onDrop={() => onDrop(c.id)}
              className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--border,#eee)', cursor: editable ? 'grab' : 'default' }}>
              {editId === c.id ? (
                <EditComp c={c} onCancel={() => setEditId(null)} onSave={(p) => run(async () => { await api.put(`/interviews/${iv.id}/competencies/${c.id}`, p); setEditId(null) })} />
              ) : (
                <>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ gap: 8 }}><span className="dim">⋮⋮</span><strong>{c.name}</strong>{mapped === 0 && <span className="badge amber" title="No question is mapped to this competency">no question</span>}</div>
                    {c.description && <div className="small dim" style={{ marginLeft: 22 }}>{c.description}</div>}
                  </div>
                  <div className="row" style={{ gap: 6, alignItems: 'center', flexShrink: 0 }}>
                    <label className="small dim" style={{ margin: 0 }}>Weight</label>
                    <input type="number" min="0" max="100" value={weights[c.id] ?? ''} disabled={!canManage} onChange={(e) => setWeights({ ...weights, [c.id]: e.target.value })} style={{ width: 70 }} /><span className="small dim">%</span>
                    {editable && <button className="btn ghost sm" onClick={() => setEditId(c.id)}><Icon name="edit" size={13} /></button>}
                    {editable && <button className="btn ghost sm danger" onClick={async () => { if (await confirm(`Remove competency "${c.name}"?`, { danger: true })) run(() => api.delete(`/interviews/${iv.id}/competencies/${c.id}`)) }}><Icon name="trash" size={13} /></button>}
                  </div>
                </>
              )}
            </div>
          )
        })}
        {adding && <EditComp isNew onCancel={() => setAdding(false)} onSave={(p) => run(async () => { await api.post(`/interviews/${iv.id}/competencies`, p); setAdding(false) })} />}
        {editable && (
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', background: 'rgba(200,45,52,.06)', borderRadius: 10, marginTop: 14, flexWrap: 'wrap', gap: 10 }}>
            <div><strong><Icon name="sparkles" size={14} /> Suggest competencies with AI</strong><div className="small dim">Let AI suggest the most relevant competencies, with weights, based on the job description and the questions.</div></div>
            <button className="btn" disabled={busy || !iv.ai_available} onClick={suggestAi}>{busy ? 'Working…' : 'Generate with AI'}</button>
          </div>
        )}
        {suggest && (
          <div style={{ marginTop: 12, border: '1px dashed var(--border,#ddd)', borderRadius: 10, padding: 12 }}>
            {suggest.competencies.map((c, k) => <div key={k} className="row" style={{ justifyContent: 'space-between', padding: '4px 0' }}><span><strong>{c.name}</strong> <span className="dim small">{c.description}</span></span><span className="mono">{c.weight}%</span></div>)}
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button className="btn" disabled={busy} onClick={() => applySuggestion(false)}>Add to my list</button>
              {iv.competencies.length > 0 && <button className="btn ghost" disabled={busy} onClick={async () => { if (await confirm('Replace your current competencies with the suggestion?', { danger: true })) applySuggestion(true) }}>Replace all</button>}
              <button className="btn ghost" onClick={() => setSuggest(null)}>Dismiss</button>
            </div>
          </div>
        )}
      </div>

      <div className="grid" style={{ gap: 14 }}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Scoring Configuration</h2>
          <div className="small dim">Set how candidates will be scored for each competency.</div>
          <div className="small" style={{ margin: '10px 0', padding: 10, borderRadius: 8, background: 'rgba(37,99,235,.07)' }}><strong>Total weight must equal 100%.</strong> The combined weight of all competencies is used to calculate the final score.</div>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>Total weight</span><strong style={{ color: total === 100 ? 'var(--success,#15803d)' : 'var(--accent)' }}>{total}%</strong></div>
          <div className="sv-rate-bar" style={{ marginTop: 6 }}><div style={{ width: `${Math.min(100, total)}%`, background: total === 100 ? 'var(--success,#15803d)' : 'var(--accent)' }} /></div>
          {canManage && iv.competencies.length > 0 && (
            <div className="row" style={{ gap: 8, marginTop: 10 }}>
              <button className="btn ghost sm" onClick={() => run(() => api.put(`/interviews/${iv.id}/competencies/weights`, { even: true }))}>Distribute evenly</button>
              <button className="btn sm" onClick={() => run(() => api.put(`/interviews/${iv.id}/competencies/weights`, { weights }))}>Save weights</button>
            </div>
          )}
        </div>

        <div className="card">
          <h2 style={{ marginTop: 0 }}>Rating Scale</h2>
          <div className="small dim" style={{ marginBottom: 8 }}>Define the scoring scale. AI and reviewers score every competency against these anchors.</div>
          {scale.map((s, k) => (
            <div key={s.value} className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
              <span className="mono" style={{ width: 22, fontWeight: 700 }}>{s.value}</span>
              <input value={s.label} disabled={!canManage} onChange={(e) => setScale(scale.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)))} style={{ width: 150 }} />
              <input value={s.description} disabled={!canManage} onChange={(e) => setScale(scale.map((x, j) => (j === k ? { ...x, description: e.target.value } : x)))} placeholder="Description" />
            </div>
          ))}
        </div>

        <div className="card">
          <h2 style={{ marginTop: 0 }}>Additional Settings <span className="dim small">(optional)</span></h2>
          <div className="toggle-row"><span className="small"><strong>Require competency-wise feedback</strong><br /><span className="dim">Reviewers must write a note for each competency</span></span>
            <label className="switch"><input type="checkbox" checked={flags.require_competency_feedback} disabled={!canManage} onChange={(e) => setFlags({ ...flags, require_competency_feedback: e.target.checked })} /><span className="slider" /></label></div>
          <div className="toggle-row"><span className="small"><strong>Show competency weights to reviewers</strong><br /><span className="dim">Off by default: reviewers score each competency on its merits; weights still apply in the score</span></span>
            <label className="switch"><input type="checkbox" checked={flags.show_weights} disabled={!canManage} onChange={(e) => setFlags({ ...flags, show_weights: e.target.checked })} /><span className="slider" /></label></div>
          <div className="small dim" style={{ marginTop: 6 }}>Scale and settings are saved with Save Draft / Continue.</div>
        </div>
      </div>
    </div>
  )
}

function EditComp({ c, isNew = false, onSave, onCancel }) {
  const [f, setF] = useState({ name: c?.name || '', description: c?.description || '', weight: c?.weight ?? '' })
  return (
    <div style={{ flex: 1, marginTop: isNew ? 10 : 0 }}>
      <div className="grid grid-2">
        <div className="field"><label>Name *</label><input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Communication" /></div>
        <div className="field"><label>Weight (%)</label><input type="number" min="0" max="100" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} /></div>
      </div>
      <div className="field"><label>What good looks like</label><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="One sentence used by AI and reviewers when scoring" /></div>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button className="btn ghost sm" onClick={onCancel}>Cancel</button><button className="btn sm" disabled={!f.name.trim()} onClick={() => onSave({ ...f, weight: f.weight === '' ? null : Number(f.weight) })}>{isNew ? 'Add' : 'Save'}</button></div>
    </div>
  )
}

// ---------------- Step 4: review, settings, publish ----------------
function ReviewStep({ iv, canManage, saveRef, onChange, setError, goStep, goInvite, goSlots }) {
  const [s, setS] = useState({ intro: iv.intro || '', answer_type: iv.answer_type, attendance: iv.attendance || 'anytime', opens_at: toInput(iv.opens_at), closes_at: toInput(iv.closes_at), meeting_url: iv.meeting_url || '', booking_cutoff_hours: iv.booking_cutoff_hours ?? 24, thanks_message: iv.thanks_message || '', require_camera: iv.require_camera !== false, dq_tab_switch: !!iv.dq_tab_switch, dq_multiple_faces: !!iv.dq_multiple_faces, dq_face_missing_limit: iv.dq_face_missing_limit ?? '', ai_assist: iv.ai_assist !== false, assist_language: iv.assist_language || '' })
  const [busy, setBusy] = useState(false)
  const totalSec = iv.questions.reduce((sum, q) => sum + limitOf(q), 0)
  const timedSession = s.attendance === 'session' && iv.mode === 'ai'
  const derivedClose = timedSession && s.opens_at ? toInput(new Date(new Date(s.opens_at).getTime() + totalSec * 1000).toISOString()) : ''
  const lockAtt = !canManage || iv.in_progress_count > 0
  const save = async () => {
    if (!canManage) return true
    await api.put(`/interviews/${iv.id}`, {
      ...s,
      opens_at: s.attendance === 'slots' ? null : toIso(s.opens_at),
      closes_at: s.attendance === 'anytime' ? toIso(s.closes_at) : s.attendance === 'slots' ? null : undefined,
      meeting_url: s.meeting_url || null,
      booking_cutoff_hours: Number(s.booking_cutoff_hours) || 0,
    })
    return true
  }
  saveRef.current = save
  const publish = async () => {
    setBusy(true); setError('')
    try { await save(); await api.put(`/interviews/${iv.id}`, { status: 'open' }); await onChange(); goInvite() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const chk = iv.checks
  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 18, alignItems: 'start' }}>
      <div className="grid" style={{ gap: 14 }}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Ready to publish?</h2>
          {chk.problems.map((p, k) => <div key={k} className="row small" style={{ gap: 8, color: 'var(--accent)', marginBottom: 4 }}>✕ {p}</div>)}
          {chk.unmapped.length > 0 && <div className="row small" style={{ gap: 8, color: 'var(--warn,#b45309)', marginBottom: 4 }}><Icon name="alert" size={14} /> No question is mapped to: {chk.unmapped.join(', ')} (they cannot be evidenced)</div>}
          {chk.ok && <div className="row small" style={{ gap: 8, color: 'var(--success,#15803d)' }}>✓ Everything checks out{iv.status !== 'draft' ? ' — already published' : ''}.</div>}
          {canManage && iv.status === 'draft' && <button className="btn" style={{ marginTop: 12 }} disabled={busy || !chk.ok} onClick={publish}>{busy ? 'Publishing…' : iv.sent_at ? 'Republish →' : 'Publish & invite candidates →'}</button>}
          {canManage && iv.status === 'draft' && iv.sent_at && <div className="small dim" style={{ marginTop: 8 }}>Republishing makes it available again to everyone already invited, with your changes.</div>}
        </div>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ margin: 0 }}>Summary</h2></div>
          <Row label="Job" onEdit={() => goStep(1)}>{iv.job_title || '—'}{iv.department ? ` · ${iv.department}` : ''}{iv.jd_analysis ? ' · AI analysis ✓' : ' · no AI analysis'}</Row>
          <Row label="Questions" onEdit={() => goStep(2)}>{iv.questions.length}{timedSession ? ` · ${fmtMin(totalSec)} in total` : ''}</Row>
          <Row label="Attendance">{attendanceLabel(s.attendance)}{s.attendance === 'slots' ? ` · ${iv.slot_count || 0} time${iv.slot_count === 1 ? '' : 's'}, ${iv.booked_count || 0} booked` : s.attendance === 'session' && s.opens_at ? ` · ${new Date(s.opens_at).toLocaleString()}` : ''}</Row>
          <Row label="Competencies" onEdit={() => goStep(3)}>{iv.competencies.map((c) => `${c.name} ${c.weight ?? 0}%`).join(', ') || '—'} <span className="dim">(total {chk.weights_total}%)</span></Row>
          <Row label="Type">{iv.mode === 'live' ? 'Live interview' : `AI interview · ${answerTypeLabel(s.answer_type)}`}</Row>
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Candidate-facing settings</h2>
        <div className="field"><label>Introduction shown to the candidate</label><textarea rows="2" value={s.intro} disabled={!canManage} onChange={(e) => setS({ ...s, intro: e.target.value })} /></div>
        {iv.mode === 'ai' && <div className="field"><label>Candidates answer with</label>
          <select value={s.answer_type} disabled={!canManage || !!iv.sent_at} onChange={(e) => setS({ ...s, answer_type: e.target.value })}><option value="either">Text or audio (their choice)</option><option value="text">Text only</option><option value="audio">Audio only</option></select></div>}
        {iv.mode === 'ai' && (
          <div style={{ padding: '12px 14px', border: '1px solid var(--border,#e5e7eb)', borderRadius: 10, marginBottom: 12 }}>
            <label className="row" style={{ gap: 10, alignItems: 'center', fontWeight: 600 }}>
              <input type="checkbox" style={{ width: 16 }} checked={s.require_camera} disabled={!canManage} onChange={(e) => setS({ ...s, require_camera: e.target.checked })} /> Require the camera <span className="small dim" style={{ fontWeight: 400 }}>candidates cannot start without it</span>
            </label>
            <div className="small dim" style={{ marginTop: 6 }}>The camera lets assessors watch live and keeps a still per question as evidence of presence. Only the audio and text answers are recorded, never the video. Untick to let candidates without a camera take this interview.</div>
          </div>
        )}
        {iv.mode === 'ai' && (
          <div style={{ padding: '12px 14px', border: '1px solid var(--border,#e5e7eb)', borderRadius: 10, marginBottom: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Integrity rules <span className="dim" style={{ fontWeight: 400 }}>(the candidate is told before starting)</span></div>
            <label className="row" style={{ gap: 10, alignItems: 'center', marginBottom: 6 }}>
              <input type="checkbox" style={{ width: 16 }} checked={s.dq_tab_switch} disabled={!canManage} onChange={(e) => setS({ ...s, dq_tab_switch: e.target.checked })} /> Leaving the interview tab disqualifies immediately
            </label>
            <label className="row" style={{ gap: 10, alignItems: 'center', marginBottom: 6 }}>
              <input type="checkbox" style={{ width: 16 }} checked={s.dq_multiple_faces} disabled={!canManage || !s.require_camera} onChange={(e) => setS({ ...s, dq_multiple_faces: e.target.checked })} /> A second person in view disqualifies immediately
            </label>
            <label className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input type="checkbox" style={{ width: 16 }} checked={!!s.dq_face_missing_limit} disabled={!canManage || !s.require_camera} onChange={(e) => setS({ ...s, dq_face_missing_limit: e.target.checked ? 3 : '' })} /> Disqualify when the face is not identified
              <input type="number" min="1" max="20" style={{ width: 64 }} value={s.dq_face_missing_limit || ''} disabled={!canManage || !s.dq_face_missing_limit} onChange={(e) => setS({ ...s, dq_face_missing_limit: e.target.value })} /> times
            </label>
            <div className="small dim" style={{ marginTop: 6 }}>Disqualified candidates can be given a second chance from their review page by an admin, or by an assessor who was granted that permission. Questions cannot be copied out of the interview page.</div>
          </div>
        )}
        {iv.mode === 'live' && (
          <div style={{ padding: '12px 14px', border: '1px solid var(--border,#e5e7eb)', borderRadius: 10, marginBottom: 12 }}>
            <label className="row" style={{ gap: 10, alignItems: 'center', fontWeight: 600 }}>
              <input type="checkbox" style={{ width: 16 }} checked={s.ai_assist} disabled={!canManage} onChange={(e) => setS({ ...s, ai_assist: e.target.checked })} /> <Icon name="sparkles" size={15} /> AI assistant in the interview room
            </label>
            <div className="small dim" style={{ marginTop: 6 }}>What is said in the room is written down as text. While the candidate answers, the AI suggests a score per competency and follow-up questions to the interviewers; when the interview ends it writes a report that can be downloaded as a PDF. The interviewers decide the scores. The sound and the video are not recorded.</div>
            {s.ai_assist && (
              <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
                <label>Language spoken in the interview</label>
                <select value={s.assist_language} disabled={!canManage} onChange={(e) => setS({ ...s, assist_language: e.target.value })}><option value="">Detect it automatically</option><option value="en">English</option><option value="fr">French</option></select>
                <div className="small dim" style={{ marginTop: 4 }}>Choosing the language makes the transcript more accurate. Speech in Kinyarwanda cannot be written down yet.</div>
              </div>
            )}
          </div>
        )}
        <div style={{ padding: '12px 14px', border: '1px solid var(--border,#e5e7eb)', borderRadius: 10, marginBottom: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>How candidates attend</div>
          {canManage && iv.in_progress_count > 0 && <div className="small dim" style={{ margin: '4px 0 8px' }}><Icon name="lock" size={14} /> {iv.in_progress_count} candidate{iv.in_progress_count === 1 ? ' is' : 's are'} answering right now, so the attendance cannot change. Unpublish the interview or wait until they finish.</div>}
          {ATTENDANCE.map((o) => (
            <label key={o.value} className="row attend-opt" style={{ gap: 10, alignItems: 'flex-start', marginBottom: 6 }}>
              <input type="radio" name="attendance" style={{ width: 16, marginTop: 3 }} checked={s.attendance === o.value} disabled={lockAtt} onChange={() => setS({ ...s, attendance: o.value })} />
              <span><strong>{o.label}</strong>{o.value === 'anytime' && <span className="small dim" style={{ fontWeight: 400 }}> · default</span>}<br /><span className="small dim">{o.hint(iv.mode)}</span></span>
            </label>
          ))}
          {s.attendance === 'anytime' && (
            <div className="grid grid-2" style={{ marginTop: 8 }}>
              <div className="field"><label>Opens at <span className="dim">(optional)</span></label><input type="datetime-local" value={s.opens_at} disabled={!canManage} onChange={(e) => setS({ ...s, opens_at: e.target.value })} /></div>
              <div className="field"><label>Closes at <span className="dim">(optional)</span></label><input type="datetime-local" value={s.closes_at} disabled={!canManage} onChange={(e) => setS({ ...s, closes_at: e.target.value })} /></div>
            </div>
          )}
          {s.attendance === 'session' && (
            <div className="grid grid-2" style={{ marginTop: 8 }}>
              <div className="field"><label>Starts at</label><input type="datetime-local" value={s.opens_at} disabled={!canManage} onChange={(e) => setS({ ...s, opens_at: e.target.value })} /></div>
              {iv.mode === 'ai'
                ? <div className="field"><label>Ends at <span className="dim">(automatic: start + question time)</span></label><input type="datetime-local" value={derivedClose} disabled readOnly /></div>
                : <div className="small dim" style={{ alignSelf: 'end', marginBottom: 14 }}>Everyone joins the interview room in Signhire at that time: no external meeting link is needed.</div>}
            </div>
          )}
          {s.attendance === 'slots' && (
            <div style={{ marginTop: 8 }}>
              <div className="grid grid-2">
                <div className="field"><label>Candidates may change their time until</label>
                  <div className="row" style={{ gap: 6 }}><input type="number" min="0" max="240" style={{ width: 80 }} value={s.booking_cutoff_hours} disabled={!canManage} onChange={(e) => setS({ ...s, booking_cutoff_hours: e.target.value })} /> <span className="small dim">hours before their time</span></div></div>
              </div>
              <div className="small dim">
                Publish the schedule in the <a href="#" onClick={(e) => { e.preventDefault(); goSlots() }}>Schedule</a> tab{iv.slot_count ? ` (${iv.slot_count} time${iv.slot_count === 1 ? '' : 's'} so far, ${iv.booked_count || 0} booked)` : ''}.
                {iv.mode === 'ai' ? " The booked time is the candidate's window: Start unlocks when it begins and the interview must be finished before it ends." : " Booking sets the candidate's time; they join the interview room in Signhire from their dashboard."}
              </div>
            </div>
          )}
        </div>
        <div className="field"><label>Thank-you message after submitting</label><textarea rows="2" value={s.thanks_message} disabled={!canManage} onChange={(e) => setS({ ...s, thanks_message: e.target.value })} /></div>
      </div>
    </div>
  )
}
const Row = ({ label, children, onEdit }) => <div className="row" style={{ justifyContent: 'space-between', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border,#eee)' }}><div><div className="small dim">{label}</div><div>{children}</div></div>{onEdit && <button className="btn ghost sm" onClick={onEdit}>Edit</button>}</div>

// ---------------- Invite tab ----------------
function InviteTab({ iv, canManage, onChange, setError }) {
  const [email, setEmail] = useState({ email_subject: iv.email_subject || '', email_body: iv.email_body || '' })
  const [preview, setPreview] = useState(null)
  const [mode, setMode] = useState('all')
  const [exams, setExams] = useState([])
  const [examId, setExamId] = useState('')
  const [audience, setAudience] = useState([])
  const [picked, setPicked] = useState(new Set())
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const loadAudience = (ex = '') => api(`/interviews/${iv.id}/audience${ex ? `?exam_id=${ex}` : ''}`).then(setAudience).catch((e) => setError(e.message))
  useEffect(() => { loadAudience(); api(`/interviews/${iv.id}/exams`).then(setExams).catch(() => {}); refreshPreview() }, [])
  useEffect(() => { if (mode === 'exam' && examId) loadAudience(examId); else if (mode !== 'exam') loadAudience() }, [mode, examId])
  const refreshPreview = () => api(`/interviews/${iv.id}/email-preview`).then(setPreview).catch(() => {})
  const saveEmail = async () => { setError(''); try { await api.put(`/interviews/${iv.id}`, email); refreshPreview() } catch (e) { setError(e.message) } }
  const toggle = (uid) => { const n = new Set(picked); n.has(uid) ? n.delete(uid) : n.add(uid); setPicked(n) }
  const notInvited = audience.filter((u) => !u.invited)
  // Search within the audience (name, email, candidate number); the list shows only matches
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const shown = needle ? audience.filter((u) => `${u.name || ''} ${u.email || ''} ${u.candidate_no || ''}`.toLowerCase().includes(needle)) : audience
  const shownSelectable = shown.filter((u) => !u.invited)
  const selectShown = () => { const n = new Set(picked); shownSelectable.forEach((u) => n.add(u.id)); setPicked(n) }
  const pickedPeople = audience.filter((u) => picked.has(u.id))
  const send = async () => {
    setError(''); setResult(''); setBusy(true)
    try {
      const body = mode === 'some' ? { user_ids: [...picked] } : { all: true, ...(mode === 'exam' && examId ? { exam_id: Number(examId) } : {}) }
      const r = await api.post(`/interviews/${iv.id}/send`, body)
      setResult(`Sent to ${r.sent} candidate(s)${r.skipped ? `, ${r.skipped} already invited` : ''}.`)
      setPicked(new Set()); loadAudience(mode === 'exam' ? examId : ''); onChange()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  if (!canManage) return <div className="muted-note">You do not have permission to send this interview.</div>
  if (iv.status === 'draft') return <div className="card muted-note">Publish the interview first (Build → Review & Publish), then invite candidates here.</div>
  return (
    <div className="grid" style={{ gap: 18 }}>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Invitation email</h2>
        <div className="field"><label>Subject</label><input value={email.email_subject} onChange={(e) => setEmail({ ...email, email_subject: e.target.value })} /></div>
        <div className="field"><label>Body</label><textarea rows="7" value={email.email_body} onChange={(e) => setEmail({ ...email, email_body: e.target.value })} /></div>
        <div className="small dim" style={{ marginBottom: 8 }}>Placeholders: {'{name} {interview} {organization} {how_line} {closing_line} {link}'} <span title="How the candidate attends: a sentence that follows the attendance setting">({'{how_line}'} follows the attendance setting)</span></div>
        <button className="btn ghost" onClick={saveEmail}>Save & preview</button>
        {preview && <div className="card" style={{ marginTop: 12, background: 'var(--bg-soft, #fafafa)' }}><div className="small dim">Subject</div><div style={{ marginBottom: 8 }}>{preview.subject}</div><div className="small dim">Body</div><div style={{ whiteSpace: 'pre-wrap' }}>{preview.body}</div></div>}
      </div>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Recipients</h2>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', marginBottom: 10 }}>
          <label className="row small" style={{ gap: 6 }}><input type="radio" style={{ width: 15 }} checked={mode === 'all'} onChange={() => setMode('all')} /> All candidates</label>
          <label className="row small" style={{ gap: 6 }}><input type="radio" style={{ width: 15 }} checked={mode === 'some'} onChange={() => setMode('some')} /> Selected people</label>
          {exams.length > 0 && <label className="row small" style={{ gap: 6 }}><input type="radio" style={{ width: 15 }} checked={mode === 'exam'} onChange={() => setMode('exam')} /> Took a specific exam</label>}
        </div>
        {mode === 'exam' && <div className="field"><label>Exam</label><select value={examId} onChange={(e) => setExamId(e.target.value)}><option value="">— choose an exam —</option>{exams.map((e) => <option key={e.id} value={e.id}>{e.code} — {e.title} ({e.finished} finished)</option>)}</select></div>}
        <div className="small dim" style={{ marginBottom: 8 }}>{audience.length} candidate(s){mode === 'exam' && !examId ? ' — choose an exam' : ''} · {notInvited.length} not yet invited</div>
        {mode === 'some' && (
          <>
            <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, email or candidate number…" style={{ flex: 1, minWidth: 240 }} autoFocus />
              {q && <button className="btn ghost sm" onClick={() => setQ('')}>Clear</button>}
              {needle && shownSelectable.length > 0 && <button className="btn ghost sm" onClick={selectShown}>Select the {shownSelectable.length} shown</button>}
            </div>
            {pickedPeople.length > 0 && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                {pickedPeople.map((u) => (
                  <span key={u.id} className="badge blue" style={{ cursor: 'pointer' }} title="Remove" onClick={() => toggle(u.id)}>{u.name || u.email} ✕</span>
                ))}
                <button className="btn ghost sm" onClick={() => setPicked(new Set())}>Clear selection</button>
              </div>
            )}
            {needle && <div className="small dim" style={{ marginBottom: 6 }}>{shown.length} of {audience.length} match “{q.trim()}”</div>}
          </>
        )}
        <div style={{ maxHeight: 280, overflow: 'auto', border: '1px solid var(--border, #eee)', borderRadius: 8 }}>
          {(mode === 'some' ? shown : audience).map((u) => (
            <label key={u.id} className="row" style={{ gap: 8, padding: '6px 10px', borderBottom: '1px solid var(--border, #f0f0f0)', opacity: u.invited ? 0.5 : 1 }}>
              {mode === 'some' && <input type="checkbox" style={{ width: 15 }} disabled={u.invited} checked={picked.has(u.id)} onChange={() => toggle(u.id)} />}
              <span style={{ flex: 1 }}>{u.name || u.email} <span className="dim small">{u.email}{u.candidate_no ? ` · ${u.candidate_no}` : ''}</span></span>
              {u.invited && <span className="badge gray">Invited</span>}
            </label>
          ))}
          {audience.length === 0 && <div className="muted-note" style={{ padding: 10 }}>No candidate here yet.</div>}
          {audience.length > 0 && mode === 'some' && needle && shown.length === 0 && <div className="muted-note" style={{ padding: 10 }}>Nobody matches “{q.trim()}”.</div>}
        </div>
        {result && <div className="small" style={{ color: 'var(--green, green)', marginTop: 10 }}>{result}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" disabled={busy || (mode === 'some' && picked.size === 0) || (mode === 'exam' && !examId)} onClick={send}>{mode === 'some' ? `Send to ${picked.size} selected` : 'Send'}</button>
        </div>
      </div>
    </div>
  )
}

// ---------------- Schedule tab (booked-schedule attendance; "slots" in the API) ----------------
const pad2 = (n) => String(n).padStart(2, '0')
const localDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const hm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const dayOf = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
// A day grid: from..to on one date (and the following working days when repeat > 0)
function buildGrid(g) {
  const out = []
  if (!g.date || !g.from || !g.to) return out
  const minutes = Math.max(5, Number(g.minutes) || 30), gap = Math.max(0, Number(g.gap) || 0)
  const [fh, fm] = g.from.split(':').map(Number), [th, tm] = g.to.split(':').map(Number)
  const base = new Date(`${g.date}T00:00`)
  let days = 0, offset = 0
  while (days <= Math.min(60, Number(g.repeat) || 0) && offset < 120) {
    const d = new Date(base); d.setDate(base.getDate() + offset); offset++
    if (offset > 1 && (d.getDay() === 0 || d.getDay() === 6)) continue
    days++
    let t = new Date(d); t.setHours(fh, fm, 0, 0)
    const end = new Date(d); end.setHours(th, tm, 0, 0)
    while (t.getTime() + minutes * 60e3 <= end.getTime()) {
      const e = new Date(t.getTime() + minutes * 60e3)
      out.push({ starts_at: t.toISOString(), ends_at: e.toISOString() })
      t = new Date(e.getTime() + gap * 60e3)
    }
  }
  return out
}

function SlotsTab({ iv, canManage, onChange, setError }) {
  const confirm = useConfirm()
  const [data, setData] = useState(null)
  const [gen, setGen] = useState({ date: localDate(new Date(Date.now() + 86400e3)), from: '09:00', to: '12:00', minutes: 30, gap: 0, repeat: 0, capacity: 1, label: '', meeting_url: '' })
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState('')
  const [editing, setEditing] = useState(null)
  const [menuFor, setMenuFor] = useState(null)
  const load = () => api(`/interviews/${iv.id}/slots`).then(setData).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  useEffect(() => {
    if (menuFor == null) return
    const close = () => setMenuFor(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuFor])
  const preview = buildGrid(gen)
  const run = async (fn, okMsg) => { setBusy(true); setError(''); setInfo(''); try { const r = await fn(); if (okMsg) setInfo(typeof okMsg === 'function' ? okMsg(r) : okMsg); await load(); onChange() } catch (e) { setError(e.message) } finally { setBusy(false) } }
  const add = () => run(() => api.post(`/interviews/${iv.id}/slots`, { slots: preview.map((p) => ({ ...p, capacity: Number(gen.capacity) || 1, label: gen.label, meeting_url: gen.meeting_url })) }), (r) => `${r.created} time${r.created === 1 ? '' : 's'} added${r.skipped ? `, ${r.skipped} already existed` : ''}.`)
  const remove = async (s) => {
    setMenuFor(null)
    if (s.booked > 0) {
      if (!(await confirm(`${s.booked} candidate${s.booked === 1 ? ' has' : 's have'} booked this time. Remove it anyway? They will be emailed to choose another time.`, { title: 'Remove a booked time?', confirmText: 'Remove and release', danger: true }))) return
      return run(() => api.delete(`/interviews/${iv.id}/slots/${s.id}?force=1`), (r) => `Time removed, ${r.released} candidate${r.released === 1 ? '' : 's'} asked to rebook.`)
    }
    if (await confirm(`Remove ${dayOf(s.starts_at)}, ${hm(s.starts_at)} from the schedule?`, { danger: true })) run(() => api.delete(`/interviews/${iv.id}/slots/${s.id}`))
  }
  const assign = (inviteId, slotId) => run(() => api.post(`/interviews/invites/${inviteId}/book`, { slot_id: slotId }), slotId ? 'Candidate placed and emailed.' : 'Booking released; the candidate was emailed.')
  if (!data) return <div className="dim">…</div>
  const days = []
  for (const s of data.slots) { const k = dayOf(s.starts_at); const last = days[days.length - 1]; if (last && last[0] === k) last[1].push(s); else days.push([k, [s]]) }
  const open = data.slots.filter((s) => new Date(s.ends_at).getTime() > Date.now() && s.free > 0)
  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 18, alignItems: 'start' }}>
      <div className="grid" style={{ gap: 14 }}>
        {canManage && (
          <div className="card">
            <h2 style={{ marginTop: 0 }}>Add to the schedule</h2>
            <div className="grid grid-2">
              <div className="field"><label>Date</label><input type="date" value={gen.date} onChange={(e) => setGen({ ...gen, date: e.target.value })} /></div>
              <div className="field"><label>And the following working days</label><input type="number" min="0" max="60" value={gen.repeat} onChange={(e) => setGen({ ...gen, repeat: e.target.value })} /></div>
              <div className="field"><label>From</label><input type="time" value={gen.from} onChange={(e) => setGen({ ...gen, from: e.target.value })} /></div>
              <div className="field"><label>To</label><input type="time" value={gen.to} onChange={(e) => setGen({ ...gen, to: e.target.value })} /></div>
              <div className="field"><label>Duration of each time (minutes)</label><input type="number" min="5" max="600" step="5" value={gen.minutes} onChange={(e) => setGen({ ...gen, minutes: e.target.value })} /></div>
              <div className="field"><label>Break between times (minutes)</label><input type="number" min="0" max="120" step="5" value={gen.gap} onChange={(e) => setGen({ ...gen, gap: e.target.value })} /></div>
              <div className="field"><label>Candidates per time</label><input type="number" min="1" max="500" value={gen.capacity} onChange={(e) => setGen({ ...gen, capacity: e.target.value })} />
                <div className="small dim" style={{ marginTop: 4 }}>1 = one-to-one; more = a group or panel session</div></div>
              <div className="field"><label>Label <span className="dim">(optional: room, panel…)</span></label><input value={gen.label} maxLength={120} onChange={(e) => setGen({ ...gen, label: e.target.value })} placeholder="e.g. Panel A" /></div>
            </div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span className="small dim">{preview.length ? `${preview.length} time${preview.length === 1 ? '' : 's'}, ${preview.length * (Number(gen.capacity) || 1)} place${preview.length * (Number(gen.capacity) || 1) === 1 ? '' : 's'} in total` : 'Pick a date and a time range'}</span>
              <button className="btn" disabled={busy || !preview.length} onClick={add}><Icon name="plus" size={14} /> Add {preview.length || ''} time{preview.length === 1 ? '' : 's'}</button>
            </div>
            {info && <div className="small" style={{ color: 'var(--success)', marginTop: 8 }}>{info}</div>}
          </div>
        )}
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Not booked yet ({data.unbooked.length})</h2>
          {data.unbooked.length === 0 && <div className="muted-note">Everyone invited has a time.</div>}
          {data.unbooked.map((p) => (
            <div key={p.id} className="list-item" style={{ alignItems: 'center', gap: 10 }}>
              <div style={{ minWidth: 0 }}>{p.name || p.email}<div className="small dim">{p.email}{p.candidate_no ? ` · ${p.candidate_no}` : ''}</div></div>
              {canManage && open.length > 0 && (
                <select style={{ width: 'auto', maxWidth: 260 }} value="" disabled={busy} onChange={(e) => e.target.value && assign(p.id, Number(e.target.value))} title="Place this candidate in the schedule">
                  <option value="">Place in the schedule…</option>
                  {open.map((s) => <option key={s.id} value={s.id}>{new Date(s.starts_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{s.label ? ` · ${s.label}` : ''} ({s.free} free)</option>)}
                </select>
              )}
            </div>
          ))}
          {data.unbooked.length > 0 && <div className="small dim" style={{ marginTop: 8 }}>Candidates choose their own time from their dashboard. Use “Remind everyone pending” in the Candidates tab to nudge them.</div>}
        </div>
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>Schedule ({data.slots.length})</h2>
          <span className="small dim">{data.slots.reduce((n, s) => n + s.booked, 0)} booked · {data.slots.reduce((n, s) => n + s.free, 0)} free</span>
        </div>
        {data.slots.length === 0 && <div className="muted-note">Nothing scheduled yet. {canManage ? 'Add times on the left: candidates can only book once the schedule exists.' : ''}</div>}
        {days.map(([day, slots]) => (
          <div key={day}>
            <div className="slot-day">{day}</div>
            {slots.map((s) => (
              <div key={s.id} className={`slot-row${new Date(s.ends_at).getTime() < Date.now() ? ' past' : ''}`}>
                {editing?.id === s.id ? (
                  <EditSlot s={editing} live={iv.mode === 'live'} onCancel={() => setEditing(null)} onSave={(patch) => run(() => api.put(`/interviews/${iv.id}/slots/${s.id}`, patch), (r) => (r.notified ? `Time updated, ${r.notified} candidate${r.notified === 1 ? '' : 's'} notified.` : 'Time updated.')).then(() => setEditing(null))} />
                ) : (
                  <>
                    <div style={{ minWidth: 110, fontWeight: 600 }}><Icon name="clock" size={14} /> {hm(s.starts_at)} – {hm(s.ends_at)}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {s.label && <span className="badge gray">{s.label}</span>}
                        <span className={`badge ${s.free === 0 ? 'amber' : 'green'}`}>{s.booked}/{s.capacity} booked</span>
                      </div>
                      {s.candidates.length > 0 && (
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                          {s.candidates.map((p) => <span key={p.id} className="chip" title={p.email}>{p.name || p.email}{canManage && p.status === 'sent' && <button className="chip-x" title="Release this booking" disabled={busy} onClick={() => assign(p.id, null)}>✕</button>}</span>)}
                        </div>
                      )}
                    </div>
                    {canManage && (
                      <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                        <button className="kebab" aria-label="Time actions" title="Time actions" onClick={() => setMenuFor(menuFor === s.id ? null : s.id)}>⋮</button>
                        {menuFor === s.id && (
                          <div className="kebab-menu" style={{ minWidth: 170 }}>
                            <button onClick={() => { setMenuFor(null); setEditing(s) }}><Icon name="pencil" size={14} /> Edit time</button>
                            <div className="sep" />
                            <button className="danger" onClick={() => remove(s)}><Icon name="trash" size={14} /> Remove time</button>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function EditSlot({ s, live, onSave, onCancel }) {
  const [f, setF] = useState({ starts_at: toInput(s.starts_at), ends_at: toInput(s.ends_at), capacity: s.capacity, label: s.label || '', meeting_url: s.meeting_url || '' })
  return (
    <div style={{ flex: 1 }}>
      <div className="grid grid-2">
        <div className="field"><label>Starts</label><input type="datetime-local" value={f.starts_at} onChange={(e) => setF({ ...f, starts_at: e.target.value })} /></div>
        <div className="field"><label>Ends</label><input type="datetime-local" value={f.ends_at} onChange={(e) => setF({ ...f, ends_at: e.target.value })} /></div>
        <div className="field"><label>Candidates per time</label><input type="number" min={Math.max(1, s.booked)} max="500" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></div>
        <div className="field"><label>Label</label><input value={f.label} maxLength={120} onChange={(e) => setF({ ...f, label: e.target.value })} /></div>
      </div>
      {s.booked > 0 && <div className="small dim" style={{ marginBottom: 8 }}>{s.booked} candidate{s.booked === 1 ? ' is' : 's are'} booked here: the new time is emailed to them.</div>}
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn ghost sm" onClick={onCancel}>Cancel</button>
        <button className="btn sm" onClick={() => onSave({ starts_at: toIso(f.starts_at), ends_at: toIso(f.ends_at), capacity: Number(f.capacity), label: f.label, meeting_url: f.meeting_url || null })}>Save</button>
      </div>
    </div>
  )
}

// ---------------- Candidates tab ----------------
function CandidatesTab({ iv, setError }) {
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = () => api(`/interviews/${iv.id}/results`).then(setData).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  if (!data) return <div className="dim">…</div>
  const remindAll = async () => { setBusy(true); setError(''); try { await api.post(`/interviews/${iv.id}/remind`); await load() } catch (e) { setError(e.message) } finally { setBusy(false) } }
  const recLabel = { strong_yes: 'Strong yes', yes: 'Yes', maybe: 'Maybe', no: 'No' }
  return (
    <>
    {iv.mode === 'live' && <PanelCard iv={iv} setError={setError} />}
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>Candidates ({data.rows.length})</h2>
        {iv.can_manage && <button className="btn ghost" disabled={busy} onClick={remindAll}>Remind everyone pending</button>}
      </div>
      {data.rows.length === 0 && <div className="muted-note">Nobody invited yet. Use the Invite tab.</div>}
      {data.rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead><tr><th>Candidate</th><th>Status</th><th>AI score</th><th>Reviews</th><th>Weighted score</th><th>Recommendation</th><th></th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name || r.email}<div className="small dim">{r.email}</div></td>
                  <td><StatusBadge status={r.status} scheduledAt={r.scheduled_at} mode={data.interview.mode} slots={data.interview.attendance === 'slots'} slot={r.slot_id ? { starts_at: r.slot_starts_at, ends_at: r.slot_ends_at, label: r.slot_label } : null} /></td>
                  <td>{iv.mode === 'ai' ? <AiBadge status={r.ai_status} score={r.ai_score} pct={r.ai_pct} /> : <span className="dim">—</span>}</td>
                  <td>{r.reviews || 0}</td>
                  <td>{r.human_score != null ? <><strong>{r.human_score}</strong><span className="dim"> / 5 · {r.human_pct}%</span>{!r.human_complete && <span className="badge amber" style={{ marginLeft: 6 }}>partial</span>}</> : <span className="dim">—</span>}</td>
                  <td>{r.recommendation ? <span className={`badge ${r.recommendation === 'no' ? 'amber' : 'green'}`}>{recLabel[r.recommendation]}</span> : <span className="dim">—</span>}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {iv.mode === 'live' && iv.can_run && !['submitted', 'reviewed', 'disqualified'].includes(r.status) && <button className="btn sm" onClick={() => navigate(`/interviews/${iv.id}/room/${r.id}`)} title="Open the interview room"><Icon name="camera" size={14} /> Room</button>}{' '}
                    <button className="btn ghost sm" onClick={() => navigate(`/interviews/${iv.id}/review/${r.id}`)}>Review</button>
                  </td>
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

function StatusBadge({ status, scheduledAt, mode, slots = false, slot = null }) {
  if (slots && status === 'sent') return slot ? <span className="badge blue" title={slot.label || ''}>Booked {new Date(slot.starts_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> : <span className="badge amber">Not booked</span>
  if (mode === 'live') return scheduledAt ? <span className="badge blue">Scheduled {new Date(scheduledAt).toLocaleDateString()}</span> : <span className="badge gray">Invited</span>
  const map = { sent: ['gray', 'Invited'], in_progress: ['blue', 'In progress'], submitted: ['green', 'Submitted'], reviewed: ['green', 'Reviewed'], disqualified: ['red', 'Disqualified'] }
  const [cls, label] = map[status] || ['gray', status]
  return <span className={`badge ${cls}`}>{label}</span>
}
function AiBadge({ status, score, pct }) {
  if (status === 'ready') return <span className="badge blue" title="AI proposed score">AI {score ?? '·'}{pct != null ? ` (${pct}%)` : ''}</span>
  if (status === 'pending') return <span className="badge amber">Working…</span>
  if (status === 'failed') return <span className="badge amber">Failed</span>
  if (status === 'skipped') return <span className="dim small">Off</span>
  return <span className="dim">—</span>
}
