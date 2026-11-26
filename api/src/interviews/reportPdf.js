// The report of one live interview as a PDF (pdfkit): who met whom, the
// panel's own scores beside the AI assistant's proposal, the evidence per
// competency, strengths and concerns, a summary of each answer, every
// interviewer's scorecard and, when asked for, the transcript.
// Pure: it draws what it is given (see reportBundle in interviewRoutes.js).
import PDFDocument from 'pdfkit';
import { clock } from './assistText.js';

const REC = { strong_yes: 'Strong yes', yes: 'Yes', maybe: 'Maybe', no: 'No' };
const C = { ink: '#111827', dim: '#6B7280', line: '#E5E7EB', accent: '#0055FF', ai: '#2563EB', track: '#EEF0F4', tile: '#F3F4F6', good: '#1A7F37', warn: '#B45309' };
// The standard PDF fonts cover Latin text only: anything else would print as garbage
const safe = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x09\x0A\x20-\x7E -ÿ]/g, '');
const fmtDate = (d) => (d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const val = (scores, id) => { const n = Number(scores?.[id] ?? scores?.[String(id)]); return Number.isFinite(n) && n > 0 ? n : null; };
const one = (n) => (n == null ? 'n/a' : String(Math.round(n * 10) / 10));

export function interviewReportPdf(d) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 78, bottom: 56, left: 40, right: 40 }, bufferPages: true, info: { Title: `Interview report - ${safe(d.candidate.name || d.candidate.email)}` } });
  const ML = 40, CW = doc.page.width - 80, PB = doc.page.height - 56;
  const brand = safe(d.company?.name || 'Signhire');
  const who = safe(d.candidate.name || d.candidate.email);
  const generated = fmtDate(new Date());
  const logoMatch = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(d.company?.logo || '');
  const logo = logoMatch ? Buffer.from(logoMatch[2], 'base64') : null;
  const report = d.ai?.report || null;
  const comps = d.competencies || [];
  const aiScores = report?.scores || d.aiCard?.scores || {};
  const aiNotes = report?.competency_notes || d.aiCard?.competency_notes || {};
  const panelAvg = d.summary?.per_competency || {};

  const ensure = (h) => { if (doc.y + h > PB) doc.addPage(); };
  let sectionNo = 0;
  const section = (title, note) => {
    ensure(70);
    doc.y += 8;
    const yy = doc.y;
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.accent).text(`${++sectionNo}.`, ML, yy, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.ink).text(safe(title), ML + 20, yy, { width: CW - 20 });
    if (note) doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(safe(note), ML, doc.y + 2, { width: CW });
    doc.y += 10;
  };
  const para = (text, o = {}) => {
    doc.font(o.font || 'Helvetica').fontSize(o.size || 9.5).fillColor(o.color || C.ink).text(safe(text), o.x ?? ML, doc.y, { width: o.width ?? CW, lineGap: 2 });
    doc.y += o.gap ?? 8;
  };
  const label = (text) => { ensure(30); doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.dim).text(safe(text).toUpperCase(), ML, doc.y, { width: CW, characterSpacing: 0.4 }); doc.y += 5; };
  const bullets = (items, color = C.ink) => {
    for (const it of items) {
      const h = doc.font('Helvetica').fontSize(9.5).heightOfString(safe(it), { width: CW - 14, lineGap: 2 });
      ensure(Math.min(h, 120) + 4);
      doc.circle(ML + 3, doc.y + 5, 1.6).fillColor(color).fill();
      doc.font('Helvetica').fontSize(9.5).fillColor(C.ink).text(safe(it), ML + 14, doc.y, { width: CW - 14, lineGap: 2 });
      doc.y += 4;
    }
    doc.y += 6;
  };
  const none = (text) => para(text, { font: 'Helvetica-Oblique', color: C.dim, size: 9 });

  // ---- Cover block ----
  let y = doc.y + 6;
  if (logo) { try { doc.image(logo, ML, y, { fit: [64, 64] }); } catch { /* unsupported image */ } }
  const tx = ML + (logo ? 80 : 0);
  doc.font('Helvetica-Bold').fontSize(21).fillColor(C.ink).text(who, tx, y + 2, { width: CW - (logo ? 80 : 0) });
  doc.font('Helvetica').fontSize(10.5).fillColor(C.dim).text(safe([d.interview.title, d.interview.job_title && d.interview.job_title !== d.interview.title ? d.interview.job_title : null, d.interview.department].filter(Boolean).join('  |  ')), tx, doc.y + 3, { width: CW - (logo ? 80 : 0) });
  y = Math.max(doc.y, y + 66) + 14;
  const interviewers = (d.interviewers || []).map(safe).filter(Boolean);
  const cellX = [0, 0.2, 0.44, 0.58].map((f) => ML + 12 + f * CW), cellWs = [0.2, 0.24, 0.14, 0.42].map((f) => f * CW - 16);
  doc.roundedRect(ML, y, CW, 54, 6).fill(C.tile);
  const cell = (i, lab, value) => {
    doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.dim).text(lab, cellX[i], y + 11, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink).text(safe(value) || '-', cellX[i], y + 23, { width: cellWs[i], height: 24, ellipsis: true });
  };
  cell(0, 'CANDIDATE', `${d.candidate.candidate_no ? d.candidate.candidate_no : d.candidate.email || ''}`);
  cell(1, 'INTERVIEW DATE', fmtDate(d.when?.started_at || d.when?.scheduled_at));
  cell(2, 'DURATION', d.when?.started_at && d.when?.ended_at ? clock(new Date(d.when.ended_at) - new Date(d.when.started_at)) : '');
  cell(3, interviewers.length === 1 ? 'INTERVIEWER' : 'INTERVIEWERS', interviewers.join(', '));
  doc.y = y + 68;

  // ---- 1. Overview ----
  section('Overview', 'The interviewers decide. The AI assistant read the transcript of the conversation and proposes scores for them to confirm or change.');
  const tw = (CW - 20) / 3, th = 62;
  ensure(th + 12);
  const ty = doc.y;
  const tile = (i, lab, main, sub, color) => {
    const x = ML + i * (tw + 10);
    doc.roundedRect(x, ty, tw, th, 6).fill(C.tile);
    doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.dim).text(lab.toUpperCase(), x + 10, ty + 10, { width: tw - 20, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(17).fillColor(color || C.ink).text(safe(main), x + 10, ty + 22, { width: tw - 20, lineBreak: false, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor(C.dim).text(safe(sub || ''), x + 10, ty + 44, { width: tw - 20, lineBreak: false, ellipsis: true });
  };
  const hs = d.summary?.human, as = d.summary?.ai;
  tile(0, 'Panel score', hs?.score != null ? `${hs.score} / 5  (${hs.pct}%)` : 'Not scored yet', `${d.summary?.reviewers || 0} interviewer${d.summary?.reviewers === 1 ? '' : 's'}${hs?.score != null && !hs.complete ? `, ${hs.rated} of ${hs.of} competencies` : ''}`, C.accent);
  tile(1, 'AI proposal', as?.score != null ? `${as.score} / 5  (${as.pct}%)` : 'No proposal', as?.score != null ? `suggestion only${!as.complete ? `, ${as.rated} of ${as.of} competencies` : ''}` : '', C.ai);
  const recs = (d.scorecards || []).map((s) => s.recommendation).filter(Boolean);
  const recCount = Object.entries(recs.reduce((m, r) => ({ ...m, [r]: (m[r] || 0) + 1 }), {})).map(([r, n]) => `${REC[r]}${recs.length > 1 ? ` (${n})` : ''}`).join(', ');
  tile(2, 'Recommendation', recCount || 'Not given yet', report?.recommendation ? `AI proposal: ${REC[report.recommendation]}` : 'by the interviewers');
  doc.y = ty + th + 14;
  if (report?.summary) para(report.summary);
  else none(d.ai?.error || 'No AI report was written for this interview.');
  if (report?.coverage) para(`Evidence available: ${report.coverage}`, { size: 8.5, color: C.dim });

  // ---- 2. Competencies ----
  if (comps.length) {
    section('Competencies', `Rated on the interview's scale: ${(d.scale || []).slice().sort((a, b) => a.value - b.value).map((s) => `${s.value} ${s.label}`).join(', ')}.`);
    if (comps.length >= 3) {
      const R = 82;
      ensure(2 * R + 70);
      const cx = ML + CW / 2, cy = doc.y + R + 22;
      drawRadar(doc, comps, [{ scores: panelAvg, color: C.accent }, { scores: aiScores, color: C.ai }], cx, cy, R);
      doc.y = cy + R + 30;
      const ly = doc.y;
      doc.circle(ML + CW / 2 - 78, ly + 4, 3.5).fillColor(C.accent).fill();
      doc.font('Helvetica').fontSize(8).fillColor(C.ink).text('Panel average', ML + CW / 2 - 70, ly, { lineBreak: false });
      doc.circle(ML + CW / 2 + 12, ly + 4, 3.5).fillColor(C.ai).fill();
      doc.fillColor(C.ink).text('AI proposal', ML + CW / 2 + 20, ly, { lineBreak: false });
      doc.y = ly + 20;
    }
    for (const c of comps) {
      const note = safe(aiNotes[c.id] ?? aiNotes[String(c.id)] ?? '');
      const noteH = note ? doc.font('Helvetica').fontSize(8.5).heightOfString(note, { width: CW, lineGap: 1.5 }) : 0;
      ensure(46 + Math.min(noteH, 80));
      const yy = doc.y;
      doc.font('Helvetica-Bold').fontSize(10).fillColor(C.ink).text(safe(c.name) + (d.show_weights && c.weight != null ? `  (${c.weight}%)` : ''), ML, yy, { width: CW, lineBreak: false, ellipsis: true });
      const bar = (row, lab, v, color) => {
        const by = yy + 16 + row * 11, bx = ML + 78, bw = CW - 78 - 40;
        doc.font('Helvetica').fontSize(7.5).fillColor(C.dim).text(lab, ML, by - 1, { lineBreak: false });
        doc.roundedRect(bx, by, bw, 6, 3).fill(C.track);
        if (v != null) doc.roundedRect(bx, by, Math.max(6, (bw * v) / 5), 6, 3).fill(color);
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(v != null ? color : C.dim).text(one(v), ML + CW - 36, by - 2, { width: 36, align: 'right', lineBreak: false });
      };
      bar(0, 'Panel average', val(panelAvg, c.id), C.accent);
      bar(1, 'AI proposal', val(aiScores, c.id), C.ai);
      doc.y = yy + 42;
      if (note) { doc.font('Helvetica').fontSize(8.5).fillColor(C.dim).text(note, ML, doc.y, { width: CW, lineGap: 1.5 }); doc.y += 4; }
      doc.y += 6;
    }
  }

  // ---- 3. Strengths and concerns ----
  section('Strengths and concerns', 'From the AI assistant, on what the candidate said.');
  if (report?.strengths?.length || report?.concerns?.length) {
    if (report.strengths?.length) { label('Strengths'); bullets(report.strengths, C.good); }
    if (report.concerns?.length) { label('Concerns'); bullets(report.concerns, C.warn); }
  } else none('Not available.');

  // ---- 4. Questions and answers ----
  section('Questions and answers', 'A summary of what was asked and answered, in order.');
  if (report?.answers?.length) {
    report.answers.forEach((a, i) => {
      const comp = comps.find((c) => c.id === a.competency_id);
      ensure(60);
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(C.ink).text(safe(`${i + 1}. ${a.question}`), ML, doc.y, { width: CW, lineGap: 1.5 });
      if (comp) { doc.font('Helvetica').fontSize(7.5).fillColor(C.dim).text(safe(comp.name), ML, doc.y + 1, { width: CW }); }
      doc.y += 3;
      if (a.summary) para(a.summary, { gap: 3 });
      if (a.assessment) para(a.assessment, { font: 'Helvetica-Oblique', color: C.dim, size: 9, gap: 3 });
      doc.y += 7;
    });
  } else none('Not available.');

  // ---- 5. The interviewers' scorecards ----
  section("The interviewers' scorecards", 'What each interviewer recorded. These, not the AI proposal, are the scores of the interview.');
  if (!d.scorecards?.length) none('No interviewer has saved a scorecard yet.');
  for (const s of d.scorecards || []) {
    ensure(50);
    const yy = doc.y;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(C.ink).text(safe(s.reviewer_name || 'Interviewer'), ML, yy, { lineBreak: false });
    const w = s.weighted;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.accent).text(`${w?.score != null ? `${w.score} / 5` : 'not scored'}${s.recommendation ? `   ${REC[s.recommendation]}` : ''}`, ML, yy + 1, { width: CW, align: 'right', lineBreak: false });
    doc.y = yy + 17;
    for (const c of comps) {
      const v = val(s.scores, c.id);
      const n = safe(s.competency_notes?.[c.id] ?? s.competency_notes?.[String(c.id)] ?? '');
      ensure(16);
      const ry = doc.y;
      doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(safe(c.name), ML + 8, ry, { width: CW - 60, lineBreak: false, ellipsis: true });
      doc.font('Helvetica-Bold').fontSize(9).fillColor(v != null ? C.ink : C.dim).text(v != null ? `${v} / 5` : '-', ML, ry, { width: CW, align: 'right', lineBreak: false });
      doc.y = ry + 12;
      if (n) { doc.font('Helvetica').fontSize(8.5).fillColor(C.dim).text(n, ML + 8, doc.y, { width: CW - 16, lineGap: 1.5 }); doc.y += 3; }
    }
    if (s.strengths) para(`Strengths: ${s.strengths}`, { size: 9, gap: 3 });
    if (s.concerns) para(`Concerns: ${s.concerns}`, { size: 9, gap: 3 });
    doc.y += 4;
    doc.moveTo(ML, doc.y).lineTo(ML + CW, doc.y).strokeColor(C.line).lineWidth(0.7).stroke();
    doc.y += 8;
  }

  // ---- 6. To verify next ----
  if (report?.follow_up?.length) {
    section('To verify next', 'Points a further interview round or a reference check should confirm.');
    bullets(report.follow_up, C.ai);
  }

  // ---- 7. Transcript ----
  if (d.transcript?.length) {
    doc.addPage();
    section('Transcript', 'Written automatically from the conversation (speech to text): small errors are possible. The audio itself was not recorded.');
    const t0 = d.transcript[0].at;
    for (const t of d.transcript) {
      const cand = t.role === 'candidate';
      ensure(28);
      const ly = doc.y, name = safe(`${cand ? who : t.speaker || 'Interviewer'}${cand ? '' : ' (interviewer)'}`);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(cand ? C.accent : C.ai).text(name, ML, ly, { lineBreak: false });
      const nw = doc.widthOfString(name);
      doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(clock(t.at - t0), ML + nw + 8, ly, { lineBreak: false });
      doc.y = ly + 11;
      doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(safe(t.body), ML, doc.y, { width: CW, lineGap: 1.5 });
      doc.y += 6;
    }
  }

  // Header and footer on every page
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    const m = doc.page.margins, saved = { top: m.top, bottom: m.bottom };
    m.top = 0; m.bottom = 0;
    doc.font('Helvetica-Bold').fontSize(11).fillColor(C.ink).text(brand, ML, 34, { lineBreak: false });
    doc.font('Helvetica').fontSize(7).fillColor(C.dim).text('INTERVIEW REPORT', ML, 48, { lineBreak: false });
    doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(who, ML, 40, { width: CW, align: 'right', lineBreak: false });
    doc.moveTo(ML, 62).lineTo(ML + CW, 62).strokeColor(C.line).lineWidth(1).stroke();
    const fy = doc.page.height - 30;
    doc.font('Helvetica').fontSize(7).fillColor(C.dim);
    doc.text('CONFIDENTIAL. For recruitment use only.', ML, fy, { lineBreak: false });
    doc.text(`Generated ${generated}`, ML, fy, { width: CW, align: 'center', lineBreak: false });
    doc.text(`PAGE ${i + 1} OF ${pages.count}`, ML, fy, { width: CW, align: 'right', lineBreak: false });
    m.top = saved.top; m.bottom = saved.bottom;
  }
  return doc;
}

