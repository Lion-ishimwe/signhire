import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import { RequestsCard, priceLabel } from './PaidRequest.jsx'

const DEFAULT_LABELS = {
  4: ['Strongly disagree', 'Disagree', 'Agree', 'Strongly agree'],
  5: ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'],
  6: ['Strongly disagree', 'Disagree', 'Slightly disagree', 'Slightly agree', 'Agree', 'Strongly agree'],
  7: ['Strongly disagree', 'Disagree', 'Slightly disagree', 'Neutral', 'Slightly agree', 'Agree', 'Strongly agree'],
}
export const labelsFor = (n) => DEFAULT_LABELS[n] || Array.from({ length: n }, (_, i) => String(i + 1))

// Psychometric assessments: the list of questionnaires for this company.
// Admins create them; admins and assessors invite candidates and read reports.
export default function Psychometric({ platform = false }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const base = platform ? '/super/talent' : '/psychometric'
  // organisations use the platform's assessments; the button shows only where making their own is allowed
  const [mayCreate, setMayCreate] = useState(platform)
  useEffect(() => { if (!platform) api('/psychometric/status').then((s) => setMayCreate(!!s.can_create)).catch(() => {}) }, [platform])
  const [tests, setTests] = useState(null)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)

  const load = () => api('/psychometric/tests').then(setTests).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('psychometric')}</h1>
          <div className="dim small">{platform ? t('standard_hint') : t('psych_hint')}</div>
        </div>
        {mayCreate && <button className="btn" onClick={() => setCreating(true)}>+ {platform ? t('new_standard') : t('new_assessment')}</button>}
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      <RequestsCard platform={platform} />

      {[true, false].map((std) => {
        const rows = (tests || []).filter((x) => !!x.is_standard === std)
        if (!rows.length || (platform && !std)) return null
        // an organisation is not shown how the platform's assessments are built: no counts, no version
        const closed = std && !platform
        return (
          <div className="card" key={std ? 'std' : 'own'} style={{ marginBottom: 14 }}>
            {!platform && <div className="stat-label" style={{ marginBottom: 8 }}>{std ? t('standard_assessments') : t('own_assessments')}</div>}
            <table>
              <thead>
                <tr>
                  <th>{t('assessment_title')}</th>
                  <th>{t('status')}</th>
                  {std && <th>{t('psych_price')}</th>}
                  {!closed && <th>{t('dimensions')}</th>}
                  {!closed && <th>{t('statements')}</th>}
                  <th>{t('invited')}</th>
                  <th>{t('submitted')}</th>
                  <th style={{ textAlign: 'right' }}></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`${base}/${x.id}`)}>
                    <td>
                      <strong>{x.title}</strong>
                      {std && !closed && <span className="badge blue" style={{ marginLeft: 8 }}>{t('standard_badge')} v{x.version}</span>}
                      {std && !closed && x.locked_at && <span className="badge gray" style={{ marginLeft: 6 }}>{t('locked_badge')}</span>}
                      <div className="small dim">{new Date(x.created_at).toLocaleDateString()}</div>
                    </td>
                    <td><StatusBadge status={x.status} t={t} /></td>
                    {std && <td>{x.price > 0 ? <strong>{priceLabel(x, t)}</strong> : <span className="dim">{t('psych_free')}</span>}</td>}
                    {!closed && <td className="mono">{x.dimension_count}</td>}
                    {!closed && <td className="mono">{x.item_count}</td>}
                    <td className="mono">{x.invite_count}</td>
                    <td className="mono">{x.submitted_count}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); navigate(`${base}/${x.id}`) }}>{t('open')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
      {tests && tests.length === 0 && (
        <div className="card muted-note" style={{ textAlign: 'center', padding: 36 }}>
          <div style={{ marginBottom: 10 }}><Icon name="psych" size={28} /></div>
          {t('no_data_yet')}
        </div>
      )}

      {creating && <CreateModal t={t} platform={platform} onClose={() => setCreating(false)} onCreated={(id) => navigate(`${base}/${id}`)} />}
    </>
  )
}

