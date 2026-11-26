// Builds the Candidate Guide PDF (Signhire branding) from the screenshots in
// ./shots. Run from the repository root:
//
//   node docs/candidate-guide/build.mjs
//
// Output: api/src/assets/candidate-guide.pdf. That one file is attached to the
// account email of every new candidate and served by GET /api/help/candidate-guide.pdf
// (the Help page links to it).
//
// The screenshots were taken from the local demo data (a fictional candidate,
// an illustrated stand-in for the webcam). To refresh one, replace the PNG of
// the same name: the positions of the numbered markers below are in CSS pixels
// of a 1280-wide browser window.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(path.join(ROOT, 'api', 'package.json'));
const PDFDocument = require('pdfkit');

const SITE = 'signhire.rw';
const OUT = path.join(ROOT, 'api', 'src', 'assets', 'candidate-guide.pdf');
const SHOT = (n) => path.join(HERE, 'shots', n + '.png');
const LOGO = path.join(HERE, 'logo.png'); // docs/brand/signhire-logo.png, cropped to the artwork

// Signhire colours: blue #0055FF, green #0AD5A1, navy #06042E, on cool neutrals
const BLUE = '#0055FF', BLUE_SOFT = '#EAF1FF', BLUE_PALE = '#D6E4FF', INK = '#06042E', TEXT = '#333843', MUTED = '#6B7280';
const STEEL = '#8FA3C4', MIST = '#F3F6FB', LINE = '#D9E0EC', EDGE = '#C5CEDD', WHITE = '#FFFFFF', GREEN = '#0AD5A1', GREEN_INK = '#078A68';

const PW = 595.28, PH = 841.89, M = 46, CW = PW - 2 * M;
const TOP = 78, BOTTOM = PH - 56;

const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, autoFirstPage: false, info: { Title: 'Candidate Guide', Author: 'Signhire', Subject: 'How to use Signhire for your exams and interviews', Keywords: 'Signhire, candidate, exam, interview' } });
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const stream = fs.createWriteStream(OUT);
doc.pipe(stream);

let y = TOP;
const toc = [];
const R = 'Helvetica', B = 'Helvetica-Bold', I = 'Helvetica-Oblique';

function newPage() { doc.addPage({ size: 'A4', margin: 0 }); y = TOP; }
function ensure(h) { if (y + h > BOTTOM) newPage(); }
function gap(n = 10) { y += n; }

// ---- text with **bold** parts ----
function parts(s) { return s.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((p) => (p.startsWith('**') ? { b: true, t: p.slice(2, -2) } : { b: false, t: p })); }
function plain(s) { return s.replace(/\*\*/g, ''); }
function rich(s, x, yy, width, { size = 10.2, color = TEXT, lineGap = 3.2 } = {}) {
  const ps = parts(s);
  doc.fontSize(size).fillColor(color);
  ps.forEach((p, i) => { doc.font(p.b ? B : R); if (i === 0) doc.text(p.t, x, yy, { width, lineGap, continued: i < ps.length - 1 }); else doc.text(p.t, { width, lineGap, continued: i < ps.length - 1 }); });
  return doc.y;
}
function richH(s, width, { size = 10.2, lineGap = 3.2 } = {}) { doc.font(R).fontSize(size); return doc.heightOfString(plain(s), { width: width - 4, lineGap }) + 1; }

function para(s, opts = {}) { const h = richH(s, CW, opts); ensure(h); rich(s, M, y, CW, opts); y += h + 7; }

function section(title, intro, need = 300) {
  // a section starts on a new page unless enough room is left for its heading and first block
  if (y > TOP + 10) { if (BOTTOM - y < need) newPage(); else gap(16); }
  const n = toc.length + 1;
  toc.push({ n, title, page: doc.bufferedPageRange().count });
  doc.roundedRect(M, y, 26, 26, 6).fill(BLUE);
  doc.font(B).fontSize(13).fillColor(WHITE).text(String(n), M, y + 7, { width: 26, align: 'center' });
  doc.font(B).fontSize(17).fillColor(INK).text(title, M + 36, y + 4, { width: CW - 36 });
  y += 34;
  doc.moveTo(M, y).lineTo(M + CW, y).lineWidth(0.8).strokeColor(LINE).stroke();
  y += 12;
  if (intro) para(intro);
}
function sub(title, need = 150) { ensure(need); gap(2); doc.font(B).fontSize(11.5).fillColor(INK).text(title, M, y, { width: CW }); y += 18; }

function badge(n, cx, cy, r = 7.6) {
  doc.circle(cx, cy, r + 1.3).fill(WHITE);
  doc.circle(cx, cy, r).fill(BLUE);
  const s = String(n); doc.font(B).fontSize(s.length > 1 ? 7.4 : 8.6).fillColor(WHITE).text(s, cx - r, cy - (s.length > 1 ? 2.7 : 3.1), { width: 2 * r, align: 'center', lineBreak: false });
}

// steps: [[n|null, text], ...] drawn in a column of the given width; returns the height used
function stepsH(steps, width) { let h = 0; for (const [, t] of steps) h += Math.max(18, richH(t, width - 24) + 5); return h; }
function drawSteps(steps, x, yy, width) {
  for (const [n, t] of steps) {
    const h = Math.max(18, richH(t, width - 24) + 5);
    if (n != null) badge(n, x + 8, yy + 7.5); else doc.circle(x + 8, yy + 7, 2.2).fill(STEEL);
    rich(t, x + 24, yy + 1.5, width - 24);
    yy += h;
  }
  return yy;
}
function steps(list) { if (list.length <= 3) ensure(stepsH(list, CW)); for (const s of list) { const h = stepsH([s], CW); ensure(h); y = drawSteps([s], M, y, CW); } gap(6); }

function callout(kind, title, text) {
  const pad = 10, w = CW - 2 * pad - 4;
  const h = richH(text, w) + 16 + 2 * pad - 6;
  ensure(h + 6);
  const bg = kind === 'warn' ? BLUE_SOFT : MIST, bar = kind === 'warn' ? BLUE : GREEN;
  doc.roundedRect(M, y, CW, h, 5).fill(bg);
  doc.rect(M, y, 4, h).fill(bar);
  doc.font(B).fontSize(9.2).fillColor(kind === 'warn' ? BLUE : GREEN_INK).text(title.toUpperCase(), M + pad + 4, y + pad - 1, { characterSpacing: 0.6 });
  rich(text, M + pad + 4, y + pad + 13, w);
  y += h + 10;
}

