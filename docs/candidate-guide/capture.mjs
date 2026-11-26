// Takes the screenshots of the Candidate Guide from a LOCAL DEMO database.
//
// What it needs
//   - a throwaway database freshly seeded with `npm run seed` in api/ (never production:
//     the script signs in with the seed's demo accounts, takes an exam and creates interviews);
//   - the API and the web app (Vite) running against that database;
//   - Chrome or Edge, and the `puppeteer-core` package installed in the folder you run from
//     (it is not a dependency of this repository):
//         mkdir some-scratch-folder && cd some-scratch-folder && npm i puppeteer-core
//         node <repo>/docs/candidate-guide/capture.mjs            (all stages, in order)
//         node <repo>/docs/candidate-guide/capture.mjs help       (one or more stages)
//
// Stages: setup onboarding exams dash book room iv help. They depend on each other in that
// order and change the demo data, so a full run needs a fresh seed. `help` shows the PDF
// itself, so run the build once before it and once more after it.
//
// What it writes
//   - shots/<name>.png: a 1280 x 800 window at 1.5x, the pictures build.mjs places;
//   - boxes/<name>.json (BOXES_DIR, by default next to where you run): the position of every
//     visible element in CSS pixels. Use them for `crop` and `marks` in build.mjs.
//
// Camera, microphone and screen sharing are replaced IN THE BROWSER OF THIS SCRIPT ONLY by
// drawings (an illustrated person, a plain desktop), and the on-device face check is
// answered by a stub that reports one face, because a drawing is not a face. Nothing in
// the app is changed.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

// ---------------------------------------------------------------- settings (per machine)
const APP = process.env.APP_URL || 'http://localhost:5350';      // the web app (Vite)
const API = (process.env.API_URL || 'http://localhost:4330') + '/api';
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = process.env.SHOTS_DIR || path.join(HERE, 'shots');
const BOXES = process.env.BOXES_DIR || path.join(process.cwd(), 'boxes');
const STATE = process.env.STATE_FILE || path.join(process.cwd(), 'capture-state.json');
// Hosts kept out of the pages: scripts that security software on this computer adds to every
// web page (they draw their own pop-ups over the app, e.g. next to password fields)
const BLOCK_HOSTS = (process.env.BLOCK_HOSTS || 'kaspersky-labs.com').split(',').filter(Boolean);
// The right options of the seed's SQL-101 quiz, so that the demo result is a pass
const RIGHT = ['COUNT', 'SUM', 'AVG', 'True', 'Columns used in WHERE clauses', 'Join key columns', 'Slower writes and extra storage'];
// Demo accounts created by api/src/seed.js
const SEED = {
  super: ['super@signhire.local', 'super123'],
  admin: ['admin@exam.local', 'admin123'],
  cand1: ['candidate1@exam.local', 'cand1234'],
  cand2: ['candidate2@exam.local', 'Temp-Pass1'],
  cand2New: 'Guide-Demo-2026',
};
// ----------------------------------------------------------------------------------------

const require = createRequire(path.join(process.cwd(), 'x.js'));
const puppeteer = require('puppeteer-core');
fs.mkdirSync(SHOTS, { recursive: true }); fs.mkdirSync(BOXES, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));

