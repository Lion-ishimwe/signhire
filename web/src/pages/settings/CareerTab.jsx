import { useEffect, useRef, useState } from 'react'
import { api } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import Icon from '../../components/icons.jsx'
import { JobsPage, JobPage, TalentPage, DynamicForm } from '../public/CareersPublic.jsx'
import EmailTemplates from './EmailTemplates.jsx'

// Settings → Career: the public links and page switches, the page designer
// (draft with live preview → Publish) and the application form builder.

const SAMPLE_JOBS = [
  { id: 1, title: 'Human Resources Assistant', department: 'People & Culture', location: 'Kigali', employment_type: 'Full-time', closes_at: null, description: 'Sample position used by the preview. Your published positions appear here on the live page.' },
  { id: 2, title: 'Data Analyst', department: 'Insights', location: 'Remote', employment_type: 'Contract', closes_at: null, description: 'Sample position used by the preview.' },
]
const DEVICES = { desktop: null, tablet: 768, mobile: 390 }
const PAGE_NAMES = { jobs: 'Open positions', talent: 'Talent pool' }
const clone = (x) => JSON.parse(JSON.stringify(x))

export default function CareerTab() {
  const [sub, setSub] = useState('pages')
  const [site, setSite] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const load = () => api('/careers/site').then(setSite).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])
  if (!site) return error ? <div className="error-text">{error}</div> : <div className="dim">Loading…</div>
  return (
    <div>
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button className={`tab${sub === 'pages' ? ' active' : ''}`} onClick={() => setSub('pages')}>Links & pages</button>
        <button className={`tab${sub === 'design' ? ' active' : ''}`} onClick={() => setSub('design')}>Page design</button>
        <button className={`tab${sub === 'form' ? ' active' : ''}`} onClick={() => setSub('form')}>Application form</button>
        <button className={`tab${sub === 'pipeline' ? ' active' : ''}`} onClick={() => setSub('pipeline')}>Pipeline</button>
        <button className={`tab${sub === 'reasons' ? ' active' : ''}`} onClick={() => setSub('reasons')}>Drop reasons</button>
        <button className={`tab${sub === 'emails' ? ' active' : ''}`} onClick={() => setSub('emails')}>Email templates</button>
      </div>
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      {info && <div className="muted-note" style={{ marginBottom: 10 }}>{info}</div>}
      {sub === 'pages' && <PagesPanel site={site} reload={load} setError={setError} setInfo={setInfo} onDesign={() => setSub('design')} />}
      {sub === 'design' && <Designer site={site} reload={load} setError={setError} setInfo={setInfo} />}
      {sub === 'form' && <FormBuilder site={site} reload={load} setError={setError} setInfo={setInfo} />}
      {sub === 'pipeline' && <PipelineEditor site={site} setError={setError} setInfo={setInfo} />}
      {sub === 'reasons' && <DropReasonsEditor site={site} setError={setError} setInfo={setInfo} />}
      {sub === 'emails' && <EmailTemplates site={site} setError={setError} setInfo={setInfo} />}
    </div>
  )
}

// ---------------- links & page switches ----------------
function PagesPanel({ site, reload, setError, setInfo, onDesign }) {
  const confirm = useConfirm()
  const [slug, setSlug] = useState(site.slug || '')
  useEffect(() => setSlug(site.slug || ''), [site.slug])
  const saveSlug = async () => { setError(''); try { await api.put('/careers/site/slug', { slug }); setInfo('Link name saved. Share the new links.'); reload() } catch (e) { setError(e.message) } }
  const toggle = async (kind, on) => { setError(''); try { await api.put(`/careers/site/pages/${kind}`, { published: on }); setInfo(on ? `The ${kind === 'jobs' ? 'Open positions' : 'Talent pool'} page is live at ${site.links[kind]}` : 'Page unpublished.'); reload() } catch (e) { setError(e.message) } }
  const remove = async (kind) => {
    if (!(await confirm(`Delete the ${kind === 'jobs' ? 'Open positions' : 'Talent pool'} page? Its texts and images go back to the defaults and the page is unpublished. The link stays and shows "not available".`, { confirmText: 'Delete page' }))) return
    try { await api.delete(`/careers/site/pages/${kind}`); reload() } catch (e) { setError(e.message) }
  }
  return (
    <div className="grid" style={{ gap: 14 }}>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Your links</h2>
        <div className="small dim" style={{ marginBottom: 8 }}>Both pages share one link name. Put these links on your website, in job adverts or on social media.</div>
        <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="small">Link name</span>
          <input style={{ width: 240 }} value={slug} disabled={!site.is_admin} onChange={(e) => setSlug(e.target.value.toLowerCase())} />
          {site.is_admin && slug !== site.slug && <button className="btn sm" onClick={saveSlug}>Save</button>}
        </div>
        <LinkRow label="Open positions" url={site.links.jobs} />
        <LinkRow label="Talent pool (CV portal)" url={site.links.talent} />
      </div>
      {['jobs', 'talent'].map((kind) => {
        const on = kind === 'jobs' ? site.jobs_published : site.talent_published
        const name = kind === 'jobs' ? 'Open positions page' : 'Talent pool page'
        return (
          <div className="card" key={kind}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 8 }}><h2 style={{ margin: 0 }}>{name}</h2><span className={`badge ${on ? 'green' : 'gray'}`}>{on ? 'Published' : 'Unpublished'}</span></div>
              <div className="row" style={{ gap: 8 }}>
                {!on && <button className="btn sm" onClick={() => toggle(kind, true)}><Icon name="check" size={14} /> Publish</button>}
                <PageMenu on={on} url={site.links[kind]} onToggle={() => toggle(kind, !on)} onDesign={onDesign} onDelete={() => remove(kind)} />
              </div>
            </div>
            <div className="small dim" style={{ marginTop: 6 }}>{kind === 'jobs' ? 'Lists your published positions; each one has its own page with the application form.' : 'Lets people leave their CV for future opportunities. It asks the same questions as the positions, or its own (Application form tab).'}</div>
          </div>
        )
      })}
    </div>
  )
}