// ---- figures ----
// fig = { shot, crop:[x,y,w,h] (CSS px of the 1280-wide capture), w: width on the page (pt), marks:[{n, box:[x,y,w,h], at, outline}] }
function figH(f) { return f.w * f.crop[3] / f.crop[2]; }
function drawFig(f, x, yy) {
  const [cx, cy, cw, ch] = f.crop; const s = f.w / cw; const h = ch * s;
  doc.save();
  doc.roundedRect(x + 1.5, yy + 2, f.w, h, 7).fillOpacity(0.10).fill('#000000');
  doc.restore();
  doc.save();
  doc.roundedRect(x, yy, f.w, h, 7).clip();
  doc.rect(x, yy, f.w, h).fill('#F4F6FA');
  doc.image(SHOT(f.shot), x - cx * s, yy - cy * s, { width: (f.full || 1280) * s });
  doc.restore();
  doc.roundedRect(x, yy, f.w, h, 7).lineWidth(0.9).strokeColor(EDGE).stroke();
  for (const m of f.marks || []) {
    const [bx, by, bw, bh] = m.box; const px = x + (bx - cx) * s, py = yy + (by - cy) * s, pw = bw * s, ph = bh * s;
    if (m.outline !== false) doc.roundedRect(px - 2, py - 2, pw + 4, ph + 4, 4).lineWidth(1.3).strokeColor(BLUE).stroke();
    const at = m.at || 'left'; const d = 10.5;
    let mx = px - d, my = py + ph / 2;
    if (at === 'right') { mx = px + pw + d; } else if (at === 'top') { mx = px + pw / 2; my = py - d; } else if (at === 'bottom') { mx = px + pw / 2; my = py + ph + d; } else if (at === 'tl') { mx = px - 2; my = py - 2; } else if (at === 'tr') { mx = px + pw + 2; my = py - 2; } else if (at === 'center') { mx = px + pw / 2; my = py + ph / 2; }
    mx = Math.max(x + 9, Math.min(x + f.w - 9, mx)); my = Math.max(yy + 9, Math.min(yy + h - 9, my));
    badge(m.n, mx, my);
  }
  return h;
}
function caption(text, x, yy, w) { doc.font(I).fontSize(8.6).fillColor(MUTED).text(text, x, yy, { width: w, align: 'center' }); return doc.heightOfString(text, { width: w }) + 2; }
function figure(f, cap) {
  const h = figH(f); ensure(h + (cap ? 22 : 8));
  const x = M + (CW - f.w) / 2;
  drawFig(f, x, y); y += h + 6;
  if (cap) y += caption(cap, M, y, CW) + 2;
  gap(6);
}
// figure on the left, steps on the right
function figSide(f, list, cap) {
  const h = figH(f) + (cap ? 16 : 0); const colX = M + f.w + 18, colW = CW - f.w - 18;
  const sh = stepsH(list, colW);
  const total = Math.max(h, sh);
  ensure(total + 8);
  drawFig(f, M, y); if (cap) caption(cap, M, y + figH(f) + 5, f.w);
  drawSteps(list, colX, y + 2, colW);
  y += total + 12;
}
function twoFigs(a, b, capA, capB) {
  const h = Math.max(figH(a), figH(b)); ensure(h + 26);
  const g = CW - a.w - b.w; const xa = M, xb = M + a.w + g;
  drawFig(a, xa, y); drawFig(b, xb, y);
  const ca = capA ? caption(capA, xa, y + figH(a) + 5, a.w) : 0; const cb = capB ? caption(capB, xb, y + figH(b) + 5, b.w) : 0;
  y += h + Math.max(ca, cb) + 12;
}

