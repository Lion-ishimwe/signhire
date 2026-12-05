// Payroll, step 3: reports over the months that were approved. Everything is
// read from the stored lines of locked months, so a report of last year says
// today what it said then.
import ExcelJS from 'exceljs';
import { pool } from '../db.js';
import { json } from '../people/core.js';
import { CONTRIBUTIONS } from './engine.js';
import { monthName } from './payslip.js';

const LABEL = { paye: 'PAYE', pension: 'RSSB pension', occupational: 'RSSB occupational hazards', maternity: 'RSSB maternity leave', rama: 'RAMA medical insurance', mmi: 'MMI medical insurance', cbhi: 'CBHI' };
const zero = () => ({ people: 0, basic: 0, gross: 0, paye: 0, employee_contributions: 0, employer_contributions: 0, deductions: 0, reimbursements: 0, net_pay: 0, employer_cost: 0, contributions: {} });
function add(t, c) {
  t.people += 1; t.basic += c.basic || 0; t.gross += c.gross || 0; t.paye += c.paye || 0; t.employee_contributions += c.employee_contributions || 0; t.employer_contributions += c.employer_contributions || 0;
  t.deductions += c.total_deductions || 0; t.reimbursements += c.total_reimbursements || 0; t.net_pay += c.net_pay || 0; t.employer_cost += c.employer_cost || 0;
  for (const l of c.contributions || []) { const x = (t.contributions[l.key] ||= { employee: 0, employer: 0 }); x.employee += l.employee; x.employer += l.employer; }
}

// Approved months from `from` to `to` (both "YYYY-MM"), with their lines
export async function report(companyId, from, to) {
  const [runs] = await pool.query("SELECT id, period, DATE_FORMAT(pay_date, '%Y-%m-%d') AS pay_date FROM payroll_runs WHERE company_id = ? AND status = 'approved' AND period BETWEEN ? AND ? ORDER BY period", [companyId, from, to]);
  const [rows] = runs.length ? await pool.query('SELECT run_id, employee_id, employee_no, name, department, info, calc FROM payroll_run_lines WHERE run_id IN (?) AND included = 1 ORDER BY name, id', [runs.map((r) => r.id)]) : [[]];
  const months = new Map(runs.map((r) => [r.id, { period: r.period, pay_date: r.pay_date, ...zero() }]));
  const departments = new Map(), employees = new Map(), total = zero(), lines = [];
  for (const l of rows) {
    const c = json(l.calc), m = months.get(l.run_id);
    add(m, c); add(total, c);
    const dept = l.department || '';
    if (!departments.has(dept)) departments.set(dept, { department: dept, ...zero() });
    add(departments.get(dept), c);
    if (!employees.has(l.employee_id)) employees.set(l.employee_id, { employee_id: l.employee_id, ...zero() });
    const e = employees.get(l.employee_id);
    add(e, c);
    // the latest month names the person: names and departments change over a year
    Object.assign(e, { name: l.name, employee_no: l.employee_no, department: l.department, rssb_number: json(l.info).rssb_number || null });
    lines.push({ period: m.period, employee_no: l.employee_no, name: l.name, department: l.department, info: json(l.info), calc: c });
  }
  total.people = employees.size; // people, not payslips
  for (const e of employees.values()) { e.months = e.people; delete e.people; }
  for (const d of departments.values()) { d.payslips = d.people; delete d.people; }
  const keys = CONTRIBUTIONS.filter((k) => total.contributions[k]);
  return { from, to, keys, months: [...months.values()], departments: [...departments.values()].sort((a, b) => b.gross - a.gross), employees: [...employees.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))), total, lines };
}

