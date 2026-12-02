import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { when } from './common.jsx'
import { days, period } from './leaveCommon.jsx'
import PlanCalendar from './PlanCalendar.jsx'

// Leave plan: leave someone intends to take, written down early so the team can
// plan around it. It is not a request: nobody approves it and no days are taken.
// Who sees the plans of others is decided in Leave settings (everyone, the
// supervisors of the person, chosen people); HR always sees them all.
//   all: the HR view (every plan, with the department)
//   onRequest(plan): turn one of my plans into a leave request
export default function LeavePlans({ all = false, onRequest = null, setError }) {
  const { t } = useI18n()
  const [d, setD] = useState(null)
  const [form, setForm] = useState(null) // { id?, type_id, start_date, end_date, note }
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [view, setView] = useState('calendar') // 'calendar' (the month) or 'list' (every plan, with its actions)
  const [stamp, setStamp] = useState(0)        // the calendar is read again after a change
  const load = () => { setStamp((n) => n + 1); return api('/people/leave/plans').then(setD).catch((e) => setError(e.message)) }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d || !d.enabled) return d && all ? <div className="card muted-note">{t('lp_off')}</div> : null
  const today = new Date().toISOString().slice(0, 10)
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setFormError('')
    try {
      const body = { type_id: form.type_id ? Number(form.type_id) : null, start_date: form.start_date, end_date: form.end_date, note: form.note }
      if (form.id) await api.put(`/people/leave/plans/${form.id}`, body)
      else await api.post('/people/leave/plans', body)
      setForm(null); load()
    } catch (err) { setFormError(err.message) } finally { setBusy(false) }
  }
  const remove = async (p) => { if (!window.confirm(t('lp_remove_confirm'))) return; try { await api.delete(`/people/leave/plans/${p.id}`); load() } catch (e) { setError(e.message) } }
  const line = (p, mine) => (
    <div className="lv-row" key={p.id}>
      <div className="lv-row-main">
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>{mine ? (p.type || t('lp_leave')) : p.employee}</strong>
            {!mine && <span className="dim">{p.type || t('lp_leave')}</span>}
            <span className="badge gray">{t('lp_planned')}</span>
          </div>
          <div className="small dim">{period(p)} · {days(p.days, t)}{!mine && p.department ? ` · ${p.department}` : ''}{p.note ? ` · ${p.note}` : ''}</div>
        </div>
        {(mine || (all && d.hr)) && (
          <div className="row" style={{ gap: 6, flexShrink: 0 }}>
            {mine && onRequest && <button className="btn sm lv-take" onClick={() => onRequest(p)}>{t('lp_request_it')}</button>}
            {mine && <button className="doc-icon-btn" title={t('edit')} aria-label={t('edit')} onClick={() => { setFormError(''); setForm({ id: p.id, type_id: p.type_id || '', start_date: p.start_date, end_date: p.end_date, note: p.note || '' }) }}><Icon name="pencil" size={14} /></button>}
            <button className="doc-icon-btn" title={t('remove')} aria-label={t('remove')} onClick={() => remove(p)}><Icon name="trash" size={14} /></button>
          </div>
        )}
      </div>
    </div>
  )
  return (
    <div className="card lp-card">
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <div style={{ minWidth: 0 }}>
          <h2 className="cp-h" style={{ marginBottom: 2 }}>{t('lp_title')}</h2>
          <div className="small dim">{t(all ? 'lp_intro_hr' : 'lp_intro')} {t(`lp_seen_${d.seen_by}`)}</div>
        </div>
        <span className="row" style={{ gap: 8 }}>
          <span className="pc-switch" role="group" aria-label={t('pc_view')}>
            <button type="button" className={view === 'calendar' ? 'on' : ''} aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>{t('pc_calendar')}</button>
            <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}>{t('pc_list')}</button>
          </span>
          {d.is_employee && !all && <button className="btn ghost" onClick={() => { setFormError(''); setForm({ type_id: '', start_date: '', end_date: '', note: '' }) }}><Icon name="plus" size={15} /> {t('lp_add')}</button>}
        </span>
      </div>
      {view === 'calendar' && <PlanCalendar refresh={stamp} setError={setError} />}
      {!all && (
        <>
          <div className="stat-label" style={{ marginTop: 10 }}>{t('lp_mine')}</div>
          {d.mine.length ? d.mine.map((p) => line(p, true)) : <div className="small dim" style={{ margin: '4px 0 6px' }}>{t('lp_none_mine')}</div>}
        </>
      )}
      {view === 'list' && (all || d.others.length > 0) && (
        <>
          <div className="stat-label" style={{ marginTop: 14 }}>{t(all ? 'lp_everyone' : 'lp_team')}</div>
          {(all ? [...d.mine, ...d.others].sort((a, b) => (a.start_date < b.start_date ? -1 : 1)) : d.others).map((p) => line(p, false))}
          {all && d.mine.length + d.others.length === 0 && <div className="small dim" style={{ marginTop: 4 }}>{t('lp_none')}</div>}
        </>
      )}
      {form && (
        <div className="modal-backdrop" onClick={() => setForm(null)}>
          <form className="card modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()} onSubmit={save}>
            <h2 style={{ marginTop: 0 }}>{t(form.id ? 'lp_edit' : 'lp_add')}</h2>
            <div className="small dim" style={{ marginTop: -4, marginBottom: 12 }}>{t('lp_form_hint')}</div>
            <div className="field"><label htmlFor="lp-type">{t('lv_leave_type')}</label><select id="lp-type" value={form.type_id} onChange={(e) => setForm({ ...form, type_id: e.target.value })}><option value="">{t('lp_any_type')}</option>{d.types.map((ty) => <option key={ty.id} value={ty.id}>{ty.name}</option>)}</select></div>
            <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field"><label htmlFor="lp-from">{t('lv_col_start')}</label><input id="lp-from" type="date" required min={today} value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value, end_date: form.end_date && form.end_date < e.target.value ? e.target.value : form.end_date })} /></div>
              <div className="field"><label htmlFor="lp-to">{t('lv_col_end')}</label><input id="lp-to" type="date" required min={form.start_date || today} value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} /></div>
            </div>
            <div className="field"><label htmlFor="lp-note">{t('lp_note')}</label><input id="lp-note" maxLength={300} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
            {formError && <div className="error-text" style={{ marginBottom: 10 }}>{formError}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button type="button" className="btn ghost" onClick={() => setForm(null)}>{t('cancel')}</button><button className="btn" disabled={busy}>{t('save')}</button></div>
          </form>
        </div>
      )}
      {view === 'list' && d.mine.length + d.others.length > 0 && <div className="small dim" style={{ marginTop: 10 }}>{t('lp_as_of').replace('{date}', when(today))}</div>}
    </div>
  )
}
