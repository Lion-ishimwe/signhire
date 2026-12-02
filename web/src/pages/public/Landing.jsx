import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { api, auth, homeFor } from '../../api.js'
import { useI18n } from '../../i18n.jsx'
import Icon from '../../components/icons.jsx'
import Logo from '../../components/Logo.jsx'

// The public start page: what Signhire is, what it does, how it works, and a
// way to sign in or write to us. One page, always in the light theme.
// Someone already signed in goes straight to their own home.

const FEATURES = [
  { icon: 'shield', key: 'exams' },
  { icon: 'interview', key: 'interviews' },
  { icon: 'psych', key: 'talent' },
  { icon: 'briefcase', key: 'careers' },
  { icon: 'survey', key: 'surveys' },
  { icon: 'reports', key: 'reports' },
]
const STEPS = ['setup', 'invite', 'assess', 'decide']
const TRUST = ['proctor', 'evidence', 'roles', 'languages']
// The number people can call; shown in the contact section and the footer
// The public contact address of Signhire (shown on the start page)
const EMAIL = 'signhirecompany@gmail.com'
const EMAIL_HREF = `mailto:${EMAIL}`

// A drawing of the product (not a screenshot): the three things an admin sees first
function Preview() {
  const { t } = useI18n()
  return (
    <div className="lp-preview" aria-hidden="true">
      <div className="lp-preview-bar"><i /><i /><i /><span>{t('dashboard')}</span></div>
      <div className="lp-preview-body">
        <div className="lp-preview-label">{t('dash_attention')}</div>
        <div className="lp-preview-row">
          <div className="lp-tile"><strong>8</strong><span>{t('dash_to_mark')}</span><em className="late" /></div>
          <div className="lp-tile"><strong>2</strong><span>{t('dash_appeals_open')}</span><em /></div>
          <div className="lp-tile"><strong>3</strong><span>{t('dash_interviews_review')}</span><em /></div>
        </div>
        <div className="lp-preview-label">{t('dash_live_now')}</div>
        <div className="lp-live">
          <div><span className="dash-pulse" />{t('land_demo_exam_1')}<b>9 / 34</b></div>
          <div className="dash-track"><div style={{ width: '27%' }} /></div>
          <div><span className="dash-pulse" />{t('land_demo_exam_2')}<b>6 / 32</b></div>
          <div className="dash-track"><div style={{ width: '19%' }} /></div>
        </div>
        <div className="lp-preview-label">{t('dash_funnel')}</div>
        <div className="lp-funnel">
          {[100, 55, 31, 19, 12, 4].map((w, i) => <div key={i} className={i === 5 ? 'hired' : ''} style={{ width: `${w}%` }} />)}
        </div>
      </div>
    </div>
  )
}

function ContactForm() {
  const { t } = useI18n()
  const [f, setF] = useState({ name: '', email: '', organization: '', message: '', website: '' })
  const [state, setState] = useState('idle') // idle | busy | sent
  const [error, setError] = useState('')
  const set = (k) => (e) => setF((v) => ({ ...v, [k]: e.target.value }))

  async function submit(e) {
    e.preventDefault()
    setState('busy'); setError('')
    try {
      await api.post('/public/contact', f)
      setState('sent')
    } catch (err) {
      setError(err.message); setState('idle')
    }
  }

  if (state === 'sent') {
    return (
      <div className="lp-sent" role="status">
        <span><Icon name="check-circle" size={22} /></span>
        <strong>{t('land_sent_title')}</strong>
        <p>{t('land_sent_text')}</p>
      </div>
    )
  }
  return (
    <form className="lp-form" onSubmit={submit}>
      <div className="lp-form-two">
        <div className="field"><label htmlFor="lp-name">{t('land_f_name')}</label>
          <input id="lp-name" value={f.name} onChange={set('name')} required minLength={2} maxLength={120} autoComplete="name" /></div>
        <div className="field"><label htmlFor="lp-email">{t('land_f_email')}</label>
          <input id="lp-email" type="email" value={f.email} onChange={set('email')} required maxLength={190} autoComplete="email" /></div>
      </div>
      <div className="field"><label htmlFor="lp-org">{t('land_f_org')}</label>
        <input id="lp-org" value={f.organization} onChange={set('organization')} maxLength={150} autoComplete="organization" /></div>
      <div className="field"><label htmlFor="lp-msg">{t('land_f_message')}</label>
        <textarea id="lp-msg" rows={5} value={f.message} onChange={set('message')} required minLength={10} maxLength={4000} /></div>
      {/* not for people: left empty by anyone who can see the page */}
      <input className="lp-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={f.website} onChange={set('website')} name="website" />
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}
      <button className="btn lp-btn" disabled={state === 'busy'}>
        {state === 'busy' ? '…' : <>{t('land_f_send')} <Icon name="send" size={15} /></>}
      </button>
    </form>
  )
}