// ---- drawn illustrations of the browser's own prompts (they cannot be screenshotted) ----
function btn(x, yy, w, h, label, primary) {
  doc.roundedRect(x, yy, w, h, h / 2).lineWidth(0.8);
  if (primary) doc.fillAndStroke('#1A73E8', '#1A73E8'); else doc.fillAndStroke(WHITE, '#C4C7CC');
  doc.font(B).fontSize(7.6).fillColor(primary ? WHITE : '#1A73E8').text(label, x, yy + h / 2 - 3, { width: w, align: 'center', lineBreak: false });
}
function drawCameraPrompt(x, yy, w, h) {
  doc.roundedRect(x, yy, w, h, 7).fillAndStroke('#EEF1F5', EDGE);
  // address bar
  doc.roundedRect(x + 10, yy + 9, w - 20, 18, 9).fill(WHITE);
  doc.circle(x + 22, yy + 18, 3.2).lineWidth(1).strokeColor('#5F6368').stroke();
  doc.font(R).fontSize(8).fillColor('#3C4043').text(SITE, x + 31, yy + 14, { lineBreak: false });
  // bubble
  const bx = x + 14, by = yy + 33, bw = w - 60, bh = h - 44;
  doc.roundedRect(bx + 1, by + 2, bw, bh, 8).fillOpacity(0.12).fill('#000').fillOpacity(1);
  doc.roundedRect(bx, by, bw, bh, 8).fillAndStroke(WHITE, '#DADCE0');
  doc.font(B).fontSize(8.6).fillColor('#202124').text(`${SITE} wants to`, bx + 10, by + 9, { lineBreak: false });
  // camera icon + line
  doc.roundedRect(bx + 10, by + 27, 11, 8, 1.5).fill('#5F6368'); doc.polygon([bx + 21, by + 29], [bx + 25, by + 27], [bx + 25, by + 35], [bx + 21, by + 33]).fill('#5F6368');
  doc.font(R).fontSize(8.2).fillColor('#3C4043').text('Use your camera', bx + 30, by + 27, { lineBreak: false });
  doc.roundedRect(bx + 13, by + 42, 5, 8, 2.5).fill('#5F6368'); doc.rect(bx + 15, by + 51, 1, 3).fill('#5F6368');
  doc.font(R).fontSize(8.2).fillColor('#3C4043').text('Use your microphone', bx + 30, by + 43, { lineBreak: false });
  const bw2 = (bw - 30) / 2;
  btn(bx + 10, by + bh - 24, bw2, 16, 'Block', false);
  btn(bx + 20 + bw2, by + bh - 24, bw2, 16, 'Allow', true);
  doc.roundedRect(bx + 18 + bw2, by + bh - 26, bw2 + 4, 20, 10).lineWidth(1.3).strokeColor(BLUE).stroke();
  badge(1, bx + 20 + bw2 + bw2 + 12, by + bh - 16);
}
function drawSharePrompt(x, yy, w, h) {
  doc.roundedRect(x, yy, w, h, 7).fillAndStroke('#EEF1F5', EDGE);
  const bx = x + 12, by = yy + 10, bw = w - 24, bh = h - 20;
  doc.roundedRect(bx + 1, by + 2, bw, bh, 8).fillOpacity(0.12).fill('#000').fillOpacity(1);
  doc.roundedRect(bx, by, bw, bh, 8).fillAndStroke(WHITE, '#DADCE0');
  doc.font(B).fontSize(8.8).fillColor('#202124').text('Choose what to share', bx + 10, by + 8, { lineBreak: false });
  // tabs
  const tw = (bw - 20) / 3, ty = by + 30;
  ['Browser tab', 'Window', 'Entire screen'].forEach((t, i) => {
    const on = i === 2;
    doc.font(on ? B : R).fontSize(7.6).fillColor(on ? '#1A73E8' : '#5F6368').text(t, bx + 10 + i * tw, ty, { width: tw, align: 'center', lineBreak: false });
    if (on) doc.rect(bx + 10 + i * tw + 8, ty + 11, tw - 16, 1.6).fill('#1A73E8');
  });
  doc.moveTo(bx + 10, ty + 12.6).lineTo(bx + bw - 10, ty + 12.6).lineWidth(0.5).strokeColor('#DADCE0').stroke();
  doc.roundedRect(bx + 10 + 2 * tw + 4, ty - 4, tw - 8, 18, 4).lineWidth(1.3).strokeColor(BLUE).stroke();
  badge(1, bx + 10 + 2 * tw - 4, ty + 5);
  // screen thumbnail
  const sw = 80, sh = 44, sx = bx + (bw - sw) / 2, sy = ty + 24;
  doc.roundedRect(sx - 4, sy - 4, sw + 8, sh + 8, 5).lineWidth(1.6).strokeColor('#1A73E8').stroke();
  doc.roundedRect(sx, sy, sw, sh, 3).fill('#DCE6F7');
  doc.rect(sx, sy, sw, 7).fill('#9DB7E5'); doc.roundedRect(sx + 8, sy + 13, 40, 5, 2).fill(WHITE); doc.roundedRect(sx + 8, sy + 22, 56, 5, 2).fill(WHITE); doc.roundedRect(sx + 8, sy + 31, 30, 5, 2).fill(WHITE);
  badge(2, sx + sw + 6, sy + 6);
  btn(bx + bw - 118, by + bh - 23, 50, 16, 'Cancel', false);
  btn(bx + bw - 60, by + bh - 23, 50, 16, 'Share', true);
  doc.roundedRect(bx + bw - 62, by + bh - 25, 54, 20, 10).lineWidth(1.3).strokeColor(BLUE).stroke();
  badge(3, bx + bw - 66, by + bh - 15);
}
function twoDrawings(capA, capB) {
  const w = (CW - 16) / 2, h = 158; ensure(h + 26);
  drawCameraPrompt(M, y, w, h); drawSharePrompt(M + w + 16, y, w, h);
  const ca = caption(capA, M, y + h + 5, w), cb = caption(capB, M + w + 16, y + h + 5, w);
  y += h + Math.max(ca, cb) + 12;
}

// ---- simple two-column table (problem / what to do) ----
function table(rows, colA = 170) {
  const colB = CW - colA;
  for (const [a, b] of rows) {
    const h = Math.max(richH(a, colA - 16, { size: 9.8 }), richH(b, colB - 16, { size: 9.8 })) + 14;
    ensure(h);
    doc.rect(M, y, CW, h).fill(WHITE);
    doc.rect(M, y, colA, h).fill(MIST);
    doc.rect(M, y, CW, h).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.font(B).fontSize(9.8).fillColor(INK).text(plain(a), M + 8, y + 7, { width: colA - 16, lineGap: 3.2 });
    rich(b, M + colA + 8, y + 7, colB - 16, { size: 9.8 });
    y += h;
  }
  gap(10);
}
function checklist(items) {
  for (const t of items) {
    const h = Math.max(19, richH(t, CW - 26) + 6); ensure(h);
    doc.roundedRect(M + 1, y + 1, 12, 12, 3).lineWidth(1).strokeColor(BLUE).stroke();
    doc.moveTo(M + 3.8, y + 7.2).lineTo(M + 6.2, y + 9.8).lineTo(M + 10.4, y + 4.2).lineWidth(1.5).strokeColor(GREEN).stroke();
    rich(t, M + 24, y + 1.5, CW - 26);
    y += h;
  }
  gap(8);
}

// =====================================================================================
// COVER
// =====================================================================================
doc.addPage({ size: 'A4', margin: 0 });
doc.rect(0, 0, PW, PH).fill(WHITE);
doc.rect(0, 0, PW, 10).fill(BLUE);
doc.image(LOGO, (PW - 250) / 2, 70, { width: 250 });
doc.font(B).fontSize(38).fillColor(INK).text('Candidate Guide', 0, 196, { width: PW, align: 'center' });
doc.font(R).fontSize(14).fillColor(MUTED).text('How to take your exams and interviews on Signhire', 0, 244, { width: PW, align: 'center' });
doc.rect((PW - 60) / 2, 276, 60, 3).fill(BLUE);
{ // hero screenshot
  const f = { shot: '04-dashboard', crop: [0, 0, 1280, 800], w: 430 }; const x = (PW - f.w) / 2;
  drawFig(f, x, 316);
}
doc.font(R).fontSize(11).fillColor(TEXT).text('Signing in  ·  Exams with camera and screen sharing', 60, 610, { width: PW - 120, align: 'center' });
doc.font(R).fontSize(11).fillColor(TEXT).text('Recorded and live interviews  ·  Your candidate card', 60, 628, { width: PW - 120, align: 'center' });
doc.rect(0, PH - 118, PW, 118).fill(BLUE);
doc.font(B).fontSize(12).fillColor(WHITE).text('Need help?', 0, PH - 96, { width: PW, align: 'center' });
doc.font(B).fontSize(17).fillColor(WHITE).text('Contact the organisation that invited you', 0, PH - 75, { width: PW, align: 'center' });
doc.font(R).fontSize(10.5).fillColor(BLUE_PALE).text(`Signhire  ·  ${SITE}`, 0, PH - 42, { width: PW, align: 'center' });

