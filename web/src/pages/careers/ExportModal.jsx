import { useEffect, useMemo, useState } from 'react'
import { api, downloadFile } from '../../api.js'
import Icon from '../../components/icons.jsx'

// Export candidates to Excel: choose who (position, stage, dates) and which
// columns. The choice of columns is remembered on this computer. Also here:
// the window where staff complete a candidate's details.
const GROUP_NAMES = {
  identity: 'Identity', contact: 'Contact', profile: 'Profile and work', education: 'Education', pay: 'Pay and notice',
  pipeline: 'Pipeline and placement', referral: 'Source and referral', staff: 'Kept by your team', custom: 'Your own form questions',
}
const KEY = 'signhire_export_columns'
const remembered = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return Array.isArray(v) ? v : null } catch { return null } }

export default function ExportModal({ preset = {}, onClose }) {
  const [opts, setOpts] = useState(null)
  const [jobs, setJobs] = useState([])
  const [stages, setStages] = useState([])
  const [f, setF] = useState({ scope: preset.scope || 'positions', job_id: preset.job_id ? String(preset.job_id) : '', stage_id: '', from: '', to: '' })
  const [cols, setCols] = useState(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // what the organisation actually captures: system and staff columns, and the form questions it asks
  const captured = (o) => o.columns.filter((c) => c.from !== 'form' || c.asked).map((c) => c.key)
  useEffect(() => {
    api('/careers/applicants/export-options').then((o) => {
      setOpts(o)
      const known = new Set(o.columns.map((c) => c.key))
      const mine = remembered()?.filter((k) => known.has(k))
      setCols(new Set(mine?.length ? mine : captured(o)))
    }).catch((e) => setError(e.message))
    api('/careers/jobs').then(setJobs).catch(() => {})
    api('/careers/stages').then(setStages).catch(() => {})
  }, [])

  const groups = useMemo(() => (opts ? opts.groups.map((g) => [g, opts.columns.filter((c) => c.group === g)]) : []), [opts])
  const toggle = (key) => setCols((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })
  const setGroup = (list, on) => setCols((s) => { const n = new Set(s); for (const c of list) { if (on) n.add(c.key); else n.delete(c.key) } return n })

  const download = async () => {
    setBusy(true); setError('')
    try {
      const ordered = opts.columns.filter((c) => cols.has(c.key)).map((c) => c.key)
      try { localStorage.setItem(KEY, JSON.stringify(ordered)) } catch { /* private window */ }
      const qs = new URLSearchParams({ columns: ordered.join(','), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) })
      await downloadFile(`/careers/applicants/export?${qs}`, `candidates-${new Date().toISOString().slice(0, 10)}.xlsx`)
      onClose()
    } catch (e) { setError(e.message); setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal exp" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>Export to Excel</h2>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {!opts && !error && <div className="dim" style={{ marginTop: 12 }}>Loading…</div>}
        {opts && (
          <>
            <div className="exp-h">1. Which candidates</div>
            <div className="exp-filters">
              <div className="field"><label>From</label>
                <select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value, job_id: '', stage_id: '' })}>
                  <option value="positions">Applicants to positions</option><option value="talent">Talent pool</option><option value="all">Everyone</option>
                </select>
              </div>
              {f.scope !== 'talent' && (
                <div className="field"><label>Position</label>
                  <select value={f.job_id} onChange={(e) => setF({ ...f, job_id: e.target.value })}><option value="">All positions</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</select>
                </div>
              )}
              {f.scope !== 'talent' && (
                <div className="field"><label>Stage</label>
                  <select value={f.stage_id} onChange={(e) => setF({ ...f, stage_id: e.target.value })}><option value="">Any stage</option>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                </div>
              )}
              <div className="field"><label>Applied from</label><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
              <div className="field"><label>Applied until</label><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
            </div>

            <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div className="exp-h" style={{ margin: 0 }}>2. Which columns <span className="small dim" style={{ fontWeight: 500 }}>{cols.size} of {opts.columns.length}</span></div>
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn ghost sm" onClick={() => setCols(new Set(captured(opts)))} title="System columns, your team's record, and the questions your application form asks">What we capture</button>
                <button type="button" className="btn ghost sm" onClick={() => setCols(new Set(opts.columns.map((c) => c.key)))}>All</button>
                <button type="button" className="btn ghost sm" onClick={() => setCols(new Set())}>None</button>
              </div>
            </div>
            <div className="exp-cols">
              {groups.map(([g, list]) => {
                const on = list.filter((c) => cols.has(c.key)).length
                return (
                  <div className="exp-group" key={g}>
                    <label className="exp-group-name"><input type="checkbox" checked={on === list.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < list.length }} onChange={(e) => setGroup(list, e.target.checked)} /> {GROUP_NAMES[g] || g}</label>
                    {list.map((c) => (
                      <label className="exp-col" key={c.key}>
                        <input type="checkbox" checked={cols.has(c.key)} onChange={() => toggle(c.key)} /> <span>{c.label}</span>
                        {c.from === 'form' && !c.asked && <span className="exp-tag" title="Your application form does not ask this. Add it in Settings → Career → Application form, or fill it in on the candidate.">not on your form</span>}
                      </label>
                    ))}
                  </div>
                )
              })}
            </div>
          </>
        )}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!opts || busy || cols.size === 0} onClick={download}><Icon name="download" size={15} /> {busy ? 'Preparing…' : 'Download Excel'}</button>
        </div>
      </div>
    </div>
  )
}