// Actions of one public page behind a kebab (⋮), closing on any click outside
function PageMenu({ on, url, onToggle, onDesign, onDelete }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])
  const pick = (fn) => () => { setOpen(false); fn() }
  return (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="kebab" aria-label="Page actions" title="Page actions" onClick={() => setOpen((o) => !o)}>⋮</button>
      {open && (
        <div className="kebab-menu" style={{ minWidth: 180 }}>
          {on ? <button onClick={pick(onToggle)}><Icon name="x" size={14} /> Unpublish</button> : <button onClick={pick(onToggle)}><Icon name="check" size={14} /> Publish</button>}
          <button onClick={pick(onDesign)}><Icon name="pencil" size={14} /> Edit design</button>
          <button onClick={pick(() => window.open(url, '_blank', 'noopener'))}><Icon name="external-link" size={14} /> Open</button>
          <div className="sep" />
          <button className="danger" onClick={pick(onDelete)}><Icon name="trash" size={14} /> Delete page</button>
        </div>
      )}
    </div>
  )
}

function LinkRow({ label, url }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
      <span className="small" style={{ width: 170 }}>{label}</span>
      <code className="small" style={{ padding: '4px 8px', background: 'var(--bg)', borderRadius: 6 }}>{url}</code>
      <button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  )
}