// CONTENTS page (filled in at the end, when the page numbers are known)
doc.addPage({ size: 'A4', margin: 0 });
const TOC_PAGE = doc.bufferedPageRange().count - 1;

// =====================================================================================
// CONTENT
// =====================================================================================
newPage();

section('Before you start', 'A few minutes of preparation prevents most problems. Check every point below before the day of your exam or interview.');
checklist([
  '**A laptop or desktop computer.** Exams cannot be taken on a phone or tablet, because they cannot share the whole screen.',
  '**Google Chrome or Microsoft Edge, up to date.** Other browsers may not be able to share the screen or the camera.',
  '**A working camera and microphone.** Test them beforehand, for example in a video call with a friend.',
  '**A stable internet connection** and your charger plugged in.',
  '**A quiet, well-lit room where you are alone.** Your face must be clearly visible; do not sit with a window behind you.',
  '**Close every other program and browser tab.** Turn on Do Not Disturb so that no chat or notification pops up during the exam.',
  '**Your sign-in details at hand:** the email from the organisation with your email address and temporary password.',
  '**Your national ID or passport,** and your candidate card if the exam is held at a venue (see section 14).',
]);
callout('tip', 'Good to know', 'You only sign in on **one computer at a time**. If you sign in on a second computer, the first one is signed out automatically.');
sub('Your journey at a glance', 190);
{
  const items = [
    ['Sign in', 'Use the email and temporary password you received.', 'Section 2'],
    ['Set up your account', 'Choose your own password and complete your profile.', 'Section 3'],
    ['Check your dashboard', 'Your exams, interviews and results are listed there.', 'Section 4'],
    ['Take your exam', 'Share your camera and screen, answer, then submit.', 'Sections 5 to 9'],
    ['Attend your interview', 'Record your answers, or join the live room at your time.', 'Sections 11 to 13'],
    ['See your results', 'View your score. Appeal if your exam allows it.', 'Section 10'],
  ];
  const g = 12, w = (CW - 2 * g) / 3, h = 82;
  ensure(2 * h + g + 6);
  items.forEach(([t, d, ref], i) => {
    const x = M + (i % 3) * (w + g), yy = y + Math.floor(i / 3) * (h + g);
    doc.roundedRect(x, yy, w, h, 7).fillAndStroke(WHITE, LINE);
    doc.rect(x, yy + 8, 3, h - 16).fill(BLUE);
    badge(i + 1, x + 20, yy + 18, 9);
    doc.font(B).fontSize(10.6).fillColor(INK).text(t, x + 36, yy + 12, { width: w - 44, lineBreak: false });
    doc.font(R).fontSize(8.9).fillColor(TEXT).text(d, x + 14, yy + 33, { width: w - 26, lineGap: 2.2 });
    doc.font(B).fontSize(7.8).fillColor(BLUE).text(ref.toUpperCase(), x + 14, yy + h - 15, { characterSpacing: 0.5, lineBreak: false });
  });
  y += 2 * h + g + 12;
}

section('Signing in', `Open **${SITE}** in Chrome or Edge, or click the link in the email you received when your account was created.`);
figSide({ shot: '01-login', crop: [754, 185, 460, 430], w: 205, marks: [
  { n: 1, box: [794, 322, 380, 44] }, { n: 2, box: [794, 409, 380, 44] }, { n: 3, box: [794, 507, 380, 45] }, { n: 4, box: [1059, 469, 115, 20], at: 'right' },
] }, [
  [1, 'Type the **email address** your account was created with. It is the address that received the account email.'],
  [2, 'Type your **password**. The first time, use the temporary password from the email. Click the eye to check what you typed.'],
  [3, 'Click **Sign in**.'],
  [4, '**Forgot password?** Click here, enter your email address and choose **Send reset link**. An email with a link to set a new password arrives within a few minutes. Check your spam folder too.'],
  [null, 'Tick **Remember me** only on your own computer, never on a shared one.'],
]);

section('Your first sign-in', 'The first time you sign in, Signhire asks you for two things before showing your dashboard: a password of your own, and a few details about you.', 296);
sub('A. Choose your own password', 232);
figSide({ shot: '02-password', crop: [390, 147, 500, 505], w: 172, marks: [
  { n: 1, box: [441, 349, 398, 40] }, { n: 2, box: [441, 431, 398, 40] }, { n: 3, box: [441, 514, 398, 40] }, { n: 4, box: [441, 570, 398, 38] },
] }, [
  [1, '**Current password:** the temporary password from your account email.'],
  [2, '**New password:** at least 8 characters. Choose one that only you know.'],
  [3, '**Confirm password:** type the new password a second time.'],
  [4, 'Click **Change password**.'],
  [null, 'Keep your new password safe. The temporary password stops working from now on.'],
]);
sub('B. Complete your profile', 340);
figSide({ shot: '03-profile', crop: [390, 52, 500, 696], w: 205, marks: [
  { n: 1, box: [441, 274, 398, 40] }, { n: 2, box: [441, 356, 398, 42] }, { n: 3, box: [441, 440, 398, 40] }, { n: 4, box: [441, 523, 398, 40] }, { n: 5, box: [441, 605, 398, 44] }, { n: 6, box: [441, 665, 398, 38] },
] }, [
  [1, '**Full names,** exactly as on your ID.'],
  [2, '**Gender** and **age.**'],
  [3, '**ID or passport number.** It is used to check your identity on the day.'],
  [4, '**Contact number** where you can be reached.'],
  [5, '**Profile photo** (optional): a clear photo of your face. It appears on your candidate card.'],
  [6, 'Click **Save**. Your dashboard opens.'],
  [null, 'Fields marked with a star are required. You can correct these details later under **Settings**.'],
]);

