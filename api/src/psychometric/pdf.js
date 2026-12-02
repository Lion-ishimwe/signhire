// Talent Insights PDF report (pdfkit): cover, indicators, radar graph,
// personalised analysis, detailed table, comments, general profile.

export const CLUSTER_COLORS = ['#3B82F6', '#EC4899', '#22C55E', '#A855F7', '#F59E0B', '#14B8A6', '#EF4444', '#6366F1'];

// Radar ("spider") chart of the profile, one filled wedge run per group of
// consecutive dimensions sharing a cluster, so the groups read as colours.
function drawRadar(doc, dims, cx, cy, R, colorOfCluster) {
  const n = dims.length;
  if (!n) return;
  const ang = (i) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  const pt = (i, r) => [cx + Math.cos(ang(i)) * r, cy + Math.sin(ang(i)) * r];
  doc.save();
  for (const k of [2, 4, 6, 8, 10]) {
    doc.circle(cx, cy, (R * k) / 10).lineWidth(0.5).strokeColor(k === 10 ? '#C9CED8' : '#E3E6EC');
    if (k === 10) doc.undash(); else doc.dash(2, { space: 2 });
    doc.stroke();
  }
  doc.undash();
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, R);
    doc.moveTo(cx, cy).lineTo(x, y).lineWidth(0.5).strokeColor('#E3E6EC').stroke();
  }
  // filled runs per cluster
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && (dims[j + 1].cluster || '') === (dims[i].cluster || '')) j++;
    const color = colorOfCluster(dims[i].cluster || '');
    doc.moveTo(cx, cy);
    for (let k = i; k <= j; k++) {
      const [x, y] = pt(k, (R * (dims[k].score10 || 0)) / 10);
      doc.lineTo(x, y);
    }
    doc.closePath().fillOpacity(0.35).fillColor(color).fill();
    i = j + 1;
  }
  doc.fillOpacity(1);
  // outline through every point
  for (let k = 0; k < n; k++) {
    const [x, y] = pt(k, (R * (dims[k].score10 || 0)) / 10);
    if (k === 0) doc.moveTo(x, y); else doc.lineTo(x, y);
  }
  doc.closePath().lineWidth(1).strokeColor('#6B7280').stroke();
  for (let k = 0; k < n; k++) {
    const [x, y] = pt(k, (R * (dims[k].score10 || 0)) / 10);
    doc.circle(x, y, 2).fillColor(colorOfCluster(dims[k].cluster || '')).fill();
  }
  // labels
  doc.font('Helvetica-Bold').fontSize(7).fillColor('#111827');
  for (let k = 0; k < n; k++) {
    const a = ang(k);
    const [x, y] = pt(k, R + 10);
    const label = `${dims[k].name} (${dims[k].score10 ?? 'n/a'})`;
    const w = 78;
    const cos = Math.cos(a);
    let tx = x, align = 'center';
    if (cos > 0.2) { align = 'left'; tx = x; }
    else if (cos < -0.2) { align = 'right'; tx = x - w; }
    else tx = x - w / 2;
    const h = doc.heightOfString(label, { width: w });
    const ty = Math.sin(a) < -0.2 ? y - h : Math.sin(a) > 0.2 ? y : y - h / 2;
    doc.text(label, tx, ty, { width: w, align });
  }
  doc.restore();
}

