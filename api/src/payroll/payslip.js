// Payroll: what leaves the app. The payslip of one person (PDF, pdfkit) and the
// report of a whole run (Excel). Both are made from the stored lines of a run,
// never from today's records.
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { CONTRIBUTIONS } from './engine.js';

const TEXT = {
  en: {
    payslip: 'Payslip', draft: 'DRAFT - not approved', period: 'Pay period', pay_date: 'Pay date', employee: 'Employee', number: 'Employee number', job: 'Job title', department: 'Department', rssb: 'RSSB number',
    paid_by: 'Paid by', bank: 'Bank', account: 'Account', account_name: 'Account name', momo: 'Mobile money',
    earnings: 'Earnings', basic: 'Basic salary', gross: 'Gross salary', withheld: 'Withheld', total_withheld: 'Total withheld', net_salary: 'Net salary', other: 'Other deductions and reimbursements',
    not_taxed: 'not taxed', net_pay: 'Net pay', employer: 'Paid by the employer on top', employer_total: 'Employer contributions', amount: 'Amount (RWF)',
    footer: 'This payslip was produced by Signhire from the approved payroll of the month.', footer_draft: 'This payslip is a draft: the payroll of the month is not approved yet.',
    c: { paye: 'PAYE', pension: 'RSSB pension', occupational: 'RSSB occupational hazards', maternity: 'RSSB maternity leave', rama: 'RAMA medical insurance', mmi: 'MMI medical insurance', cbhi: 'Community-based health insurance (CBHI)' },
    months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  },
  fr: {
    payslip: 'Bulletin de paie', draft: 'BROUILLON - non approuvé', period: 'Période de paie', pay_date: 'Date de paiement', employee: 'Employé', number: 'Matricule', job: 'Fonction', department: 'Département', rssb: 'Numéro RSSB',
    paid_by: 'Mode de paiement', bank: 'Banque', account: 'Compte', account_name: 'Titulaire du compte', momo: 'Mobile money',
    earnings: 'Gains', basic: 'Salaire de base', gross: 'Salaire brut', withheld: 'Retenues', total_withheld: 'Total des retenues', net_salary: 'Salaire net', other: 'Autres retenues et remboursements',
    not_taxed: 'non imposé', net_pay: 'Net à payer', employer: 'À la charge de l’employeur', employer_total: 'Cotisations patronales', amount: 'Montant (RWF)',
    footer: 'Ce bulletin a été produit par Signhire à partir de la paie approuvée du mois.', footer_draft: 'Ce bulletin est un brouillon : la paie du mois n’est pas encore approuvée.',
    c: { paye: 'Impôt sur salaire (PAYE)', pension: 'Pension RSSB', occupational: 'Risques professionnels RSSB', maternity: 'Congé de maternité RSSB', rama: 'Assurance maladie RAMA', mmi: 'Assurance maladie MMI', cbhi: 'Mutuelle de santé (CBHI)' },
    months: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  },
};
const langOf = (lang) => (lang === 'fr' ? 'fr' : 'en');
export const monthName = (period, lang = 'en') => { const [y, m] = period.split('-').map(Number); return `${TEXT[langOf(lang)].months[m - 1]} ${y}`; };
const dayText = (d, lang) => { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return `${dd} ${TEXT[lang].months[m - 1]} ${y}`; };
// whole francs with a thin gap between thousands, the same in both languages (the PDF fonts have no narrow space)
const money = (n) => String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const pct = (n, lang) => (lang === 'fr' ? `${String(n).replace('.', ',')} %` : `${n}%`);
export const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
export const payslipFile = (run, line) => `Payslip ${run.period} - ${safeName(line.name)}${line.employee_no ? ` (${safeName(line.employee_no)})` : ''}.pdf`;

