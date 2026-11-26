import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../../api.js'
import Icon from '../../components/icons.jsx'

// Public careers pages (no login): /c/:slug/jobs, /c/:slug/jobs/:jobId and
// /c/:slug/talent. Rendered from the company's PUBLISHED design (global part:
// logo, colour, font, navigation, footer; page part: hero, intro, list / form)
// and its application form. The same components render the live preview in
// Settings → Career (prop `preview`: links do not navigate, forms do not send).

const FONT_STACK = { System: 'inherit', Inter: "'Inter', sans-serif", Poppins: "'Poppins', sans-serif", Roboto: "'Roboto', sans-serif", Lato: "'Lato', sans-serif", Nunito: "'Nunito', sans-serif", Merriweather: "'Merriweather', serif", 'Playfair Display': "'Playfair Display', serif" }
export function useGoogleFont(font) {
  useEffect(() => {
    if (!font || font === 'System') return
    const id = 'cp-font-' + font.replace(/\s/g, '-')
    if (document.getElementById(id)) return
    const l = document.createElement('link'); l.id = id; l.rel = 'stylesheet'
    l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font).replace(/%20/g, '+')}:wght@400;600;700&display=swap`
    document.head.appendChild(l)
  }, [font])
}
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : null)
const paragraphs = (text) => String(text || '').split(/\n{2,}|\r\n\r\n/).map((p) => p.trim()).filter(Boolean)

// Links typed without a scheme in the designer ('www.example.rw') must leave this site, not open as a page of it
const absUrl = (u) => (/^(https?:|mailto:|tel:|\/|#)/i.test(u || '') ? u : 'https://' + String(u || '').replace(/^\/+/, ''))
const external = (u) => /^(https?:|mailto:|tel:)/i.test(u || '')

// Internal link that stays put inside the customiser preview
function Go({ to, preview, className, children, onClick }) {
  if (preview) return <a href={to} className={className} onClick={(e) => { e.preventDefault(); onClick?.() }}>{children}</a>
  return <Link to={to} className={className}>{children}</Link>
}

// ---------------- layout ----------------
export function Site({ data, slug, kind, preview, onGo, children }) {
  const g = data.global || {}
  const p = data.page || {}
  useGoogleFont(g.font)
  const hero = p.hero || {}
  return (
    <div className="cp-site" style={{ '--cp-accent': g.accent || '#0055FF', fontFamily: FONT_STACK[g.font] || 'inherit' }}>
      <div className="cp-top">
        <div className="cp-top-in">
          <Go to={`/c/${slug}/jobs`} preview={preview} className="cp-brand" onClick={() => onGo?.('jobs')}>
            {g.logo ? <img src={g.logo} alt="" /> : <span className="cp-brand-text">{data.company?.name}</span>}
          </Go>
          <nav className="cp-nav">
            {(g.nav?.links || []).map((l, i) => <a key={i} href={absUrl(l.url)} target={external(absUrl(l.url)) ? '_blank' : undefined} rel="noreferrer" onClick={(e) => preview && e.preventDefault()}>{l.label}</a>)}
            {kind !== 'jobs' && data.other_published !== false && <Go to={`/c/${slug}/jobs`} preview={preview} onClick={() => onGo?.('jobs')}>Open positions</Go>}
            {kind !== 'talent' && data.other_published !== false && <Go to={`/c/${slug}/talent`} preview={preview} onClick={() => onGo?.('talent')}>Talent pool</Go>}
          </nav>
        </div>
      </div>
      <section className={`cp-hero${hero.background ? ' has-bg' : ''}`} style={hero.background ? { backgroundImage: `url(${hero.background})` } : undefined}>
        <div className="cp-hero-in">
          <div className="cp-hero-box">
            {hero.eyebrow && <div className="cp-eyebrow">{hero.eyebrow}</div>}
            <h1 className="cp-h1">{hero.heading}</h1>
            {hero.body && <p className="cp-hero-body">{hero.body}</p>}
          </div>
        </div>
      </section>
      <main className="cp-main">{children}</main>
      <footer className="cp-footer">
        <div className="cp-footer-in">
          <span>{g.footer?.text}</span>
          <span className="cp-footer-links">
            {(g.footer?.links || []).map((l, i) => <a key={i} href={absUrl(l.url)} target="_blank" rel="noreferrer" onClick={(e) => preview && e.preventDefault()}>{l.label}</a>)}
            <span className="cp-powered">Powered by Signhire</span>
          </span>
        </div>
      </footer>
    </div>
  )
}

function Unavailable({ name }) {
  return (
    <div className="cp-site cp-unavailable">
      <div className="cp-card" style={{ textAlign: 'center', padding: 40, maxWidth: 520, margin: '80px auto' }}>
        <h1 style={{ marginTop: 0 }}>{name || 'This page'}</h1>
        <p className="cp-muted">This page is not available at the moment. Please check back later.</p>
      </div>
    </div>
  )
}

function Intro({ intro }) {
  if (!intro) return null
  return (
    <div className="cp-intro">
      {intro.title && <h2 className="cp-h2">{intro.title}</h2>}
      {paragraphs(intro.body).map((t, i) => <p key={i}>{t}</p>)}
      {intro.image && <img className="cp-intro-img" src={intro.image} alt="" />}
    </div>
  )
}

// ---------------- the application form, built from the company's field list ----------------
export function DynamicForm({ form, slug, jobId, preview, onDone }) {
  const fields = form?.fields || []
  const [v, setV] = useState({})
  const [consent, setConsent] = useState(false)
  const [hp, setHp] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k, val) => setV((x) => ({ ...x, [k]: val }))
  const pickFile = (f, file) => {
    setError('')
    if (!file) return set(f.key, null)
    if (file.size > 5 * 1024 * 1024) { setError(`${f.label}: the file must be 5 MB or smaller`); return }
    const okName = f.key === 'cv' ? /\.(pdf|docx)$/i : /\.(pdf|docx|jpe?g|png)$/i
    if (!okName.test(file.name)) { setError(`${f.label}: ${f.key === 'cv' ? 'PDF or Word (.docx) only' : 'PDF, Word or image files only'}`); return }
    const r = new FileReader()
    r.onload = () => set(f.key, { name: file.name, data: r.result })
    r.readAsDataURL(file)
  }
  const submit = async (e) => {
    e.preventDefault()
    setError('')
    for (const f of fields) {
      const val = v[f.key]
      if (f.required && (val === undefined || val === null || val === '' || val === false)) { setError(f.type === 'file' ? `Please attach: ${f.label}` : f.type === 'checkbox' ? `Please tick: ${f.label}` : `Please fill in: ${f.label}`); return }
    }
    if (!consent) { setError('Please tick the consent box'); return }
    if (preview) { onDone?.({ reference: 'APP-00000', preview: true }); return }
    setBusy(true)
    try { const r = await api.post(`/careers/public/${slug}/apply`, { job_id: jobId || null, answers: v, consent: true, website: hp }); onDone(r) }
    catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const wide = (f) => f.type === 'textarea' || f.type === 'file' || f.type === 'checkbox'
  return (
    <form className="cp-form" onSubmit={submit} noValidate>
      <div className="cp-grid2">
        {fields.map((f) => (
          <label key={f.key} className={`cp-field${wide(f) ? ' wide' : ''}${f.type === 'checkbox' ? ' check' : ''}`}>
            {f.type !== 'checkbox' && <span>{f.label}{f.required && ' *'}{f.help && <em> {f.help}</em>}</span>}
            {f.type === 'textarea' && <textarea rows="4" value={v[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} maxLength={4000} />}
            {f.type === 'select' && (
              <select value={v[f.key] || ''} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">Select…</option>{(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            )}
            {f.type === 'checkbox' && <><input type="checkbox" checked={!!v[f.key]} onChange={(e) => set(f.key, e.target.checked)} /><span>{f.label}{f.required && ' *'}</span></>}
            {f.type === 'file' && (
              <FilePick label={v[f.key]?.name} accept={f.key === 'cv' ? '.pdf,.docx' : '.pdf,.docx,.jpg,.jpeg,.png'} onPick={(file) => pickFile(f, file)} />
            )}
            {['text', 'email', 'tel', 'url', 'number', 'date'].includes(f.type) && (
              <input type={f.type === 'tel' ? 'tel' : f.type} value={v[f.key] || ''} onChange={(e) => set(f.key, e.target.value)} autoComplete={f.key === 'name' ? 'name' : f.key === 'email' ? 'email' : f.key === 'phone' ? 'tel' : undefined} maxLength={300} />
            )}
          </label>
        ))}
      </div>
      <input className="cp-hp" tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} aria-hidden="true" />
      <label className="cp-consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> <span>I agree that my details and documents are kept for recruitment purposes and that I may be contacted about this or future opportunities.</span></label>
      {error && <div className="cp-error">{error}</div>}
      <button className="cp-btn" type="submit" disabled={busy}>{busy ? 'Sending…' : jobId ? 'Submit application' : 'Submit my CV'}</button>
    </form>
  )
}

function FilePick({ label, accept, onPick }) {
  const ref = useRef(null)
  return (
    <div className="cp-file" onClick={() => ref.current?.click()}>
      <input ref={ref} type="file" accept={accept} style={{ display: 'none' }} onChange={(e) => onPick(e.target.files?.[0])} />
      <Icon name="upload" size={18} /> {label ? <strong>{label}</strong> : 'Choose a file…'}
    </div>
  )
}

function Done({ r, jobTitle }) {
  return (
    <div className="cp-card cp-done">
      <div className="cp-done-icon"><Icon name="check-circle" size={34} /></div>
      <h2>{r.updated ? 'Your application is updated' : 'Thank you!'}</h2>
      <p>{jobTitle ? <>We received your application for <strong>{jobTitle}</strong>.</> : 'We received your CV and will contact you when a suitable opportunity opens.'}</p>
      <p className="cp-muted">Your reference: <strong>{r.reference}</strong>.{r.preview ? ' (preview: nothing was sent)' : ' A confirmation has been sent to your email.'}</p>
    </div>
  )
}

// ---------------- pages ----------------
export function JobsPage({ data, slug, preview, onGo }) {
  const p = data.page || {}
  const jobs = data.jobs || []
  const [q, setQ] = useState('')
  const [loc, setLoc] = useState('')
  const [client, setClient] = useState('')
  const logoOf = (id) => (data.employers || []).find((e) => e.id === id)?.logo || null
  const locations = useMemo(() => [...new Set(jobs.map((j) => j.location).filter(Boolean))].sort(), [jobs])
  const clients = useMemo(() => [...new Set(jobs.filter((j) => !j.client_is_default).map((j) => j.client_name).filter(Boolean))].sort(), [jobs])
  const shown = jobs.filter((j) => (!loc || j.location === loc) && (!client || j.client_name === client) && (!q || `${j.title} ${j.department || ''} ${j.employment_type || ''} ${j.client_name || ''}`.toLowerCase().includes(q.toLowerCase())))
  return (
    <Site data={data} slug={slug} kind="jobs" preview={preview} onGo={onGo}>
      {p.list?.showSearch !== false && (
        <div className="cp-search">
          <input placeholder="Search by keyword" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={loc} onChange={(e) => setLoc(e.target.value)}><option value="">All locations</option>{locations.map((l) => <option key={l}>{l}</option>)}</select>
          {clients.length > 1 && <select value={client} onChange={(e) => setClient(e.target.value)}><option value="">All employers</option>{clients.map((c) => <option key={c}>{c}</option>)}</select>}
          <button type="button" className="cp-btn cp-btn-sm"><Icon name="search" size={14} /> Search</button>
        </div>
      )}
      <div className="cp-cols">
        <Intro intro={p.intro} />
        <div className="cp-list">
          <h2 className="cp-h2">{p.list?.title || `Jobs at ${data.company?.name}`}</h2>
          <div className="cp-count">{shown.length} open position{shown.length === 1 ? '' : 's'}</div>
          {shown.length === 0 && <div className="cp-muted" style={{ padding: '12px 0' }}>{jobs.length === 0 ? p.list?.emptyText : 'No position matches your search.'}</div>}
          {shown.map((j) => (
            <div key={j.id} className="cp-row">
              <div>
                <Go to={`/c/${slug}/jobs/${j.id}`} preview={preview} className="cp-row-title" onClick={() => onGo?.('job', j)}>{j.title}</Go>
                <div className="cp-meta">
                  {j.client_name && !j.client_is_default && <span className="cp-client">{logoOf(j.client_id) && <img src={logoOf(j.client_id)} alt="" />}{j.client_name}</span>}
                  {j.location && <span><Icon name="map-pin" size={13} /> {j.location}</span>}
                  {j.department && <span>{j.department}</span>}
                  {j.employment_type && <span>{j.employment_type}</span>}
                  {j.closes_at && <span>Apply by {fmtDate(j.closes_at)}</span>}
                </div>
              </div>
              <Go to={`/c/${slug}/jobs/${j.id}`} preview={preview} className="cp-btn cp-btn-sm" onClick={() => onGo?.('job', j)}>Apply now</Go>
            </div>
          ))}
        </div>
      </div>
    </Site>
  )
}

export function JobPage({ data, slug, preview, onGo }) {
  const j = data.job
  const [done, setDone] = useState(null)
  return (
    <Site data={data} slug={slug} kind="job" preview={preview} onGo={onGo}>
      <Go to={`/c/${slug}/jobs`} preview={preview} className="cp-back" onClick={() => onGo?.('jobs')}>← All positions</Go>
      <div className="cp-cols cp-cols-job">
        <div className="cp-card">
          <h2 className="cp-job-title">{j.title}</h2>
          <div className="cp-meta">
            {j.client_name && !j.client_is_default && <span className="cp-client">{j.client_logo && <img src={j.client_logo} alt="" />}{j.client_name}</span>}
            {j.department && <span><Icon name="users" size={14} /> {j.department}</span>}
            {j.location && <span><Icon name="map-pin" size={14} /> {j.location}</span>}
            {j.employment_type && <span><Icon name="briefcase" size={14} /> {j.employment_type}</span>}
            {j.closes_at && <span><Icon name="calendar" size={14} /> Apply by {fmtDate(j.closes_at)}</span>}
          </div>
          <div className="cp-desc">{j.description}</div>
        </div>
        {done ? <Done r={done} jobTitle={j.title} /> : (
          <div className="cp-card">
            <h3 style={{ marginTop: 0 }}>Apply for this position</h3>
            <DynamicForm form={data.form} slug={slug} jobId={j.id} preview={preview} onDone={setDone} />
          </div>
        )}
      </div>
    </Site>
  )
}

export function TalentPage({ data, slug, preview, onGo }) {
  const p = data.page || {}
  const [done, setDone] = useState(null)
  return (
    <Site data={data} slug={slug} kind="talent" preview={preview} onGo={onGo}>
      <div className="cp-cols">
        <Intro intro={p.intro} />
        {done ? <Done r={done} /> : (
          <div className="cp-card">
            <h3 style={{ marginTop: 0 }}>{p.form?.title || 'Share your CV'}</h3>
            <DynamicForm form={data.form} slug={slug} jobId={null} preview={preview} onDone={setDone} />
          </div>
        )}
      </div>
    </Site>
  )
}

// ---------------- routes ----------------
export function CareersJobs() {
  const { slug, jobId } = useParams()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setData(null); setError('')
    api(jobId ? `/careers/public/${slug}/jobs/${jobId}` : `/careers/public/${slug}/jobs`).then(setData).catch((e) => setError(e.message))
    window.scrollTo(0, 0)
  }, [slug, jobId])
  if (error) return <Unavailable name={error === 'Page not found' ? null : error} />
  if (!data) return <div className="cp-site"><div className="cp-muted" style={{ padding: 40 }}>Loading…</div></div>
  if (!data.published) return <Unavailable name={data.company?.name} />
  return jobId ? <JobPage data={data} slug={slug} /> : <JobsPage data={data} slug={slug} />
}

export function CareersTalent() {
  const { slug } = useParams()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api(`/careers/public/${slug}/talent`).then(setData).catch((e) => setError(e.message)) }, [slug])
  if (error) return <Unavailable />
  if (!data) return <div className="cp-site"><div className="cp-muted" style={{ padding: 40 }}>Loading…</div></div>
  if (!data.published) return <Unavailable name={data.company?.name} />
  return <TalentPage data={data} slug={slug} />
}