section('Your dashboard', 'The dashboard is your home page. Everything you have to do is listed here, so start from it every time.', 410);
figure({ shot: '04-dashboard', crop: [0, 0, 1280, 800], w: CW, marks: [
  { n: 1, box: [278, 163, 968, 146], at: 'tl' }, { n: 2, box: [1115, 230, 108, 38], at: 'left' }, { n: 3, box: [278, 323, 968, 104], at: 'tl' }, { n: 4, box: [278, 441, 587, 202], at: 'tl' }, { n: 5, box: [278, 657, 587, 138], at: 'tl' }, { n: 6, box: [879, 441, 367, 140], at: 'tr' }, { n: 7, box: [14, 95, 215, 244], at: 'bottom' }, { n: 8, box: [824, 11, 432, 40], at: 'bottom' },
] });
steps([
  [1, '**Up next:** the exam that is open now or opens soonest, with its duration, number of questions and marks.'],
  [2, '**Start exam** appears when the exam is open. Before that, the card shows when it opens.'],
  [3, 'How many exams are assigned to you, completed, awaiting results and still to come.'],
  [4, '**Interviews:** the interviews you are invited to. **Start** opens a self-recorded interview; **Choose a time** or **Join** belongs to a live interview.'],
  [5, '**My results:** the exams you have finished. **View result** opens the detail.'],
  [6, '**My profile:** your name, candidate number and email. **View card** opens your candidate card.'],
  [7, 'The **menu:** My Exams, My appeals, My candidate card, Settings and Help.'],
  [8, 'Language (English or French), light or dark display, and **Sign out.** Always sign out on a shared computer.'],
]);

section('Starting an exam', 'Open **My Exams** in the menu, or use the **Up next** card on your dashboard. Only the exams assigned to you appear.');
twoFigs(
  { shot: '05-my-exams', crop: [258, 143, 516, 246], w: 250, marks: [{ n: 1, box: [419, 306, 115, 38], at: 'right' }, { n: 2, box: [301, 306, 108, 38], at: 'bottom' }] },
  { shot: '06-instructions', crop: [340, 276, 600, 248], w: 240, marks: [{ n: 2, box: [789, 445, 108, 38], at: 'left' }] },
  'Your exam in My Exams', 'The instructions of the exam');
steps([
  [1, 'Click **Instructions** and read them calmly. Nothing has started yet.'],
  [2, 'When you are ready, click **Start exam.** **The timer starts at that moment** and does not stop, so only click when you are ready to work.'],
  [null, 'If the card says **Enrollment key required,** click **Enter enrollment key** and type the key your organisation gave you.'],
  [null, 'If there is no Start button yet, the exam has not opened. The card shows the opening date and time.'],
]);
para('The start page of the exam then opens. Read it: it tells you what the exam requires from your computer.');
figSide({ shot: '07-exam-start', crop: [214, 10, 852, 790], w: 268, marks: [
  { n: 1, box: [905, 37, 122, 31], at: 'left' }, { n: 2, box: [257, 230, 766, 191], at: 'left' }, { n: 3, box: [257, 437, 766, 131], at: 'left' }, { n: 4, box: [257, 584, 766, 131], at: 'left' }, { n: 5, box: [257, 731, 192, 39], at: 'right' },
] }, [
  [1, 'The **timer** is already counting down.'],
  [2, 'You must share your **entire screen** for the whole exam.'],
  [3, 'Your **camera** stays on. The video is watched live and is not recorded; only a snapshot is kept if a rule is broken.'],
  [4, 'The **integrity rules** of your organisation. Read them: breaking one can end your exam (see section 8).'],
  [5, 'Click **Share screen & begin.** Your browser now asks for the camera and the screen: see the next section.'],
], 'The start page of an exam');

section('Sharing your camera and your screen', 'After you click **Share screen & begin,** your browser shows two small windows of its own, one after the other. They look like the drawings below.');
twoDrawings('First window: allow the camera', 'Second window: share the entire screen');
sub('First window: the camera');
steps([[1, 'Click **Allow.** In recent versions of Chrome the button reads **Allow while visiting the site.**']]);
sub('Second window: the screen');
steps([
  [1, 'Click the **Entire screen** tab. A browser tab or a single window is **not** accepted.'],
  [2, 'Click the picture of your screen so that it is highlighted.'],
  [3, 'Click **Share.** The exam goes full screen and the first question appears.'],
]);
twoFigs(
  { shot: '09-question-multi', crop: [224, 14, 832, 77], w: 318, marks: [{ n: 1, box: [598, 40, 99, 25], at: 'left' }] },
  { shot: '09-question-multi', crop: [0, 655, 260, 145], w: 160, marks: [{ n: 2, box: [16, 675, 146, 110], at: 'right', outline: false }] },
  'The green badge shows that your screen is shared', 'Your own camera picture');
steps([
  [1, 'The green **monitored** badge confirms that your screen is being shared.'],
  [2, 'You see your own camera picture, marked **You are on camera,** during the whole exam. Keep your face inside it.'],
]);
callout('warn', 'Do not stop sharing', 'Your browser shows a small bar saying that your screen is being shared. **Do not click "Stop sharing"** and do not close it. If sharing or the camera stops, the exam locks until you turn it on again, **and the timer keeps running.**');
callout('tip', 'If you clicked Block by mistake', 'Click the small icon at the left of the address bar (a padlock or sliders), set **Camera** and **Microphone** to **Allow,** then reload the page and click **Share screen & begin** again. If you shared only a tab or window, the page tells you so: click the button again and choose **Entire screen.**');