export function StatusBadge({ status, t }) {
  const cls = status === 'published' ? 'green' : status === 'archived' ? 'gray' : 'amber'
  return <span className={`badge ${cls}`}>{t(`status_${status}`) || status}</span>
}

function CreateModal({ t, platform = false, onClose, onCreated }) {
  const [form, setForm] = useState({ title: '', intro: '', scale_points: 5, labels: labelsFor(5) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // ready-made assessments to start from; '' is a blank one
  const [templates, setTemplates] = useState([])
  const [tpl, setTpl] = useState('')
  useEffect(() => { api('/psychometric/templates').then(setTemplates).catch(() => {}) }, [])
  const chosen = templates.find((x) => x.key === tpl)
  // choosing a template fills the title and the introduction, unless the person already wrote their own
  const pickTemplate = (key) => {
    const next = templates.find((x) => x.key === key), prev = templates.find((x) => x.key === tpl)
    setTpl(key)
    setForm((f) => ({ ...f,
      title: !f.title.trim() || f.title === prev?.name ? (next?.name || '') : f.title,
      intro: !f.intro.trim() || f.intro === prev?.intro ? (next?.intro || '') : f.intro,
      ...(next ? { scale_points: 5, labels: labelsFor(5) } : {}) }))
  }

  const setPoints = (n) => setForm((f) => ({ ...f, scale_points: n, labels: labelsFor(n) }))

  async function submit(e) {
    e.preventDefault(); setError(''); setBusy(true)
    try {
      const r = await api.post('/psychometric/tests', {
        title: form.title, intro: form.intro, scale_points: form.scale_points, scale_labels: form.labels, template: tpl || undefined,
      })
      onCreated(r.id)
    } catch (err) { setError(err.message); setBusy(false) }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="card modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2>{platform ? t('new_standard') : t('new_assessment')}</h2>
          <button type="button" className="btn ghost sm" onClick={onClose}>✕</button>
        </div>
        {templates.length > 0 && (
          <div className="field"><label htmlFor="psy-tpl">{t('psy_tpl_start')}</label>
            <select id="psy-tpl" value={tpl} onChange={(e) => pickTemplate(e.target.value)}>
              <option value="">{t('psy_tpl_blank')}</option>
              {templates.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
            </select>
            {chosen
              ? <div className="psy-tpl-note"><div>{chosen.description}</div><div className="small dim">{t('psy_tpl_counts').replace('{d}', chosen.dimensions).replace('{s}', chosen.statements)}: {chosen.dimension_names.join(', ')}</div><div className="small dim">{t('psy_tpl_editable')}</div></div>
              : <div className="small dim" style={{ marginTop: 4 }}>{t('psy_tpl_blank_hint')}</div>}
          </div>
        )}
        <div className="field"><label>{t('assessment_title')} *</label>
          <input autoFocus required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
        <div className="field"><label>{t('assessment_intro')}</label>
          <textarea rows="3" value={form.intro} onChange={(e) => setForm({ ...form, intro: e.target.value })} /></div>
        <div className="field"><label>{t('scale_points')}</label>
          <select value={form.scale_points} onChange={(e) => setPoints(Number(e.target.value))}>
            {[4, 5, 6, 7].map((n) => <option key={n} value={n}>{n}</option>)}
          </select></div>
        <div className="field"><label>{t('scale_labels')}</label>
          <div className="small dim" style={{ marginBottom: 6 }}>{t('scale_labels_hint')}</div>
          <div className="grid grid-2">
            {form.labels.map((l, i) => (
              <input key={i} value={l} onChange={(e) => {
                const labels = [...form.labels]; labels[i] = e.target.value; setForm({ ...form, labels })
              }} />
            ))}
          </div>
        </div>
        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn" disabled={busy || !form.title.trim()}>{t('save')}</button>
        </div>
      </form>
    </div>
  )
}
