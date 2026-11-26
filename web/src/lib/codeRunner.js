// Runs a candidate's program in the browser, one test at a time, and returns
// what it printed. Nothing is sent anywhere to execute:
//   javascript  a throw-away Web Worker per run (terminated on timeout)
//   python      Pyodide (CPython compiled to WebAssembly) in a Web Worker,
//               loaded once from our own /pyodide/ folder
//   sql         sql.js (SQLite in WebAssembly) on the main thread, a fresh
//               database per test built from the question's setup script
// A test is { index, input }. The result is { index, output, error, ms }.

const ORIGIN = typeof window !== 'undefined' ? window.location.origin : '';

// ---------- JavaScript ----------
const JS_WORKER = `
self.onmessage = (e) => {
  const { code, input } = e.data;
  const lines = String(input || '').split(/\\r?\\n/);
  const out = [];
  const fmt = (a) => a.map((x) => (typeof x === 'object' && x !== null ? (() => { try { return JSON.stringify(x) } catch { return String(x) } })() : String(x))).join(' ');
  const print = (...a) => { out.push(fmt(a)); };
  self.input = () => (lines.length ? lines.shift() : '');
  self.readline = self.input;
  self.print = print;
  self.console = { log: print, info: print, warn: print, error: print, debug: print };
  try {
    (new Function(code))();
    self.postMessage({ ok: true, output: out.join('\\n') });
  } catch (err) {
    self.postMessage({ ok: false, output: out.join('\\n'), error: String((err && err.stack) || err).split('\\n').slice(0, 3).join('\\n') });
  }
};`;

function runInWorker(source, message, timeoutMs) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
    const w = new Worker(url);
    const done = (r) => { clearTimeout(timer); w.terminate(); URL.revokeObjectURL(url); resolve(r); };
    const timer = setTimeout(() => done({ ok: false, output: '', error: `Time limit exceeded (${Math.round(timeoutMs / 1000)} s)` }), timeoutMs);
    w.onmessage = (e) => done(e.data);
    w.onerror = (e) => done({ ok: false, output: '', error: String(e.message || 'Error') });
    w.postMessage(message);
  });
}

// ---------- Python (Pyodide in a worker, kept alive between tests) ----------
const PY_WORKER = `
importScripts(ORIGIN + '/pyodide/pyodide.js');
const ready = loadPyodide({ indexURL: ORIGIN + '/pyodide/' });
const RUNNER = \`
import sys, io, traceback
def __run(code, data):
    sys.stdin = io.StringIO(data)
    out = io.StringIO(); old_out, old_err = sys.stdout, sys.stderr
    sys.stdout = out; sys.stderr = out
    err = ''
    try:
        exec(compile(code, '<your code>', 'exec'), {'__name__': '__main__'})
    except SystemExit:
        pass
    except BaseException as e:
        tb = traceback.extract_tb(e.__traceback__)
        where = ''
        for fr in reversed(tb):
            if fr.filename == '<your code>':
                where = ' (line %d)' % fr.lineno
                break
        err = ''.join(traceback.format_exception_only(type(e), e)).strip() + where
    finally:
        sys.stdout, sys.stderr = old_out, old_err
    return [out.getvalue(), err]
\`;
let runner = null;
self.onmessage = async (e) => {
  const { id, code, input } = e.data;
  try {
    const py = await ready;
    if (!runner) { py.runPython(RUNNER); runner = py.globals.get('__run'); }
    const r = runner(code, String(input || '')).toJs();
    self.postMessage({ id, ok: !r[1], output: r[0], error: r[1] || null });
  } catch (err) {
    self.postMessage({ id, ok: false, output: '', error: String(err && err.message || err).slice(0, 1000) });
  }
};
// "ready" only once Python itself is loaded, so the per-test time limit never includes the download
ready.then((py) => { py.runPython(RUNNER); runner = py.globals.get('__run'); self.postMessage({ id: 'ready' }); })
  .catch((err) => self.postMessage({ id: 'ready', error: String(err && err.message || err) }));`;

