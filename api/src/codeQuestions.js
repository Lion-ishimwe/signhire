// Code questions: the candidate writes a program in the browser terminal, the
// browser runs it against the question's tests (Python via Pyodide, JavaScript
// in a worker, SQL via sql.js — nothing runs on the server) and sends the
// outputs back. The server keeps the expected outputs of hidden tests to
// itself, compares, stores the code and the results, and turns tests passed
// into the mark.
export const LANGUAGES = ['python', 'javascript', 'sql'];
const MAX_TESTS = 20;
const MAX_TEXT = 20000;

// Validate and trim a code_config coming from the item bank editor
export function cleanCodeConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const language = LANGUAGES.includes(raw.language) ? raw.language : 'python';
  const str = (v, max = MAX_TEXT) => String(v ?? '').replace(/\r\n?/g, '\n').slice(0, max);
  const tests = (Array.isArray(raw.tests) ? raw.tests : []).slice(0, MAX_TESTS).map((t, i) => ({
    name: str(t?.name, 80).trim() || `Test ${i + 1}`,
    input: str(t?.input, 5000),
    expected: str(t?.expected, 5000),
    hidden: !!t?.hidden,
  })).filter((t) => t.expected.trim().length > 0 || t.input.trim().length > 0);
  const limit = Number(raw.time_limit_ms);
  return {
    language,
    starter: str(raw.starter),
    setup: language === 'sql' ? str(raw.setup) : '',
    tests,
    time_limit_ms: Number.isFinite(limit) && limit >= 500 && limit <= 20000 ? Math.round(limit) : 3000,
  };
}

export const parseCodeConfig = (v) => {
  if (!v) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
};

// What the candidate's browser needs to run the tests: every test's input
// (the program must run on it) but the expected output of visible tests only.
export function publicCodeConfig(cfg) {
  const c = parseCodeConfig(cfg);
  if (!c) return null;
  return {
    language: c.language, starter: c.starter || '', setup: c.setup || '', time_limit_ms: c.time_limit_ms || 3000,
    tests: (c.tests || []).map((t, index) => ({ index, name: t.name, hidden: !!t.hidden, input: t.input, ...(t.hidden ? {} : { expected: t.expected }) })),
  };
}

// Outputs compare line by line, ignoring trailing spaces and trailing blank lines
export const normalizeOutput = (s) => String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '').trim();

// Compare the browser's outputs with the expected ones; returns the stored result
export function gradeRun(cfg, outputs, marks) {
  const c = parseCodeConfig(cfg);
  const tests = c?.tests || [];
  const byIndex = new Map((Array.isArray(outputs) ? outputs : []).map((o) => [Number(o?.index), o]));
  const results = tests.map((t, index) => {
    const o = byIndex.get(index);
    const error = o?.error ? String(o.error).slice(0, 1000) : null;
    const passed = !!o && !error && normalizeOutput(o.output) === normalizeOutput(t.expected);
    return { index, name: t.name, hidden: !!t.hidden, passed, error, ...(t.hidden ? {} : { output: String(o?.output ?? '').slice(0, 4000) }) };
  });
  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  const score = total ? Math.round((Number(marks) || 0) * passed / total) : 0;
  return { passed, total, score, ran_at: new Date().toISOString(), results };
}

// Mark from stored results (used when an attempt is finalized)
export function scoreFromResults(codeResults, marks) {
  const r = parseCodeConfig(codeResults);
  if (!r || !r.total) return 0;
  return Math.round((Number(marks) || 0) * (r.passed || 0) / r.total);
}
