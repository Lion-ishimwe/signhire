import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'

// Leave plans as a month: one line per person, one column per day, a bar for
// each plan. Leave that was already requested or approved is drawn too, in its
// own colour, so the month shows who intends to be away and who will be.
// Only the people whose plans the viewer may see are listed (see Leave settings).
const pad = (n) => String(n).padStart(2, '0')
const shift = (month, by) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + by, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}` }
const initials = (name) => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?'
const KINDS = ['plan', 'pending', 'approved']

export default function PlanCalendar({ refresh = 0, setError }) {
  const { t, lang } = useI18n()
  const [month, setMonth] = useState(() => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` })
  const [d, setD] = useState(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    let on = true
    api(`/people/leave/plans/calendar?month=${month}`).then((x) => { if (on) setD(x) }).catch((e) => setError(e.message))
    return () => { on = false }
  }, [month, refresh]) // eslint-disable-line react-hooks/exhaustive-deps
  const loc = lang === 'fr' ? 'fr' : 'en'
  const label = new Date(`${month}-01T00:00:00`).toLocaleDateString(loc, { month: 'long', year: 'numeric' })
  const dow = (date) => new Date(`${date}T00:00:00`).toLocaleDateString(loc, { weekday: 'short' })
  const full = (date) => new Date(`${date}T00:00:00`).toLocaleDateString(loc, { day: 'numeric', month: 'short', year: 'numeric' })
  const days = d?.days || []
  const needle = q.trim().toLowerCase()
  const people = (d?.people || []).filter((p) => !needle || `${p.name} ${p.department || ''}`.toLowerCase().includes(needle))
  const cols = { gridTemplateColumns: `minmax(200px, 250px) repeat(${days.length || 30}, minmax(28px, 1fr))` }
  // a bar is cut to the month: it may have started before or end after
  const span = (it) => {
    const first = days[0]?.date, last = days[days.length - 1]?.date
    const a = it.start_date < first ? first : it.start_date, b = it.end_date > last ? last : it.end_date
    return { from: Number(a.slice(8)), to: Number(b.slice(8)), before: it.start_date < first, after: it.end_date > last }
  }
  return (
    <div className="pc">
      <div className="pc-bar">
        <div className="pc-month">
          <button type="button" className="doc-icon-btn" aria-label={t('pc_prev')} title={t('pc_prev')} onClick={() => setMonth(shift(month, -1))}><Icon name="chevron-down" size={16} style={{ transform: 'rotate(90deg)' }} /></button>
          <strong aria-live="polite">{label}</strong>
          <button type="button" className="doc-icon-btn" aria-label={t('pc_next')} title={t('pc_next')} onClick={() => setMonth(shift(month, 1))}><Icon name="chevron-down" size={16} style={{ transform: 'rotate(-90deg)' }} /></button>
          {d && d.today.slice(0, 7) !== month && <button type="button" className="btn ghost sm" onClick={() => setMonth(d.today.slice(0, 7))}>{t('pc_today')}</button>}
        </div>
        <div className="pc-legend">{KINDS.map((k) => <span key={k}><i className={`pc-key ${k}`} />{t(`pc_${k}`)}</span>)}</div>
      </div>
      <div className="pc-scroll">
        <div className="pc-grid" role="table" aria-label={`${t('lp_title')}: ${label}`}>
          <div className="pc-row pc-head" role="row" style={cols}>
            <div className="pc-name" role="columnheader"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('pc_search')} aria-label={t('pc_search')} /></div>
            {days.map((x) => (
              <div key={x.date} role="columnheader" className={`pc-day${x.off ? ' off' : ''}${x.date === d.today ? ' today' : ''}`} title={full(x.date)}>
                <small>{dow(x.date)}</small><span>{x.date.slice(8)}</span>
              </div>
            ))}
          </div>
          {people.map((p) => (
            <div className="pc-row" role="row" key={p.id} style={cols}>
              <div className="pc-name" role="rowheader"><span className="lv-initials" aria-hidden="true">{initials(p.name)}</span><span><strong>{p.name}</strong>{p.department && <small>{p.department}</small>}</span></div>
              {days.map((x, i) => <div key={x.date} className={`pc-cell${x.off ? ' off' : ''}${x.date === d.today ? ' today' : ''}`} style={{ gridColumn: i + 2, gridRow: 1 }} />)}
              {p.items.map((it) => {
                const s = span(it)
                const text = `${t(`pc_${it.kind}`)}${it.type ? `: ${it.type}` : ''} · ${full(it.start_date)}${it.end_date !== it.start_date ? ` – ${full(it.end_date)}` : ''}`
                return <div key={`${it.kind}-${it.id}`} role="cell" className={`pc-item ${it.kind}${s.before ? ' cut-left' : ''}${s.after ? ' cut-right' : ''}`} style={{ gridColumn: `${s.from + 1} / ${s.to + 2}`, gridRow: 1 }} title={text} aria-label={`${p.name}: ${text}`} tabIndex={0} />
              })}
            </div>
          ))}
        </div>
      </div>
      {d && people.length === 0 && <div className="small dim" style={{ padding: '14px 4px 2px' }}>{t(needle ? 'pc_no_match' : 'pc_empty')}</div>}
      {!d && <div className="dim" style={{ padding: 14 }}>{t('loading')}</div>}
    </div>
  )
}