// One axis per competency, 1 at the centre ring to 5 at the edge; one outline per series
function drawRadar(doc, comps, series, cx, cy, R) {
  const n = comps.length;
  const ang = (i) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r];
  doc.save();
  for (let k = 1; k <= 5; k++) {
    for (let i = 0; i < n; i++) { const [x, y] = pt(i, (R * k) / 5); if (i === 0) doc.moveTo(x, y); else doc.lineTo(x, y); }
    doc.closePath().lineWidth(0.5).strokeColor(k === 5 ? '#C9CED8' : '#E3E6EC').stroke();
  }
  for (let i = 0; i < n; i++) { const [x, y] = pt(i, R); doc.moveTo(cx, cy).lineTo(x, y).lineWidth(0.5).strokeColor('#E3E6EC').stroke(); }
  for (const s of series) {
    const vals = comps.map((c) => val(s.scores, c.id));
    if (!vals.some((v) => v != null)) continue;
    vals.forEach((v, i) => { const [x, y] = pt(i, (R * (v || 0)) / 5); if (i === 0) doc.moveTo(x, y); else doc.lineTo(x, y); });
    doc.closePath().fillOpacity(0.14).fillColor(s.color).fill();
    doc.fillOpacity(1);
    vals.forEach((v, i) => { const [x, y] = pt(i, (R * (v || 0)) / 5); if (i === 0) doc.moveTo(x, y); else doc.lineTo(x, y); });
    doc.closePath().lineWidth(1.2).strokeColor(s.color).stroke();
    vals.forEach((v, i) => { if (v == null) return; const [x, y] = pt(i, (R * v) / 5); doc.circle(x, y, 2).fillColor(s.color).fill(); });
  }
  doc.font('Helvetica-Bold').fontSize(7).fillColor('#111827');
  for (let k = 0; k < n; k++) {
    const a = ang(k), [x, y] = pt(k, R + 9), w = 96, cos = Math.cos(a);
    const text = safe(comps[k].name);
    const tx = cos > 0.2 ? x : cos < -0.2 ? x - w : x - w / 2;
    const h = doc.heightOfString(text, { width: w });
    const ty = Math.sin(a) < -0.2 ? y - h : Math.sin(a) > 0.2 ? y : y - h / 2;
    doc.text(text, tx, ty, { width: w, align: cos > 0.2 ? 'left' : cos < -0.2 ? 'right' : 'center' });
  }
  doc.restore();
}
