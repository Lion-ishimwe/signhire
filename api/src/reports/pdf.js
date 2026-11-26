// Exam management report (PDF, 5 pages): cover, executive summary,
// performance analytics, candidate results, integrity and sign-off.
import { VIOLATION_LABELS, riskLevel } from './labels.js';

// Draw the 5-page management report — cover, executive summary, performance
// analytics, candidate results, assessment integrity + sign-off. Exported so
// it can be exercised by a test harness with sample data.
export function renderReportPdf(doc, data) {
  const { exam, company, max_score, rows } = data;
  const C = { ink: '#111827', dim: '#6B7280', line: '#E5E7EB', accent: '#0055FF', green: '#1A7F37', red: '#C62828', amber: '#B45309', tile: '#F3F4F6' };
  const brand = company?.name || 'Signhire';
  const generated = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const logoMatch = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(company?.logo || '');
  const logo = logoMatch ? Buffer.from(logoMatch[2], 'base64') : null;

  const ML = 40, CW = doc.page.width - 80, PB = doc.page.height - 70; // content width / page-break line

  const sectionHeader = (title, subtitle) => {
    doc.font('Helvetica-Bold').fontSize(12).fillColor(C.ink).text(brand, ML, 40, { lineBreak: false });
    doc.font('Helvetica').fontSize(7.5).fillColor(C.dim).text('ASSESSMENT PLATFORM', ML, 55, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(C.accent).text(exam.code, ML, 42, { width: CW, align: 'right' });
    doc.font('Helvetica').fontSize(7).fillColor(C.dim).text(exam.title.toUpperCase(), ML, 55, { width: CW, align: 'right' });
    doc.moveTo(ML, 70).lineTo(ML + CW, 70).strokeColor(C.line).lineWidth(1).stroke();
    doc.font('Helvetica-Bold').fontSize(17).fillColor(C.ink).text(title, ML, 82);
    doc.font('Helvetica').fontSize(9).fillColor(C.dim).text(subtitle, ML, 104, { width: CW });
    doc.y = 126; doc.x = ML;
  };

  const tile = (x, y, w, h, label, value, sub, valueColor) => {
    doc.roundedRect(x, y, w, h, 6).fill(C.tile);
    doc.fillColor(C.dim).font('Helvetica-Bold').fontSize(6.5).text(label.toUpperCase(), x + 9, y + 9, { width: w - 18, lineBreak: false });
    doc.fillColor(valueColor || C.ink).font('Helvetica-Bold').fontSize(15).text(String(value), x + 9, y + 19, { width: w - 18, lineBreak: false });
    doc.fillColor(C.dim).font('Helvetica').fontSize(6.5).text(sub || '', x + 9, y + 40, { width: w - 18, height: 16 });
  };

  const hbar = (y, label, count, maxCount, color, valueText, labelW = 130) => {
    const trackX = ML + labelW, trackW = CW - labelW - 60;
    doc.font('Helvetica').fontSize(8.5).fillColor(C.ink).text(label, ML, y, { width: labelW - 8, lineBreak: false });
    doc.roundedRect(trackX, y + 1, trackW, 7, 3.5).fill('#E8ECF3');
    if (maxCount > 0 && count > 0) {
      doc.roundedRect(trackX, y + 1, Math.max(7, (count / maxCount) * trackW), 7, 3.5).fill(color);
    }
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink)
      .text(valueText, trackX + trackW + 8, y, { width: 52, lineBreak: false });
    doc.y = y; // pure drawing: the caller advances the cursor
  };

  const subhead = (text, note) => {
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor(C.ink).text(text, ML, y, { lineBreak: false });
    if (note) doc.font('Helvetica').fontSize(7).fillColor(C.dim).text(note.toUpperCase(), ML, y + 3, { width: CW, align: 'right' });
    doc.y = y + 18;
  };

  // Results table shared by "top performers" and the full listing
  const tableCols = [
    { key: 'rank', label: '#', w: 24 },
    { key: 'name', label: 'CANDIDATE', w: 128 },
    { key: 'no', label: 'ID', w: 62 },
    { key: 'marks', label: 'SCORE', w: 62 },
    { key: 'pct', label: '%', w: 36 },
    { key: 'result', label: 'RESULT', w: 52 },
    { key: 'time', label: 'TIME', w: 52 },
    { key: 'integrity', label: 'INTEGRITY', w: 99 },
  ];
  const tableHeader = () => {
    let x = ML; const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim);
    for (const c of tableCols) { doc.text(c.label, x, y, { width: c.w - 4, lineBreak: false }); x += c.w; }
    doc.y = y + 11;
    doc.moveTo(ML, doc.y).lineTo(ML + CW, doc.y).strokeColor(C.line).stroke();
    doc.y += 5;
  };
  const tableRow = (r) => {
    if (doc.y > PB - 14) { doc.addPage(); doc.y = 50; tableHeader(); }
    const vals = {
      rank: r.rank ?? '—',
      name: r.name || r.email,
      no: r.candidate_no || '',
      marks: r.total_score != null ? `${r.total_score}/${max_score}` : 'pending',
      pct: r.percent != null ? `${r.percent}%` : '—',
      result: r.result === 'PASS' ? 'PASSED' : r.result === 'FAIL' ? 'FAILED' : 'PENDING',
      time: r.time_used != null ? `${r.time_used} min` : '—',
      integrity: r.violations > 0 ? `${r.violations} alert${r.violations === 1 ? '' : 's'}` : 'Clear',
    };
    let x = ML;
    const y = doc.y;
    doc.font('Helvetica').fontSize(8.5);
    for (const c of tableCols) {
      const color = c.key === 'result' ? (r.result === 'PASS' ? C.green : r.result === 'FAIL' ? C.red : C.amber)
        : c.key === 'integrity' ? (r.violations > 0 ? C.red : C.green) : C.ink;
      doc.fillColor(color).text(String(vals[c.key]), x, y, { width: c.w - 4, lineBreak: false, ellipsis: true, height: 12 });
      x += c.w;
    }
    doc.y = y + 15;
  };

  // ============ PAGE 1 — COVER ============
  let y = 150;
  if (logo) {
    try { doc.image(logo, doc.page.width / 2 - 45, y, { fit: [90, 90], align: 'center' }); y += 108; } catch { /* unsupported format */ }
  }
  doc.font('Helvetica-Bold').fontSize(20).fillColor(C.ink).text(brand.toUpperCase(), ML, y, { width: CW, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor(C.dim).text('Assessment Platform', ML, y + 26, { width: CW, align: 'center' });
  y += 70;
  doc.font('Helvetica-Bold').fontSize(26).fillColor(C.accent).text('ONLINE EXAMINATION', ML, y, { width: CW, align: 'center' });
  doc.text('PERFORMANCE REPORT', ML, y + 30, { width: CW, align: 'center' });
  doc.font('Helvetica').fontSize(10).fillColor(C.dim)
    .text('Executive results, candidate analytics and assessment integrity', ML, y + 66, { width: CW, align: 'center' });
  y += 110;
  doc.roundedRect(ML + 60, y, CW - 120, 86, 8).lineWidth(1).strokeColor(C.line).stroke();
  doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim).text('EXAM', ML + 60, y + 14, { width: CW - 120, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(14).fillColor(C.ink)
    .text(`${exam.code} — ${exam.title}`, ML + 70, y + 28, { width: CW - 140, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor(C.dim)
    .text(`Assessment period  ${data.periodLabel}     ·     Pass mark  ${exam.pass_mark}%`, ML + 60, y + 58, { width: CW - 120, align: 'center' });
  y += 130;
  doc.font('Helvetica').fontSize(9.5).fillColor(C.ink).text('Prepared for management review', ML, y, { width: CW, align: 'center' });
  doc.font('Helvetica').fontSize(8.5).fillColor(C.dim).text(`Generated ${generated}`, ML, y + 16, { width: CW, align: 'center' });

  // ============ PAGE 2 — EXECUTIVE SUMMARY ============
  doc.addPage();
  sectionHeader('Executive Summary', 'A decision-ready overview of participation, performance and assessment integrity.');
  const tw = (CW - 30) / 4, th = 60;
  const highestPct = data.marked.length && max_score ? Math.round((data.marked[0].total_score / max_score) * 100) : null;
  const lowestPct = data.marked.length && max_score ? Math.round((data.marked[data.marked.length - 1].total_score / max_score) * 100) : null;
  const tiles = [
    ['Registered', data.assigned, `${data.submitted.length} sat the exam`],
    ['Completed', data.submitted.length, data.assigned ? `${Math.round((data.submitted.length / data.assigned) * 100)}% completion` : ''],
    ['Average', data.avgPercent != null ? `${data.avgPercent}%` : '—',
      data.avgPercent != null ? `${data.avgPercent >= exam.pass_mark ? '+' : ''}${data.avgPercent - exam.pass_mark} pts vs pass mark` : 'pending marking'],
    ['Pass rate', data.passRate != null ? `${data.passRate}%` : '—', `${data.passCount} candidate(s) passed`,
      data.passRate != null && data.passRate < 50 ? C.red : C.green],
    ['Highest', highestPct != null ? `${highestPct}%` : '—', data.marked.length ? (data.marked[0].name || data.marked[0].email) : ''],
    ['Lowest', lowestPct != null ? `${lowestPct}%` : '—', 'Lowest marked score', lowestPct != null && lowestPct < exam.pass_mark ? C.amber : undefined],
    ['Average time', data.avgTime != null ? `${data.avgTime} min` : '—', `${exam.duration_minutes}-minute assessment`],
    ['Violations', data.totalViolations, `Across ${data.flagged.length} candidate(s)`, data.totalViolations ? C.red : C.green],
  ];
  const tilesY = doc.y; // tile() moves the cursor; every tile is placed from the grid's own origin
  tiles.forEach((t, i) => {
    tile(ML + (i % 4) * (tw + 10), tilesY + Math.floor(i / 4) * (th + 10), tw, th, t[0], t[1], t[2], t[3]);
  });
  doc.y = tilesY + 2 * (th + 10) + 14;

  // Performance snapshot
  subhead('Performance snapshot', `Pass mark: ${exam.pass_mark}%`);
  const snapY = doc.y;
  doc.roundedRect(ML, snapY, CW, 56, 6).fill(C.tile);
  doc.font('Helvetica-Bold').fontSize(22).fillColor(data.passRate != null && data.passRate < 50 ? C.red : C.green)
    .text(data.passRate != null ? `${data.passRate}%` : '—', ML + 18, snapY + 12, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim).text('PASS RATE', ML + 18, snapY + 38, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(C.green).text(`${data.passCount} PASSED`, ML + 150, snapY + 14, { lineBreak: false });
  doc.fillColor(C.red).text(`${data.failCount} FAILED`, ML + 150, snapY + 32, { lineBreak: false });
  doc.fillColor(C.amber).text(`${data.absent} ABSENT`, ML + 280, snapY + 14, { lineBreak: false });
  doc.fillColor(C.dim).font('Helvetica').fontSize(8)
    .text(`${data.marked.length} marked of ${data.submitted.length} submissions`, ML + 280, snapY + 33, { lineBreak: false });
  doc.y = snapY + 70;

  // Management interpretation (auto-generated from the numbers)
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.accent).text('MANAGEMENT INTERPRETATION', ML, doc.y);
  doc.y += 4;
  const paras = [];
  if (data.passRate == null) {
    paras.push('No submissions have been marked yet for this period, so performance conclusions are not yet available. This report will update as marking completes.');
  } else if (data.passRate >= 75) {
    paras.push(`Overall performance is strong. The cohort achieved a ${data.passRate}% pass rate and an average score of ${data.avgPercent}%, indicating that most candidates met the required standard.${data.assigned ? ` Completion was ${Math.round((data.submitted.length / data.assigned) * 100)}%.` : ''}`);
  } else if (data.passRate >= 50) {
    paras.push(`Overall performance is moderate. The cohort achieved a ${data.passRate}% pass rate with an average score of ${data.avgPercent}%. A significant share of candidates fell below the required standard and may need additional preparation.`);
  } else {
    paras.push(`Overall performance is below expectations. Only ${data.passRate}% of marked candidates reached the pass mark (average score ${data.avgPercent}%). A review of training content and exam readiness is recommended before the next sitting.`);
  }
  if (data.flagged.length) {
    paras.push(`${data.flagged.length} candidate(s) triggered integrity alerts (${data.totalViolations} event(s) in total). These cases should be reviewed before final results are approved.`);
  }
  doc.font('Helvetica').fontSize(9).fillColor(C.ink);
  for (const p of paras) { doc.text(p, ML, doc.y, { width: CW, lineGap: 2 }); doc.y += 6; }
  doc.y += 8;

  // Recommended actions (auto-generated)
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.accent).text('KEY DECISIONS AND RECOMMENDED ACTIONS', ML, doc.y);
  doc.y += 6;
  const weak = data.competency.filter((c) => c.percent != null && c.percent < exam.pass_mark);
  const actions = [];
  actions.push(data.flagged.length
    ? ['Approve provisional results', `Subject to review of the ${data.flagged.length} candidate(s) with integrity alerts.`]
    : ['Approve final results', 'No integrity alerts were recorded for this assessment.']);
  if (weak.length) actions.push(['Schedule targeted remediation', `Prioritize the ${weak.map((w) => w.label).join(', ')} competenc${weak.length === 1 ? 'y' : 'ies'}.`]);
  if (data.absent > 0) actions.push(['Close attendance exceptions', `Confirm the status of ${data.absent} registered candidate(s) who did not sit.`]);
  actions.forEach((a, i) => {
    const ay = doc.y; // number and title on one line, description below
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.accent).text(String(i + 1).padStart(2, '0'), ML, ay, { lineBreak: false });
    doc.fillColor(C.ink).text(a[0], ML + 24, ay, { lineBreak: false });
    doc.font('Helvetica').fontSize(8.5).fillColor(C.dim).text(a[1], ML + 24, ay + 12, { width: CW - 24 });
    doc.y += 8;
  });

  // ============ PAGE 3 — PERFORMANCE ANALYTICS ============
  doc.addPage();
  sectionHeader('Performance Analytics', 'Score distribution and competency-level results.');
  subhead('Score distribution', `${data.marked.length} marked candidates`);
  const bucketLabels = ['0–19%', '20–39%', '40–59%', '60–79%', '80–100%'];
  const bucketColors = ['#E5484D', '#F76808', '#D4A72C', '#3B82F6', '#30A46C'];
  const maxBucket = Math.max(1, ...data.buckets);
  data.buckets.forEach((n, i) => { hbar(doc.y, bucketLabels[i], n, maxBucket, bucketColors[i], String(n), 70); doc.y += 17; });
  if (data.marked.length) {
    const top = data.buckets.indexOf(Math.max(...data.buckets));
    doc.font('Helvetica').fontSize(8.5).fillColor(C.dim)
      .text(`The largest concentration of candidates scored ${bucketLabels[top]}.`, ML, doc.y + 4);
  }
  doc.y += 30;

  subhead('Competency performance', 'Average score by domain');
  if (!data.competency.length) {
    doc.font('Helvetica').fontSize(9).fillColor(C.dim).text('No marked submissions yet.', ML, doc.y);
    doc.y += 20;
  }
  data.competency.forEach((c) => {
    hbar(doc.y, c.label, c.percent ?? 0, 100, (c.percent ?? 0) < exam.pass_mark ? '#E5484D' : '#3B82F6', c.percent != null ? `${c.percent}%` : '—');
    doc.y += 17;
  });
  doc.y += 10;
  if (weak.length) {
    const by = doc.y;
    doc.roundedRect(ML, by, CW, 46, 6).fill('#FDECEC');
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.red).text('INSIGHT', ML + 12, by + 9, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(C.ink)
      .text(`Focus the next learning cycle on ${weak.map((w) => w.label).join(' and ')}`, ML + 12, by + 19, { width: CW - 24, lineBreak: false });
    doc.font('Helvetica').fontSize(8).fillColor(C.dim)
      .text(`The only competency area(s) below the ${exam.pass_mark}% pass benchmark.`, ML + 12, by + 32, { width: CW - 24, lineBreak: false });
    doc.y = by + 56;
  } else if (data.competency.length) {
    const by = doc.y;
    doc.roundedRect(ML, by, CW, 34, 6).fill('#EAF6EE');
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.green).text('INSIGHT', ML + 12, by + 8, { lineBreak: false });
    doc.font('Helvetica').fontSize(9).fillColor(C.ink)
      .text(`All competency areas scored at or above the ${exam.pass_mark}% pass benchmark.`, ML + 12, by + 18, { lineBreak: false });
    doc.y = by + 44;
  }

  // ============ INTELLIGENT REPORT (rule-based; optional AI commentary) ============
  const ins = data.insights;
  if (ins) {
    doc.addPage();
    sectionHeader('Intelligent Report', 'Rule-based analysis of this period: findings, question analysis and recommendations.');
    doc.font('Helvetica').fontSize(9.5).fillColor(C.ink).text(ins.summary, ML, doc.y, { width: CW });
    doc.y += 14;
    subhead('Findings', `${ins.findings.length} finding(s)`);
    const sevColor = { critical: C.red, warn: C.amber, info: C.accent, good: C.green };
    const sevLabel = { critical: 'CRITICAL', warn: 'WATCH', info: 'INFO', good: 'GOOD' };
    for (const f of ins.findings) {
      if (doc.y > PB - 30) { doc.addPage(); doc.y = 50; }
      const fy = doc.y;
      doc.font('Helvetica-Bold').fontSize(6.5).fillColor(sevColor[f.severity] || C.dim).text(sevLabel[f.severity] || '', ML, fy + 1, { width: 48, lineBreak: false });
      doc.font('Helvetica').fontSize(8.5).fillColor(C.ink).text(f.text, ML + 52, fy, { width: CW - 52 });
      doc.y += 6;
    }
    doc.y += 8;
    if (ins.items.length) {
      if (doc.y > PB - 80) { doc.addPage(); doc.y = 50; }
      subhead('Question analysis', 'Correct rate · average mark · discrimination (top 27% minus bottom 27%)');
      const cols = [['#', 26], ['QUESTION', CW - 26 - 58 - 58 - 70 - 60], ['CORRECT', 58], ['AVG MARK', 58], ['DISCRIM.', 70], ['VERDICT', 60]];
      const header = () => {
        let x = ML; const y = doc.y; doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.dim);
        for (const [l, w] of cols) { doc.text(l, x, y, { width: w - 4, lineBreak: false }); x += w; }
        doc.y = y + 12; doc.moveTo(ML, doc.y - 3).lineTo(ML + CW, doc.y - 3).strokeColor(C.line).stroke();
      };
      header();
      for (const it of ins.items) {
        if (doc.y > PB - 14) { doc.addPage(); doc.y = 50; header(); }
        const vals = [String(it.position), String(it.prompt || '').replace(/\s+/g, ' ').slice(0, 90),
          it.correct_rate == null ? '—' : `${Math.round(it.correct_rate * 100)}%`, it.facility == null ? '—' : `${Math.round(it.facility * 100)}%`,
          it.discrimination == null ? '—' : it.discrimination.toFixed(2), it.verdict_label || '—'];
        let x = ML; const y = doc.y;
        doc.font(it.review ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5).fillColor(it.review ? C.red : C.ink);
        vals.forEach((v, i) => { doc.text(v, x, y, { width: cols[i][1] - 4, lineBreak: false }); x += cols[i][1]; });
        doc.y = y + 12;
      }
      doc.y += 8;
    }
    if (doc.y > PB - 60) { doc.addPage(); doc.y = 50; }
    subhead('Recommendations', '');
    ins.recommendations.forEach((r, i) => {
      if (doc.y > PB - 24) { doc.addPage(); doc.y = 50; }
      const ry = doc.y;
      doc.font('Helvetica-Bold').fontSize(9).fillColor(C.accent).text(String(i + 1).padStart(2, '0'), ML, ry, { lineBreak: false });
      doc.font('Helvetica').fontSize(8.5).fillColor(C.ink).text(r.text, ML + 24, ry, { width: CW - 24 });
      doc.y += 6;
    });
    const com = data.commentary;
    if (com) {
      doc.y += 8;
      if (doc.y > PB - 80) { doc.addPage(); doc.y = 50; }
      subhead('AI commentary', `Prepared ${new Date(com.created_at).toLocaleDateString('en-GB')}${com.stale ? ' · data changed since' : ''}`);
      doc.font('Helvetica').fontSize(8.5).fillColor(C.ink).text(com.summary, ML, doc.y, { width: CW });
      doc.y += 6;
      for (const line of [...(com.interpretation || []), ...(com.recommendations || [])]) {
        if (doc.y > PB - 20) { doc.addPage(); doc.y = 50; }
        doc.text(`• ${line}`, ML, doc.y, { width: CW }); doc.y += 3;
      }
      if (com.caveats?.length) doc.font('Helvetica').fontSize(7.5).fillColor(C.dim).text(com.caveats.join(' '), ML, doc.y + 4, { width: CW });
    }
  }

  // ============ PAGE 4+ — CANDIDATE RESULTS ============
  doc.addPage();
  sectionHeader('Candidate Results', 'Ranked results with status, duration and integrity flags.');
  subhead('Top performers', 'Provisional results');
  tableHeader();
  data.marked.slice(0, 5).forEach(tableRow);
  doc.y += 10;
  subhead('All candidate results', `${rows.length} attempt(s) · full export available in CSV / Excel`);
  tableHeader();
  rows.forEach(tableRow);
  doc.y += 8;
  if (doc.y > PB - 30) { doc.addPage(); doc.y = 50; }
  doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim).text('RESULT STATUS DEFINITIONS', ML, doc.y);
  doc.font('Helvetica').fontSize(8).fillColor(C.dim)
    .text(`Passed — score at or above ${exam.pass_mark}%.   Failed — score below ${exam.pass_mark}%.   Pending — awaiting marking.   Integrity alerts require review before approval.`, ML, doc.y + 11, { width: CW });

  // ============ PAGE 5 — ASSESSMENT INTEGRITY ============
  doc.addPage();
  sectionHeader('Assessment Integrity', 'Violation trends, flagged candidates and formal review sign-off.');
  subhead('Violation overview', `${data.totalViolations} event(s) · ${data.flagged.length} candidate(s)`);
  if (!data.totalViolations) {
    doc.font('Helvetica').fontSize(9).fillColor(C.green).text('No violations were recorded for this assessment.', ML, doc.y);
    doc.y += 20;
  }
  const maxViol = Math.max(1, ...data.violationTypes.map((v) => v.n));
  data.violationTypes.forEach((v) => {
    hbar(doc.y, VIOLATION_LABELS[v.label] || v.label, v.n, maxViol, '#E5484D',
      `${v.n} (${Math.round((v.n / Math.max(1, data.totalViolations)) * 100)}%)`);
    doc.y += 17;
  });
  doc.y += 12;

  if (data.flagged.length) {
    const top = data.flagged[0];
    const by = doc.y;
    doc.roundedRect(ML, by, CW, 50, 6).fill('#FDECEC');
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.red).text('HIGHEST RISK CANDIDATE', ML + 12, by + 9, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(C.ink).text(top.name || top.email, ML + 12, by + 20, { lineBreak: false });
    doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(`Candidate ID  ${top.candidate_no || '—'}`, ML + 12, by + 35, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(C.red)
      .text(`${top.violations} VIOLATIONS · ${riskLevel(top.violations)} RISK`, ML + 12, by + 18, { width: CW - 24, align: 'right' });
    doc.y = by + 64;

    subhead('Flagged candidates requiring review', '');
    const fCols = [
      { label: 'CANDIDATE', w: 150 }, { label: 'ID', w: 70 }, { label: 'COUNT', w: 55 },
      { label: 'PRIMARY EVENT', w: 150 }, { label: 'RISK', w: 90 },
    ];
    let x = ML;
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim);
    { const y = doc.y; for (const c of fCols) { doc.text(c.label, x, y, { lineBreak: false }); x += c.w; } doc.y = y; }
    doc.y += 11;
    doc.moveTo(ML, doc.y).lineTo(ML + CW, doc.y).strokeColor(C.line).stroke();
    doc.y += 5;
    data.flagged.slice(0, 10).forEach((fRow) => {
      if (doc.y > PB - 130) return; // keep room for the sign-off block
      const primary = data.primaryEvent[fRow.attempt_id];
      const cells = [fRow.name || fRow.email, fRow.candidate_no || '—', String(fRow.violations),
        primary ? (VIOLATION_LABELS[primary.type] || primary.type) : '—', riskLevel(fRow.violations)];
      let cx = ML;
      const cy = doc.y;
      doc.font('Helvetica').fontSize(8.5);
      cells.forEach((val, i) => {
        doc.fillColor(i === 4 ? (val === 'HIGH' ? C.red : val === 'MEDIUM' ? C.amber : C.green) : C.ink)
          .text(val, cx, cy, { width: fCols[i].w - 6, lineBreak: false, ellipsis: true });
        cx += fCols[i].w;
      });
      doc.y = cy + 15;
    });
    doc.y += 10;
  }

  // Review + sign-off
  if (doc.y > PB - 120) { doc.addPage(); doc.y = 50; }
  subhead('Review notes and approval', '');
  doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim).text('EXAMINER COMMENTS', ML, doc.y);
  doc.y += 14;
  for (let i = 0; i < 2; i++) {
    doc.moveTo(ML, doc.y + 8).lineTo(ML + CW, doc.y + 8).strokeColor(C.line).stroke();
    doc.y += 20;
  }
  doc.y += 10;
  const signW = (CW - 40) / 3;
  const sy = doc.y; // the three signature columns share one origin
  ['PREPARED BY', 'REVIEWED BY', 'APPROVED BY'].forEach((label, i) => {
    const sx = ML + i * (signW + 20);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim).text(label, sx, sy, { lineBreak: false });
    doc.moveTo(sx, sy + 30).lineTo(sx + signW, sy + 30).strokeColor(C.ink).lineWidth(0.7).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(C.dim).text('Name / signature', sx, sy + 34, { lineBreak: false });
    doc.moveTo(sx, sy + 58).lineTo(sx + signW, sy + 58).strokeColor(C.ink).stroke();
    doc.text('Date', sx, sy + 62, { lineBreak: false });
  });
  doc.y = sy + 72;

  // Footer on every page (needs bufferPages)
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = doc.page.height - 30;
    doc.font('Helvetica').fontSize(6.5).fillColor(C.dim);
    doc.text('CONFIDENTIAL — Examination performance report', ML, fy, { lineBreak: false });
    doc.text(`Generated ${generated}`, ML, fy, { width: CW, align: 'center', lineBreak: false });
    doc.text(`PAGE ${i + 1} OF ${pages.count}`, ML, fy, { width: CW, align: 'right', lineBreak: false });
    doc.page.margins.bottom = savedBottom;
  }
}