// ---------------- page designer ----------------
function Designer({ site, reload, setError, setInfo }) {
  const [design, setDesign] = useState(() => clone(site.draft))
  const [view, setView] = useState('draft') // draft | live
  const [device, setDevice] = useState('desktop')
  const [kind, setKind] = useState('jobs') // which page the preview shows
  const [previewJob, setPreviewJob] = useState(null)
  const [saveState, setSaveState] = useState('saved') // saved | dirty | saving
  const [jobs, setJobs] = useState([])
  const timer = useRef(null)
  const first = useRef(true)
  useEffect(() => { api('/careers/jobs').then((rows) => setJobs(rows.filter((j) => j.status === 'published'))).catch(() => {}) }, [])
  // autosave the draft
  useEffect(() => {
    if (first.current) { first.current = false; return }
    setSaveState('dirty')
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      setSaveState('saving')
      try { await api.put('/careers/site/draft', { design }); setSaveState('saved') } catch (e) { setError(e.message); setSaveState('dirty') }
    }, 800)
    return () => clearTimeout(timer.current)
  }, [design]) // eslint-disable-line react-hooks/exhaustive-deps
  const publish = async () => {
    setError('')
    try {
      clearTimeout(timer.current)
      await api.put('/careers/site/draft', { design }); setSaveState('saved')
      const r = await api.post('/careers/site/publish', { kind: pageKey })
      const other = pageKey === 'jobs' ? 'talent' : 'jobs'
      const otherOn = other === 'jobs' ? r.jobs_published : r.talent_published
      setInfo(`Design published. The ${PAGE_NAMES[pageKey]} page is live at ${site.links[pageKey]}.${otherOn ? '' : ` The ${PAGE_NAMES[other]} page is still unpublished: open it in the designer and press Publish, or switch it on from its card above.`}`)
      reload()
    } catch (e) { setError(e.message) }
  }
  const upd = (path, value) => setDesign((d) => { const n = clone(d); let o = n; const ks = path.split('.'); for (const k of ks.slice(0, -1)) o = o[k]; o[ks[ks.length - 1]] = value; return n })
  const get = (path) => path.split('.').reduce((o, k) => (o ? o[k] : undefined), design)
  // Photos straight from a camera are far over what the design may hold, so
  // every picture is scaled down in the browser first; the field shows its
  // own error, since the page-level one sits out of view above the designer.
  const [imgState, setImgState] = useState({}) // path -> { busy, error }
  const image = async (path, file, fit) => {
    if (!file) return
    setImgState((s) => ({ ...s, [path]: { busy: true } }))
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('That file is over 25 MB. Please pick a smaller photo.')
      upd(path, await shrinkImage(file, fit))
      setImgState((s) => ({ ...s, [path]: {} }))
    } catch (e) { setImgState((s) => ({ ...s, [path]: { error: e.message || 'That file could not be read as an image' } })) }
  }
  const shown = view === 'live' ? site.live : design
  const sampleJobs = jobs.length ? jobs : SAMPLE_JOBS
  const data = shown ? { published: true, company: { name: site.company_name }, global: shown.global, page: shown.pages[kind === 'job' ? 'jobs' : kind], form: kind === 'talent' && site.talent_form ? site.talent_form : site.form, jobs: sampleJobs, job: previewJob || sampleJobs[0], other_published: true } : null
  const onGo = (where, job) => { if (where === 'job') { setPreviewJob(job); setKind('job') } else setKind(where) }
  const width = DEVICES[device]
  const pageKey = kind === 'job' ? 'jobs' : kind
  return (
    <div className="cs-layout">
      <div className="cs-main">
        <div className="cs-bar">
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button className={`tab${view === 'draft' ? ' active' : ''}`} onClick={() => setView('draft')}><Icon name="pencil" size={13} /> Draft</button>
            <button className={`tab${view === 'live' ? ' active' : ''}`} onClick={() => setView('live')}><Icon name="globe" size={13} /> Live</button>
          </div>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button className={`tab${kind !== 'talent' ? ' active' : ''}`} onClick={() => setKind('jobs')}>Jobs page</button>
            <button className={`tab${kind === 'talent' ? ' active' : ''}`} onClick={() => setKind('talent')}>Talent page</button>
          </div>
          <div className="tabs" style={{ marginBottom: 0 }}>
            {Object.keys(DEVICES).map((d) => <button key={d} className={`tab${device === d ? ' active' : ''}`} onClick={() => setDevice(d)}>{d[0].toUpperCase() + d.slice(1)}</button>)}
          </div>
          <span className="small dim" style={{ marginLeft: 'auto' }}>{saveState === 'saved' ? 'Draft saved' : saveState === 'saving' ? 'Saving…' : 'Unsaved changes'}</span>
          <a className="btn ghost sm" href={site.links[pageKey]} target="_blank" rel="noreferrer">Preview live</a>
          <button className="btn sm" onClick={publish}>Publish</button>
        </div>
        <div className="cs-preview-wrap">
          {!data ? <div className="muted-note">Nothing is published yet. Switch to Draft, design your pages, then press Publish.</div> : (
            <div className="cs-preview" style={{ width: width ? width + 'px' : '100%' }}>
              {kind === 'job' ? <JobPage data={data} slug={site.slug} preview onGo={onGo} /> : kind === 'talent' ? <TalentPage data={data} slug={site.slug} preview onGo={onGo} /> : <JobsPage data={data} slug={site.slug} preview onGo={onGo} />}
            </div>
          )}
        </div>
      </div>
      <aside className="cs-panel">
        <div className="stat-label" style={{ marginBottom: 6 }}>Customisation</div>
        {view === 'live' && <div className="muted-note small" style={{ marginBottom: 8 }}>You are looking at the live version. Switch to Draft to edit.</div>}
        <details open className="cs-sec"><summary>This page: hero banner</summary>
          <ImageField label="Background image" value={get(`pages.${pageKey}.hero.background`)} onPick={(f) => image(`pages.${pageKey}.hero.background`, f, { maxW: 1920, maxH: 1080 })} onClear={() => upd(`pages.${pageKey}.hero.background`, null)} hint="Wide photo (landscape). Large photos are scaled down automatically." state={imgState[`pages.${pageKey}.hero.background`]} />
          <Text label="Small line above the title" path={`pages.${pageKey}.hero.eyebrow`} get={get} upd={upd} max={60} />
          <Text label="Title" path={`pages.${pageKey}.hero.heading`} get={get} upd={upd} max={120} />
          <Text label="Text" path={`pages.${pageKey}.hero.body`} get={get} upd={upd} max={600} rows={3} />
        </details>
        <details className="cs-sec"><summary>This page: intro section</summary>
          <Text label="Title" path={`pages.${pageKey}.intro.title`} get={get} upd={upd} max={80} />
          <Text label="Text (blank line = new paragraph)" path={`pages.${pageKey}.intro.body`} get={get} upd={upd} max={3000} rows={6} />
          <ImageField label="Image" value={get(`pages.${pageKey}.intro.image`)} onPick={(f) => image(`pages.${pageKey}.intro.image`, f, { maxW: 1600, maxH: 1600 })} onClear={() => upd(`pages.${pageKey}.intro.image`, null)} hint="Shown under the text, e.g. your full logo or a team photo" state={imgState[`pages.${pageKey}.intro.image`]} />
        </details>
        {pageKey === 'jobs' ? (
          <details className="cs-sec"><summary>This page: positions list</summary>
            <Text label="List title" path="pages.jobs.list.title" get={get} upd={upd} max={80} />
            <label className="row small" style={{ gap: 8, margin: '6px 0' }}><input type="checkbox" style={{ width: 16 }} checked={get('pages.jobs.list.showSearch') !== false} onChange={(e) => upd('pages.jobs.list.showSearch', e.target.checked)} /> Show the search bar</label>
            <Text label="Text when there is no open position" path="pages.jobs.list.emptyText" get={get} upd={upd} max={300} rows={2} />
          </details>
        ) : (
          <details className="cs-sec"><summary>This page: form</summary>
            <Text label="Form title" path="pages.talent.form.title" get={get} upd={upd} max={80} />
            <div className="small dim">The fields are set in the Application form tab.</div>
          </details>
        )}
        <div className="stat-label" style={{ margin: '14px 0 6px' }}>Global settings (both pages)</div>
        <details className="cs-sec"><summary>Branding</summary>
          <ImageField label="Logo (top bar)" value={get('global.logo')} onPick={(f) => image('global.logo', f, { maxW: 900, maxH: 400 })} onClear={() => upd('global.logo', null)} hint="PNG with transparent background works best" state={imgState['global.logo']} />
        </details>
        <details className="cs-sec"><summary>Font</summary>
          <select value={get('global.font') || 'System'} onChange={(e) => upd('global.font', e.target.value)}>{(site.fonts || ['System']).map((f) => <option key={f}>{f}</option>)}</select>
          <div className="small dim" style={{ marginTop: 4 }}>Google Fonts are loaded on the public page.</div>
        </details>
        <details className="cs-sec"><summary>Colours</summary>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <input type="color" value={get('global.accent') || '#0055FF'} onChange={(e) => upd('global.accent', e.target.value)} style={{ width: 48, height: 32, padding: 2 }} />
            <input value={get('global.accent') || ''} onChange={(e) => /^#[0-9a-fA-F]{0,6}$/.test(e.target.value) && upd('global.accent', e.target.value)} style={{ width: 110 }} />
            <span className="small dim">Buttons and links</span>
          </div>
        </details>
        <details className="cs-sec"><summary>Navigation content</summary>
          <Links value={get('global.nav.links') || []} onChange={(v) => upd('global.nav.links', v)} hint="Links in the top bar, e.g. your website" />
        </details>
        <details className="cs-sec"><summary>Footer content</summary>
          <Text label="Footer text" path="global.footer.text" get={get} upd={upd} max={200} />
          <Links value={get('global.footer.links') || []} onChange={(v) => upd('global.footer.links', v)} hint="Links in the footer, e.g. privacy policy" />
        </details>
      </aside>
    </div>
  )
}

