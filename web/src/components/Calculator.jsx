import { useState } from 'react'
import { useI18n } from '../i18n.jsx'

// In-exam scientific calculator. Expressions are validated against a strict
// token whitelist before evaluation, so Function() can only ever see numbers,
// operators, and the functions below.

// --- In-exam scientific calculator ---
// Expressions are validated against a strict token whitelist before evaluation,
// so Function() can only ever see numbers, operators, and the functions below.
const FN_TOKENS = ['asin(', 'acos(', 'atan(', 'sin(', 'cos(', 'tan(', 'ln(', 'log(', '√(']
const CALC_TOKEN_RE = /^(asin\(|acos\(|atan\(|sin\(|cos\(|tan\(|ln\(|log\(|√\(|\d+\.?\d*|\.\d+|π|e|[+\-*/().%^!])+$/

const factorial = (n) => {
  if (!Number.isInteger(n) || n < 0 || n > 170) return NaN
  let r = 1
  for (let i = 2; i <= n; i++) r *= i
  return r
}

// Wrap every "!" target — a number, constant, or parenthesised group
// (including its function, e.g. sin(x)!) — in fact()
function resolveFactorials(s) {
  let i
  while ((i = s.indexOf('!')) !== -1) {
    let start = i - 1
    if (s[start] === ')') {
      let depth = 0
      for (; start >= 0; start--) {
        if (s[start] === ')') depth++
        if (s[start] === '(') { depth--; if (!depth) break }
      }
      const fn = start >= 0 && FN_TOKENS.find((t) => s.slice(0, start + 1).endsWith(t))
      if (fn) start -= fn.length - 1
    } else {
      while (start >= 0 && /[\d.πe]/.test(s[start])) start--
      start++
    }
    if (start < 0 || start === i) return null
    s = s.slice(0, start) + 'fact(' + s.slice(start, i) + ')' + s.slice(i + 1)
  }
  return s
}

function calcEvaluate(expr, deg) {
  if (!expr || !CALC_TOKEN_RE.test(expr)) return null
  let s = resolveFactorials(expr)
  if (s == null) return 'Error'
  s = s
    .replace(/([0-9πe)])(?=[πe√(a-z])/g, '$1*') // implicit multiplication: 2π, 3sin(, )( …
    .replaceAll('√(', 'sqrt(')
    .replaceAll('^', '**')
    .replaceAll('π', '(PI)')
    .replaceAll('e', '(E)')
  const toRad = (x) => (deg ? x * Math.PI / 180 : x)
  const fromRad = (x) => (deg ? x * 180 / Math.PI : x)
  try {
    const v = Function('sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'ln', 'log', 'sqrt', 'fact', 'PI', 'E',
      `"use strict"; return (${s})`)(
      (x) => Math.sin(toRad(x)), (x) => Math.cos(toRad(x)), (x) => Math.tan(toRad(x)),
      (x) => fromRad(Math.asin(x)), (x) => fromRad(Math.acos(x)), (x) => fromRad(Math.atan(x)),
      Math.log, Math.log10, Math.sqrt, factorial, Math.PI, Math.E,
    )
    return Number.isFinite(v) ? String(Math.round(v * 1e10) / 1e10) : 'Error'
  } catch { return 'Error' }
}

export default function Calculator({ onClose }) {
  const { t } = useI18n()
  const [expr, setExpr] = useState('')
  const [result, setResult] = useState(null)
  const [deg, setDeg] = useState(true)
  const press = (k) => {
    if (k === 'C') { setExpr(''); setResult(null); return }
    if (k === '⌫') {
      setExpr((e) => {
        const fn = FN_TOKENS.find((t) => e.endsWith(t))
        return fn ? e.slice(0, -fn.length) : e.slice(0, -1)
      })
      return
    }
    if (k === '=') { setResult(calcEvaluate(expr, deg)); return }
    setResult(null)
    setExpr((e) => e + k)
  }
  const sci = [
    { l: 'sin', k: 'sin(' }, { l: 'cos', k: 'cos(' }, { l: 'tan', k: 'tan(' }, { l: deg ? 'DEG' : 'RAD', k: 'mode' },
    { l: 'sin⁻¹', k: 'asin(' }, { l: 'cos⁻¹', k: 'acos(' }, { l: 'tan⁻¹', k: 'atan(' }, { l: 'xʸ', k: '^' },
    { l: 'ln', k: 'ln(' }, { l: 'log', k: 'log(' }, { l: '√', k: '√(' }, { l: 'x!', k: '!' },
    { l: 'π', k: 'π' }, { l: 'e', k: 'e' }, { l: 'x²', k: '^2' }, { l: '%', k: '%' },
  ]
  const keys = ['7', '8', '9', '/', '4', '5', '6', '*', '1', '2', '3', '-', '0', '.', '(', ')', 'C', '⌫', '=', '+']
  return (
    <div className="card calc">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <span className="stat-label">{t('calculator')} · {deg ? t('degrees') : t('radians')}</span>
        <button className="btn ghost sm" onClick={onClose}>✕</button>
      </div>
      <div className="calc-display">{result ?? expr ?? ''}{!expr && !result ? '0' : ''}</div>
      <div className="calc-grid" style={{ marginBottom: 6 }}>
        {sci.map((b) => (
          <button key={b.l} className="op fn" onClick={() => (b.k === 'mode' ? setDeg((d) => !d) : press(b.k))}>{b.l}</button>
        ))}
      </div>
      <div className="calc-grid">
        {keys.map((k) => (
          <button key={k} className={/[0-9.]/.test(k) ? '' : 'op'} onClick={() => press(k)}>{k}</button>
        ))}
      </div>
    </div>
  )
}