// The same, as a workbook: by month, by department, by employee, and the two declarations (PAYE for RRA, contributions for RSSB)
export function reportWorkbook(company, r) {
  const wb = new ExcelJS.Workbook();
  const sheet = (name, heads, rows, moneyFrom, foot = null) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.addRow(heads).font = { bold: true };
    for (const row of rows) ws.addRow(row);
    if (foot) ws.addRow(foot).font = { bold: true };
    heads.forEach((h, i) => { const c = ws.getColumn(i + 1); c.width = Math.min(36, Math.max(13, String(h).length + 2)); if (i >= moneyFrom) c.numFmt = '#,##0'; });
    return ws;
  };
  const side = (t, k, s) => t.contributions[k]?.[s] || 0;
  const sums = (t) => [t.gross, t.paye, ...r.keys.map((k) => side(t, k, 'employee')), t.deductions, t.reimbursements, t.net_pay, ...r.keys.map((k) => side(t, k, 'employer')), t.employer_cost];
  const heads = ['Gross salary', 'PAYE', ...r.keys.map((k) => `${LABEL[k]} (employee)`), 'Advances and other deductions', 'Reimbursements', 'Net pay', ...r.keys.map((k) => `${LABEL[k]} (employer)`), 'Total cost to the employer'];
  const title = `${company.name || ''}: ${monthName(r.from)} to ${monthName(r.to)}`;
  sheet('By month', ['Month', 'Pay date', 'People paid', ...heads], r.months.map((m) => [monthName(m.period), m.pay_date || '', m.people, ...sums(m)]), 3, ['Total', '', '', ...sums(r.total)]).headerFooter.oddHeader = title;
  sheet('By department', ['Department', 'Payslips', ...heads], r.departments.map((d) => [d.department || '(none)', d.payslips, ...sums(d)]), 2, ['Total', r.lines.length, ...sums(r.total)]);
  sheet('By employee', ['Employee number', 'Name', 'Department', 'Months paid', ...heads], r.employees.map((e) => [e.employee_no || '', e.name, e.department || '', e.months, ...sums(e)]), 4, ['', 'Total', '', r.lines.length, ...sums(r.total)]);
  // PAYE: one row per person and month, as the monthly declaration asks for it
  sheet('PAYE (RRA)', ['Month', 'Employee number', 'Name', 'RSSB number', 'Basic salary', 'Allowances', 'Gross salary', 'PAYE'],
    r.lines.map((l) => [l.period, l.employee_no || '', l.name, l.info.rssb_number || '', l.calc.basic, l.calc.gross - l.calc.basic, l.calc.gross, l.calc.paye]), 4, ['', '', 'Total', '', r.total.basic, r.total.gross - r.total.basic, r.total.gross, r.total.paye]);
  const of = (c, k, s) => c.contributions?.find((x) => x.key === k)?.[s] || 0;
  sheet('Contributions (RSSB)', ['Month', 'Employee number', 'Name', 'RSSB number', 'Gross salary', ...r.keys.flatMap((k) => [`${LABEL[k]} (employee)`, `${LABEL[k]} (employer)`]), 'Total'],
    r.lines.map((l) => [l.period, l.employee_no || '', l.name, l.info.rssb_number || '', l.calc.gross, ...r.keys.flatMap((k) => [of(l.calc, k, 'employee'), of(l.calc, k, 'employer')]), l.calc.employee_contributions + l.calc.employer_contributions]), 4,
    ['', '', 'Total', '', r.total.gross, ...r.keys.flatMap((k) => [side(r.total, k, 'employee'), side(r.total, k, 'employer')]), r.total.employee_contributions + r.total.employer_contributions]);
  return wb;
}

// The payment list of one month: who is paid how much and where, grouped by how they are paid
export function bankWorkbook(company, run, lines) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Payments', { views: [{ state: 'frozen', ySplit: 1 }] });
  const heads = ['Employee number', 'Name', 'Payment method', 'Bank', 'Account name', 'Account number', 'Mobile money', 'Net pay (RWF)'];
  ws.addRow(heads).font = { bold: true };
  const paid = lines.filter((l) => l.included && l.calc.net_pay > 0).sort((a, b) => `${a.info.payment_method || 'zz'} ${a.info.bank_name || ''} ${a.name}`.localeCompare(`${b.info.payment_method || 'zz'} ${b.info.bank_name || ''} ${b.name}`));
  for (const l of paid) ws.addRow([l.employee_no || '', l.name, l.info.payment_method || '', l.info.bank_name || '', l.info.account_name || '', l.info.account_number || '', l.info.mobile_money_number || '', l.calc.net_pay]);
  ws.addRow(['', 'Total', '', '', '', '', '', paid.reduce((a, l) => a + l.calc.net_pay, 0)]).font = { bold: true };
  heads.forEach((h, i) => { const c = ws.getColumn(i + 1); c.width = i === 1 || i === 4 ? 30 : 20; if (i === 7) c.numFmt = '#,##0'; if (i === 5 || i === 6) c.numFmt = '@'; });
  ws.headerFooter.oddHeader = `${company.name || ''}: payments of ${monthName(run.period)}`;
  return wb;
}
