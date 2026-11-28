import { useEffect, useState } from 'react'
import { api } from '../../api.js'

// Superadmin -> Email: is sending set up and with which account, a test email,
// and the latest emails with whether they went out. The account and its
// password live in the server's settings file (api/.env), never on this page.
const STATE = { sent: ['green', 'Sent'], failed: ['red', 'Failed'], queued: ['gray', 'Stored only'] }
const when = (d) => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

export default function Email({ setError }) {
  const [d, setD] = useState(null)
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const load = () => api('/super/mail').then(setD).catch((e) => setError(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const test = async (e) => {
    e.preventDefault(); setBusy(true); setResult(null); setError('')
    try { setResult(await api.post('/super/mail/test', { to })); load() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  const resend = async (m) => {
    setError('')
    try { const r = await api.post(`/super/mail/${m.id}/resend`, {}); if (!r.delivered) setError(r.error || 'The email could not be sent'); load() } catch (err) { setError(err.message) }
  }
  if (!d) return <div className="dim">Loading…</div>
  const local = /localhost|127\.0\.0\.1/.test(d.app_url)
  return (
    <>
      <div className="em-grid">
        <div className="card">
          <div className="em-state"><span className={`em-dot ${d.configured ? 'on' : 'off'}`} />{d.configured ? 'Email sending is set up' : 'Email sending is not set up'}</div>
          {d.configured ? (
            <div className="em-kv">
              <span>Mail server</span><strong>{d.host}:{d.port}{d.secure ? ' (secure)' : ''}</strong>
              <span>Account</span><strong>{d.user || 'none'}</strong>
              <span>Password</span><strong>{d.has_password ? 'Set (not shown)' : 'Missing'}</strong>
              <span>Sent as</span><strong>{d.from}</strong>
              <span>Links point to</span><strong>{d.app_url}</strong>
            </div>
          ) : (
            <>
              <div className="small dim">Every email is still written and kept below, but nothing leaves the server. To send with a Gmail or Google Workspace account:</div>
              <ol className="em-steps">
                <li>On that Google account, turn on <strong>2-Step Verification</strong>.</li>
                <li>Create an <strong>App password</strong> (Google Account → Security → App passwords). It is 16 letters.</li>
                <li>In the server's settings file <code>api/.env</code>, set <code>SMTP_HOST=smtp.gmail.com</code>, <code>SMTP_PORT=465</code>, <code>SMTP_SECURE=true</code>, <code>SMTP_USER</code> (the full address), <code>SMTP_PASS</code> (the App password) and <code>SMTP_FROM</code> (the same address).</li>
                <li>Restart the API, come back here and send a test.</li>
              </ol>
            </>
          )}
          {d.configured && local && <div className="muted-note" style={{ marginTop: 12 }}>Links in emails point to this computer ({d.app_url}). On the real server, set APP_URL to its public address.</div>}
        </div>
        <div className="card">
          <h2 style={{ marginTop: 0, marginBottom: 4 }}>Send a test email</h2>
          <div className="small dim" style={{ marginBottom: 10 }}>Signs in to the mail server and sends one short email, so you know candidates will receive theirs.</div>
          <form className="row" style={{ gap: 8 }} onSubmit={test}>
            <input type="email" required placeholder="Where to send the test" value={to} onChange={(e) => setTo(e.target.value)} />
            <button className="btn" disabled={busy || !d.configured}>{busy ? 'Sending…' : 'Send test'}</button>
          </form>
          {result && <div className={`em-result ${result.delivered ? 'ok' : 'bad'}`}>{result.delivered ? `Sent. Check the inbox of ${to} (and its spam folder).` : result.error || 'The test could not be sent.'}</div>}
          <div className="row" style={{ gap: 18, marginTop: 14 }}>
            {['sent', 'failed', 'queued'].map((k) => <div key={k}><div className="small dim">{STATE[k][1]}, last 7 days</div><strong style={{ fontSize: 20 }}>{d.week[k] || 0}</strong></div>)}
          </div>
        </div>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="table" style={{ width: '100%' }}>
          <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Organisation</th><th>Status</th><th /></tr></thead>
          <tbody>
            {d.recent.map((m) => (
              <tr key={m.id}>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>{when(m.created_at)}</td>
                <td className="small">{m.to_email}</td>
                <td className="small">{m.subject}{m.error && <div style={{ color: 'var(--error)' }}>{m.error}</div>}</td>
                <td className="small dim">{m.company || 'Signhire'}</td>
                <td><span className={`badge ${STATE[m.status]?.[0] || 'gray'}`}>{STATE[m.status]?.[1] || m.status}</span></td>
                <td style={{ textAlign: 'right' }}>{m.status !== 'sent' && d.configured && <button className="btn ghost sm" onClick={() => resend(m)}>Send now</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {d.recent.length === 0 && <div className="small dim" style={{ padding: 16 }}>No email yet.</div>}
      </div>
    </>
  )
}