function Text({ label, path, get, upd, max, rows }) {
  const v = get(path) ?? ''
  return (
    <div className="field" style={{ marginBottom: 8 }}>
      <label>{label}</label>
      {rows ? <textarea rows={rows} value={v} maxLength={max} onChange={(e) => upd(path, e.target.value)} /> : <input value={v} maxLength={max} onChange={(e) => upd(path, e.target.value)} />}
    </div>
  )
}

// Scale a picture down to fit `maxW` × `maxH` and return it as a data URL
// small enough for the design (the server keeps images under ~2.8 M chars).
// PNG/SVG/GIF sources keep transparency when that stays small (logos);
// anything else becomes a JPEG.
const MAX_DATA_URL = 2_400_000
async function shrinkImage(file, { maxW = 1920, maxH = 1080 } = {}) {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('That file could not be read as an image. Use a JPG or PNG photo.'))
      i.src = url
    })
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height
    if (!w0 || !h0) throw new Error('That file could not be read as an image. Use a JPG or PNG photo.')
    const draw = (scale) => {
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(w0 * scale)); c.height = Math.max(1, Math.round(h0 * scale))
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      return c
    }
    let scale = Math.min(1, maxW / w0, maxH / h0)
    const alpha = /png|svg|gif|webp/i.test(file.type)
    for (let round = 0; round < 6; round++) {
      const c = draw(scale)
      if (alpha) { const png = c.toDataURL('image/png'); if (png.length <= Math.min(MAX_DATA_URL, 1_200_000)) return png }
      for (const q of [0.86, 0.75, 0.62]) { const jpg = c.toDataURL('image/jpeg', q); if (jpg.length <= MAX_DATA_URL) return jpg }
      scale *= 0.7
    }
    throw new Error('That picture is too detailed to store. Please use a smaller photo.')
  } finally { URL.revokeObjectURL(url) }
}

function ImageField({ label, value, onPick, onClear, hint, state }) {
  const ref = useRef(null)
  return (
    <div className="field" style={{ marginBottom: 8 }}>
      <label>{label}</label>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {value ? <img src={value} alt="" style={{ height: 40, maxWidth: 120, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)', background: '#fff' }} /> : <span className="small dim">None</span>}
        <input ref={ref} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = '' }} />
        <button className="btn ghost sm" type="button" disabled={state?.busy} onClick={() => ref.current?.click()}><Icon name="upload" size={14} /> {state?.busy ? 'Preparing…' : value ? 'Replace' : 'Upload'}</button>
        {value && !state?.busy && <button className="btn ghost sm" type="button" onClick={onClear}>Remove</button>}
      </div>
      {state?.error ? <div className="error-text small" style={{ marginTop: 4 }}>{state.error}</div> : hint ? <div className="small dim" style={{ marginTop: 4 }}>{hint}</div> : null}
    </div>
  )
}

