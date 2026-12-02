import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'
import { ScoreBadge, AiReview, EmailModal } from './Screening.jsx'
import { DropReason } from './Position.jsx'
import AssignModal, { sendPaidRequest } from './AssignModal.jsx'
import { OffersCard, OfferModal, OfferBadge } from './Offers.jsx'
import { DetailsEditor } from './ExportModal.jsx'

// One candidate on one page: the application, where they stand in the pipeline,
// and everything they have done since: exams, interviews, Psychometric assessments,
// the offer, other documents, the stage history and the emails sent.
const when = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const whenTime = (d) => (d ? new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
export const REC = { strong_yes: ['green', 'Strong yes'], yes: ['green', 'Yes'], maybe: ['amber', 'Maybe'], no: ['red', 'No'] }
const EXAM_STATUS = { in_progress: 'In progress', grace: 'In progress', submitted: 'Waiting for marking', marked: 'Marked', disqualified: 'Ended by a rule' }
const INVITE_STATUS = { sent: 'Invited', in_progress: 'In progress', submitted: 'Submitted', reviewed: 'Reviewed', disqualified: 'Disqualified' }
const DOC_STATUS = { sent: ['blue', 'Out for signature'], completed: ['green', 'Signed'], declined: ['red', 'Declined'], cancelled: ['gray', 'Cancelled'] }
const RECORD = [['owner', 'Owner'], ['rating_tags', 'Rating and tags'], ['vendor_name', 'Vendor'], ['start_date', 'Start date', true], ['probation_end_date', 'Probation ends', true], ['left_date', 'Left', true]]
export const pctClass = (p) => (p == null ? '' : p >= 70 ? 'good' : p >= 50 ? 'mid' : 'low')

function Tile({ label, value, sub, tone }) {
  return (
    <div className="cp-tile">
      <div className="stat-label">{label}</div>
      <div className={`cp-tile-value ${tone || ''}`}>{value}</div>
      {sub && <div className="small dim">{sub}</div>}
    </div>
  )
}
const Section = ({ title, count, children, empty }) => (
  <div className="card cp-section">
    <h2 className="cp-h">{title}{count ? <span className="badge gray">{count}</span> : null}</h2>
    {count === 0 ? <div className="small dim">{empty}</div> : children}
  </div>
)

export default function CandidateProfile() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [a, setA] = useState(null)
  const [x, setX] = useState(null) // assessments, offers, documents
  const [stages, setStages] = useState([])
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [drop, setDrop] = useState(null)
  const [assign, setAssign] = useState(null) // stage waiting for the exam or assessment to assign
  const [mail, setMail] = useState(false)
  const [offer, setOffer] = useState(false)
  const [offersKey, setOffersKey] = useState(0)
  const [editing, setEditing] = useState(false)
  const [people, setPeople] = useState(null) // { can: may I manage employees, employeeId: already converted }
  useEffect(() => {
    api('/people/status').then((s) => (s?.can_manage ? api(`/people/convert/${id}`).then((c) => setPeople({ can: true, employeeId: c.employee_id })) : setPeople({ can: false }))).catch(() => setPeople({ can: false }))
  }, [id])
  const [converting, setConverting] = useState(false)
  const convert = async () => {
    if (converting) return
    setError(''); setConverting(true)
    try { const r = await api.post(`/people/convert/${id}`, {}); navigate(`/people/employees/${r.employee_id}`) } catch (e) { setError(e.message); setConverting(false) }
  }

  const load = () => Promise.all([
    api(`/careers/applicants/${id}`).then((r) => { setA(r); setNote(r.note || '') }),
    api(`/careers/applicants/${id}/assessments`).then(setX),
  ]).catch((e) => setError(e.message))
  useEffect(() => { setA(null); setX(null); load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api('/careers/stages').then(setStages).catch(() => {}) }, [])

  const moveTo = async (stage, extra = {}) => {
    if (stage.kind === 'rejected' && !extra.drop_reason) { setDrop(stage); return }
    if (stage.assigns && extra.assign === undefined) { setAssign(stage); return }
    const { assign: _asked, paid, ...body } = extra
    if (paid) { delete body.test_id; delete body.norm_group_id } // a priced assessment is requested after the move, not assigned
    setError('')
    try {
      const r = await api.put(`/careers/applicants/${id}/stage`, { stage_id: stage.id, ...body })
      if (paid) { try { const said = await sendPaidRequest(extra, [Number(id)]); setInfo(`${a.name} moved to ${stage.name}. ${said}`) } catch (e) { setError(`${a.name} moved to ${stage.name}, but the request was not sent: ${e.message}`) } }
      if (r.assigned) setInfo((m) => `${m || `${a.name} moved to ${stage.name}.`} ${r.assigned.already ? `They already had “${r.assigned.title}”.` : `“${r.assigned.title}” was assigned and they were told by email.`}`)
      if (r.assign_warning) setError(`${a.name} moved to ${stage.name}, but nothing was assigned: ${r.assign_warning}`)
      if (r.account_created) setInfo(`Candidate account created; the login was sent to ${a.email}.`)
      else if (r.account_warning) setError(`Moved to ${stage.name}, but no candidate account: ${r.account_warning}`)
      if (r.contract_sent) setInfo(`${a.name} moved to ${stage.name}. The contract was sent to them to sign.`)
      else if (r.contract_warning) setError(r.contract_warning)
      if (r.offer_sent) setInfo(`${a.name} moved to ${stage.name}. The offer letter was sent to them to sign.`)
      else if (r.offer_warning) setError(r.offer_warning)
      if (r.offer_sent || r.contract_sent) setOffersKey((k) => k + 1)
      load()
    } catch (e) { setError(e.message) }
  }
  const saveNote = async () => { if (note === (a.note || '')) return; try { await api.put(`/careers/applicants/${id}`, { note }); setA({ ...a, note }) } catch (e) { setError(e.message) } }

  if (error && !a) return <div className="error-text">{error}</div>
  if (!a || !x) return <div className="dim">Loading…</div>
  const isTalent = !a.job_id
  const s = x.summary
  const latestOffer = x.offers.find((o) => o.kind !== 'contract')
  const closed = ['hired', 'rejected'].includes(a.stage_kind)

  return (
    <div className="cp">
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <button className="btn ghost sm" onClick={() => navigate(a.job_id ? `/careers/positions/${a.job_id}` : '/careers?tab=talent')}>← {a.job_title || 'Talent pool'}</button>
          <h1 style={{ marginTop: 6 }}>{a.name} <ScoreBadge score={a.ai_score} status={a.ai_status} /></h1>
          <div className="small dim">{[a.email, a.phone, `applied ${when(a.applied_at)}`].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!isTalent && stages.length > 0 && (
            <select value={a.stage_id || ''} onChange={(e) => { const st = stages.find((y) => y.id === Number(e.target.value)); if (st) moveTo(st) }} style={{ width: 'auto' }} aria-label="Pipeline stage">
              {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
          )}
          <button className="btn ghost" onClick={() => setMail(true)}><Icon name="mail" size={15} /> Email</button>
          {a.cv_name && <button className="btn ghost" onClick={() => downloadFile(`/careers/applicants/${a.id}/cv`, a.cv_name)}><Icon name="download" size={15} /> CV</button>}
          {people?.can && people.employeeId && <Link className="btn ghost" to={`/people/employees/${people.employeeId}`}><Icon name="users" size={15} /> Employee profile</Link>}
          {people?.can && !people.employeeId && a.stage_kind === 'hired' && <button className="btn" disabled={converting} onClick={convert} title="Creates their employee profile from this application, and files their CV, documents and signed contract"><Icon name="users" size={15} /> Convert to employee</button>}
          {!isTalent && !closed && <button className="btn" onClick={() => setOffer(true)}><Icon name="file-text" size={15} /> Make offer</button>}
        </div>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {a.drop_reason && <div className="cp-dropped"><Icon name="ban" size={15} /> Dropped: {a.drop_reason}</div>}

      <div className="cp-tiles">
        <Tile label="Stage" value={a.stage_name || (isTalent ? 'Talent pool' : '—')} tone={a.stage_kind === 'hired' ? 'good' : a.stage_kind === 'rejected' ? 'low' : ''} sub={a.history?.[0] ? `since ${when(a.history[0].created_at)}` : null} />
        <Tile label="AI match" value={a.ai_score != null ? `${a.ai_score}%` : '—'} tone={pctClass(a.ai_score)} sub={a.ai_score != null ? 'CV against the position' : 'Not evaluated'} />
        <Tile label="Exams" value={s.exam_pct != null ? `${s.exam_pct}%` : '—'} tone={pctClass(s.exam_pct)} sub={s.exams_total ? `${s.exams_passed} passed of ${s.exams_total}` : 'None assigned'} />
        <Tile label="Interviews" value={s.interview_pct != null ? `${s.interview_pct}%` : '—'} tone={pctClass(s.interview_pct)} sub={s.interviews_total ? `${s.interviews_done} scored of ${s.interviews_total}` : 'None assigned'} />
        <Tile label="Psychometric assessments" value={s.insights_total ? `${s.insights_done}/${s.insights_total}` : '—'} sub={s.insights_total ? 'completed' : 'None assigned'} />
        <Tile label="Offer" value={latestOffer ? <OfferBadge status={latestOffer.status} short /> : '—'} sub={latestOffer?.salary || (latestOffer ? null : 'No offer yet')} />
      </div>

      <div className="cp-grid">
        <div className="cp-main">
          {!x.has_account && (
            <div className="muted-note cp-note"><Icon name="lightbulb" size={15} /> This person has no candidate account yet, so no exam, interview or psychometric assessment can be assigned. Move them to an Assessment or Interview stage, or create the account from the pipeline.</div>
          )}
          <Section title="Exams" count={x.exams.length} empty="No exam assigned yet.">
            <table className="table cp-table">
              <thead><tr><th>Exam</th><th>Status</th><th>Score</th><th>Result</th><th /></tr></thead>
              <tbody>
                {x.exams.map((t) => (
                  <tr key={t.id}>
                    <td><strong>{t.exam_title}</strong><div className="small dim">{t.exam_code} · {when(t.submitted_at || t.started_at)}</div></td>
                    <td>{EXAM_STATUS[t.status] || t.status}</td>
                    <td>{t.pct != null ? <><strong className={`cp-pct ${pctClass(t.pct)}`}>{t.pct}%</strong> <span className="small dim">{t.total_score}/{t.max_score}</span></> : '—'}</td>
                    <td>{t.passed == null ? '—' : <span className={`badge ${t.passed ? 'green' : 'red'}`}>{t.passed ? 'Passed' : 'Not passed'}</span>}</td>
                    <td className="cp-open">{['submitted', 'marked'].includes(t.status) && <Link to={`/monitor/marking/${t.id}`}>Open</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          <Section title="Interviews" count={x.interviews.length} empty="No interview assigned yet.">
            <table className="table cp-table">
              <thead><tr><th>Interview</th><th>Status</th><th>Panel score</th><th>Recommendation</th><th /></tr></thead>
              <tbody>
                {x.interviews.map((v) => (
                  <tr key={v.id}>
                    <td><strong>{v.title}</strong><div className="small dim">{v.mode === 'live' ? 'Live' : 'Self-recorded'} · {when(v.submitted_at || v.scheduled_at)}</div></td>
                    <td>{INVITE_STATUS[v.status] || v.status}</td>
                    <td>{v.pct != null ? <><strong className={`cp-pct ${pctClass(v.pct)}`}>{v.pct}%</strong> <span className="small dim">{v.score}/5 · {v.reviews} review{v.reviews === 1 ? '' : 's'}</span></> : v.ai_pct != null ? <span className="small dim">AI draft {v.ai_pct}%</span> : '—'}</td>
                    <td>{v.recommendations.length ? <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>{v.recommendations.map((r, i) => <span key={i} className={`badge ${REC[r.recommendation]?.[0] || 'gray'}`} title={r.by || ''}>{REC[r.recommendation]?.[1] || r.recommendation}</span>)}</div> : '—'}</td>
                    <td className="cp-open">{['submitted', 'reviewed'].includes(v.status) && <Link to={`/interviews/${v.interview_id}/review/${v.id}`}>Open</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          <Section title="Psychometric assessments" count={x.insights.length} empty="No assessment assigned yet.">
            <table className="table cp-table">
              <thead><tr><th>Assessment</th><th>Status</th><th>Completed</th><th /></tr></thead>
              <tbody>
                {x.insights.map((v) => (
                  <tr key={v.id}>
                    <td><strong>{v.title}</strong></td>
                    <td>{INVITE_STATUS[v.status] || v.status}</td>
                    <td>{when(v.submitted_at)}</td>
                    <td className="cp-open">{v.has_report && <Link to={`/psychometric/report/${v.id}`}>Report</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          {!isTalent && <OffersCard applicantId={a.id} canOffer={!closed} refreshKey={offersKey} onMake={() => setOffer(true)} />}
          {x.documents.length > 0 && (
            <Section title="Other documents" count={x.documents.length}>
              {x.documents.map((d) => (
                <div className="cp-line" key={d.id}>
                  <span><Icon name="file-text" size={14} /> <Link to={`/documents/${d.id}`}>{d.title}</Link></span>
                  <span className="row" style={{ gap: 8 }}><span className="small dim">{when(d.completed_at || d.sent_at)}</span><span className={`badge ${DOC_STATUS[d.status]?.[0] || 'gray'}`}>{d.signer_status === 'signed' && d.status === 'sent' ? 'Signed by them' : DOC_STATUS[d.status]?.[1] || d.status}</span></span>
                </div>
              ))}
            </Section>
          )}
          <div style={{ marginBottom: 14 }}><AiReview a={a} onChanged={load} setError={setError} /></div>
        </div>

        <div className="cp-side">
          <div className="card cp-section">
            <h2 className="cp-h">Application <button className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={() => setEditing(true)}><Icon name="pencil" size={13} /> Edit details</button></h2>
            <div className="cp-kv"><span>Position</span><span>{a.job_id ? <Link to={`/careers/positions/${a.job_id}`}>{a.job_title}</Link> : 'Talent pool'}</span></div>
            <div className="cp-kv"><span>Applied</span><span>{when(a.applied_at)}</span></div>
            <div className="cp-kv"><span>Account</span><span>{x.has_account ? <span className="badge green">Candidate account</span> : <span className="dim">None yet</span>}</span></div>
            {a.answers?.map((q) => <div className="cp-kv" key={q.key}><span>{q.label}</span><span>{String(q.value)}</span></div>)}
            {RECORD.filter(([k]) => a.record?.[k]).map(([k, label, isDate]) => <div className="cp-kv" key={k}><span>{label}</span><span>{isDate ? when(a.record[k]) : a.record[k]}</span></div>)}
            {a.positions?.length > 0 && <div className="cp-kv"><span>Considered for</span><span>{a.positions.map((p) => <div key={p.id}><Link to={`/careers/applicants/${p.id}`}>{p.job_title}</Link> <span className="dim">· {p.stage_name}</span></div>)}</span></div>}
            {a.cover_note && <><div className="stat-label" style={{ marginTop: 12 }}>Cover letter</div><div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{a.cover_note}</div></>}
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
              {a.cv_name && <button className="btn ghost sm" onClick={() => downloadFile(`/careers/applicants/${a.id}/cv`, a.cv_name)}><Icon name="paperclip" size={14} /> {a.cv_name}</button>}
              {a.files?.map((f) => <button key={f.key} className="btn ghost sm" onClick={() => downloadFile(`/careers/applicants/${a.id}/files/${f.key}`, f.name)}><Icon name="paperclip" size={14} /> {f.label}</button>)}
            </div>
          </div>
          <div className="card cp-section">
            <h2 className="cp-h">Internal note</h2>
            <textarea rows="3" value={note} onChange={(e) => setNote(e.target.value)} onBlur={saveNote} placeholder="Visible to your staff only" maxLength={4000} />
          </div>
          <div className="card cp-section">
            <h2 className="cp-h">Timeline</h2>
            {(a.history || []).length === 0 && <div className="small dim">No stage change yet.</div>}
            <div className="cp-timeline">
              {(a.history || []).map((h) => (
                <div className={`cp-step ${h.to_kind || ''}`} key={h.id}>
                  <div><strong>{h.to_name}</strong>{h.from_name ? <span className="dim"> from {h.from_name}</span> : null}</div>
                  <div className="small dim">{whenTime(h.created_at)}{h.by_name ? ` · ${h.by_name}` : ''}</div>
                  {h.note && <div className="small">{h.note}</div>}
                </div>
              ))}
            </div>
          </div>
          {a.emails?.length > 0 && (
            <div className="card cp-section">
              <h2 className="cp-h">Emails sent <span className="badge gray">{a.emails.length}</span></h2>
              {a.emails.slice(0, 8).map((m) => <div key={m.id} className="cp-mail"><div>{m.subject}</div><div className="small dim">{whenTime(m.created_at)} · {m.status}</div></div>)}
            </div>
          )}
        </div>
      </div>

      {assign && <AssignModal applicants={[a]} stage={assign} onClose={() => setAssign(null)} onPick={(extra) => { const st = assign; setAssign(null); moveTo(st, extra) }} />}
      {drop && <DropReason applicant={a} stage={drop} onClose={() => setDrop(null)} onPick={(reason) => { const st = drop; setDrop(null); moveTo(st, { drop_reason: reason }) }} />}
      {mail && <EmailModal applicant={a} jobTitle={a.job_title} onClose={() => setMail(false)} onSent={(r) => { setInfo(r.delivered ? `Email sent to ${r.to}.` : `Email to ${r.to} saved in the outbox (sending is not configured on this server).`); load() }} setError={setError} />}
      {editing && <DetailsEditor applicantId={a.id} name={a.name} onClose={() => setEditing(false)} onSaved={load} />}
      {offer && <OfferModal applicant={a} jobTitle={a.job_title} onClose={() => { setOffer(false); setOffersKey((k) => k + 1) }} />}
    </div>
  )
}
