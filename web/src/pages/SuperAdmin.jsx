import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Overview from './super/Overview.jsx'
import Surveys from './surveys/Surveys.jsx'
import Psychometric from './psychometric/Psychometric.jsx'
import AIBilling from './super/AIBilling.jsx'
import Companies from './super/Companies.jsx'
import Users from './super/Users.jsx'
import Deleted from './super/Deleted.jsx'
import Rescue from './super/Rescue.jsx'
import Audit from './super/Audit.jsx'
import Broadcast from './super/Broadcast.jsx'
import Superadmins from './super/Superadmins.jsx'
import Email from './super/Email.jsx'

const TABS = ['Overview', 'Companies', 'Users', 'AI billing', 'Psychometric assessments', 'Surveys', 'Deleted', 'Rescue', 'Audit', 'Broadcast', 'Email', 'Superadmins']

export default function SuperAdmin() {
  const [params] = useSearchParams()
  const [tab, setTab] = useState(TABS.includes(params.get('tab')) ? params.get('tab') : 'Overview')
  const [notice, setNotice] = useState(null)
  const [error, setError] = useState('')

  const flash = (m) => { setNotice(m); setError(''); setTimeout(() => setNotice(null), 6000) }

  return (
    <>
      <div className="page-head"><h1>Platform administration</h1></div>
      <div className="tabs">
        {TABS.map((t) => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>)}
      </div>
      {notice && <div className="card" style={{ marginBottom: 12, borderColor: 'var(--success)' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="small">{notice}</span>
          <button className="btn ghost sm" onClick={() => setNotice(null)}>✕</button>
        </div></div>}
      {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

      {tab === 'Overview' && <Overview />}
      {tab === 'Companies' && <Companies flash={flash} setError={setError} />}
      {tab === 'Users' && <Users flash={flash} setError={setError} />}
      {tab === 'AI billing' && <AIBilling flash={flash} setError={setError} />}
      {tab === 'Surveys' && <Surveys platform />}
      {tab === 'Psychometric assessments' && <Psychometric platform />}
      {tab === 'Deleted' && <Deleted flash={flash} setError={setError} />}
      {tab === 'Rescue' && <Rescue flash={flash} setError={setError} />}
      {tab === 'Audit' && <Audit />}
      {tab === 'Broadcast' && <Broadcast flash={flash} setError={setError} />}
      {tab === 'Email' && <Email flash={flash} setError={setError} />}
      {tab === 'Superadmins' && <Superadmins flash={flash} setError={setError} />}
    </>
  )
}