async function j(p, opts = {}, token) {
  const r = await fetch(API + p, { method: opts.method || 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* no body */ }
  if (!r.ok) throw new Error(`${opts.method || 'GET'} ${p} -> ${r.status} ${JSON.stringify(d)}`);
  return d;
}
// One session per account: sign in once and reuse the token (a second sign-in ends the first)
async function tokenOf(who) {
  if (!state.auth) state.auth = {};
  if (!state.auth[who]) { const r = await j('/auth/login', { method: 'POST', body: { email: SEED[who][0], password: SEED[who][1] } }); state.auth[who] = { token: r.token, user: r.user }; save(); }
  return state.auth[who];
}

// ---- what runs inside the page before the app: drawings instead of camera / screen ----
function fakeMedia(persona) {
  const P = persona === 'b'
    ? { wall: ['#EFE9F7', '#DCD3EE'], top: '#0AD5A1', skin: '#C98E66', hair: '#2B2233', long: true, frame: '#8E7CC3' }
    : { wall: ['#E8F0FF', '#CFDDF7'], top: '#0055FF', skin: '#E9B98F', hair: '#3A2A1E', long: false, frame: '#7FA3E6' };
  function person(ctx, w, h) {
    const g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, P.wall[0]); g.addColorStop(1, P.wall[1]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    // a picture and a shelf on the wall
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(w * 0.07, h * 0.12, w * 0.17, h * 0.22);
    ctx.fillStyle = P.frame; ctx.fillRect(w * 0.085, h * 0.14, w * 0.14, h * 0.18);
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.beginPath(); ctx.arc(w * 0.13, h * 0.2, h * 0.03, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(6,4,46,.14)'; ctx.fillRect(w * 0.72, h * 0.3, w * 0.24, h * 0.02);
    ctx.fillStyle = '#0AD5A1'; ctx.beginPath(); ctx.ellipse(w * 0.86, h * 0.22, w * 0.03, h * 0.08, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(w * 0.835, h * 0.25, w * 0.05, h * 0.05);
    const cx = w / 2, hy = h * 0.43, r = h * 0.2;
    // shoulders
    ctx.fillStyle = P.top; ctx.beginPath();
    ctx.moveTo(cx - h * 0.52, h); ctx.quadraticCurveTo(cx - h * 0.48, h * 0.74, cx - h * 0.16, h * 0.72);
    ctx.lineTo(cx + h * 0.16, h * 0.72); ctx.quadraticCurveTo(cx + h * 0.48, h * 0.74, cx + h * 0.52, h); ctx.closePath(); ctx.fill();
    // hair behind the head
    ctx.fillStyle = P.hair; ctx.beginPath();
    if (P.long) ctx.ellipse(cx, hy + r * 0.2, r * 1.12, r * 1.45, 0, 0, 7); else ctx.ellipse(cx, hy - r * 0.14, r * 0.92, r * 1.02, 0, 0, 7);
    ctx.fill();
    // neck, collar, face
    ctx.fillStyle = P.skin; ctx.fillRect(cx - r * 0.3, hy + r * 0.7, r * 0.6, r * 0.8);
    ctx.fillStyle = P.top; ctx.beginPath(); ctx.moveTo(cx - r * 0.55, h * 0.725); ctx.lineTo(cx, h * 0.79); ctx.lineTo(cx + r * 0.55, h * 0.725); ctx.lineTo(cx + r * 0.55, h * 0.76); ctx.lineTo(cx - r * 0.55, h * 0.76); ctx.fill();
    ctx.fillStyle = P.skin; ctx.beginPath(); ctx.ellipse(cx, hy + r * 0.1, r * 0.8, r * 0.92, 0, 0, 7); ctx.fill();
    // fringe
    ctx.fillStyle = P.hair; ctx.beginPath(); ctx.moveTo(cx - r * 0.8, hy - r * 0.2); ctx.quadraticCurveTo(cx - r * 0.2, hy - r * 0.95, cx + r * 0.8, hy - r * 0.2); ctx.quadraticCurveTo(cx + r * 0.75, hy - r * 1.0, cx, hy - r * 1.05); ctx.quadraticCurveTo(cx - r * 0.75, hy - r * 1.0, cx - r * 0.8, hy - r * 0.2); ctx.fill();
    // eyes and smile
    ctx.fillStyle = '#06042E';
    ctx.beginPath(); ctx.arc(cx - r * 0.3, hy + r * 0.1, r * 0.07, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + r * 0.3, hy + r * 0.1, r * 0.07, 0, 7); ctx.fill();
    ctx.strokeStyle = '#06042E'; ctx.lineWidth = Math.max(2, r * 0.05); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(cx, hy + r * 0.38, r * 0.3, 0.2 * Math.PI, 0.8 * Math.PI); ctx.stroke();
  }
  function desktop(ctx, w, h) {
    ctx.fillStyle = '#EAF1FF'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#06042E'; ctx.fillRect(0, h - 40, w, 40);
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(60, 40, w - 120, h - 120);
    ctx.fillStyle = '#0055FF'; ctx.fillRect(60, 40, w - 120, 36);
  }
  const canvasStream = (w, h, draw) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); draw(ctx, w, h);
    // a tiny change every frame keeps the stream delivering pictures
    let n = 0; setInterval(() => { draw(ctx, w, h); ctx.fillStyle = `rgba(0,0,0,${(n++ % 2) / 255})`; ctx.fillRect(0, 0, 1, 1); }, 150);
    return c.captureStream(10);
  };
  const silence = () => { const ac = new (window.AudioContext || window.webkitAudioContext)(); const o = ac.createOscillator(); const gn = ac.createGain(); gn.gain.value = 0.0001; const d = ac.createMediaStreamDestination(); o.connect(gn); gn.connect(d); o.start(); return d.stream.getAudioTracks()[0]; };
  const md = navigator.mediaDevices;
  if (md) {
    md.getUserMedia = async (c = {}) => {
      const tracks = [];
      if (c.video) tracks.push(canvasStream(640, 480, person).getVideoTracks()[0]);
      if (c.audio) tracks.push(silence());
      return new MediaStream(tracks);
    };
    md.getDisplayMedia = async () => {
      const s = canvasStream(1280, 720, desktop); const t = s.getVideoTracks()[0];
      const orig = t.getSettings.bind(t); t.getSettings = () => ({ ...orig(), displaySurface: 'monitor' });
      return s;
    };
  }
  window.__drawPerson = person;
  // the window of this script is not a real screen: no full screen, and it never "leaves" the page
  Element.prototype.requestFullscreen = async function () {};
  window.addEventListener('blur', (e) => e.stopImmediatePropagation(), true);
  document.addEventListener('visibilitychange', (e) => e.stopImmediatePropagation(), true);
}
const FACE_STUB = `// stub served by docs/candidate-guide/capture.mjs: the camera is a drawing
export function loadFaceDetector() { return Promise.resolve({ stub: true }) }
export function assessFrame(det, video) { return video && video.videoWidth ? { status: 'ok', faces: 1 } : { status: 'none', faces: 0 } }
export const FACE_HINT = { loading: 'Preparing the face check…', none: 'Looking for your face… make sure your face is well lit and in view.', multiple: 'Only you may be in view. Ask the other person to leave the camera view.', small: 'Move a little closer to the camera.', offcentre: 'Centre your face in the frame.', ok: 'Face identified', unavailable: 'The face check could not start in this browser. Try Chrome or Edge.' }
`;

let browser;
async function newPage(ctx, { who, persona = 'a', stubFace = false } = {}) {
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1.5 });
  const a = who ? await tokenOf(who) : null;
  await page.evaluateOnNewDocument((auth) => {
    try {
      localStorage.setItem('signhire_theme', 'light');
      if (auth && !sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1'); localStorage.setItem('signhire_token', auth.token); localStorage.setItem('signhire_user', JSON.stringify(auth.user)); }
    } catch { /* about:blank */ }
  }, a);
  await page.evaluateOnNewDocument(fakeMedia, persona);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (BLOCK_HOSTS.some((h) => url.includes(h))) req.abort();
    else if (stubFace && url.includes('/src/lib/faceCheck.js')) req.respond({ status: 200, contentType: 'text/javascript', body: FACE_STUB });
    else req.continue();
  });
  page.on('pageerror', (e) => console.log('  [page error]', String(e).slice(0, 200)));
  return page;
}
const go = async (page, p) => { await page.goto(APP + p, { waitUntil: 'networkidle2', timeout: 90000 }); };
const waitText = (page, text, timeout = 30000) => page.waitForFunction((t) => document.body && document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout }, text);
// click the first visible element matching `sel` whose text contains `text`
async function clickText(page, sel, text, nth = 0) {
  const ok = await page.evaluate((sel, text, nth) => {
    const els = [...document.querySelectorAll(sel)].filter((e) => e.offsetParent !== null && (e.innerText || '').trim().includes(text));
    if (!els[nth]) return false; els[nth].click(); return true;
  }, sel, text, nth);
  if (!ok) throw new Error(`nothing to click: ${sel} "${text}"`);
  await sleep(350);
}
async function dump(page, name) {
  const rows = await page.evaluate(() => {
    const out = []; const W = innerWidth, H = innerHeight;
    for (const e of document.querySelectorAll('body *')) {
      const tag = e.tagName.toLowerCase();
      if (['script', 'style', 'path', 'circle', 'line', 'rect', 'polyline', 'g', 'option', 'br', 'i', 'em', 'strong'].includes(tag)) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 6 || r.height < 6 || r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
      const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim();
      const cls = typeof e.className === 'string' ? e.className : '';
      const interesting = ['button', 'a', 'input', 'select', 'textarea', 'label', 'h1', 'h2', 'h3', 'video', 'img', 'aside', 'nav', 'header', 'form', 'object', 'canvas'].includes(tag);
      if (!interesting && !cls && !own) continue;
      out.push({ t: tag, c: cls.slice(0, 50), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), s: (interesting || own ? (e.innerText || e.value || own || '') : '').replace(/\s+/g, ' ').slice(0, 60) });
    }
    return out;
  });
  fs.writeFileSync(path.join(BOXES, name + '.json'), rows.map((r) => JSON.stringify(r)).join('\n'));
}
async function shot(page, name, { settle = 500 } = {}) {
  await sleep(settle);
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
  await dump(page, name);
  console.log('  shot', name);
}

