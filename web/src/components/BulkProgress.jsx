import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'

// A bulk upload shown as it happens: "12 of 180", the row being sent, a
// progress bar, what was added and what was skipped (with the reason). The
// window cannot be closed while rows are still being sent; it ends on a clear
// "Completed" (or "Stopped") that the user closes.
//
//   const bulk = useBulkProgress()
//   const p = bulk.start(title, total)
//   for (const row of rows) {
//     if (p.stopped) break
//     p.step(row.email)                      // "3 of 40 · jane@example.com"
//     try { await send(row); p.ok() } catch (e) { p.skip(e.message) }
//   }
//   await p.finish({ next: 'See the details' })   // resolves when the user closes it
//   ...
//   {bulk.element}
export function useBulkProgress() {
  const { t } = useI18n()
  const [s, setS] = useState(null)
  const live = useRef(null)      // the run in progress: counters kept outside React state
  const closer = useRef(null)

  const start = useCallback((title, total, { okWord } = {}) => {
    const run = { title, total, current: 0, label: '', ok: 0, skipped: [], done: false, stopped: false, okWord, next: null }
    live.current = run
    const paint = () => setS({ ...run, skipped: [...run.skipped] })
    paint()
    return {
      get stopped() { return run.stopped },
      step(label) { run.current = Math.min(run.total, run.current + 1); run.label = label || ''; paint() },
      ok() { run.ok += 1; paint() },
      skip(reason, label) { run.skipped.push({ label: label ?? run.label, reason: String(reason || '') }); paint() },
      // rows refused before anything was sent (a bad line in the file): counted, no step
      reject(label, reason) { run.skipped.push({ label, reason: String(reason || '') }); paint() },
      finish({ next = null } = {}) {
        run.done = true; run.next = next; run.label = ''; paint()
        return new Promise((resolve) => { closer.current = resolve })
      },
    }
  }, [])

  const close = () => { const r = closer.current; closer.current = null; live.current = null; setS(null); r?.() }
  const stop = () => { if (live.current && !live.current.done) { live.current.stopped = true; setS((x) => (x ? { ...x, stopped: true } : x)) } }

  // Leaving the page in the middle would cut the upload short: ask first
  useEffect(() => {
    if (!s || s.done) return
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [s?.done, !!s]) // eslint-disable-line react-hooks/exhaustive-deps

  let element = null
  if (s) {
    const pct = s.total ? Math.round((s.current / s.total) * 100) : 100
    const stoppedEarly = s.done && s.stopped && s.current < s.total
    element = (
      <div className="modal-backdrop bulk-backdrop">
        <div className="card modal bulk-modal" role="dialog" aria-modal="true" aria-live="polite">
          <h2 style={{ marginBottom: 4 }}>{s.title}</h2>
          {!s.done && <div className="small dim" style={{ marginBottom: 14 }}>{t('bulk_keep_open')}</div>}
          {s.done && (
            <div className={`bulk-status ${stoppedEarly ? 'warn' : 'ok'}`}>
              <Icon name={stoppedEarly ? 'alert' : 'check-circle'} size={18} />
              {stoppedEarly ? t('bulk_stopped_at').replace('{a}', s.current).replace('{b}', s.total) : t('bulk_completed')}
            </div>
          )}

          <div className="bulk-count">
            <span className="bulk-now">{s.current}</span>
            <span className="bulk-total"> {t('bulk_of')} {s.total}</span>
            <span className="bulk-pct">{pct}%</span>
          </div>
          <div className="bulk-bar"><div className={s.done && !stoppedEarly ? 'full' : ''} style={{ width: `${pct}%` }} /></div>
          <div className="bulk-label small" title={s.label}>
            {!s.done ? (s.stopped ? t('bulk_stopping') : s.label ? <><span className="bulk-dot" /> {s.label}</> : ' ') : ' '}
          </div>

          <div className="bulk-tally">
            <div><strong className="ok">{s.ok}</strong><span>{s.okWord || t('bulk_added')}</span></div>
            <div><strong className={s.skipped.length ? 'warn' : ''}>{s.skipped.length}</strong><span>{t('bulk_skipped')}</span></div>
            <div><strong>{Math.max(0, s.total - s.current)}</strong><span>{t('bulk_remaining')}</span></div>
          </div>

          {s.skipped.length > 0 && (
            <div className="bulk-skips">
              {s.skipped.slice(-60).map((k, i) => (
                <div key={i} className="small"><strong>{k.label}</strong>{k.reason ? `: ${k.reason}` : ''}</div>
              ))}
            </div>
          )}

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            {!s.done && <button className="btn ghost" disabled={s.stopped} onClick={stop}>{s.stopped ? t('bulk_stopping') : t('bulk_stop')}</button>}
            {s.done && <button className="btn" autoFocus onClick={close}>{s.next || t('close')}</button>}
          </div>
        </div>
      </div>
    )
  }
  return { start, element }
}