export function renderPsychPdf(doc, r) {
  const C = { ink: '#111827', dim: '#6B7280', line: '#E5E7EB', accent: '#0055FF', track: '#EEF0F4', low: '#B45309', mid: '#1A73E8', high: '#1A7F37', tile: '#F3F4F6' };
  const ML = 40, CW = doc.page.width - 80, PB = doc.page.height - 60;
  const brand = r.company?.name || 'Signhire';
  const who = r.participant.name || r.participant.email;
  const generated = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const colorOf = (b) => (b === 'low' ? C.low : b === 'high' ? C.high : C.mid);
  const clusterNames = [...new Set(r.dimensions.map((d) => d.cluster || ''))];
  const colorOfCluster = (name) => CLUSTER_COLORS[clusterNames.indexOf(name) % CLUSTER_COLORS.length];
  const logoMatch = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(r.company?.logo || '');
  const logo = logoMatch ? Buffer.from(logoMatch[2], 'base64') : null;
  const bandLabel = (b) => (b === 'low' ? 'Low' : b === 'high' ? 'High' : b === 'moderate' ? 'Moderate' : 'n/a');

  const pageHeader = () => {
    doc.font('Helvetica-Bold').fontSize(11).fillColor(C.ink).text(brand, ML, 34, { lineBreak: false });
    doc.font('Helvetica').fontSize(7).fillColor(C.dim).text('PSYCHOMETRIC ASSESSMENT REPORT', ML, 48, { lineBreak: false });
    doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(who, ML, 40, { width: CW, align: 'right' });
    doc.moveTo(ML, 62).lineTo(ML + CW, 62).strokeColor(C.line).lineWidth(1).stroke();
    doc.y = 76; doc.x = ML;
  };
  const ensure = (h) => { if (doc.y + h > PB) { doc.addPage(); pageHeader(); } };
  const section = (n, title, note) => {
    ensure(60);
    doc.y += 6;
    const yy = doc.y;
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.accent).text(`${n}.`, ML, yy, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.ink).text(title, ML + 18, yy);
    if (note) doc.font('Helvetica').fontSize(8).fillColor(C.dim).text(note, ML, doc.y + 2, { width: CW });
    doc.y += 10;
  };
  const para = (text, opts = {}) => {
    const h = doc.heightOfString(text, { width: CW, lineGap: 2 });
    ensure(Math.min(h + 10, 240));
    doc.font(opts.font || 'Helvetica').fontSize(opts.size || 9.5).fillColor(opts.color || C.ink).text(text, ML, doc.y, { width: CW, lineGap: 2 });
    doc.y += 8;
  };

  // ---- Cover block ----
  let y = 90;
  if (logo) { try { doc.image(logo, ML, y, { fit: [70, 70] }); } catch { /* unsupported */ } }
  const tx = ML + (logo ? 86 : 0);
  doc.font('Helvetica-Bold').fontSize(22).fillColor(C.ink).text(r.test.title, tx, y + 4, { width: CW - (logo ? 86 : 0) });
  doc.font('Helvetica').fontSize(10).fillColor(C.dim).text('Psychometric assessment report', tx, doc.y + 2);
  y = Math.max(doc.y, y + 78) + 16;
  doc.roundedRect(ML, y, CW, 64, 6).fill(C.tile);
  const cell = (x, label, value) => {
    doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.dim).text(label, x, y + 12, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(C.ink).text(value, x, y + 24, { width: CW / 3 - 20, lineBreak: false, ellipsis: true });
  };
  cell(ML + 14, 'PARTICIPANT', `${who}${r.participant.candidate_no ? `  (${r.participant.candidate_no})` : ''}`);
  cell(ML + 14 + CW / 3, 'COMPLETED', r.submitted_at ? new Date(r.submitted_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  if (r.limited) cell(ML + 14 + (2 * CW) / 3, 'REPORT', 'Summary');
  else cell(ML + 14 + (2 * CW) / 3, 'STATEMENTS ANSWERED', `${r.answered} of ${r.items}`);
  doc.font('Helvetica').fontSize(7.5).fillColor(C.dim)
    .text('Scores are on a 1 to 10 scale: below 3.5 low, 3.5 to 7.4 moderate, 7.5 and above high. There are no right or wrong profiles.', ML + 14, y + 46, { width: CW - 28 });
  doc.y = y + 80;

  // ---- 1. Indicators ----
  section(1, r.limited ? 'Result' : 'Indicators', r.limited ? 'The overall result of this assessment.' : 'The profile at a glance.');
  const ind = r.indicators || {};
  const tw = (CW - 20) / 3, th = 58;
  const tile = (x, label, main, sub, color) => {
    doc.roundedRect(x, doc.y, tw, th, 6).fill(C.tile);
    doc.font('Helvetica-Bold').fontSize(6.5).fillColor(C.dim).text(label.toUpperCase(), x + 10, doc.y + 9, { width: tw - 20, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(15).fillColor(color || C.ink).text(main, x + 10, doc.y + 20, { width: tw - 20, lineBreak: false, ellipsis: true });
    doc.font('Helvetica').fontSize(7).fillColor(C.dim).text(sub || '', x + 10, doc.y + 40, { width: tw - 20, lineBreak: false, ellipsis: true });
  };
  ensure(th + 10);
  const hi = ind.highest?.[0], lo = ind.lowest?.[0];
  const ty0 = doc.y;
  tile(ML, 'Average score', ind.average != null ? `${ind.average} / 10` : 'n/a', r.limited ? 'across the whole assessment' : `${r.dimensions.length} dimensions`);
  if (!r.limited) {
    doc.y = ty0;
    tile(ML + tw + 10, 'Strongest dimension', hi ? `${hi.score10}` : 'n/a', hi ? hi.name : '', hi && colorOf(hi.band));
    doc.y = ty0;
    tile(ML + 2 * (tw + 10), 'Lowest dimension', lo ? `${lo.score10}` : 'n/a', lo ? lo.name : '', lo && colorOf(lo.band));
  }
  doc.y = ty0 + th + 12;
  if (ind.clusters?.length > 1) {
    ensure(20 + ind.clusters.length * 16);
    doc.font('Helvetica-Bold').fontSize(8).fillColor(C.dim).text('GROUP AVERAGES', ML, doc.y);
    doc.y += 12;
    for (const c of ind.clusters) {
      const yy = doc.y;
      doc.circle(ML + 4, yy + 4, 3.5).fillColor(colorOfCluster(c.name)).fill();
      doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(c.name || 'Ungrouped', ML + 14, yy, { width: 200, lineBreak: false });
      doc.roundedRect(ML + 220, yy + 2, CW - 280, 6, 3).fill(C.track);
      doc.roundedRect(ML + 220, yy + 2, Math.max(6, ((CW - 280) * c.avg) / 10), 6, 3).fill(colorOfCluster(c.name));
      doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink).text(`${c.avg}`, ML + CW - 50, yy, { width: 50, align: 'right', lineBreak: false });
      doc.y = yy + 16;
    }
  }

  // The graph, the analysis per dimension and the table are for the platform owner only
  if (!r.limited) {
  // ---- 2. The graph ----
  doc.addPage(); pageHeader();
  section(2, 'The graph', 'Each axis is one dimension, scored from the centre (1) to the edge (10). Colours group related dimensions.');
  const R = Math.min(170, (CW - 200) / 2);
  const gy = doc.y + R + 40;
  drawRadar(doc, r.dimensions, ML + CW / 2, gy, R, colorOfCluster);
  doc.y = gy + R + 48;
  let lx = ML;
  doc.font('Helvetica').fontSize(8);
  for (const name of clusterNames) {
    const label = name || 'Ungrouped';
    const w = doc.widthOfString(label) + 22;
    if (lx + w > ML + CW) { lx = ML; doc.y += 14; }
    doc.circle(lx + 4, doc.y + 4, 3.5).fillColor(colorOfCluster(name)).fill();
    doc.fillColor(C.ink).text(label, lx + 12, doc.y, { lineBreak: false });
    lx += w;
  }
  doc.y += 18;

  // ---- 3. Personalised analysis ----
  doc.addPage(); pageHeader();
  section(3, 'Personalised analysis', 'What each score suggests about how this person tends to think and behave at work.');
  if (r.narrative_status !== 'ready') {
    para(r.narrative_status === 'pending' ? 'The written analysis is still being prepared.' : 'No written analysis is available for this report.', { font: 'Helvetica-Oblique', color: C.dim, size: 9 });
  }
  for (const d of r.dimensions) {
    const text = d.interpretation;
    if (!text) continue;
    const h = doc.heightOfString(text, { width: CW, lineGap: 2 }) + 30;
    ensure(Math.min(h, 200));
    const yy = doc.y;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(C.ink).text(d.name, ML, yy, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(colorOf(d.band)).text(`${d.score10} / 10${d.percentile != null ? `   P${d.percentile} · sten ${d.sten}` : ''}   ${bandLabel(d.band)}`, ML, yy + 1, { width: CW, align: 'right' });
    doc.y = yy + 16;
    doc.font('Helvetica').fontSize(9.5).fillColor(C.ink).text(text, ML, doc.y, { width: CW, lineGap: 2 });
    doc.y += 12;
  }

  // ---- 4. The detailed table ----
  doc.addPage(); pageHeader();
  section(4, 'The detailed table', 'Every dimension with its group, score and level.');
  const cols = [{ label: 'DIMENSION', w: 150 }, { label: 'GROUP', w: 100 }, { label: 'SCORE', w: 46 }, { label: 'LEVEL', w: 60 }, { label: 'PROFILE', w: CW - 356 }];
  const tableHeader = () => {
    let x = ML;
    doc.font('Helvetica-Bold').fontSize(7).fillColor(C.dim);
    for (const c of cols) { doc.text(c.label, x, doc.y, { width: c.w - 4, lineBreak: false }); x += c.w; }
    doc.y += 11;
    doc.moveTo(ML, doc.y).lineTo(ML + CW, doc.y).strokeColor(C.line).stroke();
    doc.y += 5;
  };
  tableHeader();
  for (const d of r.dimensions) {
    if (doc.y > PB - 16) { doc.addPage(); pageHeader(); tableHeader(); }
    const yy = doc.y;
    let x = ML;
    doc.font('Helvetica').fontSize(8.5).fillColor(C.ink).text(d.name, x, yy, { width: cols[0].w - 6, lineBreak: false, ellipsis: true }); x += cols[0].w;
    doc.fillColor(C.dim).text(d.cluster || '', x, yy, { width: cols[1].w - 6, lineBreak: false, ellipsis: true }); x += cols[1].w;
    doc.font('Helvetica-Bold').fillColor(colorOf(d.band)).text(d.score10 != null ? `${d.score10}${d.percentile != null ? ` (P${d.percentile})` : ''}` : 'n/a', x, yy, { width: cols[2].w - 6, lineBreak: false }); x += cols[2].w;
    doc.font('Helvetica').fillColor(colorOf(d.band)).text(bandLabel(d.band), x, yy, { width: cols[3].w - 6, lineBreak: false }); x += cols[3].w;
    doc.roundedRect(x, yy + 3, cols[4].w - 10, 6, 3).fill(C.track);
    if (d.score10 != null) doc.roundedRect(x, yy + 3, Math.max(6, ((cols[4].w - 10) * d.score10) / 10), 6, 3).fill(colorOf(d.band));
    doc.y = yy + 16;
  }

  }

  // ---- 5. Comments ----
  section(r.limited ? 2 : 5, 'Comments', 'Observations recorded by the assessor.');
  para(r.notes ? r.notes : 'No comments recorded.', r.notes ? {} : { font: 'Helvetica-Oblique', color: C.dim, size: 9 });

  // ---- 6. General profile ----
  section(r.limited ? 3 : 6, 'General profile');
  if (r.overall) para(r.overall);
  else para(r.narrative_status === 'pending' ? 'The general profile is still being prepared.' : 'No general profile is available for this report.', { font: 'Helvetica-Oblique', color: C.dim, size: 9 });

  // Footer on every page
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    const fy = doc.page.height - 30;
    doc.font('Helvetica').fontSize(7).fillColor(C.dim);
    doc.text('CONFIDENTIAL. For recruitment use only.', ML, fy, { lineBreak: false });
    doc.text(`Generated ${generated}`, ML, fy, { width: CW, align: 'center', lineBreak: false });
    doc.text(`PAGE ${i + 1} OF ${pages.count}`, ML, fy, { width: CW, align: 'right', lineBreak: false });
    doc.page.margins.bottom = saved;
  }
}
