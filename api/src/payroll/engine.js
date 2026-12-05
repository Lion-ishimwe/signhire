// Payroll: the calculation. Pure functions, no database: the same pay and the
// same rules always give the same payslip, so a result can be checked by hand
// and tested against real payslips (see test/e2e/payroll.mjs).
//
// A month of pay is worked out in this order:
//   gross        basic salary + cash allowances
//   PAYE         the tax brackets applied to the gross
//   contributions  each a percentage of its own base, for the employee and for the employer
//   CBHI         a percentage of what is left after PAYE and the other employee contributions
//   net salary   gross - PAYE - employee contributions
//   net pay      net salary - other deductions (an advance, a loan) + reimbursements
//
// Every amount is rounded to a whole franc as it is computed, and the totals
// are sums of the rounded amounts: a payslip always adds up exactly.
//
// The rates are not fixed here: they are the organisation's rule set for the
// month being paid (Settings, Payroll), because the law changes them over time.

// What a contribution is a percentage of
export const BASES = ['gross', 'gross_less_transport', 'basic', 'net'];
// The contributions, in the order they appear on a payslip. `net` (what is left after the others) is for CBHI only.
export const CONTRIBUTIONS = ['pension', 'occupational', 'maternity', 'rama', 'mmi', 'cbhi'];
export const KINDS = ['allowance', 'deduction', 'reimbursement'];

// Rwanda, as applied from January 2025. An organisation changes these under Settings, Payroll.
export const DEFAULT_RULES = {
  paye: { enabled: true, brackets: [{ up_to: 60000, rate: 0 }, { up_to: 100000, rate: 10 }, { up_to: 200000, rate: 20 }, { up_to: null, rate: 30 }] },
  pension: { enabled: true, employee: 6, employer: 6, base: 'gross' },
  occupational: { enabled: true, employee: 0, employer: 2, base: 'gross' },
  maternity: { enabled: true, employee: 0.3, employer: 0.3, base: 'gross_less_transport' },
  rama: { enabled: false, employee: 7.5, employer: 7.5, base: 'basic' },
  mmi: { enabled: false, employee: 3.75, employer: 11.25, base: 'basic' },
  cbhi: { enabled: true, employee: 0.5, employer: 0, base: 'net' },
};
export const DEFAULT_EFFECTIVE = '2025-01-01';

