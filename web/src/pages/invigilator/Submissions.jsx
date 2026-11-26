import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

export default function Submissions() {
  const { t } = useI18n()
  const confirm = useConfirm()
  const [exams, setExams] = useState([])
  const [rows, setRows] = useState([])
  const [error, setError] = useState('')
  const [filter, setFilter] = useState({ q: '', from: '', to: '' })
  const [params, setParams] = useSearchParams()
  const openExamId = Number(params.get('exam')) || null
  const [aiOn, setAiOn] = useState(false)
  const [job, setJob] = useState(null)      // bulk AI marking job of the open exam
  const [autoStat, setAutoStat] = useState(null) // background automatic AI marking (queue / running / paused)
  useEffect(() => {
    const poll = () => api('/ai/auto-mark/status').then(setAutoStat).catch(() => {})
    poll()
    const t = setInterval(poll, 10000)
    return () => clearInterval(t)
  }, [])
  const [jobMsg, setJobMsg] = useState(null) // completion note

  const load = () => Promise.all([api('/exams'), api('/marking/attempts')])
    .then(([e, r]) => { setExams(e); setRows(r) })
    .catch((e) => setError(e.message))

  useEffect(() => {
    load()
    api('/ai/status').then((s) => setAiOn(!!(s?.configured && s?.enabled))).catch(() => {})
    const timer = setInterval(load, 10000) // new submissions appear without refresh
    return () => clearInterval(timer)
  }, [])

  // Pick up a bulk job already running for this exam (e.g. after a reload),
  // then poll it until it finishes.
  useEffect(() => {
    setJob(null); setJobMsg(null)
    if (!openExamId || !aiOn) return
    api(`/ai/mark-exam/${openExamId}`).then((r) => setJob(r.job)).catch(() => {})
  }, [openExamId, aiOn])
  useEffect(() => {
    if (job?.status !== 'running') return
    const timer = setInterval(() => {
      api(`/ai/mark-exam/${job.exam_id}`).then((r) => {
        setJob(r.job)
        if (r.job?.status !== 'running') { load(); setJobMsg(r.job) }
      }).catch(() => {})
    }, 3000)
    return () => clearInterval(timer)
  }, [job?.status, job?.exam_id])

  async function aiMarkAll(exam, n) {
    if (!(await confirm(t('ai_mark_all_confirm').replace('{n}', n), { danger: false, confirmText: t('ai_mark_all') }))) return
    setError(''); setJobMsg(null)
    try {
      const r = await api.post(`/ai/mark-exam/${exam.id}`)
      setJob(r.job)
      if (r.job.status !== 'running') setJobMsg(r.job)
    } catch (e) { setError(e.message) }
  }

  const subsOf = (examId) => rows.filter((r) => r.exam_id === examId)

  async function downloadZip(exam) {
    try { await downloadFile(`/marking/exams/${exam.id}/export-pdfs`, `${exam.code}-submissions.zip`) }
    catch (e) { setError(e.message) }
  }

  const openExam = exams.find((x) => x.id === openExamId)

  // ---------- exam detail view: all submissions of one exam ----------
  if (openExam) {
    const subs = subsOf(openExam.id)
    const toMark = subs.filter((s) => s.status === 'submitted').length
    const marked = subs.filter((s) => s.status === 'marked').length
    const dq = subs.filter((s) => s.status === 'disqualified').length
    const violations = subs.reduce((n, s) => n + s.violation_count, 0)
    // submitted, has written answers, no AI suggestion yet
    const aiTodo = subs.filter((s) => s.status === 'submitted' && s.essay_count > 0 && !s.ai_marked).length
    // AI-marked (automatically or in bulk) and waiting for a person to approve
    const toApprove = subs.filter((s) => s.status === 'submitted' && s.essay_count > 0 && s.ai_marked >= s.essay_count).length
    const running = job?.status === 'running'
    const approveAll = async () => {
      if (!(await confirm(`Approve the AI marks of ${toApprove} submission(s)? Their results are released as marked.`, { danger: false, confirmText: 'Approve' }))) return
      setError('')
      try { await api.post(`/marking/exams/${openExam.id}/approve-ai`); load() } catch (e) { setError(e.message) }
    }
    const secondChance = async (r) => {
      if (!(await confirm(`Give ${r.candidate_name || r.candidate_email} a second chance? Their answers are kept and they get back the time they had left (at least 5 minutes).`, { danger: false, confirmText: 'Give a second chance' }))) return
      setError('')
      try { await api.post(`/marking/attempts/${r.id}/second-chance`); load() } catch (e) { setError(e.message) }
    }
    const approveOne = async (r) => {
      setError('')
      try { await api.post(`/marking/attempts/${r.id}/approve-ai`); load() } catch (e) { setError(e.message) }
    }
    return (
      <>
        <div className="page-head">
          <div>
            <h1><span className="mono" style={{ color: 'var(--accent)' }}>{openExam.code}</span> {t('submissions')}</h1>
            <div className="dim small">{openExam.title}</div>
          </div>
          <div className="row">
            {toApprove > 0 && (
              <button className="btn success sm" onClick={approveAll}>✓ Approve AI marks ({toApprove})</button>
            )}
            {aiOn && toMark > 0 && (
              <button className="btn sm" disabled={running || aiTodo === 0} title={aiTodo === 0 ? t('nothing_to_ai_mark') : ''}
                onClick={() => aiMarkAll(openExam, aiTodo)}>
                <Icon name="sparkles" size={14} /> {aiTodo > 0 ? t('ai_mark_all_n').replace('{n}', aiTodo) : t('ai_mark_all')}
              </button>
            )}
            {subs.length > 0 && (
              <button className="btn ghost sm" onClick={() => downloadZip(openExam)}><Icon name="download" size={14} /> {t('download_all_pdf')}</button>
            )}
            <button className="btn ghost sm" onClick={() => setParams({})}>← {t('all_exams')}</button>
          </div>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        {autoStat && (autoStat.queued > 0 || autoStat.running > 0 || autoStat.paused) && (
          <div className="muted-note" style={{ marginBottom: 12 }}>
            {autoStat.paused
              ? <><Icon name="pause" size={14} /> Automatic AI marking is paused until {new Date(autoStat.paused_until).toLocaleTimeString()}: {autoStat.last_error}</>
              : <><Icon name="sparkles" size={14} /> The AI is marking {autoStat.running + autoStat.queued} submission(s) in the background. This page refreshes by itself; approve them once they show "awaiting approval".</>}
          </div>
        )}
        {running && (
          <div className="card" style={{ marginBottom: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small"><Icon name="sparkles" size={14} /> {t('ai_marking_progress').replace('{done}', job.done).replace('{total}', job.total)}</span>
              <span className="small dim mono">{Math.round((job.done / Math.max(1, job.total)) * 100)}%</span>
            </div>
            <div className="psych-progress-bar" style={{ marginTop: 8 }}><div style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></div>
          </div>
        )}
        {jobMsg && !running && (
          <div className="card" style={{ marginBottom: 14, borderColor: 'var(--success)' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small">
                <Icon name="sparkles" size={14} /> {t('ai_marking_done').replace('{n}', jobMsg.done - jobMsg.failed)}
                {jobMsg.failed > 0 && <span style={{ color: 'var(--error)' }}> · {t('ai_marking_failed_n').replace('{n}', jobMsg.failed)}</span>}
              </span>
              <button className="btn ghost sm" onClick={() => setJobMsg(null)}>✕</button>
            </div>
          </div>
        )}

        <div className="row" style={{ marginBottom: 14 }}>
          <div className="mini-stat"><div className="v">{subs.length}</div><div className="l">{t('submitted')}</div></div>
          <div className="mini-stat"><div className="v" style={{ color: toMark ? 'var(--warn)' : undefined }}>{toMark}</div><div className="l">{t('to_mark')}</div></div>
          <div className="mini-stat"><div className="v">{marked}</div><div className="l">{t('marked')}</div></div>
          {dq > 0 && <div className="mini-stat"><div className="v" style={{ color: 'var(--error)' }}>{dq}</div><div className="l">Disqualified</div></div>}
          <div className="mini-stat"><div className="v" style={{ color: violations ? 'var(--error)' : undefined }}>{violations}</div><div className="l">{t('violations')}</div></div>
        </div>

        <div className="card">
          <table>
            <thead><tr><th>{t('candidate')}</th><th>№</th><th>{t('submitted')}</th><th>{t('violations')}</th><th>{t('score')}</th><th>{t('status')}</th><th></th></tr></thead>
            <tbody>
              {subs.map((r) => (
                <tr key={r.id}>
                  <td>{r.candidate_name}<div className="small dim">{r.candidate_email}</div></td>
                  <td className="mono small">{r.candidate_no || ''}</td>
                  <td className="small dim">{r.submitted_at ? new Date(r.submitted_at).toLocaleString() : ''}</td>
                  <td>{r.violation_count > 0
                    ? <span className="badge red">{r.violation_count}</span>
                    : <span className="badge green">0</span>}</td>
                  <td className="mono">
                    {r.total_score != null
                      ? `${r.total_score} / ${r.max_score}`
                      : r.ai_marked > 0
                        ? <span className="badge blue" title={t('ai_suggestion')}><Icon name="sparkles" size={14} /> {t('ai_suggested_score').replace('{n}', `${Number(r.auto_score || 0) + Number(r.ai_total || 0)} / ${r.max_score}`)}</span>
                        : t('pending')}
                  </td>
                  <td>
                    {r.status === 'disqualified'
                      ? <span className="badge red" title={`${r.disqualify_reason || ''}${r.disqualified_at ? ' · ' + new Date(r.disqualified_at).toLocaleString() : ''}`}>Disqualified{r.second_chances > 0 ? ` (${r.second_chances} second chance${r.second_chances === 1 ? '' : 's'})` : ''}</span>
                      : r.status === 'marked'
                      ? <span className="badge green" title={r.marks_approved_by_name ? `Approved by ${r.marks_approved_by_name}` : ''}>{t('status_' + r.status)}</span>
                      : r.essay_count > 0 && r.ai_marked >= r.essay_count
                        ? <span className="badge blue" title={r.ai_marked_at ? `AI marked ${new Date(r.ai_marked_at).toLocaleString()}` : ''}><Icon name="sparkles" size={14} /> AI marked · awaiting approval</span>
                        : r.ai_auto_error
                          ? <span className="badge red" title={r.ai_auto_error}>AI marking failed</span>
                          : <span className="badge amber">{t('status_' + r.status)}</span>}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {r.status === 'disqualified' && r.can_second_chance && (
                      <button className="btn sm" style={{ marginRight: 6 }} onClick={() => secondChance(r)}>Second chance</button>
                    )}
                    {r.status !== 'marked' && r.status !== 'disqualified' && r.essay_count > 0 && r.ai_marked >= r.essay_count && (
                      <button className="btn success sm" style={{ marginRight: 6 }} onClick={() => approveOne(r)}>✓ Approve</button>
                    )}
                    <Link className="btn sm" to={`/monitor/marking/${r.id}`}>
                      {r.status === 'marked' || r.status === 'disqualified' ? t('review') : r.ai_marked > 0 ? t('review_ai') : t('mark')}
                    </Link>
                  </td>
                </tr>
              ))}
              {subs.length === 0 && (
                <tr><td colSpan="7" className="dim">{t('no_submissions_for_exam')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </>
    )
  }

  // ---------- board view: one group per exam ----------
  // Search matches code/title; the date range matches the exam's day
  // (its close date, falling back to open date, then creation date).
  const dateOf = (x) => x.closes_at || x.opens_at || x.created_at
  const shown = exams.filter((x) => {
    const q = filter.q.trim().toLowerCase()
    if (q && !`${x.code} ${x.title}`.toLowerCase().includes(q)) return false
    const d = dateOf(x) ? new Date(dateOf(x)) : null
    if (filter.from && (!d || d < new Date(`${filter.from}T00:00:00`))) return false
    if (filter.to && (!d || d > new Date(`${filter.to}T23:59:59`))) return false
    return true
  })
  const hasFilter = filter.q || filter.from || filter.to

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('submissions')}</h1>
          <div className="dim small"></div>
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <input
            style={{ flex: '1 1 220px', minWidth: 180 }}
            placeholder={t('search_exams')}
            value={filter.q}
            onChange={(e) => setFilter({ ...filter, q: e.target.value })}
          />
          <label className="small dim" style={{ margin: 0 }}>{t('from')}</label>
          <input type="date" style={{ width: 150 }} value={filter.from}
            onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
          <label className="small dim" style={{ margin: 0 }}>{t('to_label')}</label>
          <input type="date" style={{ width: 150 }} value={filter.to}
            onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
          {hasFilter && (
            <button className="btn ghost sm" onClick={() => setFilter({ q: '', from: '', to: '' })}>
              {t('clear_selection')}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-2">
        {shown.map((x) => {
          const subs = subsOf(x.id)
          const toMark = subs.filter((s) => s.status === 'submitted').length
          const marked = subs.filter((s) => s.status === 'marked').length
          const dq = subs.filter((s) => s.status === 'disqualified').length
          const violations = subs.reduce((n, s) => n + s.violation_count, 0)
          return (
            <div
              className="card"
              key={x.id}
              style={{ cursor: 'pointer' }}
              onClick={() => setParams({ exam: String(x.id) })}
            >
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>{x.code}</span>
                <span className={`badge ${x.status === 'published' ? 'green' : x.status === 'closed' ? 'red' : 'gray'}`}>{t('status_' + x.status)}</span>
              </div>
              <h2 style={{ margin: '8px 0 4px' }}>{x.title}</h2>
              <div className="stat-value" style={{ fontSize: 26 }}>
                {subs.length}<span className="dim" style={{ fontSize: 14, fontWeight: 400 }}> {subs.length === 1 ? t('submission_one') : t('submission_many')}</span>
              </div>
              <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                {toMark > 0
                  ? <span className="badge amber">{t('n_to_mark').replace('{n}', toMark)}</span>
                  : subs.length > dq
                    ? <span className="badge green">{t('all_marked')}</span>
                    : dq > 0 ? null
                    : <span className="badge gray">{t('waiting_candidates')}</span>}
                {marked > 0 && <span className="badge blue">{t('n_marked').replace('{n}', marked)}</span>}
                {dq > 0 && <span className="badge red">{dq} disqualified</span>}
                {violations > 0 && <span className="badge red"><Icon name="alert" size={14} /> {t('n_violations').replace('{n}', violations)}</span>}
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <button className="btn sm" onClick={(e) => { e.stopPropagation(); setParams({ exam: String(x.id) }) }}>
                  {t('open')}
                </button>
                {subs.length > 0 && (
                  <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); downloadZip(x) }}>
                    <Icon name="download" size={14} /> {t('pdf_zip')}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {exams.length === 0 && !error && <div className="card muted-note">{t('no_exams_yet_create')}</div>}
      {exams.length > 0 && shown.length === 0 && <div className="card muted-note">{t('no_exams_match_filter')}</div>}
    </>
  )
}