section('Answering the questions', 'One question is shown at a time. You can move between questions and change an answer as often as you like until you submit.');
figure({ shot: '09-question-multi', crop: [200, 10, 880, 580], w: CW, marks: [
  { n: 1, box: [905, 37, 122, 31], at: 'bottom' }, { n: 2, box: [257, 122, 118, 26], at: 'right' }, { n: 3, box: [875, 120, 148, 30], at: 'bottom' }, { n: 4, box: [257, 231, 766, 192], at: 'left' }, { n: 5, box: [917, 436, 106, 16], at: 'left', outline: false }, { n: 6, box: [234, 491, 79, 39], at: 'right' }, { n: 7, box: [552, 495, 174, 30], at: 'bottom' }, { n: 8, box: [917, 540, 129, 30], at: 'left' }, { n: 9, box: [784, 38, 111, 30], at: 'bottom' },
] });
steps([
  [1, 'The **time left.** It turns orange, then red, when little time remains. When it reaches zero the exam is submitted automatically.'],
  [2, 'Which question you are on, and how many there are.'],
  [3, 'The marks for this question, and **Flag** to mark a question you want to come back to.'],
  [4, 'Your **answer.** Click one option, tick several where it says "Select all that apply", or type your text for a written question.'],
  [5, '**Saved** with the time: your answers are saved automatically as you work. There is no Save button.'],
  [6, '**Prev** and **Next** move one question back or forward.'],
  [7, 'The **numbered buttons** jump straight to a question. Green means answered; the filled one is where you are.'],
  [8, '**Review & submit** when you have finished (see section 9).'],
  [9, 'A **calculator** you may use on screen.'],
]);
callout('tip', 'If your internet drops', 'Keep working. The page shows **offline, saving locally** and sends your answers as soon as the connection returns. If the browser closes, open it again, sign in and click **Resume exam:** your answers are still there. The timer does not stop in the meantime.');

section('Rules that can end your exam', 'Each organisation chooses its own rules. The ones that apply to your exam are listed in red on its start page, like this:');
figure({ shot: '07-exam-start', crop: [247, 576, 786, 147], w: CW }, 'Example of integrity rules on the start page of an exam');
table([
  ['Stay on the exam', 'Do not open another tab, window or program, and do not leave full screen. What you opened is captured and attached to your exam. Where the rule is active, **leaving the exam page ends your exam immediately.**'],
  ['Stay alone', 'Only you may be in front of the camera. Where the rule is active, a second person in view ends the exam immediately.'],
  ['Stay visible', 'Keep your face in the camera picture, well lit, without a mask or a hand covering it. If your face cannot be seen, the exam locks with the message **We cannot see your face** until you are identified again. After the number of warnings shown at the top of the page, the exam ends.'],
  ['Keep camera and screen sharing on', 'If either stops, the exam locks and the timer keeps running until you turn it back on.'],
  ['Popups', 'A short popup from your computer does not count against you, but turn on Do Not Disturb to avoid them.'],
]);
callout('warn', 'If your exam is ended', 'The page tells you the reason. You cannot continue or submit by yourself. Contact your organisation: only they can decide to give you a second chance.');

section('Submitting your exam', 'Submit when you have answered everything, or when you decide to stop. If the time runs out first, your exam is submitted automatically with the answers saved so far.');
figSide({ shot: '12-review', crop: [360, 144, 560, 521], w: 245, marks: [
  { n: 1, box: [403, 212, 190, 20], at: 'right', outline: false }, { n: 2, box: [743, 256, 89, 29], at: 'top' }, { n: 3, box: [834, 254, 43, 30], at: 'right' }, { n: 4, box: [616, 582, 128, 38], at: 'bottom' }, { n: 5, box: [754, 582, 123, 38], at: 'bottom' },
] }, [
  [null, 'Click **Review & submit.** A summary of all your answers opens.'],
  [1, 'How many questions you answered and how many you flagged.'],
  [2, 'A question still **blank,** and the flag you put on it.'],
  [3, '**Go** takes you back to that question.'],
  [4, '**Keep working** closes the summary without submitting.'],
  [5, '**Submit exam** when you are sure.'],
]);
twoFigs(
  { shot: '13-submit-confirm', crop: [410, 287, 460, 226], w: 245, marks: [{ n: 6, box: [744, 436, 83, 38], at: 'right' }] },
  { shot: '14-submitted', crop: [410, 290, 460, 221], w: 245, marks: [{ n: 7, box: [507, 398, 124, 39], at: 'left' }, { n: 8, box: [642, 398, 131, 39], at: 'right' }] },
  'Confirm', 'Submitted');
steps([
  [6, 'Confirm with **Submit.** The page warns you if questions are still unanswered.'],
  [7, '**Undo** is available for 30 seconds, in case you submitted by mistake. After that the submission is final.'],
  [8, '**View results** opens your result page. You can then close the exam and stop sharing your screen.'],
]);

section('Results and appeals', 'Open a finished exam from **My results** on the dashboard, or from **My Exams.**');
figure({ shot: '16-result', crop: [258, 70, 1008, 684], w: CW, marks: [
  { n: 1, box: [278, 163, 968, 304], at: 'tl' }, { n: 2, box: [278, 481, 968, 110], at: 'tl' }, { n: 3, box: [278, 605, 968, 134], at: 'tl' },
] });
steps([
  [1, '**Your attempt:** proof that your exam was received, with its reference number, start time, end time and duration.'],
  [2, 'Your **score,** percentage, the pass mark and the outcome, once results are released. Written answers are marked by a person, so the score can change until marking is complete.'],
  [3, 'Your performance by topic, when the organisation shares it.'],
]);
para('Some organisations release results immediately, others after marking. Until then the page says that results are not published yet. If your exam allows **appeals** and you believe a result is wrong, the result page shows an appeal button while the appeal window is open. You follow your request under **My appeals** in the menu.');

