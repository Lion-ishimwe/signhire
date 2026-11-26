import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'

// The list of a company's interviews (admin, or assessor with the permission).
export default function Interviews() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [rows, setRows] = useState(null)
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [menuFor, setMenuFor] = useState(null)
  const [filter, setFilter] = useState('')

  const load = () => Promise.all([api('/interviews'), api('/interviews/status')])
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
  const setStatusOf = (i, st) => run(() => api.put(`/interviews/${i.id}`, { status: st }))
  const shown = (rows || []).filter((i) => !filter || (filter === 'active' ? ['draft', 'open'].includes(i.status) : i.status === filter))

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('interviews')}</h1>
          <div className="dim small">{status?.panel_only ? 'The interviews whose panel you sit on. Open one to join its room and fill in your scorecard.' : 'Job-description-driven interviews for your candidates: answered on their own time (AI-assisted scoring) or conducted live.'}</div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 'auto' }}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="closed">Closed</option>
            <option value="archived">Archived</option>
          </select>
          {canManage && <button className="btn" onClick={() => setCreating(true)}>+ New interview</button>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {rows && rows.length === 0 && (
        <div className="card muted-note" style={{ textAlign: 'center', padding: 36 }}>
          <div style={{ marginBottom: 10 }}><Icon name="interview" size={28} /></div>
          No interview yet. Create one from a job description to get started.
        </div>
      )}

      <div className="sv-grid">
        {shown.map((i) => {
          const rate = i.invite_count ? Math.round((i.submitted_count / i.invite_count) * 100) : 0
          return (
            <div className="card sv-card" key={i.id} onClick={() => navigate(`/interviews/${i.id}`)}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <InterviewStatus i={i} />
                  <span className="badge gray">{i.mode === 'live' ? 'Live interview' : 'AI interview'}</span>
                  {i.attendance === 'session' && <span className="badge gray">Fixed session</span>}
                  {i.attendance === 'slots' && <span className="badge gray">Booked slots</span>}
                </div>
                {canManage && (
                  <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
                    <button className="kebab" title={t('actions')} onClick={() => setMenuFor(menuFor === i.id ? null : i.id)}>⋮</button>
                    {menuFor === i.id && (
                      <div className="kebab-menu" style={{ minWidth: 220 }}>
                        <button onClick={() => navigate(`/interviews/${i.id}`)}><Icon name="edit" size={14} /> {t('open')}</button>
                        {i.status === 'open' && <button onClick={() => { setMenuFor(null); navigate(`/interviews/${i.id}?tab=invite`) }}><Icon name="mail" size={14} /> Send</button>}
                        {i.status === 'open' && <button onClick={() => { setMenuFor(null); setStatusOf(i, 'closed') }}><Icon name="lock" size={14} /> Close</button>}
                        {i.status === 'closed' && <button onClick={() => { setMenuFor(null); setStatusOf(i, 'open') }}><Icon name="check" size={14} /> Reopen</button>}
                        <button onClick={() => { setMenuFor(null); run(async () => { const r = await api.post(`/interviews/${i.id}/duplicate`); navigate(`/interviews/${r.id}`) }) }}><Icon name="copy" size={14} /> Duplicate</button>
                        {i.status !== 'archived'
                          ? <button onClick={() => { setMenuFor(null); setStatusOf(i, 'archived') }}><Icon name="folder" size={14} /> {t('archive')}</button>
                          : <button onClick={() => { setMenuFor(null); setStatusOf(i, i.sent_at ? 'closed' : 'draft') }}><Icon name="folder" size={14} /> {t('restore_draft')}</button>}
                        <div className="sep" />
                        <button className="danger" onClick={async () => { setMenuFor(null); if (await confirm(`Delete "${i.title}"? It moves to the Deleted tab.`, { danger: true })) run(() => api.delete(`/interviews/${i.id}`)) }}>
                          <Icon name="trash" size={14} /> {t('delete')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <h2 style={{ margin: '10px 0 2px' }}>{i.title}</h2>
              {(i.job_title || i.department) && <div className="small dim">{[i.job_title, i.department].filter(Boolean).join(' · ')}</div>}
              <div className="small dim mono" style={{ marginTop: 4 }}>
                {i.question_count} question{i.question_count === 1 ? '' : 's'} · {i.competency_count} competenc{i.competency_count === 1 ? 'y' : 'ies'} · {i.invite_count} sent · {i.submitted_count} done
              </div>
              {i.closes_at && <div className="small dim" style={{ marginTop: 4 }}>{i.closed_by_date ? 'Closed' : 'Closes'} {new Date(i.closes_at).toLocaleString()}</div>}
              <div className="sv-rate" title={`${rate}%`}>
                <div className="sv-rate-bar"><div style={{ width: `${rate}%` }} /></div>
                <span className="small dim mono">{rate}%</span>
              </div>
            </div>
          )
        })}
      </div>

      {creating && <CreateModal onClose={() => setCreating(false)} onCreated={(id) => navigate(`/interviews/${id}`)} />}
    </>
  )
}

export function InterviewStatus({ i }) {
  const st = i.status === 'open' && i.closed_by_date ? 'closed' : i.status
  const cls = st === 'open' ? 'green' : st === 'closed' ? 'amber' : st === 'archived' ? 'gray' : 'blue'
  const label = { draft: 'Draft', open: 'Open', closed: 'Closed', archived: 'Archived' }[st] || st
  return <span className={`badge ${cls}`}>{label}</span>
}

export const answerTypeLabel = (t) => (t === 'text' ? 'Text answers' : t === 'audio' ? 'Audio answers' : 'Text or audio')
// How candidates attend an interview (the default needs no configuration)
export const ATTENDANCE = [
  { value: 'anytime', label: 'Anytime within the window', hint: (mode) => (mode === 'live' ? 'You schedule each candidate yourself from the Candidates tab.' : 'Candidates answer whenever they like between the opening and closing dates. Any number at the same time.') },
  { value: 'session', label: 'Fixed session', hint: (mode) => (mode === 'live' ? 'Everyone joins the same meeting at one date and time.' : 'Everyone starts together at one date and time; each question is timed and the interview ends by itself.') },
  { value: 'slots', label: 'Booked schedule', hint: (mode) => (mode === 'live' ? 'You publish your availability; each candidate books the time that suits them.' : 'You publish a schedule; each candidate books a time and can only answer during it.') },
]
export const attendanceLabel = (a) => ATTENDANCE.find((x) => x.value === a)?.label || ATTENDANCE[0].label

function CreateModal({ onClose, onCreated }) {
  const { t } = useI18n()
  const [form, setForm] = useState({ title: '', job_title: '', department: '', mode: 'ai', answer_type: 'either', attendance: 'anytime', opens_at: '', meeting_url: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault(); setError(''); setBusy(true)
    try {
      const iso = (v) => (v ? new Date(v).toISOString() : null)
      const r = await api.post('/interviews', { ...form, opens_at: form.attendance === 'session' ? iso(form.opens_at) : null, meeting_url: form.meeting_url || null })
      onCreated(r.id)
    } catch (err) { setError(err.message); setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ width: 600 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2>New interview</h2>
          <button type="button" className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        <div className="field"><label>Interview title *</label>
          <input autoFocus required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Customer Support Specialist — first round" /></div>
        <div className="grid grid-2">
          <div className="field"><label>Job title</label>
            <input value={form.job_title} onChange={(e) => setForm({ ...form, job_title: e.target.value })} placeholder="e.g. Customer Support Specialist" /></div>
          <div className="field"><label>Department</label>
            <input value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} placeholder="e.g. Customer Service" /></div>
        </div>
        <div className="grid grid-2">
          <div className="field"><label>Type</label>
            <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
              <option value="ai">AI interview (candidate self-records, AI helps score)</option>
              <option value="live">Live interview (an interviewer conducts it)</option>
            </select></div>
          {form.mode === 'ai' && <div className="field"><label>Candidates answer with</label>
            <select value={form.answer_type} onChange={(e) => setForm({ ...form, answer_type: e.target.value })}>
              <option value="either">Text or audio (their choice)</option>
              <option value="text">Text only</option>
              <option value="audio">Audio only</option>
            </select></div>}
        </div>
        <div className="field"><label>How candidates attend</label>
          <select value={form.attendance} onChange={(e) => setForm({ ...form, attendance: e.target.value })}>
            {ATTENDANCE.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <div className="small dim" style={{ marginTop: 4 }}>{ATTENDANCE.find((o) => o.value === form.attendance)?.hint(form.mode)}</div>
        </div>
        {form.attendance === 'session' && (
          <div className="grid grid-2">
            <div className="field"><label>Starts at</label>
              <input type="datetime-local" value={form.opens_at} onChange={(e) => setForm({ ...form, opens_at: e.target.value })} /></div>
            {form.mode === 'live'
              ? <div className="small dim" style={{ alignSelf: 'end', marginBottom: 14 }}>Everyone joins the interview room in Signhire at that time.</div>
              : <div className="small dim" style={{ alignSelf: 'end', marginBottom: 14 }}>Ends automatically: start + the questions' time limits (2 minutes each by default). Each candidate's clock starts when they press Start.</div>}
          </div>
        )}
        {form.attendance === 'slots' && <div className="small dim" style={{ marginBottom: 10 }}>You will publish the schedule in the Schedule tab after creating the interview.</div>}
        <div className="small dim" style={{ marginBottom: 12 }}>Next: paste the job description, let AI extract the job profile, and build the questions and scoring.</div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy || !form.title.trim()}>Create</button>
        </div>
      </form>
    </div>
  )
}
