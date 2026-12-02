import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, auth, downloadFile } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import { ScoreBadge, DetailsModal, EmailModal } from './Screening.jsx'
import Icon from '../../components/icons.jsx'
import { ApplicantModal } from './Careers.jsx'
import { JobEditor, JobMenu, JOB_STATUS } from './Jobs.jsx'
import { AttachmentsBrowser } from './Clients.jsx'
import { OfferModal } from './Offers.jsx'
import Compare from './Compare.jsx'
import ExportModal from './ExportModal.jsx'
import AssignModal, { sendPaidRequest } from './AssignModal.jsx'
import useHiringMode from '../../lib/useHiringMode.js'

// One position: its candidates on a kanban board (one column per pipeline
// stage, drag a card or use its menu to move it), a summary and the files.
// Fallback while the list loads; the real list (defaults + the organisation's own, Settings → Career → Drop reasons) comes from the API
export const DROP_REASONS = ['Does not meet the requirements', 'Not enough experience', 'Salary expectations', 'Withdrew', 'Did not respond', 'No show', 'Position filled', 'Other']
const fmtDay = (d) => (d ? new Date(d).toLocaleDateString() : '—')
const ago = (d) => { if (!d) return ''; const days = Math.floor((Date.now() - new Date(d).getTime()) / 86400000); return days < 1 ? 'today' : days === 1 ? '1 day' : days < 30 ? `${days} days` : `${Math.floor(days / 30)} mo` }

