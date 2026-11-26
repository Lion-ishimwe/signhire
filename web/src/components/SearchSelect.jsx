import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n.jsx'

// Searchable dropdown: type to filter options, click to pick.
// options: [{ value, label }]. Pass `allLabel` to include a clear option
// that selects the empty value (e.g. "All companies").
export default function SearchSelect({ options, value, onChange, placeholder, allLabel, width = 220 }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrapRef = useRef(null)
  const selected = options.find((o) => String(o.value) === String(value))

  useEffect(() => {
    if (!open) return
    const close = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey) }
  }, [open])

  const matches = options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
  const pick = (v) => { onChange(v); setOpen(false) }

  return (
    <div className="combo" ref={wrapRef}>
      <input
        style={{ width }}
        placeholder={placeholder}
        value={open ? query : (selected?.label || '')}
        onFocus={() => { setOpen(true); setQuery('') }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true) }}
      />
      {open && (
        <div className="combo-list">
          {allLabel && (
            <button type="button" className={!value ? 'active' : ''} onClick={() => pick('')}>{allLabel}</button>
          )}
          {matches.map((o) => (
            <button type="button" key={o.value} className={String(o.value) === String(value) ? 'active' : ''}
              onClick={() => pick(String(o.value))}>{o.label}</button>
          ))}
          {matches.length === 0 && <div className="small dim" style={{ padding: '8px 10px' }}>{t('no_match_found')}</div>}
        </div>
      )}
    </div>
  )
}