section('Interviews: finding yours and booking a time', 'Interviews appear in the **Interviews** card of your dashboard. There are two kinds: a **self-recorded** interview that you answer alone, whenever you are ready (section 12), and a **live** interview with interviewers at a set time (section 13).');
figure({ shot: '04-dashboard', crop: [268, 431, 607, 222], w: 330, marks: [{ n: 1, box: [728, 512, 114, 30], at: 'left' }, { n: 2, box: [786, 575, 56, 30], at: 'left' }] }, 'The Interviews card on the dashboard');
steps([
  [1, '**Choose a time:** a live interview for which you pick your own time.'],
  [2, '**Start:** a self-recorded interview, ready when you are.'],
]);
sub('Booking the time of a live interview');
figure({ shot: '40-book', crop: [258, 70, 1008, 322], w: CW, marks: [{ n: 1, box: [487, 284, 178, 61], at: 'top' }] });
steps([
  [1, 'Click the time that suits you, then confirm with **Book.** A time taken by someone else no longer appears.'],
]);
figure({ shot: '42-booked', crop: [258, 180, 1008, 180], w: CW, marks: [{ n: 2, box: [995, 221, 228, 30], at: 'bottom' }, { n: 3, box: [938, 221, 49, 30], at: 'bottom' }] });
steps([
  [2, 'Your time is confirmed by email. **Change time** or **Release** it if you cannot attend, up to the deadline written on the page.'],
  [3, '**Join** opens the interview room on the day (section 13).'],
]);

section('Self-recorded interview', 'You answer the questions alone, speaking to your computer. Nobody is on the other side at that moment: your answers are reviewed afterwards. Use a quiet room.');
figSide({ shot: '31-iv-ready', crop: [300, 215, 680, 560], w: 262, marks: [
  { n: 1, box: [351, 406, 180, 135], at: 'left' }, { n: 2, box: [549, 510, 130, 20], at: 'right', outline: false }, { n: 3, box: [320, 572, 640, 131], at: 'tl' }, { n: 4, box: [593, 719, 94, 41], at: 'right' },
] }, [
  [null, 'On the dashboard, click **Start** next to the interview. Read the introduction.'],
  [1, 'Click **Allow camera** and allow it in the browser window (section 6). You see yourself.'],
  [2, 'Wait for **Face identified.** Look at the camera, face well lit.'],
  [3, 'Read the **integrity rules.** Leaving the page can end the interview.'],
  [4, 'Click **Start.** The first question appears. If the interview is timed, the clock starts now.'],
], 'Before you start');
figure({ shot: '33-iv-recording', crop: [0, 0, 1280, 800], w: CW, marks: [
  { n: 1, box: [32, 65, 86, 19], at: 'bottom', outline: false }, { n: 2, box: [72, 318, 562, 167], at: 'tl' }, { n: 3, box: [706, 123, 440, 330], at: 'tl' }, { n: 4, box: [869, 508, 115, 115], at: 'left' }, { n: 5, box: [866, 631, 120, 22], at: 'right', outline: false }, { n: 6, box: [591, 729, 98, 41], at: 'right' },
] }, 'Answering a question');
steps([
  [1, 'Which question you are on. Questions come **one at a time and you cannot go back.**'],
  [2, 'The **question.** Read it fully and think before you record.'],
  [3, 'Your camera picture. Stay in view while you answer.'],
  [4, '**Tap the round button to start recording,** then speak clearly. It turns pink and moves while it records.'],
  [5, 'The length of your recording so far.'],
  [6, 'When you have finished speaking, click **Done.** Your answer is saved and the next question appears.'],
]);
callout('tip', 'Good to know', 'If a question offers **Type your answer instead,** you may write rather than speak. In a timed interview each question has its own time limit, shown at the top; when it runs out the interview moves on by itself. After **Done** on the last question you see **All done:** your interview has been sent and cannot be changed.');

section('Live interview room', 'A live interview takes place inside Signhire, by video. You do not need Zoom, Google Meet or any other program.');
figSide({ shot: '44-room-prejoin', crop: [12, 150, 1256, 560], w: 270, marks: [{ n: 1, box: [32, 192, 652, 480], at: 'tl' }, { n: 2, box: [704, 458, 152, 38], at: 'bottom' }] }, [
  [null, 'On the dashboard or on your booking page, click **Join.** The room opens **30 minutes before** your time, or as soon as an interviewer is in.'],
  [1, 'Allow the camera and microphone. Check that you can see yourself and that the light is good.'],
  [2, 'Click **Join the interview.** If the interviewer has not arrived yet, wait on this page.'],
], 'Before joining');
callout('tip', 'Before a live interview', 'Join a few minutes early. Use earphones if you have them, so the interviewers hear you clearly. Close other programs that use the camera, put your phone on silent and keep a pen and paper nearby. Look at the camera when you speak.');
figure({ shot: '45-room-live', crop: [0, 0, 1280, 800], w: CW, marks: [
  { n: 1, box: [12, 76, 1044, 657], at: 'tl' }, { n: 2, box: [1068, 76, 200, 113], at: 'bottom' }, { n: 3, box: [738, 19, 117, 25], at: 'left' }, { n: 4, box: [485, 749, 75, 35], at: 'left' }, { n: 5, box: [571, 749, 122, 35], at: 'top' }, { n: 6, box: [703, 749, 92, 35], at: 'right' },
] }, 'During the interview (illustrated people)');
steps([
  [1, 'Your **interviewer.** When there are several, each has a picture with their name.'],
  [2, '**You,** as the interviewers see you.'],
  [3, '**Live** and the time since the interview started.'],
  [4, '**Mic on / Mic off:** mute yourself only if asked to.'],
  [5, '**Camera on / Camera off.** Keep it on.'],
  [6, '**Leave** takes you out of the room. Normally the interviewer ends the interview and you then see **The interview has ended.**'],
]);
callout('tip', 'If you lose the connection', 'Go back to your dashboard and click **Join** again. You can re-enter as long as the interviewer has not ended the interview.');

section('Your candidate card', 'Your candidate card proves who you are. You need it **when your exam is held at a venue** such as a test centre or the organisation\'s office.');
figure({ shot: '20-card', crop: [258, 70, 1008, 308], w: CW, marks: [
  { n: 1, box: [278, 144, 340, 214], at: 'tl' }, { n: 2, box: [519, 259, 84, 84], at: 'left' }, { n: 3, box: [1171, 90, 75, 30], at: 'left' },
] });
steps([
  [null, 'Open **My candidate card** in the menu.'],
  [1, 'The front shows your name, photo, email, phone and **candidate number.**'],
  [2, 'The **QR code.** At the entrance of the venue, staff scan it to record your attendance.'],
  [3, '**Print** the card, or simply show this page on your phone.'],
]);
callout('warn', 'On the day at a venue', 'Arrive early, with your **candidate card** (printed or on your phone) **and your national ID or passport.** You may be refused entry if your card cannot be scanned or your identity cannot be checked.');

