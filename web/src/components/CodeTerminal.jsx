import { useEffect, useRef, useState } from 'react'
import { runProgram, runTests, LANGUAGE_LABEL } from '../lib/codeRunner.js'

// Full-screen terminal for a code question: editor on the left, console and
// tests on the right. "Run" tries the program on any input; "Run tests" runs
// every test, sends the outputs to the server and shows what passed. The
// share of tests passed in the last "Run tests" is the mark.
export default function CodeTerminal({ question, config, code, onCode, onRun, lastResults, locked, onClose }) {
  const [input, setInput] = useState(config.tests?.find((t) => !t.hidden)?.input || '')
  const [console_, setConsole] = useState({ text: '', error: '', ms: null })
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState('')     // '' | 'run' | 'tests'
  const [results, setResults] = useState(lastResults || null)
  const [err, setErr] = useState('')
  const editor = useRef(null)
  const lang = LANGUAGE_LABEL[config.language] || config.language

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); tests() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, busy])

  // Tab inserts two spaces instead of leaving the editor
  const onKeyDown = (e) => {
    if (e.key !== 'Tab') return
    e.preventDefault()
    const el = e.target; const s = el.selectionStart; const en = el.selectionEnd
    const next = code.slice(0, s) + '  ' + code.slice(en)
    onCode(next)
    requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = s + 2 })
  }

  const run = async () => {
    if (busy) return
    setBusy('run'); setErr('')
    try {
      const r = await runProgram({ language: config.language, code, input, setup: config.setup, timeLimitMs: config.time_limit_ms, onStatus: setStatus })
      setConsole({ text: r.output, error: r.error || '', ms: r.ms })
    } catch (e) { setErr(e.message) } finally { setBusy(''); setStatus('') }
  }

  const tests = async () => {
    if (busy || locked) return
    setBusy('tests'); setErr('')
    try {
      const outputs = await runTests({ language: config.language, code, tests: config.tests, setup: config.setup, timeLimitMs: config.time_limit_ms, onStatus: setStatus, onProgress: (t) => setStatus(`Running ${t.name}…`) })
      const r = await onRun(code, outputs)   // graded by the server
      setResults(r)
    } catch (e) { setErr(e.message) } finally { setBusy(''); setStatus('') }
  }

  const lines = code.split('\n').length
  return (
    <div className="ct-wrap" role="dialog" aria-label="Code terminal">
      <header className="ct-head">
        <div className="ct-title">
          <span className="ct-lang">{lang}</span>
          <span className="ct-q">Q{question.position}. {question.prompt}</span>
        </div>
        <div className="ct-actions">
          {results && <span className={`ct-score${results.passed === results.total ? ' ok' : ''}`}>{results.passed}/{results.total} tests passed · {results.score}/{question.marks} marks</span>}
          <button type="button" className="ct-btn ghost" onClick={onClose}>Close ✕</button>
        </div>
      </header>

      <div className="ct-body">
        <section className="ct-editor">
          <div className="ct-gutter" aria-hidden="true">{Array.from({ length: lines }, (_, i) => <span key={i}>{i + 1}</span>)}</div>
          <textarea
            ref={editor} className="ct-code" value={code} spellCheck={false} disabled={locked}
            onChange={(e) => onCode(e.target.value)} onKeyDown={onKeyDown}
            placeholder={config.language === 'sql' ? '-- Write your query here' : config.language === 'python' ? '# Write your program here' : '// Write your program here'}
          />
        </section>

        <aside className="ct-side">
          <div className="ct-panel">
            <div className="ct-panel-head">
              <span>Try it</span>
              <button type="button" className="ct-btn" disabled={!!busy || !code.trim()} onClick={run}>{busy === 'run' ? 'Running…' : '▶ Run'}</button>
            </div>
            {config.language !== 'sql'
              ? <textarea className="ct-input" rows="3" value={input} placeholder="Input your program will read (one line per input())" onChange={(e) => setInput(e.target.value)} />
              : <div className="ct-hint">The query runs on the question's database. Output: one row per line, values separated by commas.</div>}
            <pre className={`ct-console${console_.error ? ' err' : ''}`}>{console_.error ? `${console_.text ? console_.text + '\n' : ''}${console_.error}` : (console_.text || (console_.ms != null ? '(no output)' : 'Output appears here'))}{console_.ms != null && <span className="ct-ms">  {console_.ms} ms</span>}</pre>
          </div>

          <div className="ct-panel ct-tests">
            <div className="ct-panel-head">
              <span>Tests ({config.tests.length})</span>
              <button type="button" className="ct-btn primary" disabled={!!busy || locked || !code.trim()} onClick={tests} title="Ctrl+Enter">{busy === 'tests' ? 'Running…' : 'Run tests'}</button>
            </div>
            <div className="ct-hint">Your mark is the share of tests passed in your last run. Run the tests as often as you like; the last run counts.</div>
            <ul className="ct-testlist">
              {config.tests.map((t) => {
                const r = results?.results?.find((x) => x.index === t.index)
                return (
                  <li key={t.index} className={r ? (r.passed ? 'pass' : 'fail') : ''}>
                    <div className="ct-test-row">
                      <span className="ct-test-mark">{r ? (r.passed ? '✓' : '✕') : '•'}</span>
                      <span className="ct-test-name">{t.name}{t.hidden && <span className="ct-hidden">hidden</span>}</span>
                      {r?.error && <span className="ct-test-err" title={r.error}>error</span>}
                    </div>
                    {!t.hidden && (
                      <div className="ct-test-detail">
                        {t.input && <div><span className="ct-k">input</span><code>{t.input}</code></div>}
                        <div><span className="ct-k">expected</span><code>{t.expected}</code></div>
                        {r && !r.passed && <div><span className="ct-k">yours</span><code>{r.error ? r.error : (r.output || '(no output)')}</code></div>}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
          {(status || err) && <div className={`ct-status${err ? ' err' : ''}`}>{err || status}</div>}
        </aside>
      </div>
      <style>{CSS}</style>
    </div>
  )
}

const CSS = `
.ct-wrap{position:fixed;inset:0;z-index:80;background:#0f1220;color:#e8ebf2;display:flex;flex-direction:column;font-family:inherit}
.ct-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid rgba(255,255,255,.08);background:#141830}
.ct-title{display:flex;align-items:center;gap:10px;min-width:0}
.ct-lang{background:var(--accent,#0055FF);color:#fff;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700;white-space:nowrap}
.ct-q{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:60vw}
.ct-actions{display:flex;align-items:center;gap:10px;white-space:nowrap}
.ct-score{font-size:13px;padding:4px 10px;border-radius:999px;background:rgba(244,63,94,.2);color:#fda4af}
.ct-score.ok{background:rgba(16,185,129,.2);color:#6ee7b7}
.ct-btn{background:rgba(255,255,255,.08);color:#e8ebf2;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:7px 14px;font-size:13px;font-weight:600;cursor:pointer}
.ct-btn:hover:not(:disabled){background:rgba(255,255,255,.14)}
.ct-btn:disabled{opacity:.45;cursor:not-allowed}
.ct-btn.primary{background:var(--accent,#0055FF);border-color:transparent}
.ct-btn.ghost{background:transparent}
.ct-body{flex:1;display:grid;grid-template-columns:minmax(0,3fr) minmax(320px,2fr);min-height:0}
.ct-editor{display:flex;min-height:0;border-right:1px solid rgba(255,255,255,.08)}
.ct-gutter{display:flex;flex-direction:column;align-items:flex-end;padding:14px 8px 14px 12px;color:rgba(232,235,242,.35);font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;user-select:none;overflow:hidden}
.ct-code{flex:1;resize:none;border:0;outline:0;background:transparent;color:#e8ebf2;padding:14px 14px 14px 6px;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:2;white-space:pre;overflow:auto}
.ct-side{display:flex;flex-direction:column;min-height:0;overflow:auto;padding:12px;gap:12px;background:#0b0e1a}
.ct-panel{background:#141830;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:10px 12px}
.ct-panel-head{display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:13px;margin-bottom:8px}
.ct-input{width:100%;background:#0f1220;color:#e8ebf2;border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:8px;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;resize:vertical}
.ct-console{margin:8px 0 0;background:#000;color:#d1fae5;border-radius:8px;padding:10px;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word;min-height:64px;max-height:220px;overflow:auto}
.ct-console.err{color:#fda4af}
.ct-ms{color:rgba(255,255,255,.35)}
.ct-hint{font-size:12px;color:rgba(232,235,242,.6);margin-bottom:8px}
.ct-testlist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.ct-testlist li{border:1px solid rgba(255,255,255,.1);border-radius:8px;padding:8px 10px;background:#0f1220}
.ct-testlist li.pass{border-color:rgba(16,185,129,.5)}
.ct-testlist li.fail{border-color:rgba(244,63,94,.5)}
.ct-test-row{display:flex;align-items:center;gap:8px;font-size:13px}
.ct-test-mark{width:18px;text-align:center;font-weight:700}
li.pass .ct-test-mark{color:#6ee7b7}
li.fail .ct-test-mark{color:#fda4af}
.ct-hidden{margin-left:8px;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:rgba(232,235,242,.5);border:1px solid rgba(255,255,255,.15);border-radius:999px;padding:1px 6px}
.ct-test-err{margin-left:auto;font-size:11px;color:#fda4af}
.ct-test-detail{margin-top:6px;display:flex;flex-direction:column;gap:3px;font-size:12px}
.ct-test-detail code{display:inline-block;white-space:pre-wrap;word-break:break-word;background:rgba(255,255,255,.05);border-radius:6px;padding:3px 6px;color:#e8ebf2}
.ct-k{display:inline-block;width:62px;color:rgba(232,235,242,.5);text-transform:uppercase;font-size:10px;letter-spacing:.06em}
.ct-status{font-size:12px;color:#fcd34d;padding:6px 2px}
.ct-status.err{color:#fda4af}
@media (max-width:820px){.ct-body{grid-template-columns:1fr;grid-template-rows:minmax(220px,1fr) auto}.ct-editor{border-right:0;border-bottom:1px solid rgba(255,255,255,.08)}.ct-q{max-width:40vw}}
`