export default function PositionPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || 'candidates'
  const setTab = (t) => setParams({ tab: t })
  const [board, setBoard] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [open, setOpen] = useState(null) // applicant id in the drawer
  const [edit, setEdit] = useState(false)
  const [drop, setDrop] = useState(null) // { applicants, stage } awaiting a drop reason
  const [assign, setAssign] = useState(null) // { applicants, stage } awaiting the exam or assessment to assign
  const [selected, setSelected] = useState(() => new Set()) // candidates ticked on the board
  const [details, setDetails] = useState(null) // applicant id in the quick Details modal
  const [mail, setMail] = useState(null) // applicant in the email composer
  const [offer, setOffer] = useState(null) // applicant an offer is being made to
  const [exporting, setExporting] = useState(false)
  const confirm = useConfirm()
  const navigate = useNavigate()
  const hm = useHiringMode()
  const isAdmin = auth.user?.role === 'admin'
  // Moves whose request is still running (a move that creates an account takes a few
  // seconds): a board reload must not put those cards back, and a reload that was
  // answered before a newer one is ignored. Without this a card dropped during an
  // earlier move's reload jumped back to its old column until the move finished.
  const pending = useRef(new Map()) // applicant id → stage id
  const loadSeq = useRef(0)
  const rehome = (b) => {
    if (!b || !pending.current.size) return b
    const cards = new Map(); b.stages.forEach((st) => st.candidates.forEach((c) => cards.set(c.id, c)))
    return { ...b, stages: b.stages.map((st) => ({ ...st, candidates: [
      ...[...pending.current].filter(([cid, sid]) => sid === st.id && cards.has(cid) && cards.get(cid).stage_id !== st.id).map(([cid]) => ({ ...cards.get(cid), stage_id: st.id })),
      ...st.candidates.filter((c) => !pending.current.has(c.id) || pending.current.get(c.id) === st.id),
    ] })) }
  }
  const load = () => { const seq = ++loadSeq.current; return api(`/careers/jobs/${id}/board`).then((b) => { if (seq === loadSeq.current) setBoard(rehome(b)) }).catch((e) => setError(e.message)) }
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  const move = async (applicant, stage, extra = {}) => {
    if (stage.kind === 'rejected' && !extra.drop_reason) { setDrop({ applicants: [applicant], stage }); return }
    // a stage that asks for an exam or a psychometric assessment: choose it first
    if (stage.assigns && extra.assign === undefined) { setAssign({ applicants: [applicant], stage }); return }
    const { assign: _asked, paid, many: _many, ...body } = extra
    if (paid) { delete body.test_id; delete body.norm_group_id } // a priced assessment is requested after the move, not assigned
    setError('')
    // optimistic: move the card at once, reload after the server confirms
    setBoard((b) => b && { ...b, stages: b.stages.map((s) => ({ ...s, candidates: s.id === stage.id ? [{ ...applicant, stage_id: stage.id, stage_changed_at: new Date().toISOString() }, ...s.candidates.filter((c) => c.id !== applicant.id)] : s.candidates.filter((c) => c.id !== applicant.id) })) })
    pending.current.set(applicant.id, stage.id)
    try {
      const r = await api.put(`/careers/applicants/${applicant.id}/stage`, { stage_id: stage.id, ...body })
      if (pending.current.get(applicant.id) === stage.id) pending.current.delete(applicant.id)
if (r.contract_sent) setInfo(`${applicant.name} moved to ${stage.name}. The contract was sent to them to sign.`)
      else if (r.contract_warning) setError(r.contract_warning)
      if (r.offer_sent) setInfo(`${applicant.name} moved to ${stage.name}. The offer letter was sent to them to sign.`)
      else if (r.offer_warning) setError(r.offer_warning)
      if (r.candidate_notified && !r.account_created && !r.account_linked) setInfo(`${applicant.name} moved to ${stage.name}. They were told by email.`)
      if (r.account_created) setInfo(`${applicant.name} moved to ${stage.name}. Candidate account ${r.account_restored ? 'restored' : 'created'}; the login was sent to ${applicant.email}.`)
      else if (r.account_linked) setInfo(`${applicant.name} moved to ${stage.name} and linked to their existing candidate account.`)
      else if (r.account_warning) setError(`${applicant.name} moved to ${stage.name}, but no candidate account: ${r.account_warning}`)
      if (r.assigned) setInfo((m) => `${m || `${applicant.name} moved to ${stage.name}.`} ${r.assigned.already ? `They already had “${r.assigned.title}”.` : `“${r.assigned.title}” was assigned and they were told by email.`}`)
      else if (r.assign_warning) setError(`${applicant.name} moved to ${stage.name}, but nothing was assigned: ${r.assign_warning}`)
      if (paid && !extra.many) { try { const said = await sendPaidRequest(extra, [applicant.id]); setInfo(`${applicant.name} moved to ${stage.name}. ${said}`) } catch (e) { setError(`${applicant.name} moved to ${stage.name}, but the request was not sent: ${e.message}`) } }
      load()
      return r
    } catch (e) { if (pending.current.get(applicant.id) === stage.id) pending.current.delete(applicant.id); setError(e.message); load(); return null }
  }
  // Several candidates at once: one drop reason, or one exam / assessment, for all of them
  const moveMany = async (list, stage, extra = {}) => {
    const people = list.filter((a) => a.stage_id !== stage.id)
    if (!people.length) return
    if (people.length === 1) { setSelected(new Set()); return move(people[0], stage, extra) } // the single move asks what it needs
    if (stage.kind === 'rejected' && !extra.drop_reason) { setDrop({ applicants: people, stage }); return }
    if (stage.assigns && extra.assign === undefined) { setAssign({ applicants: people, stage }); return }
    setSelected(new Set()); setInfo('')
    const done = []
    const moved = []
    for (const a of people) { const r = await move(a, stage, { assign: false, ...extra, many: true }); if (r) { done.push(r); moved.push(a.id) } }
    if (!done.length) return
    let requested = ''
    if (extra.paid) { try { requested = await sendPaidRequest(extra, moved) } catch (e) { setError(`The candidates were moved to ${stage.name}, but the request was not sent: ${e.message}`) } }
    // one summary for the whole group, in place of the last candidate's own message
    const given = done.filter((r) => r.assigned && !r.assigned.already), had = done.filter((r) => r.assigned?.already), accounts = done.filter((r) => r.account_created)
    setInfo([
      `${done.length} candidate${done.length === 1 ? '' : 's'} moved to ${stage.name}.`,
      given.length ? `“${given[0].assigned.title}” was assigned to ${given.length === done.length ? 'each of them' : `${given.length} of them`}, and they were told by email.` : '',
      had.length ? `${had.length} already had it.` : '',
      accounts.length ? `${accounts.length} candidate account${accounts.length === 1 ? ' was' : 's were'} created and the login sent.` : '',
      requested,
    ].filter(Boolean).join(' '))
  }
  const toggle = (ids, on) => setSelected((cur) => { const n = new Set(cur); for (const i of ids) { if (on ?? !n.has(i)) n.add(i); else n.delete(i) } return n })
  const dropIt = (applicant) => { const st = stages.find((x) => x.kind === 'rejected'); if (st) move(applicant, st) }
  const remove = async (applicant) => {
    if (!(await confirm(`Remove ${applicant.name} and their files from this position? This cannot be undone.`, { confirmText: 'Remove' }))) return
    try { await api.delete(`/careers/applicants/${applicant.id}`); setInfo(`${applicant.name} removed.`); load() } catch (e) { setError(e.message) }
  }
  const rescreen = async (applicant) => {
    setError(''); setInfo(`Evaluating ${applicant.name}…`)
    setBoard((b) => b && { ...b, stages: b.stages.map((s) => ({ ...s, candidates: s.candidates.map((c) => (c.id === applicant.id ? { ...c, ai_status: 'pending' } : c)) })) })
    try { const r = await api.post(`/careers/applicants/${applicant.id}/screen`); setInfo(r.ai_score != null ? `${applicant.name}: ${r.ai_score}% match.` : `${applicant.name} evaluated.`) } catch (e) { setError(e.message); setInfo('') }
    load()
  }
  const setStatus = async (status) => { try { await api.put(`/careers/jobs/${id}`, { status }); load(); setInfo(`Position ${JOB_STATUS[status][1].toLowerCase()}.`) } catch (e) { setError(e.message) } }
  if (error && !board) return <div className="error-text">{error}</div>
  if (!board) return <div className="dim">Loading…</div>
  const { job, stages } = board
  const stageOf = (a) => stages.find((x) => x.id === a.stage_id)
  // counters follow the board as shown (optimistic moves included), not a stale server value
  const counters = stages.reduce((n, s) => { const k = s.kind === 'hired' ? 'hired' : s.kind === 'rejected' ? 'dropped' : 'in_pipeline'; n[k] += s.candidates.length; return n }, { hired: 0, in_pipeline: 0, dropped: 0 })
  return (
    <>
      <div className="page-head" style={{ alignItems: 'flex-start' }}>
        <div>
          <div className="small"><Link to={job.client_id && !hm.own ? `/careers/clients/${job.client_id}` : '/careers?tab=jobs'}>← {hm.own ? 'Positions' : job.client_name || 'All positions'}</Link></div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><h1 style={{ margin: '2px 0' }}>{job.title}</h1><span className={`badge ${JOB_STATUS[job.status][0]}`}>{JOB_STATUS[job.status][1]}</span></div>
          <div className="small dim">{[job.client_is_default ? null : job.client_name, job.department, job.location, job.employment_type].filter(Boolean).join(' · ')}{job.closes_at ? ` · closes ${fmtDay(job.closes_at)}` : ''}</div>
        </div>
        <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Counter label="Hired" n={counters.hired} cls="green" />
          <Counter label="In pipeline" n={counters.in_pipeline} cls="blue" />
          <Counter label="Dropped" n={counters.dropped} cls="gray" />
          <JobMenu job={job} onStatus={setStatus} onEdit={() => setEdit(true)} onDelete={null} />
        </div>
      </div>
      <div className="tabs">
        <button className={`tab${tab === 'candidates' ? ' active' : ''}`} onClick={() => setTab('candidates')}>Candidates{board.total ? ` (${board.total})` : ''}</button>
        <button className={`tab${tab === 'compare' ? ' active' : ''}`} onClick={() => setTab('compare')}>Compare</button>
        <button className={`tab${tab === 'summary' ? ' active' : ''}`} onClick={() => setTab('summary')}>Summary</button>
        <button className={`tab${tab === 'attachments' ? ' active' : ''}`} onClick={() => setTab('attachments')}>Attachments</button>
        <button className="btn ghost sm pos-export" onClick={() => setExporting(true)}><Icon name="download" size={14} /> Export to Excel</button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {tab === 'candidates' && (() => {
        const picked = stages.flatMap((st) => st.candidates).filter((c) => selected.has(c.id))
        if (!picked.length) return null
        return (
          <div className="kanban-bulk">
            <strong>{picked.length} selected</strong>
            <select value="" onChange={(e) => { const st = stages.find((x) => x.id === Number(e.target.value)); if (st) moveMany(picked, st) }} aria-label="Move the selected candidates to">
              <option value="">Move to…</option>
              {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
            <button className="btn ghost sm" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        )
      })()}
      {tab === 'candidates' && <Board stages={stages} selected={selected} onToggle={toggle} onMove={(a, st) => (selected.has(a.id) && selected.size > 1 ? moveMany(stages.flatMap((x) => x.candidates).filter((c) => selected.has(c.id)), st) : move(a, st))} onOpen={(a) => setOpen(a.id)} actions={{ details: (a) => setDetails(a.id), email: setMail, offer: setOffer, profile: (a) => navigate(`/careers/applicants/${a.id}`), rescreen, drop: dropIt, remove: isAdmin ? remove : null, stageOf }} />}
      {tab === 'compare' && <Compare jobId={id} />}
      {tab === 'summary' && (
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ marginTop: 0 }}>About the position</h2><button className="btn ghost sm" onClick={() => setEdit(true)}><Icon name="pencil" size={14} /> Edit</button></div>
          <div className="small dim" style={{ marginBottom: 10 }}><Icon name="guest" size={13} /> {job.guest_from_stage_id ? `Shared with ${job.client_name}'s guests from the “${stages.find((st) => st.id === job.guest_from_stage_id)?.name || '?'}” stage onwards.` : "Not shared with the client's guests (set it under Edit)."}</div>
          {(board.counters.interviewed !== null || board.counters.offered !== null) && (
            <div className="row" style={{ gap: 18, flexWrap: 'wrap', marginBottom: 12 }}>
              {board.counters.interviewed !== null && <div><div className="small dim">Reached interview</div><div style={{ fontSize: 20, fontWeight: 600 }}>{board.counters.interviewed}</div></div>}
              {board.counters.offered !== null && <div><div className="small dim">Received an offer</div><div style={{ fontSize: 20, fontWeight: 600 }}>{board.counters.offered}</div></div>}
              <div><div className="small dim">Hired</div><div style={{ fontSize: 20, fontWeight: 600 }}>{board.counters.hired}</div></div>
            </div>
          )}
          <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{job.description || <span className="dim">No description yet.</span>}</div>
        </div>
      )}
      {tab === 'attachments' && <PositionFiles job={job} setError={setError} />}
      {open && <ApplicantModal id={open} stages={stages} onClose={() => setOpen(null)} onChanged={load} onMoved={load} onDelete={isAdmin ? remove : null} setError={setError} />}
      {exporting && <ExportModal preset={{ scope: 'positions', job_id: id }} onClose={() => setExporting(false)} />}
      {offer && <OfferModal applicant={offer} jobTitle={job.title} onClose={() => setOffer(null)} />}
      {details && <DetailsModal id={details} onClose={() => setDetails(null)} onOpenFull={(a) => { setDetails(null); setOpen(a.id) }} onEmail={(a) => { setDetails(null); setMail(a) }} setError={setError} />}
      {mail && <EmailModal applicant={mail} jobTitle={job.title} onClose={() => setMail(null)} onSent={(r) => setInfo(r.delivered ? `Email sent to ${r.to}.` : `Email to ${r.to} saved in the outbox (sending is not configured on this server).`)} setError={setError} />}
      {edit && <JobEditor job={job} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load() }} />}
      {drop && <DropReason applicant={drop.applicants.length === 1 ? drop.applicants[0] : { name: `${drop.applicants.length} candidates` }} stage={drop.stage} onClose={() => setDrop(null)} onPick={(reason) => { const d = drop; setDrop(null); moveMany(d.applicants, d.stage, { drop_reason: reason }) }} />}
      {assign && <AssignModal applicants={assign.applicants} stage={assign.stage} onClose={() => setAssign(null)} onPick={(extra) => { const d = assign; setAssign(null); moveMany(d.applicants, d.stage, extra) }} />}
    </>
  )
}

