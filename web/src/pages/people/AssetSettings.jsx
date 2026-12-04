import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'

// Settings, Assets: whether the employee signs when confirming an item, and who
// besides HR may assign items and take them back.
export default function AssetSettings() {
  const { t } = useI18n()
  const [s, setS] = useState(null)
  const [people, setPeople] = useState([])
  const [error, setError] = useState('')
  useEffect(() => {
    api('/people/assets/settings').then(setS).catch((e) => setError(e.message))
    api('/people/assets/people').then(setPeople).catch(() => {})
  }, [])
  const save = async (patch) => {
    setError('')
    try { const r = await api.put('/people/assets/settings', patch); setS((x) => ({ ...x, ...r })) } catch (e) { setError(e.message) }
  }
  if (error && !s) return <div className="card muted-note">{error}</div>
  if (!s) return <div className="dim">{t('loading')}</div>
  return (
    <div className="card rq-modal">
      <div className="row" style={{ justifyContent: 'space-between', gap: 16 }}>
        <div><strong>{t('as_set_sign')}</strong><div className="small dim" style={{ maxWidth: 620 }}>{t('as_set_sign_d')}</div></div>
        <label className="switch"><input type="checkbox" checked={s.signature} aria-label={t('as_set_sign')} onChange={(e) => save({ signature: e.target.checked })} /><span className="slider" /></label>
      </div>
      <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
        <strong>{t('as_set_who')}</strong>
        <div className="small dim" style={{ maxWidth: 620, marginBottom: 10 }}>{t('as_set_who_d')}</div>
        {people.length === 0 ? <div className="small dim">{t('as_set_no_people')}</div> : <AssignerPicker people={people} value={s.assigners} onChange={(assigners) => save({ assigners })} />}
      </div>
      {error && <div className="error-text" style={{ marginTop: 10 }}>{error}</div>}
    </div>
  )
}

// Search a person, pick from at most ten suggestions, and see who was chosen in a list.
// Two people can share a name, so each line also shows the employee number and the department.
const MAX_SUGGESTIONS = 10
function AssignerPicker({ people, value, onChange }) {
  const { t } = useI18n()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const tag = (p) => [p.employee_no, p.job_title, p.department].filter(Boolean).join(' · ')
  const initials = (p) => p.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
  const chosen = value.map((id) => people.find((p) => p.id === id)).filter(Boolean)
  const needle = q.trim().toLowerCase()
  const matches = people.filter((p) => !value.includes(p.id) && (!needle || `${p.name} ${p.employee_no || ''} ${p.department || ''} ${p.job_title || ''}`.toLowerCase().includes(needle)))
  const shown = matches.slice(0, MAX_SUGGESTIONS)
  const add = (p) => { onChange([...value, p.id]); setQ(''); setAt(0) }
  const key = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && shown[at]) add(shown[at]) }
    else if (e.key === 'Escape') setOpen(false)
  }
  return (
    <div className="as-pick">
      <div className="as-pick-box">
        <input type="search" role="combobox" aria-expanded={open} aria-controls="as-pick-list" aria-autocomplete="list" aria-label={t('as_pick_ph')} placeholder={t('as_pick_ph')}
          value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={key} />
        {open && (
          <div className="as-pick-list" id="as-pick-list" role="listbox">
            {shown.length === 0 && <div className="small dim" style={{ padding: '8px 12px' }}>{t('as_pick_none')}</div>}
            {shown.map((p, i) => (
              <button type="button" role="option" aria-selected={i === at} key={p.id} className={i === at ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setAt(i)} onClick={() => add(p)}>
                <strong>{p.name}</strong>{tag(p) && <small>{tag(p)}</small>}
              </button>
            ))}
            {matches.length > shown.length && <div className="small dim" style={{ padding: '6px 12px' }}>{t('as_pick_more').replace('{n}', matches.length - shown.length)}</div>}
          </div>
        )}
      </div>
      <div className="as-chosen">
        <div className="small dim" style={{ marginBottom: 6 }}>{chosen.length ? t('as_pick_chosen').replace('{n}', chosen.length) : t('as_pick_empty')}</div>
        {chosen.map((p) => (
          <div className="as-chosen-row" key={p.id}>
            <span className="as-chosen-av" aria-hidden="true">{initials(p)}</span>
            <span style={{ flex: 1, minWidth: 0 }}><strong>{p.name}</strong>{tag(p) && <div className="small dim">{tag(p)}</div>}</span>
            <button type="button" className="btn ghost sm" onClick={() => onChange(value.filter((x) => x !== p.id))}>{t('as_remove')}</button>
          </div>
        ))}
      </div>
    </div>
  )
}