section('If something goes wrong');
table([
  ['I forgot my password', 'On the sign-in page click **Forgot password?**, enter your email and open the link you receive. Check your spam folder.'],
  ['"Signed in on another computer"', 'Your account works on one computer at a time. Sign in again on the computer you want to use.'],
  ['The camera does not start', 'Close other programs using the camera (Zoom, Teams, the Camera app). Click the icon at the left of the address bar, set Camera to **Allow** and reload the page.'],
  ['"This device cannot take the exam"', 'You are on a phone, a tablet or an unsupported browser. Use a laptop or desktop computer with Chrome or Edge.'],
  ['"You shared only a tab or window"', 'Click **Share screen & begin** again and choose the **Entire screen** tab before clicking Share.'],
  ['The exam is locked', 'Screen sharing or the camera stopped, or your face is not visible. Turn it back on, or sit in front of the camera: the exam continues by itself.'],
  ['The internet dropped or the browser closed', 'Your answers are saved. Reconnect, sign in and click **Resume exam.** The timer kept running.'],
  ['Time ran out', 'The exam was submitted automatically with everything you had answered.'],
  ['I cannot join my live interview', 'The room opens 30 minutes before your time. Before that the Join button explains when it opens.'],
  ['Something else', 'Contact the organisation that invited you. Give your candidate number and the name of the exam or interview.'],
], 178);

section('Help and contact', 'You can open this guide again at any time: sign in and choose **Help** in the menu. It is also attached to the email you received when your account was created. Your details can be corrected under **Settings.**');
figure({ shot: '50-help', crop: [0, 0, 1280, 800], w: 400, marks: [
  { n: 1, box: [14, 259, 215, 39], at: 'right' }, { n: 2, box: [278, 171, 161, 42], at: 'tl' }, { n: 3, box: [447, 171, 167, 42], at: 'tr' },
] }, 'The Help page');
steps([
  [1, '**Help** in the menu opens this page.'],
  [2, '**Open the guide** shows it in a new tab.'],
  [3, '**Download (PDF)** saves it on your computer or phone, so you can read it without internet.'],
]);
{
  ensure(110);
  doc.roundedRect(M, y, CW, 96, 8).fill(BLUE);
  doc.font(B).fontSize(11).fillColor(BLUE_PALE).text('STILL NEED HELP?', M + 22, y + 18, { characterSpacing: 1 });
  doc.font(B).fontSize(18).fillColor(WHITE).text('Contact the organisation that invited you', M + 22, y + 36);
  doc.font(R).fontSize(10.5).fillColor(BLUE_PALE).text('Have your candidate number ready. It is on your dashboard and on your candidate card.', M + 22, y + 66, { width: CW - 44 });
  y += 110;
}
para(`Signhire wishes you every success.`, { size: 10.5, color: MUTED });

// =====================================================================================
// CONTENTS + header/footer on every page except the cover
// =====================================================================================
const range = doc.bufferedPageRange();
doc.switchToPage(TOC_PAGE);
doc.font(B).fontSize(24).fillColor(INK).text('Contents', M, TOP + 6);
doc.rect(M, TOP + 40, 44, 3).fill(BLUE);
let ty = TOP + 64;
for (const t of toc) {
  doc.roundedRect(M, ty - 2, 20, 20, 5).fill(t.n % 2 ? BLUE : INK);
  doc.font(B).fontSize(10).fillColor(WHITE).text(String(t.n), M, ty + 3.5, { width: 20, align: 'center' });
  doc.font(R).fontSize(12).fillColor(INK).text(t.title, M + 32, ty + 2, { lineBreak: false });
  const tw = doc.widthOfString(t.title);
  const pn = String(t.page);
  doc.font(B).fontSize(12).fillColor(INK);
  const pw = doc.widthOfString(pn);
  doc.text(pn, M + CW - pw, ty + 2, { lineBreak: false });
  doc.moveTo(M + 40 + tw, ty + 12).lineTo(M + CW - pw - 8, ty + 12).lineWidth(0.6).dash(1, { space: 3 }).strokeColor(STEEL).stroke().undash();
  doc.link(M, ty - 2, CW, 20, null);
  ty += 31;
}
doc.roundedRect(M, ty + 14, CW, 62, 6).fill(MIST);
doc.rect(M, ty + 14, 4, 62).fill(GREEN);
doc.font(B).fontSize(10).fillColor(INK).text('How to read this guide', M + 16, ty + 24);
doc.font(R).fontSize(9.8).fillColor(TEXT).text('The blue numbers on each picture match the numbered steps below it. The pictures show a sample candidate; your own screens carry your name and your exams.', M + 16, ty + 39, { width: CW - 32, lineGap: 3 });

for (let i = 1; i < range.count; i++) {
  doc.switchToPage(i);
  doc.image(LOGO, M, 24, { width: 92 });
  doc.font(R).fontSize(9).fillColor(MUTED).text('Candidate Guide', M, 37, { width: CW, align: 'right', lineBreak: false });
  doc.moveTo(M, 62).lineTo(M + CW, 62).lineWidth(0.8).strokeColor(LINE).stroke();
  doc.moveTo(M, PH - 42).lineTo(M + CW, PH - 42).lineWidth(0.8).strokeColor(LINE).stroke();
  doc.font(R).fontSize(8.6).fillColor(MUTED).text(`Signhire  ·  ${SITE}`, M, PH - 34, { lineBreak: false });
  doc.font(B).fontSize(8.6).fillColor(INK).text(String(i + 1), M, PH - 34, { width: CW, align: 'right', lineBreak: false });
}
doc.end();
stream.on('finish', () => { const kb = Math.round(fs.statSync(OUT).size / 1024); console.log(`candidate-guide.pdf written: ${range.count} pages, ${kb} KB, ${toc.length} sections`); });