const Counter = ({ label, n, cls }) => <div className={`pos-counter ${cls}`}><div className="small">{label}</div><strong>{n}</strong></div>

function Board({ stages, selected, onToggle, onMove, onOpen, actions }) {
  const [dragging, setDragging] = useState(null) // applicant being dragged
  const [over, setOver] = useState(null)
  return (
    <div className="kanban">
      {stages.map((s) => (
        <div key={s.id} className={`kanban-col ${s.kind}${over === s.id ? ' over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); if (over !== s.id) setOver(s.id) }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => { e.preventDefault(); setOver(null); if (dragging && dragging.stage_id !== s.id) onMove(dragging, s); setDragging(null) }}>
          <div className="kanban-head">
            <span className="row" style={{ gap: 6, alignItems: 'center', minWidth: 0 }}>
              {s.candidates.length > 0 && <input type="checkbox" className="kanban-pick" title={`Select everyone in ${s.name}`} aria-label={`Select everyone in ${s.name}`} checked={s.candidates.every((c) => selected.has(c.id))} onChange={(e) => onToggle(s.candidates.map((c) => c.id), e.target.checked)} />}
              <span>{s.name}</span>
            </span>
            <span className="badge gray">{s.candidates.length}</span>
          </div>
          <div className="kanban-cards">
            {s.candidates.map((c) => (
              <div key={c.id} className={`kanban-card${selected.has(c.id) ? ' picked' : ''}`} draggable onDragStart={() => setDragging(c)} onDragEnd={() => setDragging(null)} onClick={() => onOpen(c)}>
                <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                  <span className="row" style={{ gap: 6, minWidth: 0, alignItems: 'center' }}><input type="checkbox" className="kanban-pick" aria-label={`Select ${c.name}`} checked={selected.has(c.id)} onClick={(e) => e.stopPropagation()} onChange={() => onToggle([c.id])} /><strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</strong></span>
                  <CardMenu c={c} stages={stages} onMove={onMove} onOpen={() => onOpen(c)} actions={actions} />
                </div>
                {c.headline && <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.headline}</div>}
                <div className="small dim" style={{ marginTop: 6, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <span title="Applied"><Icon name="calendar" size={12} /> {fmtDay(c.applied_at)}</span>
                  <span title="Time in this stage"><Icon name="timer" size={12} /> {ago(c.stage_changed_at || c.applied_at)}</span>
                  {c.candidate_user_id && <span title="Has a candidate account"><Icon name="check" size={12} /> account</span>}
                  <span className="kanban-ai">
                    {c.ai_score != null || c.ai_status === 'pending'
                      ? <ScoreBadge score={c.ai_score} status={c.ai_status} title={`AI match with this position: ${c.ai_score}%`} />
                      : <span className="score-badge none sm" title="Not evaluated by AI yet. Use the ⋮ menu → Evaluate with AI.">AI —</span>}
                  </span>
                </div>
                {s.kind === 'rejected' && c.drop_reason && <div className="small" style={{ color: 'var(--error)', marginTop: 4 }}>{c.drop_reason}</div>}
              </div>
            ))}
            {s.candidates.length === 0 && <div className="kanban-empty">Drop a candidate here</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

function CardMenu({ c, stages, onMove, onOpen, actions }) {
  const [open, setOpen] = useState(false)
  const btn = useRef(null)
  const menu = useRef(null)
  const [pos, setPos] = useState(null)
  const [moving, setMoving] = useState(false) // "Move to" list expanded
  // The card list scrolls, so the menu is rendered on the page body (portal), fixed
  // next to the button; it flips above the button near the bottom of the window.
  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const h = Math.min((moving ? stages.length * 34 : 0) + 250, 460)
    const below = window.innerHeight - r.bottom - 12, above = r.top - 12
    const up = below < h && above > below
    setPos({ left: Math.max(8, Math.min(r.right - 220, window.innerWidth - 228)), top: up ? undefined : r.bottom + 4, bottom: up ? window.innerHeight - r.top + 4 : undefined, maxHeight: Math.min(460, up ? above : below) })
  }, [open, moving, stages.length])
  useEffect(() => {
    if (!open) { setMoving(false); return }
    const close = () => setOpen(false)
    const onScroll = (e) => { if (menu.current && e.target instanceof Node && menu.current.contains(e.target)) return; close() }
    document.addEventListener('click', close)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => { document.removeEventListener('click', close); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', close) }
  }, [open])
  return (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button ref={btn} className="kebab" style={{ padding: '0 6px', fontSize: 14 }} aria-label="Actions" onClick={() => setOpen((o) => !o)}>⋮</button>
      {open && pos && createPortal(
        <div ref={menu} className="kebab-menu kebab-menu-floating" style={{ ...pos, width: 220 }} onClick={(e) => e.stopPropagation()}>
          <button onClick={() => { setOpen(false); actions.details(c) }}><Icon name="card" size={14} /> Details</button>
          <button onClick={() => { setOpen(false); actions.email(c) }}><Icon name="mail" size={14} /> Send email</button>
          <button onClick={() => { setOpen(false); actions.rescreen(c) }} disabled={c.ai_status === 'pending'}><Icon name="sparkles" size={14} /> {c.ai_status === 'pending' ? 'Evaluating…' : c.ai_score != null ? 'Re-evaluate with AI' : 'Evaluate with AI'}</button>
          <button onClick={() => { setOpen(false); actions.profile(c) }}><Icon name="external-link" size={14} /> Full profile</button>
          {!['hired', 'rejected'].includes(actions.stageOf(c)?.kind) && <button onClick={() => { setOpen(false); actions.offer(c) }}><Icon name="file-text" size={14} /> Make offer</button>}
          <div className="sep" />
          <button onClick={() => setMoving((m) => !m)} aria-expanded={moving}><Icon name="arrow-right" size={14} /> Move to <span style={{ marginLeft: 'auto', display: 'inline-flex', transform: moving ? 'rotate(180deg)' : 'none' }}><Icon name="chevron-down" size={14} /></span></button>
          {moving && stages.filter((s) => s.id !== c.stage_id && s.kind !== 'rejected').map((s) => <button key={s.id} className="sub" onClick={() => { setOpen(false); onMove(c, s) }}>{s.name}</button>)}
          <div className="sep" />
          {actions.stageOf(c)?.kind !== 'rejected' && <button className="danger" onClick={() => { setOpen(false); actions.drop(c) }}><Icon name="ban" size={14} /> Drop</button>}
          {actions.remove && <button className="danger" onClick={() => { setOpen(false); actions.remove(c) }}><Icon name="trash" size={14} /> Remove</button>}
        </div>, document.body)}
    </div>
  )
}

export function DropReason({ applicant, stage, onClose, onPick }) {
  const [reasons, setReasons] = useState(DROP_REASONS)
  const [reason, setReason] = useState(DROP_REASONS[0])
  const [other, setOther] = useState('')
  useEffect(() => { api('/careers/drop-reasons').then((r) => { if (r?.all?.length) setReasons(r.all) }).catch(() => {}) }, [])
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>Move {applicant.name} to {stage.name}</h2>
        <div className="field"><label>Drop reason</label><select value={reason} onChange={(e) => setReason(e.target.value)}>{reasons.map((r) => <option key={r}>{r}</option>)}</select></div>
        {reason === 'Other' && <div className="field"><label>Details</label><input value={other} onChange={(e) => setOther(e.target.value)} maxLength={200} autoFocus /></div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={() => onPick(reason === 'Other' ? (other.trim() || 'Other') : reason)}>Move</button>
        </div>
      </div>
    </div>
  )
}

function PositionFiles({ job, setError }) {
  if (!job.client_id) return <div className="card muted-note">This position has no client yet, so its files cannot be shared with guests.</div>
  return (
    <>
      <div className="small dim" style={{ marginBottom: 8 }}>CVs and attachments sent by the applicants. Share a file, every file of one candidate, or everything at once with the client's guests: they download shared files of the candidates they can see (from the position's visibility stage).</div>
      <AttachmentsBrowser clientId={job.client_id} jobId={String(job.id)} setError={setError} />
    </>
  )
}