// ============================================================================ stages
const stages = {
  // Demo data that the seed does not create: access rules, two interviews, a profile photo
  async setup(ctx) {
    const S = (await tokenOf('super')).token, A = (await tokenOf('admin')).token;
    const companies = await j('/super/companies', {}, S);
    await j(`/super/companies/${companies[0].id}/interviews`, { method: 'POST', body: { enabled: true } }, S);
    await j('/company/access', { method: 'PUT', body: { exam_dq_tab_switch: true, exam_camera_required: true, exam_dq_multiple_faces: true, exam_dq_face_missing_limit: 3 } }, A);

    // self-recorded interview
    const rec = (await j('/interviews', { method: 'POST', body: { title: 'Database Administrator: first interview', job_title: 'Database Administrator', answer_type: 'either' } }, A)).id;
    await j(`/interviews/${rec}`, { method: 'PUT', body: { intro: 'Welcome, and thank you for your interest in this role. Take your time: there are no trick questions.', dq_tab_switch: true, dq_multiple_faces: true, dq_face_missing_limit: 3 } }, A);
    const comps = (await j(`/interviews/${rec}/competencies`, { method: 'POST', body: { competencies: [{ name: 'Communication', weight: 50 }, { name: 'Problem solving', weight: 50 }] } }, A)).ids;
    await j(`/interviews/${rec}/questions`, { method: 'POST', body: { questions: [
      { prompt: 'Tell us about a database you have looked after and what you were responsible for.', competency_id: comps[0] },
      { prompt: 'Describe a time a query was too slow. How did you find the cause?', competency_id: comps[1] },
      { prompt: 'How do you make sure a backup can really be restored?', competency_id: comps[1] },
    ] } }, A);
    await j(`/interviews/${rec}`, { method: 'PUT', body: { status: 'open' } }, A);

    // live interview with bookable times (tomorrow)
    const live = (await j('/interviews', { method: 'POST', body: { title: 'Database Administrator: panel interview', job_title: 'Database Administrator', mode: 'live', attendance: 'slots' } }, A)).id;
    await j(`/interviews/${live}/competencies`, { method: 'POST', body: { name: 'Fit for the role', weight: 100 } }, A);
    await j(`/interviews/${live}`, { method: 'PUT', body: { status: 'open' } }, A);
    const day = new Date(Date.now() + 2 * 86400e3); const at = (h, m) => { const d = new Date(day); d.setHours(h, m, 0, 0); return d.toISOString(); };
    await j(`/interviews/${live}/slots`, { method: 'POST', body: { slots: [[9, 0], [10, 0], [11, 0], [14, 0], [15, 0]].map(([h, m]) => ({ starts_at: at(h, m), ends_at: at(h, m + 30), capacity: 1 })) } }, A);

    const aud = await j(`/interviews/${rec}/audience`, {}, A);
    const c1 = aud.find((u) => u.email === SEED.cand1[0]).id;
    await j(`/interviews/${rec}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
    await j(`/interviews/${live}/send`, { method: 'POST', body: { user_ids: [c1] } }, A);
    state.rec = { id: rec, invite: (await j(`/interviews/${rec}/invites`, {}, A))[0].id };
    state.live = { id: live, invite: (await j(`/interviews/${live}/invites`, {}, A))[0].id };
    save();

    // profile photo of the demo candidate: the same drawing as the "camera"
    const page = await newPage(ctx);
    await go(page, '/login');
    const photo = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 400; window.__drawPerson(c.getContext('2d'), 400, 400); return c.toDataURL('image/jpeg', 0.9); });
    await page.close();
    const c = await tokenOf('cand1'); const u = c.user;
    const r = await j('/auth/profile', { method: 'PUT', body: { name: u.name, gender: u.gender, age: u.age, id_number: u.id_number, phone: u.phone, photo } }, c.token);
    state.auth.cand1 = { token: r.token || c.token, user: r.user || u }; save();
    console.log('  setup done', state.rec, state.live);
  },

  // 01-login, 02-password, 03-profile with the brand-new account
  async onboarding(ctx) {
    const page = await newPage(ctx);
    await go(page, '/login');
    await page.type('input[type=email]', SEED.cand2[0], { delay: 5 });
    await page.type('input[type=password]', SEED.cand2[1], { delay: 5 });
    await page.evaluate(() => document.activeElement.blur());
    await shot(page, '01-login');
    await clickText(page, 'button.btn', 'Sign in');
    await page.waitForSelector('form input[type=password]', { timeout: 30000 }); await waitText(page, 'Change password');
    const pw = await page.$$('input[type=password]');
    await pw[0].type(SEED.cand2[1]); await pw[1].type(SEED.cand2New); await pw[2].type(SEED.cand2New);
    await page.evaluate(() => document.activeElement.blur());
    await shot(page, '02-password');
    await clickText(page, 'button.btn', 'Change password');
    await page.waitForSelector('select', { timeout: 30000 });
    const inputs = await page.$$('form input:not([type=file])');
    await inputs[0].type('Grace Uwase'); await page.select('select', 'female'); await inputs[1].type('26'); await inputs[2].type('1199870055667788'); await inputs[3].type('+250 788 000 002');
    await page.evaluate(() => document.activeElement.blur());
    await shot(page, '03-profile');
    await page.close();
  },

  // 05 to 16: the whole exam, from My Exams to the result
  async exams(ctx) {
    const page = await newPage(ctx, { who: 'cand1', stubFace: true });
    await go(page, '/my/exams'); await waitText(page, 'SQL-101');
    await shot(page, '05-my-exams');
    // the instructions of SQL-101 (released at once, so the result page has a score)
    await page.evaluate(() => { const card = [...document.querySelectorAll('.card')].find((c) => c.innerText.includes('SQL-101')); [...card.querySelectorAll('button')].find((b) => b.innerText.includes('Instructions')).click(); });
    await page.waitForSelector('.modal');
    await shot(page, '06-instructions');
    await clickText(page, '.modal button.btn', 'Start exam');
    await waitText(page, 'begin', 30000).catch(() => {});
    await page.waitForSelector('.exam-topbar');
    await shot(page, '07-exam-start', { settle: 1200 });
    await page.evaluate(() => { const b = [...document.querySelectorAll('.exam-shell .card > button.btn')].pop(); b.click(); });
    await page.waitForSelector('.qdots', { timeout: 30000 });
    await sleep(1500);
    const n = await page.$$eval('.qdot', (d) => d.length);
    // The quiz shuffles its questions. Question 1 is left blank and flagged (so the review list
    // always starts with it); the picture shows a "select all" question from the middle.
    let multi = -1;
    const kinds = [];
    for (let i = 0; i < n; i++) {
      await page.evaluate((i) => document.querySelectorAll('.qdot')[i].click(), i); await sleep(300);
      const kind = await page.evaluate(() => { const c = document.querySelector('.exam-shell > .card'); if (c.querySelector('input[type=checkbox]')) return 'multi'; const r = c.querySelectorAll('input[type=radio]').length; return r === 2 ? 'truefalse' : r ? 'radio' : 'text'; });
      kinds.push(kind);
      if (kind === 'multi' && multi === -1 && i > 0 && i < n - 1) multi = i;
    }
    const blank = 0;
    if (multi === -1) { multi = n - 1; console.log('  NOTE: the only "select all" question came last, so 09-question-multi has no Next button. Reseed and run again for the usual picture.'); }
    for (let i = 0; i < n; i++) {
      await page.evaluate((i) => document.querySelectorAll('.qdot')[i].click(), i); await sleep(300);
      if (i === blank) { await clickText(page, '.exam-shell > .card button', 'Flag'); continue; }
      if (kinds[i] !== 'text') await page.evaluate((right) => { for (const l of document.querySelectorAll('.exam-shell > .card label')) if (right.includes(l.innerText.trim())) l.querySelector('input').click(); }, RIGHT);
      else await page.type('.exam-shell > .card input', 'DISTINCT');
      await sleep(1200);
    }
    await page.evaluate((i) => document.querySelectorAll('.qdot')[i].click(), multi);
    await waitText(page, 'Saved').catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, '09-question-multi', { settle: 1500 });
    await clickText(page, 'button', 'Review');
    await page.waitForSelector('.modal');
    await shot(page, '12-review');
    await clickText(page, '.modal button', 'Submit exam');
    await page.waitForSelector('.modal');
    await shot(page, '13-submit-confirm');
    await page.evaluate(() => [...document.querySelectorAll('.modal button.btn')].pop().click());
    await waitText(page, 'Undo');
    await shot(page, '14-submitted', { settle: 300 });
    await page.evaluate(() => [...document.querySelectorAll('.modal button.btn')].pop().click());
    await page.waitForFunction(() => location.pathname.startsWith('/results/'), { timeout: 30000 });
    await sleep(2500);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, '16-result');
    await page.close();
  },

  // 04-dashboard, 20-card
  async dash(ctx) {
    const page = await newPage(ctx, { who: 'cand1' });
    await go(page, '/my'); await waitText(page, 'Up next'); await sleep(800);
    await shot(page, '04-dashboard');
    await go(page, '/my-card'); await sleep(1500);
    await shot(page, '20-card');
    await page.close();
  },

  // 50-help (the PDF must exist: build it first)
  async help(ctx) {
    const page = await newPage(ctx, { who: 'cand1' });
    await go(page, '/help'); await sleep(5000);
    await shot(page, '50-help');
    await page.close();
  },

  // 40-book, 42-booked
  async book(ctx) {
    const page = await newPage(ctx, { who: 'cand1' });
    await go(page, `/my/interviews/${state.live.invite}/book`); await page.waitForSelector('.slot-btn');
    await shot(page, '40-book');
    await page.evaluate(() => document.querySelectorAll('.slot-btn')[1].click());
    await waitText(page, 'Confirm your time'); await sleep(400);
    await clickText(page, 'button', 'Book');
    await waitText(page, 'Your interview time');
    await shot(page, '42-booked');
    await page.close();
  },

  // 44-room-prejoin, 45-room-live: the interviewer is a second window signed in as the admin
  async room(ctx) {
    const other = await browser.createBrowserContext();
    const staff = await newPage(other, { who: 'admin', persona: 'b' });
    await go(staff, `/interviews/${state.live.id}/room/${state.live.invite}`);
    await staff.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.innerText.includes('Join the room') && !b.disabled), { timeout: 40000 });
    await clickText(staff, 'button', 'Join the room');
    await sleep(2500);
    const page = await newPage(ctx, { who: 'cand1' });
    await go(page, `/interview/${state.live.invite}/room`);
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.innerText.includes('Join the interview') && !b.disabled), { timeout: 40000 });
    await page.bringToFront();
    await shot(page, '44-room-prejoin', { settle: 1500 });
    await clickText(page, 'button', 'Join the interview');
    await page.waitForFunction(() => { const v = document.querySelector('.room-main video'); return v && v.videoWidth > 0; }, { timeout: 90000 });
    await sleep(4000);
    await shot(page, '45-room-live');
    await clickText(page, 'button', 'Leave').catch(() => {});
    await sleep(800);
    await page.close();
    await clickText(staff, 'button', 'Leave').catch(() => {});
    await sleep(1500);
    await other.close();
  },

  // 31-iv-ready, 33-iv-recording
  async iv(ctx) {
    const page = await newPage(ctx, { who: 'cand1', stubFace: true });
    await go(page, `/interview/${state.rec.invite}`); await waitText(page, 'Allow camera');
    await clickText(page, 'button', 'Allow camera');
    await waitText(page, 'Face identified', 60000);
    await page.evaluate(() => { const w = document.querySelector('.iv-wrap'); w.scrollTo(0, w.scrollHeight); });
    await shot(page, '31-iv-ready', { settle: 1200 });
    await page.evaluate(() => [...document.querySelectorAll('button.iv-btn')].pop().click());
    await waitText(page, 'Question 1 of');
    await sleep(1500);
    await page.click('button.iv-orb');
    await waitText(page, 'Recording');
    await shot(page, '33-iv-recording', { settle: 3300 });
    await page.close();
  },
};

const order = ['setup', 'onboarding', 'exams', 'dash', 'book', 'room', 'iv', 'help'];
const want = process.argv.slice(2).length ? process.argv.slice(2) : order;
browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--lang=en-GB', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--disable-extensions', '--disable-background-networking', '--disable-dev-shm-usage', '--force-color-profile=srgb', '--hide-scrollbars', '--window-size=1280,800'],
});
let failed = false;
try {
  const ctx = browser.defaultBrowserContext();
  for (const s of want) { console.log('stage', s); await stages[s](ctx); }
} catch (e) { failed = true; console.error('FAILED:', e.message); }
await browser.close();
process.exit(failed ? 1 : 0);
