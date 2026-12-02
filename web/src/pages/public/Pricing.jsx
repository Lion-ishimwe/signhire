import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useI18n } from '../../i18n.jsx'
import Logo from '../../components/Logo.jsx'
import Icon from '../../components/icons.jsx'

// The public price list: three plans, billed per month in Rwandan francs.
// The same figures are written for search engines in api/src/seo.js (PLANS) —
// change both together.
const EMAIL = 'signhirecompany@gmail.com'
const PLANS = [
  { id: 'basic', price: 179000, points: ['price_f_careers', 'price_f_exams', 'price_f_interviews', 'price_f_docs_recruit', 'price_f_psych'] },
  { id: 'premium', price: 279000, preferred: true, points: ['price_f_all_basic', 'price_f_ai', 'price_f_surveys', 'price_f_docs_full'] },
  { id: 'gold', price: 449000, points: ['price_f_all_premium', 'price_f_people', 'price_f_leave'] },
]
const amount = (n) => n.toLocaleString('en-US')

export default function Pricing() {
  const { t, lang, setLang } = useI18n()
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    document.documentElement.dataset.theme = 'light'
    const before = document.title
    document.title = `${t('price_title')} | Signhire`
    return () => { document.title = before }
  }, [t])

  return (
    <div className="lp">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-in">
          <Link to="/" className="lp-brand" aria-label="Signhire"><Logo /></Link>
          <nav className={`lp-links${menu ? ' open' : ''}`}>
            <Link to="/">{t('price_nav_home')}</Link>
            <Link to="/pricing" aria-current="page">{t('land_nav_pricing')}</Link>
            <Link to="/#contact">{t('land_nav_contact')}</Link>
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

      <main>
        <section className="lp-section lp-pricing">
          <div className="lp-wrap">
            <div className="lp-head lp-price-head">
              <span className="lp-eyebrow">{t('land_nav_pricing')}</span>
              <h1>{t('price_title')}</h1>
              <p>{t('price_sub')}</p>
            </div>
            <div className="lp-plans">
              {PLANS.map((p) => (
                <article key={p.id} className={`lp-plan${p.preferred ? ' preferred' : ''}`}>
                  {p.preferred && <span className="lp-plan-tag">{t('price_preferred')}</span>}
                  <h2>{t(`price_${p.id}`)}</h2>
                  <p className="lp-plan-for">{t(`price_${p.id}_for`)}</p>
                  <div className="lp-plan-price">
                    <small>RWF</small><strong>{amount(p.price)}</strong><span>{t('price_per_month')}</span>
                  </div>
                  <Link to="/#contact" className={`btn lp-btn${p.preferred ? '' : ' ghost'}`}>{t('price_choose').replace('{plan}', t(`price_${p.id}`))}</Link>
                  <ul>
                    {p.points.map((k) => <li key={k}><Icon name="check" size={15} /><span>{t(k)}</span></li>)}
                  </ul>
                </article>
              ))}
            </div>
            <div className="lp-price-notes">
              <p><strong>{t('price_note_psych_t')}</strong> {t('price_note_psych')}</p>
              <p><strong>{t('price_note_all_t')}</strong> {t('price_note_all')}</p>
              <p>{t('price_note_contact')} <a href={`mailto:${EMAIL}`}>{EMAIL}</a></p>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <Logo />
          <span>{t('login_rights').replace('{y}', new Date().getFullYear())}</span>
          <a href={`mailto:${EMAIL}`}>{EMAIL}</a>
          <Link to="/login">{t('sign_in')}</Link>
        </div>
      </footer>
    </div>
  )
}
