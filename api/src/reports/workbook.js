// Exam results workbook (.xlsx): Summary / Results / Violations sheets.
import ExcelJS from 'exceljs';
import { VIOLATION_LABELS, riskLevel } from './labels.js';

// Build the .xlsx workbook (Summary / Results / Violations sheets).
// Exported so it can be exercised by a test harness with sample data.
export function buildResultsWorkbook(data) {
  const { exam, company, max_score, rows } = data;
  const brand = company?.name || 'Signhire';

  const wb = new ExcelJS.Workbook();
  wb.creator = brand;
  wb.created = new Date();

  const headFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0055FF' } };
  const zebraFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F6FB' } };
  const thin = { style: 'thin', color: { argb: 'FFD5DCE6' } };
  const boxBorder = { top: thin, left: thin, bottom: thin, right: thin };
  const styleHeaderRow = (row) => {
    row.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      cell.fill = headFill;
      cell.border = boxBorder;
      cell.alignment = { vertical: 'middle' };
    });
    row.height = 20;
  };

  // ---------- Summary ----------
  const s = wb.addWorksheet('Summary');
  s.columns = [{ width: 26 }, { width: 40 }];
  s.mergeCells('A1:B1');
  s.getCell('A1').value = `${brand} — Examination Performance Report`;
  s.getCell('A1').font = { bold: true, size: 15 };
  s.mergeCells('A2:B2');
  s.getCell('A2').value = `${exam.code} — ${exam.title}`;
  s.getCell('A2').font = { size: 12, color: { argb: 'FF6B7280' } };
  const summaryRows = [
    ['Generated', new Date().toLocaleString()],
    ['Assessment period', data.periodLabel],
    ['Pass mark', exam.pass_mark / 100],
    ['Duration', `${exam.duration_minutes} minutes`],
    ['Questions', data.question_count],
    ['Total marks', max_score],
    ['Registered (assigned)', data.assigned],
    ['Completed (submitted)', data.submitted.length],
    ['Marked', data.marked.length],
    ['Absent', data.absent],
    ['Average score', data.avgPercent != null ? data.avgPercent / 100 : '—'],
    ['Pass rate', data.passRate != null ? data.passRate / 100 : '—'],
    ['Passed', data.passCount],
    ['Failed', data.failCount],
    ['Highest score', data.marked.length ? `${data.marked[0].total_score}/${max_score} — ${data.marked[0].name || data.marked[0].email}` : '—'],
    ['Lowest score', data.marked.length ? `${data.marked[data.marked.length - 1].total_score}/${max_score} — ${data.marked[data.marked.length - 1].name || data.marked[data.marked.length - 1].email}` : '—'],
    ['Average time used', data.avgTime != null ? `${data.avgTime} min` : '—'],
    ['Violation events', data.totalViolations],
    ['Candidates flagged', data.flagged.length],
  ];
  summaryRows.forEach((pair, i) => {
    const row = s.getRow(4 + i);
    row.getCell(1).value = pair[0];
    row.getCell(1).font = { bold: true, color: { argb: 'FF374151' } };
    row.getCell(2).value = pair[1];
    if (typeof pair[1] === 'number' && pair[1] <= 1 && ['Pass mark', 'Average score', 'Pass rate'].includes(pair[0])) {
      row.getCell(2).numFmt = '0%';
    }
    row.getCell(1).border = boxBorder;
    row.getCell(2).border = boxBorder;
    if (i % 2 === 1) { row.getCell(1).fill = zebraFill; row.getCell(2).fill = zebraFill; }
  });

  // ---------- Results ----------
  const r = wb.addWorksheet('Results');
  r.columns = [
    { header: 'Rank', key: 'rank', width: 7 },
    { header: 'Candidate', key: 'name', width: 26 },
    { header: 'Email', key: 'email', width: 30 },
    { header: 'Candidate No', key: 'no', width: 14 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Time used (min)', key: 'time', width: 15 },
    { header: 'Marks', key: 'marks', width: 9 },
    { header: 'Max', key: 'max', width: 8 },
    { header: 'Percent', key: 'pct', width: 10 },
    { header: 'Result', key: 'result', width: 10 },
    { header: 'Violations', key: 'viol', width: 11 },
  ];
  styleHeaderRow(r.getRow(1));
  r.views = [{ state: 'frozen', ySplit: 1 }];
  r.autoFilter = 'A1:K1';
  rows.forEach((row, i) => {
    const added = r.addRow({
      rank: row.rank ?? '', name: row.name || '', email: row.email, no: row.candidate_no || '',
      status: row.status, time: row.time_used ?? '', marks: row.total_score ?? '',
      max: max_score, pct: row.percent != null ? row.percent / 100 : '',
      result: row.result ?? 'pending', viol: row.violations,
    });
    added.eachCell((cell) => { cell.border = boxBorder; });
    if (i % 2 === 1) added.eachCell((cell) => { cell.fill = zebraFill; });
    added.getCell('pct').numFmt = '0%';
    const resultCell = added.getCell('result');
    resultCell.font = {
      bold: true,
      color: { argb: row.result === 'PASS' ? 'FF1A7F37' : row.result === 'FAIL' ? 'FFC62828' : 'FF9A6700' },
    };
    if (row.violations > 0) added.getCell('viol').font = { bold: true, color: { argb: 'FFC62828' } };
  });

  // ---------- Violations ----------
  const v = wb.addWorksheet('Violations');
  v.columns = [{ width: 26 }, { width: 16 }, { width: 14 }, { width: 22 }, { width: 12 }];
  v.getCell('A1').value = 'Violations by type';
  v.getCell('A1').font = { bold: true, size: 13 };
  const typeHead = v.getRow(2);
  typeHead.values = ['Type', 'Events', 'Share'];
  styleHeaderRow(typeHead);
  data.violationTypes.forEach((t, i) => {
    const row = v.getRow(3 + i);
    row.values = [
      VIOLATION_LABELS[t.label] || t.label, t.n,
      data.totalViolations ? t.n / data.totalViolations : 0,
    ];
    row.getCell(3).numFmt = '0%';
    for (let c = 1; c <= 3; c++) row.getCell(c).border = boxBorder;
  });
  const flagStart = 5 + data.violationTypes.length;
  v.getCell(`A${flagStart}`).value = 'Flagged candidates';
  v.getCell(`A${flagStart}`).font = { bold: true, size: 13 };
  const flagHead = v.getRow(flagStart + 1);
  flagHead.values = ['Candidate', 'Candidate No', 'Violations', 'Primary event', 'Risk'];
  styleHeaderRow(flagHead);
  data.flagged.forEach((fRow, i) => {
    const row = v.getRow(flagStart + 2 + i);
    const primary = data.primaryEvent[fRow.attempt_id];
    row.values = [
      fRow.name || fRow.email, fRow.candidate_no || '', fRow.violations,
      primary ? (VIOLATION_LABELS[primary.type] || primary.type) : '—',
      riskLevel(fRow.violations),
    ];
    row.getCell(5).font = {
      bold: true,
      color: { argb: fRow.violations >= 5 ? 'FFC62828' : fRow.violations >= 2 ? 'FF9A6700' : 'FF1A7F37' },
    };
    for (let c = 1; c <= 5; c++) row.getCell(c).border = boxBorder;
  });

  return wb;
}
