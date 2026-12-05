import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { api, auth } from '../api.js'
import { useI18n } from '../i18n.jsx'
import Icon from './icons.jsx'
import NotificationBell from './NotificationBell.jsx'
import AskAI from './AskAI.jsx'
import SurveyPrompt from './SurveyPrompt.jsx'
import Logo from './Logo.jsx'
import { useGuideAvailable } from '../lib/useGuide.js'

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme
  localStorage.setItem('signhire_theme', theme)
}

export default function Layout() {
  const user = auth.user
  const navigate = useNavigate()
  const { t, lang, setLang } = useI18n()
  const [theme, setTheme] = useState(localStorage.getItem('signhire_theme') || 'light')
  const [navOpen, setNavOpen] = useState(false)
  const [brand, setBrand] = useState(null)
  const [psych, setPsych] = useState(false) // psychometric module on for this company
  const [survey, setSurvey] = useState({ can_view: false, show_my: false }) // survey module rights
  const [interview, setInterview] = useState({ can_view: false, show_my: false }) // interview module rights
  const [careers, setCareers] = useState({})
  const [docs, setDocs] = useState({}) // documents to sign: may I send, is anything addressed to me
  const [people, setPeople] = useState({}) // People (HRIS): may I manage employees, am I one
  const hasGuide = useGuideAvailable()
  const { pathname } = useLocation()
  // Which menu groups are open. The viewer's own choices are remembered on this device.
  const [openGroups, setOpenGroups] = useState(() => {
    try { return JSON.parse(localStorage.getItem('signhire_nav_groups') || '{}') } catch { return {} }
  })

  useEffect(() => { applyTheme(theme) }, [theme])
  // The language is also kept on the account: emails and notices are written in it.
  // In support mode the account belongs to someone else, so it is left alone.
  const saveLang = (l) => { if (!auth.impersonating && auth.user) api.put('/auth/profile', { language: l }).then((r) => auth.update({ ...auth.user, language: r.user.language })).catch(() => {}) }
  const chooseLang = (l) => { setLang(l); saveLang(l) }
  useEffect(() => {
    const mine = auth.user?.language
    if (!mine || auth.impersonating) return
    if (!localStorage.getItem('signhire_lang')) setLang(mine) // a new device: start in the language of the account
    else if (mine !== lang) saveLang(lang)                      // chosen here before it was saved: keep the choice
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api('/company/brand').then(setBrand).catch(() => {}) }, [])
  useEffect(() => {
    if (user.role === 'superadmin') return
    api('/psychometric/status').then((s) => setPsych(!!s?.enabled)).catch(() => {})
    api('/documents/status').then((d) => setDocs(d || {})).catch(() => {})
    if (user.role !== 'guest') api('/people/status').then((p) => setPeople(p || {})).catch(() => {})
    api('/interviews/status').then((s) => setInterview(s || {})).catch(() => {}) // guests: only when on a panel
    if (user.role !== 'guest') {
      api('/surveys/status').then((s) => setSurvey(s || {})).catch(() => {})
      api('/careers/status').then((s) => setCareers(s || {})).catch(() => {})
    }
  }, [user.role])

  // "My documents" appears for anyone who has been sent something to sign
  const myDocs = docs.has_mine ? [{ to: '/my/documents', label: t('my_documents') + (docs.waiting ? ` (${docs.waiting})` : ''), icon: 'edit' }] : []
  // Staff menu (admin and assessor): Dashboard first, Settings last, everything
  // else in named groups. A group with no visible page is left out.
  const staffGroups = [
    { id: 'assessments', title: t('nav_assessments'), items: [
      { to: '/bank', label: t('item_bank'), icon: 'bank' },
      { to: '/exams', label: t('exams'), icon: 'exams' },
      { to: '/monitor', label: t('live'), icon: 'live', end: true },
      { to: '/attendance', label: t('attendance'), icon: 'attendance' },
    ] },
    { id: 'results', title: t('nav_results'), items: [
      { to: '/monitor/marking', label: t('submissions'), icon: 'submissions' },
      { to: '/appeals', label: t('appeals'), icon: 'scale' },
    ] },
    { id: 'recruitment', title: t('nav_recruitment'), items: [
      ...(careers.can_view ? [{ to: '/careers', label: t('careers'), icon: 'briefcase' }] : []),
      ...(interview.can_view ? [{ to: '/interviews', label: t('interviews'), icon: 'interview' }] : []),
      ...(psych ? [{ to: '/psychometric', label: t('psychometric'), icon: 'psych' }] : []),
    ] },
    // People (HRIS): the employees, their settings, and my own employee profile if I have one
    { id: 'people', title: t('nav_people'), items: [
      ...(people.can_manage ? [{ to: '/people', label: t('employees'), icon: 'users', end: pathname.startsWith('/people/settings') || pathname.startsWith('/people/leave') || pathname.startsWith('/people/payroll') }, { to: '/people/leave', label: t('leave'), icon: 'calendar' }] : []),
      // pay is more private than the rest of People: its own permission
      ...(people.can_payroll ? [{ to: '/people/payroll', label: t('payroll'), icon: 'wallet' }] : []),
      ...(people.can_manage ? [{ to: '/people/settings', label: t('people_settings'), icon: 'settings' }] : []),
      ...(people.is_employee ? [{ to: '/my/profile', label: t('my_profile'), icon: 'card' }] : []),
      // approvers who are not HR still need the page where requests wait for them
      ...(people.enabled && (people.is_employee || people.can_manage) ? [{ to: '/my/leave', label: t('my_leave'), icon: 'calendar' }, { to: '/my/requests', label: t('requests'), icon: 'inbox' }, { to: '/my/assets', label: t('assets'), icon: 'monitor' }] : []),
      ...(people.is_employee && people.payroll ? [{ to: '/my/payslips', label: t('my_payslips'), icon: 'wallet' }] : []),
    ] },
    // Documents to sign: its own group, with what was sent and what is addressed to me
    { id: 'documents', title: t('documents'), items: [
      ...(docs.can_send ? [{ to: '/documents', label: t('doc_all_documents'), icon: 'file-text' }] : []),
      ...myDocs,
    ] },
    { id: 'insights', title: t('nav_insights'), items: [
      { to: '/reports', label: t('reports'), icon: 'reports' },
      ...(survey.can_view ? [{ to: '/surveys', label: t('surveys'), icon: 'survey' }] : []),
      ...(survey.show_my ? [{ to: '/my/surveys', label: t('my_surveys'), icon: 'survey' }] : []),
    ] },
  ]
  const visibleGroups = staffGroups.filter((g) => g.items.length)
  const staffNav = [
    { to: '/admin', label: t('dashboard'), icon: 'dashboard', end: true },
    ...visibleGroups.map((g) => ({ group: g })),
  ]
  const onPage = (i) => (i.end ? pathname === i.to : pathname === i.to || pathname.startsWith(i.to + '/'))
  // The group that holds the current page; a deeper link wins (/monitor/marking over /monitor)
  const activeGroup = visibleGroups.find((g) => g.items.some((i) => i.end && pathname === i.to))?.id
    || visibleGroups.filter((g) => g.items.some(onPage))
      .sort((a, b) => Math.max(...b.items.filter(onPage).map((i) => i.to.length)) - Math.max(...a.items.filter(onPage).map((i) => i.to.length)))[0]?.id
  // Open unless the viewer closed it; the group of the current page is open by default, the others closed
  const isOpen = (id) => (id in openGroups ? openGroups[id] : id === activeGroup)
  const toggleGroup = (id) => setOpenGroups((o) => {
    const next = { ...o, [id]: !(id in o ? o[id] : id === activeGroup) }
    try { localStorage.setItem('signhire_nav_groups', JSON.stringify(next)) } catch { /* private mode */ }
    return next
  })

  const NAV = {
    superadmin: [
      { to: '/super', label: t('companies'), icon: 'companies', end: true },
    ],
    admin: staffNav,
    assessor: staffNav,
    candidate: [
      { to: '/my', label: t('dashboard'), icon: 'dashboard', end: true },
      ...(people.is_employee ? [{ to: '/my/profile', label: t('my_profile'), icon: 'users' }, { to: '/my/leave', label: t('my_leave'), icon: 'calendar' }, { to: '/my/requests', label: t('requests'), icon: 'inbox' }, { to: '/my/assets', label: t('assets'), icon: 'monitor' }, ...(people.payroll ? [{ to: '/my/payslips', label: t('my_payslips'), icon: 'wallet' }] : [])] : []),
      { to: '/my/exams', label: t('my_exams'), icon: 'exams' },
      { to: '/my/appeals', label: t('my_appeals'), icon: 'submissions' },
      ...(psych ? [{ to: '/my/assessments', label: t('assessments'), icon: 'psych' }] : []),
      ...(survey.show_my ? [{ to: '/my/surveys', label: t('surveys'), icon: 'survey' }] : []),
      // Interviews are surfaced on the candidate dashboard (email -> card -> full-screen), not the nav.
      ...myDocs,
      { to: '/my-card', label: t('my_card'), icon: 'card' },
      ...(hasGuide ? [{ to: '/help', label: t('help'), icon: 'help' }] : []),
    ],
    guest: [
      { to: '/guest', label: t('guest_portal'), icon: 'guest', end: true },
      // Live wall appears only when the guest was explicitly granted it
      ...(user.permissions?.view_live === true
        ? [{ to: '/guest/live', label: t('live'), icon: 'live' }]
        : []),
      // Appeals are readable by guests who may view reports
      ...(user.permissions?.view_report === true
        ? [{ to: '/guest/appeals', label: t('appeals'), icon: 'submissions' }]
        : []),
      ...myDocs,
      // Interviews whose panel this guest sits on
      ...(interview.can_view ? [{ to: '/interviews', label: t('interviews'), icon: 'interview' }] : []),
    ],
  }

  const items = NAV[user.role] || []
  const grouped = items.some((i) => i.group)
  const tabbarItems = [...items.filter((i) => !i.group), { to: '/settings', label: t('settings'), icon: 'settings' }]
  const navLink = (i) => (
    <NavLink key={i.to} to={i.to} end={i.end} onClick={() => setNavOpen(false)} title={i.label}
      className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
      <span className="ic"><Icon name={i.icon} size={17} /></span>
      <span className="nav-label">{i.label}</span>
    </NavLink>
  )
  const showTabbar = user.role === 'candidate' || user.role === 'guest'

  return (
    <div className={`shell${navOpen ? ' nav-open' : ''}`}>
      {navOpen && <div className="nav-backdrop" onClick={() => setNavOpen(false)} />}

      <aside className="sidebar">
        <div className="brand">
          {/* A company with its own name or logo shows that; otherwise the Signhire logo */}
          <span className="brand-full">
            {brand?.logo || brand?.name ? (
              <>
                {brand?.logo ? <img className="brand-logo" src={brand.logo} alt="" /> : <Logo markOnly />}
                {brand?.name && <span className="brand-name">{brand.name}</span>}
              </>
            ) : <Logo />}
          </span>
          <span className="brand-mini">
            {brand?.logo ? <img className="brand-logo" src={brand.logo} alt="" /> : <Logo markOnly />}
          </span>
        </div>
        <nav className="nav-items">
          {items.map((i) => (i.group ? (
            <div key={i.group.id} className={`nav-group${isOpen(i.group.id) ? ' open' : ''}${activeGroup === i.group.id ? ' has-active' : ''}`}>
              <button type="button" className="nav-group-head" aria-expanded={isOpen(i.group.id)}
                onClick={() => toggleGroup(i.group.id)}>
                <span>{i.group.title}</span>
                <Icon name="chevron-down" size={15} />
              </button>
              <div className="nav-group-items">{i.group.items.map(navLink)}</div>
            </div>
          ) : navLink(i)))}
          {grouped && <div className="nav-section-end" />}
          <NavLink to="/settings" title={t('settings')} onClick={() => setNavOpen(false)}
            className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <span className="ic"><Icon name="settings" size={17} /></span>
            <span className="nav-label">{t('settings')}</span>
          </NavLink>
        </nav>
      </aside>

      <div className="shell-right">
        {auth.impersonating && (
          <div className="imp-banner">
            <span><Icon name="life-buoy" size={14} /> Support mode: viewing <strong>{user.name || user.email}</strong> as an admin.</span>
            <button onClick={() => { auth.endImpersonation(); navigate('/super') }}>Return to superadmin</button>
          </div>
        )}
        <header className="topbar">
          <button className="hamburger" aria-label="Menu" onClick={() => setNavOpen((o) => !o)}>
            <Icon name="menu" size={20} />
          </button>
          <div className="spacer" />
          {['admin', 'assessor', 'superadmin'].includes(user.role) && <AskAI />}
          {user.role !== 'superadmin' && <NotificationBell />}
          <select
            className="lang-select" value={lang} aria-label={t('language')}
            onChange={(e) => chooseLang(e.target.value)}
          >
            <option value="en">English</option>
            <option value="fr">Français</option>
          </select>
          <button
            className="topbar-btn" title={theme === 'dark' ? t('light_mode') : t('dark_mode')}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
          </button>
          <div className="topbar-user">
            <div className="avatar">{(user.name || user.email)[0]?.toUpperCase()}</div>
            <div className="who-block">
              <span className="who-name">{user.name || user.email}</span>
              <span className="who-role">{user.role === 'candidate' && people.is_employee ? t('role_employee') : user.role}</span>
            </div>
          </div>
          <button className="topbar-btn signout" title={t('sign_out')}
            onClick={() => { auth.logout(); navigate('/login') }}>
            <Icon name="logout" size={17} />
            <span className="signout-label">{t('sign_out')}</span>
          </button>
        </header>

        <main className={`main${showTabbar ? ' has-tabbar' : ''}`}>
          <Outlet />
        </main>
        {['admin', 'assessor', 'candidate'].includes(user.role) && !auth.impersonating && <SurveyPrompt />}
      </div>

      {showTabbar && (
        <nav className="tabbar">
          {tabbarItems.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.end}
              className={({ isActive }) => `tab-item${isActive ? ' active' : ''}`}>
              <span className="ic"><Icon name={i.icon} size={19} /></span>
              <span>{i.label}</span>
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  )
}
