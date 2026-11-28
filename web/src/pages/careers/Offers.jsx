import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'

// Offers on a candidate. An offer is a document to sign, started from a
// document template: the candidate's name, the position, the salary and the
// start date are written into it, the candidate is its signer, and it is
// reviewed and sent from Docs. Its state is the state of that document.
export const OFFER_STATUS = {
  draft: ['gray', 'Being prepared'],
  sent: ['blue', 'Sent, waiting for an answer'],
  accepted: ['green', 'Accepted'],
  declined: ['red', 'Declined'],
  withdrawn: ['gray', 'Withdrawn'],
}
const FILL_NAMES = { candidate_name: 'candidate name', position: 'position', salary: 'salary', start_date: 'start date', company_name: 'company name' }
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '')

const SHORT = { draft: 'Draft', sent: 'Sent' }
export function OfferBadge({ status, short = false }) {
  const s = OFFER_STATUS[status]
  return s ? <span className={`badge ${s[0]}`} title={s[1]}>{(short && SHORT[status]) || s[1]}</span> : null
}

// The offers of one applicant, with a button to make one when none is in progress
export function OffersCard({ applicantId, canOffer = true, refreshKey = 0, onMake }) {
  const [offers, setOffers] = useState(null)
  useEffect(() => { api(`/careers/applicants/${applicantId}/offers`).then(setOffers).catch(() => setOffers([])) }, [applicantId, refreshKey])
  if (!offers) return null
  // "Make offer" follows the offer letters; a contract in progress does not hide it
  const letters = offers.filter((o) => o.kind !== 'contract')
  const inProgress = letters.some((o) => o.status === 'draft' || o.status === 'sent')
  const accepted = letters.some((o) => o.status === 'accepted')
  if (!offers.length && !canOffer) return null
  return (
    <div className="card offer-card">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10 }}>
        <div className="stat-label">Offer and contract</div>
        {canOffer && !inProgress && !accepted && <button className="btn sm" onClick={onMake}><Icon name="file-text" size={14} /> {letters.length ? 'Make a new offer' : 'Make offer'}</button>}
      </div>
      {offers.length === 0 && <div className="small dim" style={{ marginTop: 4 }}>No offer yet. An offer is prepared from one of your document templates and signed online by the candidate.</div>}
      {offers.map((o) => (
        <div className="offer-row" key={o.id}>
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><strong>{o.title}</strong><span className="badge gray">{o.kind === 'contract' ? 'Contract' : 'Offer letter'}</span><OfferBadge status={o.status} />{o.status === 'accepted' && !o.fully_signed && <span className="small dim">other signatures still to come</span>}</div>
            <div className="small dim">
              {[o.salary, o.start_date && `starts ${day(o.start_date)}`, o.status === 'draft' ? `prepared ${day(o.created_at)}` : `sent ${day(o.sent_at)}`, o.signed_at && `signed ${day(o.signed_at)}`].filter(Boolean).join(' · ')}
            </div>
            {o.status === 'declined' && o.decline_reason && <div className="small" style={{ color: 'var(--error)' }}>Reason given: {o.decline_reason}</div>}
          </div>
          <Link className="btn ghost sm" to={`/documents/${o.document_id}`}>{o.status === 'draft' ? 'Review and send' : 'Open'}</Link>
        </div>
      ))}
    </div>
  )
}

export function OfferModal({ applicant, jobTitle, onClose }) {
  const navigate = useNavigate()
  const [opts, setOpts] = useState(null)
  const [tpl, setTpl] = useState('')
  const [salary, setSalary] = useState('')
  const [start, setStart] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    api(`/careers/offer-options?applicant_id=${applicant.id}`).then((o) => { setOpts(o); const first = o.templates.find((x) => x.id === o.preferred_template_id && x.open_signers > 0) || o.templates.find((x) => x.open_signers > 0); if (first) setTpl(String(first.id)) }).catch((e) => setError(e.message))
  }, [])
  const chosen = opts?.templates.find((x) => String(x.id) === tpl)
  const usable = opts?.templates.filter((x) => x.open_signers > 0) || []
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const r = await api.post(`/careers/applicants/${applicant.id}/offers`, { template_id: Number(tpl), salary, start_date: start || null })
      navigate(`/documents/${r.document_id}`)
    } catch (err) { setError(err.message); setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2 style={{ marginTop: 0, marginBottom: 2 }}>Make an offer</h2>
        <div className="small dim" style={{ marginBottom: 14 }}>{applicant.name}{jobTitle ? ` · ${jobTitle}` : ''}</div>
        {!opts && !error && <div className="dim">Loading…</div>}
        {opts && !opts.can_send && <div className="muted-note">Offers are sent with Docs, and you do not have access to it. Ask an admin to give you the “Documents” permission.</div>}
        {opts?.can_send && usable.length === 0 && (
          <div className="muted-note">
            {opts.templates.length === 0 ? 'You have no document template yet. ' : 'None of your templates has a signer left open for the candidate. '}
            Create an offer letter template in <Link to="/documents?view=templates">Docs → Templates</Link>: add a signer without a name for the candidate, place their signature, and add text fields filled in by you (candidate name, position, salary, start date).
          </div>
        )}
        {opts?.can_send && usable.length > 0 && (
          <>
            <div className="field">
              <label>Template (offer letter or contract)</label>
              <select value={tpl} onChange={(e) => setTpl(e.target.value)} required>
                {opts.templates.map((x) => <option key={x.id} value={x.id} disabled={x.open_signers === 0}>{x.title}{x.kind ? ` · ${x.kind === 'offer' ? 'offer letter' : 'contract'}${x.client_name ? ` of ${x.client_name}` : ''}` : ''}{x.open_signers === 0 ? ' (no open signer)' : ''}</option>)}
              </select>
              {chosen && <div className="small dim" style={{ marginTop: 4 }}>{chosen.fills.length ? `Filled in for you: ${chosen.fills.map((f) => FILL_NAMES[f] || f).join(', ')}.` : 'This template has no field filled in by you: the details below are kept on the offer only.'}</div>}
            </div>
            <div className="field"><label>Salary</label><input value={salary} maxLength={120} placeholder="For example: RWF 1,200,000 per month" onChange={(e) => setSalary(e.target.value)} /></div>
            <div className="field"><label>Start date</label><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
            <div className="small dim">Nothing is sent yet: the document opens so you can check it, then you send it. The candidate signs online and moves to the Offer stage.</div>
          </>
        )}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          {opts?.can_send && usable.length > 0 && <button className="btn" disabled={busy || !tpl}>{busy ? 'Preparing…' : 'Prepare offer'}</button>}
        </div>
      </form>
    </div>
  )
}