// One payslip, drawn on a page of `doc`
export function renderPayslip(doc, { company, run, line }, language) {
  const lang = langOf(language), T = TEXT[lang], c = line.calc, info = line.info || {};
  const C = { ink: '#111827', dim: '#6B7280', line: '#E5E7EB', tile: '#F3F4F6', accent: '#0055FF', bad: '#B91C1C' };
  const ML = 44, W = doc.page.width - 88;
  let y = 44;
  // ---- head: the organisation on the left, the document on the right
  let logoW = 0;
  if (company.logo && /^data:image\/(png|jpe?g);base64,/.test(company.logo)) {
    try { doc.image(company.logo, ML, y, { fit: [90, 44] }); logoW = 100; } catch { logoW = 0; }
  }
  doc.font('Helvetica-Bold').fontSize(13).fillColor(C.ink).text(company.name || '', ML + logoW, y + 4, { width: W - logoW - 170 });
  doc.font('Helvetica-Bold').fontSize(18).fillColor(C.ink).text(T.payslip, ML + W - 170, y, { width: 170, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor(C.dim).text(monthName(run.period, lang), ML + W - 170, y + 22, { width: 170, align: 'right' });
  if (run.status !== 'approved') doc.font('Helvetica-Bold').fontSize(9).fillColor(C.bad).text(T.draft, ML + W - 220, y + 36, { width: 220, align: 'right' });
  y += 62;
  doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1).strokeColor(C.ink).stroke();
  y += 14;
  // ---- who and how they are paid: two columns of label and value
  const left = [[T.employee, line.name], [T.number, line.employee_no], [T.job, line.job_title], [T.department, line.department], [T.rssb, info.rssb_number]].filter((r) => r[1]);
  const right = [[T.period, monthName(run.period, lang)], [T.pay_date, dayText(run.pay_date, lang)], [T.paid_by, info.payment_method], [T.bank, info.bank_name], [T.account, info.account_number], [T.account_name, info.account_name], [T.momo, info.mobile_money_number]].filter((r) => r[1]);
  const half = (W - 24) / 2;
  const column = (rows, x) => {
    let yy = y;
    for (const [label, value] of rows) {
      doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(label, x, yy, { width: 92 });
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(C.ink).text(String(value), x + 96, yy - 1, { width: half - 96 });
      yy = Math.max(yy + 15, doc.y + 3);
    }
    return yy;
  };
  y = Math.max(column(left, ML), column(right, ML + half + 24)) + 10;
  // ---- the amounts
  const head = (title) => {
    doc.rect(ML, y, W, 20).fillColor(C.tile).fill();
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink).text(title, ML + 8, y + 6, { width: W - 130 });
    doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(T.amount, ML + W - 128, y + 6.5, { width: 120, align: 'right' });
    y += 24;
  };
  const row = (label, value, { bold = false, hint = '', minus = false } = {}) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(C.ink).text(label, ML + 8, y + 3, { width: W - 150, continued: !!hint });
    if (hint) doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(`   ${hint}`);
    const bottom = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(C.ink).text(`${minus && value ? '- ' : ''}${money(value)}`, ML + W - 128, y + 3, { width: 120, align: 'right' });
    y = bottom + 4;
    doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(0.5).strokeColor(C.line).stroke();
  };
  head(T.earnings);
  row(T.basic, c.basic);
  for (const a of c.allowances || []) row(a.name, a.amount);
  row(T.gross, c.gross, { bold: true });
  y += 10;
  head(T.withheld);
  row(T.c.paye, c.paye, { minus: true });
  for (const l of (c.contributions || []).filter((x) => x.employee > 0)) row(T.c[l.key] || l.key, l.employee, { minus: true, hint: pct(l.employee_rate, lang) });
  row(T.total_withheld, c.total_statutory, { bold: true, minus: true });
  row(T.net_salary, c.net_salary, { bold: true });
  if ((c.deductions || []).length || (c.reimbursements || []).length) {
    y += 10;
    head(T.other);
    for (const a of c.deductions) row(a.name, a.amount, { minus: true });
    for (const a of c.reimbursements) row(a.name, a.amount, { hint: T.not_taxed });
  }
  // ---- what is paid
  y += 12;
  doc.rect(ML, y, W, 34).fillColor(C.ink).fill();
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#FFFFFF').text(T.net_pay, ML + 12, y + 11, { width: W - 220 });
  doc.font('Helvetica-Bold').fontSize(14).fillColor('#FFFFFF').text(`${money(c.net_pay)} RWF`, ML + W - 212, y + 9, { width: 200, align: 'right' });
  y += 48;
  // ---- what the employer pays on top
  const employer = (c.contributions || []).filter((x) => x.employer > 0);
  if (employer.length) {
    head(T.employer);
    for (const l of employer) row(T.c[l.key] || l.key, l.employer, { hint: pct(l.employer_rate, lang) });
    row(T.employer_total, c.employer_contributions, { bold: true });
  }
  doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(run.status === 'approved' ? T.footer : T.footer_draft, ML, doc.page.height - 70, { width: W, align: 'center', lineBreak: false });
}

// One payslip as a file in memory
export function payslipBuffer(data, lang) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 44, bottom: 40, left: 44, right: 44 }, info: { Title: `${TEXT[langOf(lang)].payslip} ${data.run.period} - ${data.line.name}` } });
    const chunks = [];
    doc.on('data', (b) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    renderPayslip(doc, data, lang);
    doc.end();
  });
}