export default function Landing() {
  const { t, lang, setLang } = useI18n()
  const [menu, setMenu] = useState(false)

  useEffect(() => {
    // The start page is always light; the signed-in app re-applies the saved theme
    document.documentElement.dataset.theme = 'light'
    // arriving from another page with a section in the address (for example /#contact)
    const id = window.location.hash.slice(1)
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 60)
  }, [])

  if (auth.user) return <Navigate to={homeFor(auth.user)} replace />

  const go = (id) => (e) => {
    e.preventDefault(); setMenu(false)
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="lp">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-in">
          <a href="#top" onClick={go('top')} className="lp-brand" aria-label="Signhire"><Logo /></a>
          <nav className={`lp-links${menu ? ' open' : ''}`}>
            <a href="#features" onClick={go('features')}>{t('land_nav_features')}</a>
            <a href="#how" onClick={go('how')}>{t('land_nav_how')}</a>
            <a href="#trust" onClick={go('trust')}>{t('land_nav_trust')}</a>
            <Link to="/pricing">{t('land_nav_pricing')}</Link>
            <a href="#contact" onClick={go('contact')}>{t('land_nav_contact')}</a>
          </nav>
          <div className="lp-nav-right">
            <select className="lang-select" value={lang} aria-label={t('language')} onChange={(e) => setLang(e.target.value)}>
              <option value="en">English</option>
              <option value="fr">Français</option>
            </select>
            <Link to="/login" className="btn lp-signin">{t('sign_in')}</Link>
            <button type="button" className="lp-burger" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
              <Icon name="menu" size={20} />
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="lp-hero">
          <div className="lp-wrap lp-hero-in">
            <div className="lp-hero-copy">
              <span className="lp-eyebrow">{t('land_eyebrow')}</span>
              <h1>{t('login_hero_a')} <em>{t('login_hero_b')}</em></h1>
              <p>{t('land_hero_sub')}</p>
              <div className="lp-cta">
                <Link to="/login" className="btn lp-btn">{t('sign_in')} <Icon name="arrow-right" size={16} /></Link>
                <a href="#contact" onClick={go('contact')} className="btn ghost lp-btn">{t('land_contact_us')}</a>
              </div>
              <ul className="lp-hero-points">
                <li><Icon name="check" size={15} />{t('login_point_1')}</li>
                <li><Icon name="check" size={15} />{t('login_point_2')}</li>
                <li><Icon name="check" size={15} />{t('login_point_3')}</li>
              </ul>
            </div>
            <Preview />
          </div>
        </section>

        <section className="lp-section" id="features">
          <div className="lp-wrap">
            <div className="lp-head">
              <span className="lp-eyebrow">{t('land_nav_features')}</span>
              <h2>{t('land_features_title')}</h2>
              <p>{t('land_features_sub')}</p>
            </div>
            <div className="lp-features">
              {FEATURES.map((f) => (
                <article className="lp-feature" key={f.key}>
                  <span className="lp-feature-ic"><Icon name={f.icon} size={20} /></span>
                  <h3>{t(`land_feat_${f.key}`)}</h3>
                  <p>{t(`land_feat_${f.key}_text`)}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-section lp-alt" id="how">
          <div className="lp-wrap">
            <div className="lp-head">
              <span className="lp-eyebrow">{t('land_nav_how')}</span>
              <h2>{t('land_how_title')}</h2>
              <p>{t('land_how_sub')}</p>
            </div>
            <ol className="lp-steps">
              {STEPS.map((s, i) => (
                <li key={s}>
                  <span className="lp-step-n">{i + 1}</span>
                  <h3>{t(`land_step_${s}`)}</h3>
                  <p>{t(`land_step_${s}_text`)}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="lp-section lp-dark" id="trust">
          <div className="lp-wrap lp-trust">
            <div>
              <span className="lp-eyebrow">{t('land_nav_trust')}</span>
              <h2>{t('land_trust_title')}</h2>
              <p>{t('land_trust_sub')}</p>
            </div>
            <ul>
              {TRUST.map((k) => (
                <li key={k}>
                  <span><Icon name="check" size={15} /></span>
                  <div><strong>{t(`land_trust_${k}`)}</strong><p>{t(`land_trust_${k}_text`)}</p></div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="lp-section" id="contact">
          <div className="lp-wrap lp-contact">
            <div>
              <span className="lp-eyebrow">{t('land_nav_contact')}</span>
              <h2>{t('land_contact_title')}</h2>
              <p>{t('land_contact_sub')}</p>
              <a className="lp-phone" href={EMAIL_HREF}>
                <span><Icon name="mail" size={18} /></span>
                <span><small>{t('land_email_us')}</small><strong>{EMAIL}</strong></span>
              </a>
              <div className="lp-contact-note">
                <Icon name="lock" size={15} />
                <span>{t('land_contact_have_account')} <Link to="/login">{t('sign_in')}</Link></span>
              </div>
            </div>
            <div className="lp-contact-card"><ContactForm /></div>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <Logo />
          <span>{t('login_rights').replace('{y}', new Date().getFullYear())}</span>
          <a href={EMAIL_HREF}>{EMAIL}</a>
          <Link to="/pricing">{t('land_nav_pricing')}</Link>
          <Link to="/login">{t('sign_in')}</Link>
        </div>
      </footer>
    </div>
  )
}