const fail = (message) => Object.assign(new Error(message), { status: 400 });
const franc = (n) => Math.round(n + 1e-9);
const pct = (base, rate) => franc((base * rate) / 100);
// a rate: 0 to 100, at most three decimals
function rate(v, what) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < 0 || n > 100) throw fail(`${what}: a rate is a percentage from 0 to 100`);
  return Math.round(n * 1000) / 1000;
}
// an amount of money: zero or more, to the cent, with spaces or commas as written by hand ("1,250,000")
export function money(v, what = 'The amount') {
  if (v == null || String(v).trim() === '') return 0;
  const n = Number(String(v).replace(/[\s,]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 1e12) throw fail(`${what} must be a number of zero or more`);
  return Math.round(n * 100) / 100;
}

// A rule set as it is stored: only known fields, checked. Missing parts take the default.
export function cleanRules(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  const p = src.paye && typeof src.paye === 'object' ? src.paye : DEFAULT_RULES.paye;
  const given = Array.isArray(p.brackets) && p.brackets.length ? p.brackets : DEFAULT_RULES.paye.brackets;
  if (given.length > 8) throw fail('PAYE: at most 8 brackets');
  let last = 0;
  const brackets = given.map((b, i) => {
    const end = i === given.length - 1;
    const upTo = b?.up_to == null || String(b.up_to).trim() === '' ? null : money(b.up_to, 'PAYE: the end of a bracket');
    if (end && upTo != null) throw fail('PAYE: the last bracket has no end, it covers everything above the one before');
    if (!end && (upTo == null || upTo <= last)) throw fail('PAYE: each bracket must end higher than the one before');
    if (upTo != null) last = upTo;
    return { up_to: upTo, rate: rate(b?.rate, 'PAYE') };
  });
  out.paye = { enabled: p.enabled !== false, brackets };
  for (const key of CONTRIBUTIONS) {
    const d = DEFAULT_RULES[key];
    const c = src[key] && typeof src[key] === 'object' ? src[key] : d;
    const base = BASES.includes(c.base) ? c.base : d.base;
    if (base === 'net' && key !== 'cbhi') throw fail('Only CBHI is worked out on what is left after the other deductions');
    out[key] = { enabled: c.enabled === undefined ? d.enabled : c.enabled === true, employee: rate(c.employee ?? d.employee, key), employer: rate(c.employer ?? d.employer, key), base };
  }
  return out;
}

// PAYE: each slice of the amount is taxed at the rate of its bracket
export function paye(amount, brackets) {
  let tax = 0, from = 0;
  for (const b of brackets) {
    const to = b.up_to == null ? Infinity : b.up_to;
    if (amount > from) tax += ((Math.min(amount, to) - from) * b.rate) / 100;
    from = to;
    if (amount <= to) break;
  }
  return franc(tax);
}

// pay: { base_salary, items: [{ name, kind, amount, transport }] }   rules: a cleaned rule set
export function compute(pay, rules) {
  const items = (Array.isArray(pay?.items) ? pay.items : []).filter((i) => KINDS.includes(i?.kind) && Number(i.amount) > 0).map((i) => ({ name: String(i.name || ''), kind: i.kind, transport: i.kind === 'allowance' && !!i.transport, amount: franc(Number(i.amount)) }));
  const sum = (list) => list.reduce((a, i) => a + i.amount, 0);
  const basic = franc(Number(pay?.base_salary) || 0);
  const allowances = items.filter((i) => i.kind === 'allowance');
  const transport = sum(allowances.filter((i) => i.transport));
  const gross = basic + sum(allowances);
  const tax = rules.paye.enabled ? paye(gross, rules.paye.brackets) : 0;
  const baseOf = { gross, gross_less_transport: gross - transport, basic };
  const lines = [];
  let employeeOthers = 0;
  for (const key of CONTRIBUTIONS) {
    const c = rules[key];
    if (!c.enabled || c.base === 'net') continue;
    const line = { key, base: baseOf[c.base], employee_rate: c.employee, employer_rate: c.employer, employee: pct(baseOf[c.base], c.employee), employer: pct(baseOf[c.base], c.employer) };
    employeeOthers += line.employee;
    lines.push(line);
  }
  // what is left after PAYE and the other employee contributions: the base of CBHI
  const afterOthers = Math.max(0, gross - tax - employeeOthers);
  for (const key of CONTRIBUTIONS) {
    const c = rules[key];
    if (!c.enabled || c.base !== 'net') continue;
    lines.push({ key, base: afterOthers, employee_rate: c.employee, employer_rate: c.employer, employee: pct(afterOthers, c.employee), employer: pct(afterOthers, c.employer) });
  }
  lines.sort((a, b) => CONTRIBUTIONS.indexOf(a.key) - CONTRIBUTIONS.indexOf(b.key));
  const employeeContributions = lines.reduce((a, l) => a + l.employee, 0);
  const employerContributions = lines.reduce((a, l) => a + l.employer, 0);
  const deductions = items.filter((i) => i.kind === 'deduction');
  const reimbursements = items.filter((i) => i.kind === 'reimbursement');
  const netSalary = gross - tax - employeeContributions;
  const netPay = netSalary - sum(deductions) + sum(reimbursements);
  return {
    basic, allowances, transport, gross,
    paye: tax, contributions: lines, employee_contributions: employeeContributions, employer_contributions: employerContributions,
    total_statutory: tax + employeeContributions,
    net_salary: netSalary,
    deductions, total_deductions: sum(deductions), reimbursements, total_reimbursements: sum(reimbursements),
    net_pay: netPay,
    employer_cost: gross + employerContributions + sum(reimbursements),
    // the other deductions are more than the net salary: this pay cannot be paid as it stands
    negative: netPay < 0,
  };
}