function Links({ value, onChange, hint }) {
  const set = (i, k, v) => onChange(value.map((l, j) => (j === i ? { ...l, [k]: v } : l)))
  return (
    <div>
      {value.map((l, i) => (
        <div key={i} className="row" style={{ gap: 6, marginBottom: 6 }}>
          <input placeholder="Label" value={l.label} maxLength={40} onChange={(e) => set(i, 'label', e.target.value)} style={{ width: 120 }} />
          <input placeholder="https://…" value={l.url} maxLength={300} onChange={(e) => set(i, 'url', e.target.value)} />
          <button className="btn ghost sm" type="button" onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      {value.length < 8 && <button className="btn ghost sm" type="button" onClick={() => onChange([...value, { label: '', url: '' }])}><Icon name="plus" size={14} /> Add link</button>}
      {hint && <div className="small dim" style={{ marginTop: 4 }}>{hint}</div>}
    </div>
  )
}

// ---------------- application form builder ----------------
const TYPE_LABEL = { text: 'Single line of text', textarea: 'Multiple lines of text', email: 'Email address', tel: 'Phone number', url: 'Web link', number: 'Number', date: 'Date', select: 'Select a value from a list', checkbox: 'Checkbox', file: 'Upload attachment' }

function FormBuilder({ site, reload, setError, setInfo }) {
  const [which, setWhich] = useState('jobs') // jobs = the application form of the positions; talent = the talent pool's own questions
  const [same, setSame] = useState(!site.talent_form) // talent pool asks the application form's questions
  const [fields, setFields] = useState(() => clone(site.form.fields))
  const locked = which === 'talent' && same // nothing to edit: the talent pool follows the application form
  const pick = (w) => { setWhich(w); setCreating(null); setFields(clone(w === 'talent' ? (site.talent_form || site.form).fields : site.form.fields)) }
  const toggleSame = async (on) => {
    setSame(on); setError('')
    if (!on) { setFields(clone((site.talent_form || site.form).fields)); return }
    setBusy(true)
    try { await api.put('/careers/site/form', { kind: 'talent', same: true }); setFields(clone(site.form.fields)); setInfo('The Talent pool page asks the same questions as the positions again.'); reload() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(null) // { label, type, options, required }
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const drag = useRef(null)
  const inForm = new Set(fields.map((f) => f.key))
  const library = (site.library || []).filter((f) => !inForm.has(f.key) && (!q || f.label.toLowerCase().includes(q.toLowerCase())))
  const add = (f) => { if (locked) return; setFields((x) => [...x, { ...clone(f), required: false }]) }
  const update = (i, patch) => setFields((x) => x.map((f, j) => (j === i ? { ...f, ...patch } : f)))
  const remove = (i) => setFields((x) => x.filter((_, j) => j !== i))
  const move = (from, to) => setFields((x) => { if (from === to || from < 0 || to < 0 || from >= x.length || to >= x.length) return x; const n = [...x]; const [it] = n.splice(from, 1); n.splice(to, 0, it); return n })
  const createNew = () => {
    const label = creating.label.trim()
    if (!label) return
    let key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'field'
    if (!/^[a-z]/.test(key)) key = 'q_' + key
    while (inForm.has(key)) key = key + '_1'
    const f = { key, type: creating.type, label, required: !!creating.required }
    if (creating.type === 'select') f.options = creating.options.split(',').map((s) => s.trim()).filter(Boolean)
    setFields((x) => [...x, f]); setCreating(null)
  }
  const save = async () => {
    setBusy(true); setError('')
    try {
      const r = await api.put('/careers/site/form', { kind: which, form: { fields } }); setFields(r.form.fields)
      setInfo(which === 'talent' ? 'Talent pool form saved. The Talent pool page asks these questions from now on.' : same ? 'Application form saved. Both public pages use it from now on.' : 'Application form saved. The positions use it from now on; the Talent pool keeps its own questions.')
      reload()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="fb-layout">
      <aside className="fb-library card">
        <div className="stat-label" style={{ marginBottom: 8 }}>Add field to the form</div>
        {locked && <div className="muted-note small" style={{ marginBottom: 8 }}>The Talent pool follows the application form. Switch "Same questions as the positions" off to give it its own fields.</div>}
        <input placeholder="Search for a specific field" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
        <button className="btn sm" style={{ width: '100%', marginBottom: 10 }} onClick={() => setCreating({ label: '', type: 'text', options: '', required: false })}><Icon name="plus" size={14} /> Create new</button>
        {creating && (
          <div className="card" style={{ background: 'var(--bg)', marginBottom: 10 }}>
            <div className="field"><label>Question / label</label><input value={creating.label} onChange={(e) => setCreating({ ...creating, label: e.target.value })} autoFocus /></div>
            <div className="field"><label>Type</label><select value={creating.type} onChange={(e) => setCreating({ ...creating, type: e.target.value })}>{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            {creating.type === 'select' && <div className="field"><label>Options (comma separated)</label><input value={creating.options} onChange={(e) => setCreating({ ...creating, options: e.target.value })} placeholder="Yes, No" /></div>}
            <label className="row small" style={{ gap: 8, marginBottom: 8 }}><input type="checkbox" style={{ width: 16 }} checked={creating.required} onChange={(e) => setCreating({ ...creating, required: e.target.checked })} /> Required</label>
            <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}><button className="btn ghost sm" onClick={() => setCreating(null)}>Cancel</button><button className="btn sm" onClick={createNew}>Add to form</button></div>
          </div>
        )}
        <div className="small dim" style={{ marginBottom: 6 }}>Default</div>
        {library.map((f) => (
          <div key={f.key} className="fb-lib-item" onClick={() => add(f)} title="Add to the form">
            <span className="fb-lib-icon"><Icon name={f.type === 'file' ? 'paperclip' : f.type === 'select' ? 'list' : f.type === 'date' ? 'calendar' : 'file-text'} size={16} /></span>
            <span><strong>{f.label}</strong><div className="small dim">{TYPE_LABEL[f.type]}</div></span>
            <span className="btn ghost sm" style={{ marginLeft: 'auto' }}>+</span>
          </div>
        ))}
        {library.length === 0 && <div className="small dim">Every library field is in the form. Use "Create new" for anything else.</div>}
      </aside>
      <div className="fb-form">
        <div className="tabs" style={{ marginBottom: 10 }}>
          <button className={`tab${which === 'jobs' ? ' active' : ''}`} onClick={() => pick('jobs')}>Positions (application form)</button>
          <button className={`tab${which === 'talent' ? ' active' : ''}`} onClick={() => pick('talent')}>Talent pool{!same ? ' · own questions' : ''}</button>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ margin: 0 }}>{which === 'talent' ? 'Customise the Talent pool form' : 'Customise your application form'}</h2>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn ghost" onClick={() => setPreview(true)}>Preview</button>
            <button className="btn" disabled={busy || locked} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
        {which === 'talent' && (
          <label className="row small" style={{ gap: 8, alignItems: 'center', marginBottom: 10 }}>
            <span className="switch"><input type="checkbox" checked={same} disabled={busy} onChange={(e) => toggleSame(e.target.checked)} /><span className="slider" /></span>
            Same questions as the positions{same ? '' : ' (off: the Talent pool asks the fields below)'}
          </label>
        )}
        <div className="small dim" style={{ marginBottom: 10 }}>{locked ? 'These are the application form\'s questions; edit them under Positions.' : 'Drag the handle to reorder. Full name, email and the CV cannot be removed. The consent box is always shown.'}</div>
        {fields.map((f, i) => (
          <div key={f.key} className="card fb-field" style={locked ? { opacity: .7 } : undefined} draggable={!locked} onDragStart={() => { drag.current = i }} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (!locked) move(drag.current, i); drag.current = null }}>
            <div className="fb-handle" title="Drag to reorder"><Icon name="grip" size={16} /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span className="small dim">{TYPE_LABEL[f.type]}{f.locked ? ' · always included' : ''}</span>
                <span className="row" style={{ gap: 4 }}>
                  <button className="btn ghost sm" disabled={i === 0} onClick={() => move(i, i - 1)} title="Move up"><Icon name="arrow-up" size={13} /></button>
                  <button className="btn ghost sm" disabled={i === fields.length - 1} onClick={() => move(i, i + 1)} title="Move down"><Icon name="arrow-down" size={13} /></button>
                </span>
              </div>
              <input value={f.label} maxLength={120} disabled={locked} onChange={(e) => update(i, { label: e.target.value })} style={{ margin: '6px 0' }} />
              {f.type === 'select' && <input value={(f.options || []).join(', ')} placeholder="Options, comma separated" onChange={(e) => update(i, { options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} style={{ marginBottom: 6 }} />}
              <input value={f.help || ''} maxLength={200} placeholder="Help text (optional)" className="small" onChange={(e) => update(i, { help: e.target.value })} style={{ marginBottom: 6 }} />
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <label className="row small" style={{ gap: 8, alignItems: 'center' }}>
                  <span className="switch"><input type="checkbox" checked={!!f.required} disabled={!!f.locked} onChange={(e) => update(i, { required: e.target.checked })} /><span className="slider" /></span> Required
                </label>
                {f.locked ? <span className="small dim">Cannot be deleted</span> : locked ? null : <button className="btn ghost sm" style={{ color: 'var(--error)' }} onClick={() => remove(i)}>Delete</button>}
              </div>
            </div>
          </div>
        ))}
      </div>
      {preview && (
        <div className="modal-backdrop" onClick={() => setPreview(false)}>
          <div className="card modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><h2 style={{ margin: 0 }}>Form preview</h2><button className="btn ghost sm" onClick={() => setPreview(false)}>✕</button></div>
            <div className="cp-site" style={{ '--cp-accent': site.draft?.global?.accent || '#0055FF' }}>
              <DynamicForm form={{ fields }} slug={site.slug} jobId={null} preview onDone={() => setPreview(false)} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------- pipeline stages ----------------
// The two final stages every pipeline has. They can be renamed, not removed or moved.
const FINAL = { hired: ['green', 'Hired', 'Candidates you hire end here: the contract is sent and they can become employees.'], rejected: ['red', 'Rejected', 'Candidates you drop end here, with a drop reason.'] }
const byKind = (list) => { const rank = { open: 0, hired: 1, rejected: 2 }; return [...list].sort((a, b) => rank[a.kind] - rank[b.kind]) }
// ---------------- drop reasons ----------------
// The built-in reasons stay as defaults; admins add their own, which the
// move-to-Rejected dialog lists after the defaults and before "Other".
function DropReasonsEditor({ site, setError, setInfo }) {
  const confirm = useConfirm()
  const [data, setData] = useState(null)
  const [label, setLabel] = useState('')
  const [editing, setEditing] = useState(null) // { id, label }
  const [busy, setBusy] = useState(false)
  const load = () => api('/careers/drop-reasons').then(setData).catch((e) => setError(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <div className="dim">Loading…</div>
  const add = async () => {
    const v = label.trim()
    if (!v) return
    setBusy(true); setError('')
    try { await api.post('/careers/drop-reasons', { label: v }); setLabel(''); setInfo(`"${v}" added to the drop reasons.`); await load() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const rename = async () => {
    const v = editing.label.trim()
    if (!v) return
    setBusy(true); setError('')
    try { await api.put(`/careers/drop-reasons/${editing.id}`, { label: v }); setEditing(null); await load() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const remove = async (r) => {
    if (!(await confirm(`Remove the drop reason "${r.label}"? Candidates already dropped with it keep that text.`, { confirmText: 'Remove' }))) return
    setError('')
    try { await api.delete(`/careers/drop-reasons/${r.id}`); await load() } catch (e) { setError(e.message) }
  }
  const row = { gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border)', alignItems: 'center' }
  return (
    <div className="card" style={{ maxWidth: 760 }}>
      <h2 style={{ marginTop: 0, marginBottom: 6 }}>Drop reasons</h2>
      <div className="small dim" style={{ marginBottom: 10 }}>When a candidate is moved to the Rejected stage, the dialog asks for one of these reasons. The built-in ones stay as defaults; add your own below. "Other" is always offered last and asks for details.{!site.is_admin && ' Only admins can change the list.'}</div>
      <div className="small dim" style={{ fontWeight: 600, marginTop: 8 }}>Defaults</div>
      {data.defaults.map((d) => <div key={d} className="row" style={row}><span style={{ flex: 1 }}>{d}</span></div>)}
      <div className="small dim" style={{ fontWeight: 600, marginTop: 14 }}>Your reasons</div>
      {data.custom.length === 0 && <div className="small dim" style={{ padding: '6px 0' }}>No reason of your own yet.</div>}
      {data.custom.map((r) => (
        <div key={r.id} className="row" style={row}>
          {editing?.id === r.id ? (
            <>
              <input value={editing.label} maxLength={120} autoFocus onChange={(e) => setEditing({ ...editing, label: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') rename(); if (e.key === 'Escape') setEditing(null) }} style={{ flex: 1 }} />
              <button className="btn sm" disabled={busy || !editing.label.trim()} onClick={rename}>Save</button>
              <button className="btn ghost sm" onClick={() => setEditing(null)}>Cancel</button>
            </>
          ) : (
            <>
              <span style={{ flex: 1 }}>{r.label}</span>
              {site.is_admin && <button className="btn ghost sm" onClick={() => setEditing({ id: r.id, label: r.label })} title="Rename"><Icon name="pencil" size={13} /></button>}
              {site.is_admin && <button className="btn ghost sm" onClick={() => remove(r)} title="Remove"><Icon name="trash" size={13} /></button>}
            </>
          )}
        </div>
      ))}
      <div className="row" style={row}><span style={{ flex: 1 }}>Other</span><span className="badge gray">Always last, asks for details</span></div>
      {site.is_admin && (
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <input value={label} maxLength={120} placeholder="New drop reason, e.g. Relocation refused" onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add() }} style={{ flex: 1 }} />
          <button className="btn sm" disabled={busy || !label.trim()} onClick={add}><Icon name="plus" size={14} /> Add reason</button>
        </div>
      )}
    </div>
  )
}

const KEY_STAGES = [
  { key: 'key_guests', label: "The stage from which candidates become visible to the client's guests", hint: 'Pre-selected on new positions; each position can still choose its own stage or stay private.' },
  { key: 'key_interview', label: 'The stage at which candidates are selected for an interview', hint: 'Counts "Reached interview" on each position\'s summary.' },
  { key: 'key_offer', label: 'The stage at which candidates receive an offer', hint: 'Counts "Received an offer" on each position\'s summary.' },
]

// Actions of one stage behind a kebab (⋮): the account flag and removal
function StageMenu({ stage, onToggleAccount, onEmails, onRemove, disabled }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])
  const pick = (fn) => () => { setOpen(false); fn() }
  return (
    <div className="kebab-wrap" onClick={(e) => e.stopPropagation()}>
      <button className="kebab" aria-label="Stage actions" title="Stage actions" disabled={disabled} onClick={() => setOpen((o) => !o)}>⋮</button>
      {open && (
        <div className="kebab-menu" style={{ minWidth: 250 }}>
          {stage.kind === 'open' && <button onClick={pick(onToggleAccount)} title="Create the candidate account (login by email) the moment a candidate enters this stage"><Icon name={stage.creates_account ? 'check' : 'guest'} size={14} /> {stage.creates_account ? 'Creates the candidate account' : 'Create the candidate account here'}</button>}
          <button onClick={pick(onEmails)} title="The emails this stage sends to candidates"><Icon name="mail" size={14} /> Emails for this stage…</button>
          {stage.kind === 'open' && <div className="sep" />}
          {stage.kind === 'open' && <button className="danger" onClick={pick(onRemove)}><Icon name="trash" size={14} /> Remove stage</button>}
        </div>
      )}
    </div>
  )
}

// Stages in order (drag the handle to reorder), each with its kind and a menu;
// below, the key milestones mapped to a stage. One Save for both.
function PipelineEditor({ site, setError, setInfo }) {
  const [stages, setStages] = useState(null)
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(null) // index being dragged
  const [over, setOver] = useState(null) // { i, after }
  useEffect(() => { api('/careers/stages').then((x) => setStages(byKind(x))).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // the organisation's email templates, which a stage can send
  const [templates, setTemplates] = useState([])
  const [emailsFor, setEmailsFor] = useState(null) // index of the stage whose emails are being chosen
  useEffect(() => { api('/careers/email-templates').then((x) => setTemplates(x.templates)).catch(() => {}) }, [])
  const nameOf = (id) => templates.find((t) => t.id === id)?.name || 'a template'
  if (!stages) return <div className="dim">Loading…</div>
  const can = site.is_admin
  const update = (i, patch) => setStages((x) => x.map((s, j) => (j === i ? { ...s, ...patch } : s)))
  const add = () => setStages((x) => { const i = x.findIndex((s) => s.kind !== 'open'); const n = [...x]; n.splice(i < 0 ? n.length : i, 0, { name: 'New stage', kind: 'open' }); return n })
  const remove = (i) => setStages((x) => x.filter((_, j) => j !== i))
  const setKey = (key, idx) => setStages((x) => x.map((s, j) => ({ ...s, [key]: j === idx ? 1 : 0 })))
  const onDrop = (e, i) => {
    e.preventDefault()
    if (drag === null || drag === i || stages[i]?.kind !== 'open' || stages[drag]?.kind !== 'open') { setDrag(null); setOver(null); return }
    setStages((x) => { const n = [...x]; const [it] = n.splice(drag, 1); let at = i + (over?.after ? 1 : 0); if (drag < at) at--; n.splice(at, 0, it); return n })
    setDrag(null); setOver(null)
  }
  const save = async () => {
    setBusy(true); setError('')
    try { const r = await api.put('/careers/stages', { stages }); setStages(byKind(r)); setInfo('Pipeline saved. Every position uses these stages.') } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const hired = stages.find((s) => s.kind === 'hired')
  const selectable = stages.filter((s) => s.kind !== 'rejected')
  return (
    <div className="grid" style={{ gap: 14, maxWidth: 820 }}>
      {emailsFor !== null && stages[emailsFor] && (() => {
        const st = stages[emailsFor]
        const dropValue = st.drop_template_id ? String(st.drop_template_id) : st.notify_drop ? 'standard' : ''
        return (
          <div className="modal-backdrop" onClick={() => setEmailsFor(null)}>
            <div className="card modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
              <h2 style={{ marginTop: 0 }}>Emails for "{st.name}"</h2>
              <div className="field">
                <label htmlFor="se-enter">When a candidate enters this stage</label>
                <select id="se-enter" value={st.enter_template_id || ''} onChange={(e) => update(emailsFor, { enter_template_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">Standard message (if switched on)</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <div className="small dim" style={{ marginTop: 4 }}>A template is always sent. The standard message follows Settings → Notifications → "Email to candidates when they change stage".</div>
              </div>
              {st.kind === 'open' && (
                <div className="field">
                  <label htmlFor="se-drop">When a candidate is dropped from this stage</label>
                  <select id="se-drop" value={dropValue} onChange={(e) => { const v = e.target.value; update(emailsFor, { drop_template_id: v && v !== 'standard' ? Number(v) : null, notify_drop: v === 'standard' ? 1 : 0 }) }}>
                    <option value="">No email from this stage</option>
                    <option value="standard">Standard rejection message</option>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <div className="small dim" style={{ marginTop: 4 }}>The drop reason is never sent to the candidate.</div>
                </div>
              )}
              {templates.length === 0 && <div className="muted-note" style={{ marginBottom: 10 }}>You have no email template yet. Create them under the "Email templates" tab.</div>}
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button className="btn" onClick={() => setEmailsFor(null)}>Done</button></div>
              <div className="small dim" style={{ marginTop: 8 }}>Remember to save the pipeline.</div>
            </div>
          </div>
        )
      })()}
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0 }}>Pipeline stages</h2>
          <div className="row" style={{ gap: 8 }}>{can && <button className="btn ghost sm" onClick={add}><Icon name="plus" size={14} /> Add stage</button>}<button className="btn sm" disabled={busy || !can} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
        </div>
        <div className="small dim" style={{ marginBottom: 10 }}>Candidates move through these stages on every position's board, in this order. Drag a stage by its handle to reorder. Every pipeline ends with the Hired stage and the Rejected stage: you can rename them, not remove them. A stage that still holds candidates cannot be removed.{!can && ' Only admins can change the pipeline.'}</div>
        {stages.map((s, i) => (
          <div key={s.id || 'new' + i} className={`stage-row${drag === i ? ' dragging' : ''}${over?.i === i ? (over.after ? ' over-after' : ' over-before') : ''}`}
            draggable={can && s.kind === 'open'} onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => { setDrag(null); setOver(null) }}
            onDragOver={(e) => { if (drag === null || drag === i || s.kind !== 'open') return; e.preventDefault(); const box = e.currentTarget.getBoundingClientRect(); setOver({ i, after: e.clientY > box.top + box.height / 2 }) }}
            onDrop={(e) => onDrop(e, i)}>
            <span className="stage-handle" style={s.kind === 'open' ? undefined : { visibility: 'hidden' }} title={can ? 'Drag to reorder' : ''}>⠿</span>
            <span className="small dim mono" style={{ width: 20 }}>{i + 1}</span>
            <input value={s.name} maxLength={40} onChange={(e) => update(i, { name: e.target.value })} style={{ flex: 1 }} disabled={!can} />
            <span className={`badge ${FINAL[s.kind]?.[0] || ''}`} style={{ visibility: FINAL[s.kind] ? 'visible' : 'hidden', minWidth: 68, textAlign: 'center' }} title={FINAL[s.kind]?.[2] || ''}>{FINAL[s.kind]?.[1] || 'Stage'}</span>
            <span className="badge blue" style={{ visibility: s.kind === 'open' && s.creates_account ? 'visible' : 'hidden' }} title="The candidate account is created when a candidate enters this stage">Account</span>
            <span className="badge amber" style={{ visibility: s.enter_template_id || s.drop_template_id || (s.kind === 'open' && s.notify_drop) ? 'visible' : 'hidden' }} title={[s.enter_template_id ? `On entering: ${nameOf(s.enter_template_id)}` : '', s.drop_template_id ? `When dropped: ${nameOf(s.drop_template_id)}` : s.notify_drop ? 'When dropped: the standard message' : ''].filter(Boolean).join(' · ')}>Email</span>
            <StageMenu stage={s} disabled={!can} onToggleAccount={() => update(i, { creates_account: s.creates_account ? 0 : 1 })} onEmails={() => setEmailsFor(i)} onRemove={() => remove(i)} />
          </div>
        ))}
      </div>
      <div className="card">
        <h2 style={{ marginTop: 0, marginBottom: 6 }}>Key pipeline stages</h2>
        <div className="small dim" style={{ marginBottom: 6 }}>Map each milestone to a stage of your pipeline so the portal knows when candidates become visible to clients, reach an interview or get an offer. Saved with the Save button above.</div>
        {KEY_STAGES.map(({ key, label, hint }) => {
          const idx = stages.findIndex((s) => s[key])
          return (
            <div key={key} className="row key-stage-row">
              <div style={{ flex: 1, minWidth: 240 }}><div>{label}</div><div className="small dim">{hint}</div></div>
              <select value={idx < 0 ? '' : String(idx)} disabled={!can} onChange={(e) => setKey(key, e.target.value === '' ? -1 : Number(e.target.value))} style={{ width: 220 }}>
                <option value="">Not set</option>
                {stages.map((s, j) => (s.kind === 'rejected' ? null : <option key={s.id || 'new' + j} value={j}>{s.name || '(unnamed)'}</option>))}
              </select>
            </div>
          )
        })}
        <div className="row key-stage-row">
          <div style={{ flex: 1, minWidth: 240 }}><div>The stage at which candidates are considered hired</div><div className="small dim">The stage of kind "Hired (final)" above.</div></div>
          <select value={hired ? 'hired' : ''} disabled style={{ width: 220 }}><option value="hired">{hired?.name || 'Hired'}</option><option value="">Not set</option></select>
        </div>
        {selectable.length === 0 && <div className="small dim">Add a stage first.</div>}
      </div>
    </div>
  )
}