function Input({ f, value, onChange }) {
  if (f.type === 'select') return <select value={value} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{[...new Set([...(f.options || []), value].filter(Boolean))].map((o) => <option key={o}>{o}</option>)}</select>
  if (f.type === 'textarea') return <textarea rows="3" value={value} maxLength={4000} onChange={(e) => onChange(e.target.value)} />
  return <input type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'} value={value} maxLength={300} onChange={(e) => onChange(e.target.value)} />
}

// Complete a candidate's details: what the form asked (or did not), and the team's own record
export function DetailsEditor({ applicantId, name, onClose, onSaved }) {
  const [d, setD] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { api(`/careers/applicants/${applicantId}/details`).then(setD).catch((e) => setError(e.message)) }, [applicantId])
  const set = (part, key, v) => setD((x) => ({ ...x, [part]: { ...x[part], [key]: v } }))
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const pick = (fields, src) => Object.fromEntries(fields.map((f) => [f.key, src[f.key] ?? '']))
      await api.put(`/careers/applicants/${applicantId}/details`, { answers: pick(d.fields.answers, d.answers), record: pick(d.fields.record, d.record) })
      onSaved?.(); onClose()
    } catch (err) { setError(err.message); setBusy(false) }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal exp" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><h2 style={{ margin: 0 }}>Candidate details</h2><div className="small dim">{name}</div></div>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {!d && !error && <div className="dim" style={{ marginTop: 12 }}>Loading…</div>}
        {d && (
          <>
            <div className="exp-h">Kept by your team</div>
            <div className="exp-form">{d.fields.record.map((f) => <div className="field" key={f.key}><label>{f.label}</label><Input f={f} value={d.record[f.key] ?? ''} onChange={(v) => set('record', f.key, v)} /></div>)}</div>
            <div className="exp-h">About the candidate <span className="small dim" style={{ fontWeight: 500 }}>what they answered; complete what is missing</span></div>
            <div className="exp-form">{d.fields.answers.map((f) => <div className={`field${f.type === 'textarea' ? ' wide' : ''}`} key={f.key}><label>{f.label}</label><Input f={f} value={d.answers[f.key] ?? ''} onChange={(v) => set('answers', f.key, v)} /></div>)}</div>
          </>
        )}
        {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={!d || busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  )
}
