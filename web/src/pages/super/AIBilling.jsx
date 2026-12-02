import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth, downloadFile, fileToDataUrl } from '../../api.js'
import { useConfirm } from '../../components/Confirm.jsx'
import SearchSelect from '../../components/SearchSelect.jsx'
import Icon from '../../components/icons.jsx'

// ---------------- AI billing ----------------
// The gate to go through before adding credits: what is configured, does
// the key work, what has been spent, what is the budget, what do calls cost.
const usd = (n) => (n == null ? '…' : `$${Number(n).toFixed(n < 1 ? 4 : 2)}`)
const FEATURE_LABEL = { ask: 'Ask AI', marking: 'Marking suggestions', exam_draft: 'AI exam drafting', talent_draft: 'Psychometric assessment drafting', talent_report: 'Psychometric assessment reports', test: 'Connection tests' }

export default function AIBilling({ flash, setError }) {
  const [d, setD] = useState(null)
  const [test, setTest] = useState(null)   // {running} | result
  const [budget, setBudget] = useState('')
  const [prices, setPrices] = useState({})
  const [saving, setSaving] = useState(false)

  const load = () => api('/super/ai/billing').then((r) => {
    setD(r); setBudget(r.settings.monthly_budget_usd ?? '')
    const p = {}
    for (const m of r.price_models) p[m] = r.settings.prices[m] ? { in: r.settings.prices[m].in, out: r.settings.prices[m].out } : { in: '', out: '' }
    setPrices(p)
  }).catch((e) => setError(e.message))
  useEffect(() => { load() }, [])

  async function runTest() {
    setTest({ running: true })
    try { setTest(await api.post('/super/ai/test')); load() } catch (e) { setTest({ ok: false, error: e.message }) }
  }
  async function save() {
    setSaving(true); setError('')
    try {
      const clean = {}
      for (const [m, p] of Object.entries(prices)) clean[m] = p.in === '' || p.out === '' ? null : { in: Number(p.in), out: Number(p.out) }
      await api.put('/super/ai/settings', { monthly_budget_usd: budget === '' ? null : Number(budget), prices: clean })
      flash('AI billing settings saved.'); load()
    } catch (e) { setError(e.message) } finally { setSaving(false) }
  }

  if (!d) return <div className="dim">Loading…</div>
  const pct = d.settings.monthly_budget_usd ? Math.min(100, (d.spend.month_usd / d.settings.monthly_budget_usd) * 100) : 0
  const maxDaily = Math.max(0.0001, ...d.daily.map((x) => x.usd))

  return (
    <>
      <div className="grid grid-3" style={{ marginBottom: 14 }}>
        <div className="card">
          <div className="stat-label">1. Provider and key</div>
          <div style={{ margin: '8px 0 4px' }}><strong style={{ textTransform: 'capitalize' }}>{d.provider}</strong>
            {d.key.configured ? <span className="badge green" style={{ marginLeft: 8 }}>key …{d.key.last4}</span> : <span className="badge red" style={{ marginLeft: 8 }}>no key</span>}</div>
          <div className="small dim">Drafting and reports: <span className="mono">{d.models.draft}</span></div>
          <div className="small dim">Marking: <span className="mono">{d.models.mark}</span></div>
          <div className="small dim">Ask AI: <span className="mono">{d.models.ask}</span></div>
          <div className="small dim" style={{ marginTop: 6 }}>Changed in the server .env (AI_PROVIDER, AI_MODEL, AI_MARK_MODEL, AI_ASK_MODEL).</div>
        </div>
        <div className="card">
          <div className="stat-label">2. Connection test</div>
          <div className="small dim" style={{ margin: '8px 0' }}>One tiny request on the Ask AI model. Tells you whether the key is valid and the account has credits.</div>
          <button className="btn sm" disabled={test?.running} onClick={runTest}>{test?.running ? 'Testing…' : 'Test connection'}</button>
          {test && !test.running && (
            <div style={{ marginTop: 8 }}>
              {test.ok
                ? <span className="badge green">OK · {test.model} · {test.latency_ms} ms</span>
                : <span className="badge red" style={{ whiteSpace: 'normal' }}>{test.error}</span>}
            </div>
          )}
        </div>
        <div className="card">
          <div className="stat-label">3. Add credits</div>
          <div className="small dim" style={{ margin: '8px 0' }}>Credits are bought on the provider's own billing page, with the provider account, not inside Signhire.</div>
          <a className="btn ghost sm" href={d.add_credits_url} target="_blank" rel="noreferrer">Open {d.provider} billing <Icon name="external-link" size={14} /></a>
          <div className="small dim" style={{ marginTop: 8 }}>After adding credits, run the connection test again.</div>
        </div>
      </div>

      <div className="grid grid-2" style={{ marginBottom: 14 }}>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="stat-label">4. Spend this month (estimated)</div>
            {d.budget_reached && <span className="badge red">budget reached, AI paused</span>}
          </div>
          <div className="stat-value">{usd(d.spend.month_usd)}</div>
          <div className="small dim">{d.spend.month_calls} calls · {(d.spend.month_input_tokens / 1000).toFixed(0)}k in / {(d.spend.month_output_tokens / 1000).toFixed(0)}k out tokens · today {usd(d.spend.today_usd)} ({d.spend.today_calls} calls)</div>
          {d.spend.month_unpriced_calls > 0 && <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>{d.spend.month_unpriced_calls} call(s) used a model with no price set, so the estimate is incomplete. Set the prices below.</div>}
          <div className="field" style={{ marginTop: 12 }}>
            <label>Monthly budget (USD). When the estimate reaches it, every AI feature pauses until you raise it. Empty = no limit.</label>
            <div className="row">
              <input type="number" min="0" step="1" style={{ width: 160 }} value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="no limit" />
              <button className="btn sm" disabled={saving} onClick={save}>Save</button>
            </div>
          </div>
          {d.settings.monthly_budget_usd && (
            <div className="psych-progress-bar"><div style={{ width: `${pct}%`, background: pct >= 100 ? 'var(--error)' : pct >= 80 ? 'var(--warn)' : 'var(--accent)' }} /></div>
          )}
        </div>
        <div className="card">
          <div className="stat-label">Last 30 days</div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 90, marginTop: 10 }}>
            {d.daily.length === 0 && <div className="muted-note">No AI calls yet.</div>}
            {d.daily.map((x) => (
              <div key={x.day} title={`${new Date(x.day).toLocaleDateString()}: ${usd(x.usd)} · ${x.calls} calls`}
                style={{ flex: 1, background: 'var(--accent)', opacity: 0.8, height: `${Math.max(4, (x.usd / maxDaily) * 100)}%`, borderRadius: 3 }} />
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-2" style={{ marginBottom: 14 }}>
        <div className="card">
          <div className="stat-label" style={{ marginBottom: 8 }}>By organization (this month)</div>
          {d.by_company.length === 0 && <div className="muted-note">No usage yet.</div>}
          {d.by_company.map((c) => (
            <div className="list-item small" key={c.id ?? 'p'}><span>{c.name}</span><span className="mono">{usd(c.usd)} · {c.calls} calls</span></div>
          ))}
        </div>
        <div className="card">
          <div className="stat-label" style={{ marginBottom: 8 }}>By feature (this month)</div>
          {d.by_feature.length === 0 && <div className="muted-note">No usage yet.</div>}
          {d.by_feature.map((f, i) => (
            <div className="list-item small" key={i}><span>{FEATURE_LABEL[f.feature] || f.feature} <span className="dim mono">{f.model}</span></span><span className="mono">{usd(f.usd)} · {f.calls}</span></div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="stat-label">5. Prices per million tokens (USD)</div>
        <div className="small dim" style={{ margin: '6px 0 10px' }}>Used only to estimate spend. OpenAI values are prefilled from their model pages; fill in any model that shows empty. Check the provider's pricing page when models change.</div>
        <table>
          <thead><tr><th>Model</th><th>Input</th><th>Output</th></tr></thead>
          <tbody>
            {Object.keys(prices).sort().map((m) => (
              <tr key={m}>
                <td className="mono small">{m}</td>
                <td><input type="number" min="0" step="0.01" style={{ width: 110 }} value={prices[m].in} onChange={(e) => setPrices({ ...prices, [m]: { ...prices[m], in: e.target.value } })} /></td>
                <td><input type="number" min="0" step="0.01" style={{ width: 110 }} value={prices[m].out} onChange={(e) => setPrices({ ...prices, [m]: { ...prices[m], out: e.target.value } })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
          <button className="btn sm" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save prices and budget'}</button>
        </div>
      </div>
    </>
  )
}
