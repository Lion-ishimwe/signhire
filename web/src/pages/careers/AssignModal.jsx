import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import { PaidFields, emptyPaid, paidReady, priceLabel, money } from '../psychometric/PaidRequest.jsx'

// After the candidates were moved: send the request for a priced assessment for all of them at once.
// Returns the sentence to show the recruiter.
export async function sendPaidRequest(extra, applicantIds) {
  const r = await api.post(`/psychometric/tests/${extra.test_id}/request`, { applicant_ids: applicantIds, norm_group_id: extra.norm_group_id || undefined, ...extra.paid })
  return `A request for “${r.test_title}” (${money(r.amount, r.currency)}, ${r.takers} taker${r.takers === 1 ? '' : 's'}) was sent to the platform owner. The candidate${r.takers === 1 ? ' is' : 's are'} invited as soon as it is approved.${r.skipped ? ` ${r.skipped} already had it or ${r.skipped === 1 ? 'is' : 'are'} already waiting.` : ''}${r.no_account?.length ? ` No account yet, so left out: ${r.no_account.join(', ')}.` : ''}`
}

// Shown when one or more candidates enter a stage that asks for something to be
// assigned: an exam (Assessment) or a psychometric assessment (Psychometrics).
// The recruiter picks one for everyone being moved, or moves them without.
// onPick receives what to send with the move: { assign: true, exam_id } /
// { assign: true, test_id, norm_group_id } / { assign: false }. A priced assessment
// adds `paid` (dates, payment confirmation): the caller moves the candidates and
// then calls sendPaidRequest, because a priced assessment needs the owner's approval.
export default function AssignModal({ applicants, stage, onClose, onPick }) {
  const { t } = useI18n()
  const exam = stage.assigns === 'exam'
  const one = applicants.length === 1
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState(null)
  const [group, setGroup] = useState('')
  const [q, setQ] = useState('')
  const [paid, setPaid] = useState(emptyPaid)
  useEffect(() => { api(`/careers/assign-options?kind=${stage.assigns}`).then(setData).catch((e) => setError(e.message)) }, [stage.assigns])
  const who = one ? applicants[0].name : t('am_n_candidates').replace('{n}', applicants.length)
  const items = (data?.items || []).filter((x) => !q.trim() || `${x.title} ${x.detail || ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  const item = data?.items?.find((x) => x.id === picked)
  const needsGroup = !exam && (item?.groups?.length || 0) > 1
  const priced = !exam && item?.price > 0
  const go = () => onPick(exam ? { assign: true, exam_id: picked } : { assign: true, test_id: picked, norm_group_id: needsGroup ? Number(group) : item?.groups?.[0]?.id || null, ...(priced ? { paid } : {}) })
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" style={{ maxWidth: 540, maxHeight: '92vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ marginTop: 0 }}>{t('am_title').replace('{who}', who).replace('{stage}', stage.name)}</h2>
        <p className="small dim" style={{ marginTop: -4 }}>
          {t(exam ? 'am_choose_exam' : 'am_choose_psych')} {t(one ? 'am_told_one' : 'am_told_many')}
        </p>
        {error && <div className="error-text">{error}</div>}
        {!data && !error && <div className="dim">{t('loading')}</div>}
        {data?.unavailable && <div className="muted-note" style={{ marginBottom: 10 }}>{data.unavailable}</div>}
        {data && !data.unavailable && data.items.length === 0 && (
          <div className="muted-note" style={{ marginBottom: 10 }}>{t(exam ? 'am_no_exam' : 'am_no_psych')}</div>
        )}
        {data && data.items.length > 6 && <div className="field"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('am_search')} aria-label={t('am_search')} /></div>}
        {data && data.items.length > 0 && (
          <div className="assign-list" role="radiogroup">
            {items.map((x) => (
              <label key={x.id} className={`assign-row${picked === x.id ? ' on' : ''}`}>
                <input type="radio" name="assign-item" checked={picked === x.id} onChange={() => { setPicked(x.id); setGroup('') }} />
                <span><strong>{x.title}</strong>{(x.detail || !exam) && <small>{[x.detail, exam ? null : priceLabel(x, t)].filter(Boolean).join(' · ')}</small>}</span>
              </label>
            ))}
            {items.length === 0 && <div className="small dim" style={{ padding: 10 }}>{t('am_nothing')}</div>}
          </div>
        )}
        {needsGroup && (
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="am-group">{t(one ? 'am_group_one' : 'am_group_many')}</label>
            <select id="am-group" value={group} onChange={(e) => setGroup(e.target.value)}><option value="">{t('am_choose')}</option>{item.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
          </div>
        )}
        {priced && <PaidFields price={item.price} currency={item.currency} count={applicants.length} value={paid} onChange={setPaid} />}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn ghost" onClick={() => onPick({ assign: false })}>{t('am_move_only')}</button>
          <button className="btn" disabled={!picked || (needsGroup && !group) || (priced && !paidReady(paid))} onClick={go}>{t(priced ? 'am_request_move' : 'am_assign_move')}</button>
        </div>
      </div>
    </div>
  )
}