let pyWorker = null;
let pyReady = null;
function getPyWorker(onStatus) {
  if (pyWorker) return pyReady;
  onStatus?.('Loading the Python runtime (about 12 MB, once)…');
  const url = URL.createObjectURL(new Blob([PY_WORKER.replace(/ORIGIN/g, JSON.stringify(ORIGIN))], { type: 'application/javascript' }));
  pyWorker = new Worker(url);
  pyReady = new Promise((resolve, reject) => {
    const onMsg = (e) => {
      if (e.data?.id !== 'ready') return;
      pyWorker.removeEventListener('message', onMsg);
      if (e.data.error) { pyWorker.terminate(); pyWorker = null; pyReady = null; reject(new Error('Python runtime failed to load: ' + e.data.error)); }
      else resolve(pyWorker);
    };
    pyWorker.addEventListener('message', onMsg);
    pyWorker.onerror = (e) => { reject(new Error('Python runtime failed to load: ' + (e.message || ''))); pyWorker = null; pyReady = null; };
  });
  return pyReady;
}
let pySeq = 0;
async function runPython(code, input, timeoutMs, onStatus) {
  const w = await getPyWorker(onStatus);
  onStatus?.('');
  const id = ++pySeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      // An infinite loop can only be stopped by killing the worker; the next run reloads it
      w.removeEventListener('message', onMsg); w.terminate(); pyWorker = null; pyReady = null;
      resolve({ ok: false, output: '', error: `Time limit exceeded (${Math.round(timeoutMs / 1000)} s)` });
    }, timeoutMs);
    const onMsg = (e) => { if (e.data?.id !== id) return; clearTimeout(timer); w.removeEventListener('message', onMsg); resolve(e.data); };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, code, input });
  });
}

// ---------- SQL (sql.js) ----------
let sqlReady = null;
async function getSql(onStatus) {
  if (!sqlReady) {
    onStatus?.('Loading the SQL engine…');
    // The bundled build asks for its own .wasm by name; serve whichever we copied
    sqlReady = import('sql.js').then((m) => (m.default || m)({ locateFile: (f) => `${ORIGIN}/sqljs/${/browser/.test(f) ? 'sql-wasm-browser.wasm' : 'sql-wasm.wasm'}` }));
  }
  const SQL = await sqlReady;
  onStatus?.('');
  return SQL;
}
const cell = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : String(v));
async function runSql(code, setup, input, onStatus) {
  const SQL = await getSql(onStatus);
  const db = new SQL.Database();
  try {
    if (setup && setup.trim()) db.exec(setup);
    if (input && input.trim()) db.exec(input); // per-test extra rows
    const res = db.exec(code);
    const last = res[res.length - 1];
    const output = last ? last.values.map((row) => row.map(cell).join(',')).join('\n') : '';
    return { ok: true, output, error: null, columns: last?.columns || [] };
  } catch (err) {
    return { ok: false, output: '', error: String(err && err.message || err) };
  } finally { db.close(); }
}

// ---------- public API ----------
export async function runProgram({ language, code, input = '', setup = '', timeLimitMs = 3000, onStatus }) {
  const t0 = performance.now();
  let r;
  if (language === 'javascript') r = await runInWorker(JS_WORKER, { code, input }, timeLimitMs);
  else if (language === 'python') r = await runPython(code, input, timeLimitMs, onStatus);
  else if (language === 'sql') r = await runSql(code, setup, input, onStatus);
  else r = { ok: false, output: '', error: `Unsupported language: ${language}` };
  return { ...r, ms: Math.round(performance.now() - t0) };
}

export async function runTests({ language, code, tests, setup, timeLimitMs, onStatus, onProgress }) {
  const outputs = [];
  for (const t of tests) {
    onProgress?.(t);
    const r = await runProgram({ language, code, input: t.input, setup, timeLimitMs, onStatus });
    outputs.push({ index: t.index, output: r.output, error: r.error, ms: r.ms });
  }
  return outputs;
}

export const LANGUAGE_LABEL = { python: 'Python 3', javascript: 'JavaScript', sql: 'SQL (SQLite)' };