// The whole run as a workbook: one row per person paid, every amount in its own column, totals at the foot,
// and a second sheet with what is owed to each institution (what is declared to RRA and RSSB).
const LABEL = TEXT.en.c;
export function runWorkbook({ company, run, lines }) {
  const paid = lines.filter((l) => l.included);
  const names = (pick) => [...new Set(paid.flatMap((l) => (pick(l.calc) || []).map((i) => i.name)))];
  const allowances = names((c) => c.allowances), deductions = names((c) => c.deductions), reimbursements = names((c) => c.reimbursements);
  const keys = CONTRIBUTIONS.filter((k) => paid.some((l) => l.calc.contributions?.some((x) => x.key === k)));
  const amount = (list, name) => (list || []).filter((i) => i.name === name).reduce((a, i) => a + i.amount, 0);
  const side = (c, key, s) => c.contributions?.find((x) => x.key === key)?.[s] || 0;
  const money = [], cols = [];
  const col = (header, value, isMoney = false) => { cols.push({ header, value }); if (isMoney) money.push(cols.length); };
  col('Employee number', (l) => l.employee_no || ''); col('Name', (l) => l.name); col('Job title', (l) => l.job_title || ''); col('Department', (l) => l.department || '');
  col('Basic salary', (l) => l.calc.basic, true);
  for (const n of allowances) col(n, (l) => amount(l.calc.allowances, n), true);
  col('Gross salary', (l) => l.calc.gross, true);
  col('PAYE', (l) => l.calc.paye, true);
  for (const k of keys) col(`${LABEL[k]} (employee)`, (l) => side(l.calc, k, 'employee'), true);
  col('Total withheld', (l) => l.calc.total_statutory, true);
  col('Net salary', (l) => l.calc.net_salary, true);
  for (const n of deductions) col(n, (l) => amount(l.calc.deductions, n), true);
  for (const n of reimbursements) col(n, (l) => amount(l.calc.reimbursements, n), true);
  col('Net pay', (l) => l.calc.net_pay, true);
  for (const k of keys) col(`${LABEL[k]} (employer)`, (l) => side(l.calc, k, 'employer'), true);
  col('Employer contributions', (l) => l.calc.employer_contributions, true);
  col('Total cost to the employer', (l) => l.calc.employer_cost, true);
  col('Payment method', (l) => l.info.payment_method || ''); col('Bank', (l) => l.info.bank_name || ''); col('Account name', (l) => l.info.account_name || '');
  col('Account number', (l) => l.info.account_number || ''); col('Mobile money', (l) => l.info.mobile_money_number || ''); col('RSSB number', (l) => l.info.rssb_number || '');

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Payroll', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  ws.addRow(cols.map((c) => c.header)).font = { bold: true };
  for (const l of paid) ws.addRow(cols.map((c) => c.value(l)));
  const foot = ws.addRow(cols.map((c, i) => (i === 1 ? 'Total' : money.includes(i + 1) ? paid.reduce((a, l) => a + c.value(l), 0) : '')));
  foot.font = { bold: true };
  cols.forEach((c, i) => { const column = ws.getColumn(i + 1); column.width = Math.min(34, Math.max(14, c.header.length + 2)); if (money.includes(i + 1)) column.numFmt = '#,##0'; });

  const t = run.totals || {};
  const sum = wb.addWorksheet('Summary');
  sum.getColumn(1).width = 46; sum.getColumn(2).width = 20; sum.getColumn(2).numFmt = '#,##0';
  const add = (label, value, bold = false) => { const r = sum.addRow([label, value]); if (bold) r.font = { bold: true }; };
  add(company.name || '', '', true);
  add(`Payroll of ${monthName(run.period)}`, '', true);
  add('Status', run.status === 'approved' ? 'Approved' : run.status === 'pending' ? 'Waiting for approval' : 'Draft');
  if (run.pay_date) add('Pay date', run.pay_date);
  add('Rules applied from', run.rules_from);
  sum.addRow([]);
  add('People paid', t.people || 0); add('Gross salaries', t.gross || 0); add('Net pay', t.net_pay || 0); add('Total cost to the employer', t.employer_cost || 0);
  sum.addRow([]);
  add('To declare and pay', '', true);
  add('PAYE (RRA)', t.paye || 0);
  for (const k of keys) { const c = t.contributions?.[k] || { employee: 0, employer: 0 }; add(`${LABEL[k]}: employee ${c.employee.toLocaleString('en-US')} + employer ${c.employer.toLocaleString('en-US')}`, c.employee + c.employer); }
  return wb;
}
