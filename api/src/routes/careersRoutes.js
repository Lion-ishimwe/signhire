// Careers (paid add-on, companies.careers_enabled): two public pages per
// company — /c/<slug>/jobs (open positions + Apply) and /c/<slug>/talent
// (CV for future opportunities). Staff design the pages (draft → Publish →
// live), build the application form, manage positions and applicants, and
// hand an applicant to the exam / interview pipeline as a candidate account.
// Applicants never need a password.
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { pool } from '../db.js';
import { notifyStaff } from '../notify.js';
import { audit } from '../audit.js';
import { requireAuth } from '../auth.js';
import { sendMail, APP_URL, L } from '../mailer.js';
import { readFile } from 'fs/promises';
import { decodeFile, sniffDoc, saveUpload, uploadPath, deleteUpload, extractText, MAX_CV_BYTES, MIME } from '../uploads.js';
import { defaultDesign, defaultForm, FIELD_LIBRARY, FIELD_TYPES, LOCKED_KEYS, FONTS } from '../careers/defaults.js';
import { staff, adminOnly, ensureDefaultClient, moduleEnabled, rights, hiringMode } from '../careers/access.js';
import { ensureStages, stageForStatus, moveApplicant, historyOf } from '../careers/pipeline.js';
import { screenApplicant, screenInBackground, screeningGate, reviewOf } from '../careers/screening.js';
import { ensureCandidateAccount } from '../careers/candidates.js';
import { AIError } from '../ai.js';

const router = Router();
const KINDS = ['jobs', 'talent'];
const JOB_STATUS = ['draft', 'published', 'closed'];
const APP_STATUS = ['new', 'shortlisted', 'rejected', 'hired'];
const TALENT_STATUS = ['new', 'contacted', 'archived']; // the talent pool's own, simpler status
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY_RE = /^[a-z][a-z0-9_]{1,40}$/;

// ---------------- helpers ----------------
export function slugify(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'company';
}
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

async function ensureSlug(companyId) {
  const [[c]] = await pool.query('SELECT name, slug FROM companies WHERE id = ?', [companyId]);
  if (!c) return null;
  if (c.slug) return c.slug;
  const base = slugify(c.name).padEnd(3, 'x');
  for (let n = 0; n < 50; n++) {
    const slug = n === 0 ? base : `${base}-${n + 1}`;
    try { await pool.query('UPDATE companies SET slug = ? WHERE id = ? AND slug IS NULL', [slug, companyId]); return slug; }
    catch (e) { if (e.code !== 'ER_DUP_ENTRY') throw e; }
  }
  return null;
}

const parse = (s, fallback) => { if (!s) return fallback; try { return JSON.parse(s); } catch { return fallback; } };
const img = (v) => (typeof v === 'string' && v.startsWith('data:image/') && v.length <= 2_800_000 ? v : null);
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const HEX = /^#[0-9a-f]{6}$/i;

// Deep-clean a design document against the defaults: only known keys, sizes capped, images validated
function cleanDesign(input, companyName) {
  const d = defaultDesign(companyName);
  const g = input?.global || {};
  // A link typed without a scheme ('www.example.rw') would open inside this site: make it absolute. '/path', '#id', mailto: and tel: stay as they are.
  const absUrl = (u) => (/^(https?:|mailto:|tel:|\/|#)/i.test(u) ? u : 'https://' + u.replace(/^\/+/, ''));
  const links = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 8).map((l) => ({ label: str(l?.label, 40), url: str(l?.url, 300).trim() })).filter((l) => l.label && l.url).map((l) => ({ ...l, url: absUrl(l.url) }));
  const out = {
    global: {
      logo: g.logo == null ? null : img(g.logo),
      accent: HEX.test(g.accent || '') ? g.accent.toLowerCase() : d.global.accent,
      font: FONTS.includes(g.font) ? g.font : d.global.font,
      nav: { links: links(g.nav?.links) },
      footer: { text: str(g.footer?.text, 200), links: links(g.footer?.links) },
    },
    pages: {},
  };
  for (const kind of KINDS) {
    const p = input?.pages?.[kind] || {};
    const dp = d.pages[kind];
    out.pages[kind] = {
      hero: { background: p.hero?.background == null ? null : img(p.hero.background), eyebrow: str(p.hero?.eyebrow ?? dp.hero.eyebrow, 60), heading: str(p.hero?.heading ?? dp.hero.heading, 120), body: str(p.hero?.body ?? dp.hero.body, 600) },
      intro: { title: str(p.intro?.title ?? dp.intro.title, 80), body: str(p.intro?.body ?? dp.intro.body, 3000), image: p.intro?.image == null ? null : img(p.intro.image) },
      ...(kind === 'jobs'
        ? { list: { title: str(p.list?.title ?? dp.list.title, 80), showSearch: p.list?.showSearch !== false, emptyText: str(p.list?.emptyText ?? dp.list.emptyText, 300) } }
        : { form: { title: str(p.form?.title ?? dp.form.title, 80) } }),
    };
  }
  return out;
}

function cleanForm(input) {
  const seen = new Set();
  const fields = [];
  for (const f of Array.isArray(input?.fields) ? input.fields.slice(0, 60) : []) {
    const key = str(f?.key, 40).toLowerCase();
    if (!KEY_RE.test(key) || seen.has(key)) continue;
    const type = FIELD_TYPES.includes(f?.type) ? f.type : 'text';
    const field = { key, type, label: str(f?.label, 120) || key, required: !!f?.required };
    if (LOCKED_KEYS.includes(key)) { field.locked = true; field.required = true; field.type = key === 'cv' ? 'file' : key === 'email' ? 'email' : 'text'; }
    if (type === 'select') field.options = (Array.isArray(f?.options) ? f.options : []).map((o) => str(o, 60)).filter(Boolean).slice(0, 30);
    if (f?.help) field.help = str(f.help, 200);
    seen.add(key);
    fields.push(field);
  }
  // the three locked fields always exist
  for (const k of LOCKED_KEYS) if (!seen.has(k)) fields.push(defaultForm().fields.find((x) => x.key === k));
  return { fields };
}

async function loadSite(companyId) {
  const [[c]] = await pool.query('SELECT name FROM companies WHERE id = ?', [companyId]);
  const [[row]] = await pool.query('SELECT * FROM career_site WHERE company_id = ?', [companyId]);
  const name = c?.name || 'Our company';
  const draft = cleanDesign(parse(row?.draft, null) || defaultDesign(name), name);
  const live = row?.live ? cleanDesign(parse(row.live, null), name) : null;
  const form = cleanForm(parse(row?.form, null) || defaultForm());
  const talentForm = row?.talent_form ? cleanForm(parse(row.talent_form, null)) : null; // null = same questions as the application form
  return { company_name: name, draft, live, form, talent_form: talentForm, jobs_published: !!row?.jobs_published, talent_published: !!row?.talent_published, published_at: row?.published_at || null, updated_at: row?.updated_at || null, exists: !!row };
}

// The questions a page asks: the talent pool may have its own form
const formFor = (site, kind) => (kind === 'talent' && site.talent_form ? site.talent_form : site.form);

async function saveSite(companyId, patch) {
  const cols = []; const vals = [];
  for (const [k, v] of Object.entries(patch)) { cols.push(k); vals.push(v); }
  await pool.query(
    `INSERT INTO career_site (company_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})
     ON DUPLICATE KEY UPDATE ${cols.map((c) => `${c} = VALUES(${c})`).join(', ')}`,
    [companyId, ...vals]
  );
}

const openJobsSql = "j.status = 'published' AND j.deleted_at IS NULL AND (j.closes_at IS NULL OR j.closes_at >= CURDATE())";
const JOB_COLS = 'j.id, j.client_id, j.title, j.department, j.location, j.employment_type, j.description, j.closes_at, j.status, j.created_at, j.updated_at, j.guest_from_stage_id';
const CLIENT_JOIN = 'LEFT JOIN clients cl ON cl.id = j.client_id';
const CLIENT_COLS = 'cl.name AS client_name, cl.is_default AS client_is_default'; // never the logo on list rows: it is sent once per employer

async function companyBySlug(slug) {
  const [[c]] = await pool.query('SELECT id, name, slug, careers_enabled, is_active FROM companies WHERE slug = ?', [String(slug || '').toLowerCase()]);
  if (!c || !c.careers_enabled || !c.is_active) return null;
  return c;
}

// What a public page needs: the live design (global + that page) and the form
async function publicPayload(c, kind) {
  const site = await loadSite(c.id);
  const published = kind === 'jobs' ? site.jobs_published : site.talent_published;
  if (!published || !site.live) return { published: false, company: { name: c.name } };
  return { published: true, company: { name: c.name, slug: c.slug }, global: site.live.global, page: site.live.pages[kind], form: formFor(site, kind), other_published: kind === 'jobs' ? site.talent_published : site.jobs_published };
}

// ---------------- public (no login) ----------------
const applyLimiter = rateLimit({
  // Offices, schools and campuses share one address: keep this generous (override with CAREERS_APPLY_LIMIT)
  windowMs: 10 * 60 * 1000, limit: Number(process.env.CAREERS_APPLY_LIMIT) || 60, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  message: { error: 'Too many applications from this network — try again in a few minutes' },
});
const readLimiter = rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => ipKeyGenerator(req.ip), message: { error: 'Too many requests' } });

router.get('/public/:slug/:kind', readLimiter, async (req, res) => {
  if (!KINDS.includes(req.params.kind)) return res.status(404).json({ error: 'Page not found' });
  const c = await companyBySlug(req.params.slug);
  if (!c) return res.status(404).json({ error: 'Page not found' });
  const out = await publicPayload(c, req.params.kind);
  if (out.published && req.params.kind === 'jobs') {
    const [jobs] = await pool.query(`SELECT j.id, j.title, j.department, j.location, j.employment_type, j.closes_at, j.created_at, j.client_id, ${CLIENT_COLS} FROM jobs j ${CLIENT_JOIN} WHERE j.company_id = ? AND ${openJobsSql} ORDER BY j.created_at DESC`, [c.id]);
    out.jobs = jobs;
    const ids = [...new Set(jobs.map((x) => x.client_id).filter(Boolean))];
    out.employers = ids.length ? (await pool.query('SELECT id, name, logo, is_default FROM clients WHERE id IN (?)', [ids]))[0] : [];
  }
  res.json(out);
});

router.get('/public/:slug/jobs/:jobId', readLimiter, async (req, res) => {
  const c = await companyBySlug(req.params.slug);
  if (!c) return res.status(404).json({ error: 'Page not found' });
  const out = await publicPayload(c, 'jobs');
  if (!out.published) return res.json(out);
  const [[job]] = await pool.query(`SELECT ${JOB_COLS}, ${CLIENT_COLS} FROM jobs j ${CLIENT_JOIN} WHERE j.id = ? AND j.company_id = ? AND ${openJobsSql}`, [req.params.jobId, c.id]);
  if (!job) return res.status(404).json({ error: 'This position is no longer open' });
  if (job.client_id) { const [[cl]] = await pool.query('SELECT logo FROM clients WHERE id = ?', [job.client_id]); job.client_logo = cl?.logo || null; }
  res.json({ ...out, job });
});

// Validate the submitted answers against the company's form; returns
// { answers, files: [{ key, label, buffer, ext, name }], cv: { buffer, ext, name } }
function readSubmission(form, b) {
  const answers = {}; const files = []; let cv = null;
  const incoming = b.answers && typeof b.answers === 'object' ? b.answers : {};
  for (const f of form.fields) {
    // name / email / phone / cv / cover_letter may also arrive as top-level keys (older clients)
    const raw = incoming[f.key] !== undefined ? incoming[f.key] : b[f.key];
    if (f.type === 'file') {
      const data = raw?.data ?? (f.key === 'cv' ? b.cv?.data : undefined);
      const buf = decodeFile(data);
      if (!buf || !buf.length) { if (f.required) throw Object.assign(new Error(f.key === 'cv' ? 'Please attach your CV (PDF or Word)' : `Please attach: ${f.label}`), { status: 400 }); continue; }
      if (buf.length > MAX_CV_BYTES) throw Object.assign(new Error(`${f.label}: the file is too large (maximum 5 MB)`), { status: 400 });
      const ext = sniffDoc(buf, { images: f.key !== 'cv' });
      if (!ext) throw Object.assign(new Error(f.key === 'cv' ? 'The CV must be a PDF or a Word (.docx) file' : `${f.label}: PDF, Word or image files only`), { status: 400 });
      const name = str(raw?.name || b.cv?.name || `${f.key}.${ext}`, 150).replace(/[^\w.() -]+/g, '_') || `${f.key}.${ext}`;
      if (f.key === 'cv') cv = { buffer: buf, ext, name }; else files.push({ key: f.key, label: f.label, buffer: buf, ext, name });
      continue;
    }
    if (f.type === 'checkbox') { answers[f.key] = raw === true || raw === 'true'; if (f.required && !answers[f.key]) throw Object.assign(new Error(`Please tick: ${f.label}`), { status: 400 }); continue; }
    const v = str(raw, f.type === 'textarea' ? 4000 : 300);
    if (f.required && !v) throw Object.assign(new Error(`Please fill in: ${f.label}`), { status: 400 });
    if (v && f.type === 'email' && !EMAIL_RE.test(v)) throw Object.assign(new Error('Please enter a valid email address'), { status: 400 });
    if (v && f.type === 'select' && f.options?.length && !f.options.includes(v)) throw Object.assign(new Error(`${f.label}: choose one of the options`), { status: 400 });
    if (v && f.type === 'number' && Number.isNaN(Number(v))) throw Object.assign(new Error(`${f.label}: enter a number`), { status: 400 });
    if (v) answers[f.key] = v;
  }
  return { answers, files, cv };
}

router.post('/public/:slug/apply', applyLimiter, async (req, res) => {
  const c = await companyBySlug(req.params.slug);
  if (!c) return res.status(404).json({ error: 'Page not found' });
  const b = req.body || {};
  // Honeypot: bots fill every field; people never see this one
  if (typeof b.website === 'string' && b.website.trim()) return res.json({ ok: true, reference: 'APP-0' });
  const jobId = b.job_id ? Number(b.job_id) : null;
  const kind = jobId ? 'jobs' : 'talent';
  const site = await loadSite(c.id);
  if (!(kind === 'jobs' ? site.jobs_published : site.talent_published)) return res.status(404).json({ error: 'This page is not open for applications' });
  let job = null;
  if (jobId) {
    [[job]] = await pool.query(`SELECT ${JOB_COLS} FROM jobs j WHERE j.id = ? AND j.company_id = ? AND ${openJobsSql}`, [jobId, c.id]);
    if (!job) return res.status(404).json({ error: 'This position is no longer open' });
  }
  if (b.consent !== true) return res.status(400).json({ error: 'Please accept that we keep your details for recruitment' });
  let sub;
  try { sub = readSubmission(formFor(site, kind), b); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const name = str(sub.answers.name, 120);
  const email = str(sub.answers.email, 190).toLowerCase();
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your full name' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address' });
  const phone = str(sub.answers.phone, 40);
  const coverNote = str(sub.answers.cover_letter ?? sub.answers.cover_note, 4000);
  const { name: _n, email: _e, phone: _p, cover_letter: _c, cover_note: _c2, ...extra } = sub.answers;

  const rel = await saveUpload({ companyId: c.id, kind: 'cv', buffer: sub.cv.buffer, ext: sub.cv.ext });
  const text = await extractText(sub.cv.buffer, sub.cv.ext);
  const stored = [];
  for (const f of sub.files) stored.push({ key: f.key, label: f.label, name: f.name, ext: f.ext, size: f.buffer.length, path: await saveUpload({ companyId: c.id, kind: 'files', buffer: f.buffer, ext: f.ext }) });
  const ip = String(req.ip || '').slice(0, 64);
  // One record per person and position (or per person in the talent pool): a
  // second application refreshes the details and the files, it does not duplicate
  const [[existing]] = await pool.query('SELECT id, cv_path, files FROM applicants WHERE company_id = ? AND email = ? AND ' + (jobId ? 'job_id = ?' : 'job_id IS NULL'), jobId ? [c.id, email, jobId] : [c.id, email]);
  let id;
  if (existing) {
    await pool.query(
      `UPDATE applicants SET name = ?, phone = ?, cover_note = ?, cv_path = ?, cv_name = ?, cv_ext = ?, cv_size = ?, cv_text = ?, answers = ?, files = ?, consent_at = NOW(), ip = ?, applied_at = NOW(), updated_at = NOW() WHERE id = ?`,
      [name, phone, coverNote, rel, sub.cv.name, sub.cv.ext, sub.cv.buffer.length, text, JSON.stringify(extra), JSON.stringify(stored), ip, existing.id]
    );
    await deleteUpload(existing.cv_path);
    for (const f of parse(existing.files, [])) await deleteUpload(f.path);
    id = existing.id;
  } else {
    const [r] = await pool.query(
      `INSERT INTO applicants (company_id, job_id, source, name, email, phone, cover_note, cv_path, cv_name, cv_ext, cv_size, cv_text, answers, files, status, consent_at, ip, applied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', NOW(), ?, NOW())`,
      [c.id, jobId, jobId ? 'job' : 'talent', name, email, phone, coverNote, rel, sub.cv.name, sub.cv.ext, sub.cv.buffer.length, text, JSON.stringify(extra), JSON.stringify(stored), ip]
    );
    id = r.insertId;
  }
  if (!existing) { const first = await stageForStatus(c.id, 'new'); if (first) await pool.query('UPDATE applicants SET stage_id = ?, stage_changed_at = NOW() WHERE id = ? AND stage_id IS NULL', [first.id, id]); }
  if (!existing) {
    notifyStaff(c.id, 'application_new', {
      subject: L(job ? `New application: ${name}, ${job.title}` : `New CV in the talent pool: ${name}`, job ? `Nouvelle candidature : ${name}, ${job.title}` : `Nouveau CV dans le vivier de talents : ${name}`),
      body: L(job ? `${name} applied for ${job.title}.` : `${name} shared their CV.`, job ? `${name} a postulé au poste ${job.title}.` : `${name} a partagé son CV.`),
      link: job ? `/careers/positions/${job.id}` : '/careers',
    }, { perm: ['manage_careers'] }).catch((e) => console.error('notification failed:', e.message));
  }
  const reference = `APP-${String(id).padStart(5, '0')}`;
  try {
    await sendMail({
      companyId: c.id, to: email,
      subject: L(job ? `${c.name} — we received your application for ${job.title}` : `${c.name} — we received your CV`,
        job ? `${c.name} : nous avons bien reçu votre candidature au poste ${job.title}` : `${c.name} : nous avons bien reçu votre CV`),
      body: L(`Hello ${name},\n\n${job ? `Thank you for applying for the position of ${job.title} at ${c.name}.` : `Thank you for sharing your CV with ${c.name}. We will contact you when a suitable opportunity opens.`}\n\nYour reference: ${reference}\n\nThis is an automatic confirmation; please do not reply to it.`,
        `Bonjour ${name},\n\n${job ? `Merci d'avoir postulé au poste ${job.title} chez ${c.name}.` : `Merci d'avoir partagé votre CV avec ${c.name}. Nous vous contacterons lorsqu'une opportunité adaptée se présentera.`}\n\nVotre référence : ${reference}\n\nCeci est une confirmation automatique ; merci de ne pas y répondre.`),
    });
  } catch { /* mail is best effort; the application is saved */ }
  res.status(201).json({ ok: true, reference, updated: !!existing });
  screenInBackground(id, c.id);
});

// ---------------- staff ----------------
router.use(requireAuth);


router.get('/status', async (req, res) => {
  const enabled = req.user.company_id ? await moduleEnabled(req.user.company_id) : false;
  const can = enabled && await rights(req.user);
  // how the organisation recruits; when it hires for itself, its positions sit under its own (default) client
  const mode = await hiringMode(req.user.company_id);
  res.json({ enabled, can_view: can, can_manage: can, mode, own_client_id: can && mode === 'own' ? await ensureDefaultClient(req.user.company_id) : null });
});

const linksFor = (slug) => ({ jobs: `${APP_URL}/c/${slug}/jobs`, talent: `${APP_URL}/c/${slug}/talent` });

// ---- site: links, design (draft / live), form
router.get('/site', staff, async (req, res) => {
  const slug = await ensureSlug(req.user.company_id);
  const site = await loadSite(req.user.company_id);
  res.json({ slug, links: linksFor(slug), ...site, library: FIELD_LIBRARY, fonts: FONTS, field_types: FIELD_TYPES, is_admin: req.user.role === 'admin' });
});

router.put('/site/slug', staff, adminOnly, async (req, res) => {
  const slug = String(req.body?.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return res.status(400).json({ error: 'The link name must be 3 to 40 characters: letters, digits and dashes' });
  try { await pool.query('UPDATE companies SET slug = ? WHERE id = ?', [slug, req.user.company_id]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'This link name is already taken' }); throw e; }
  audit(req.user, 'careers_slug_updated', `Careers link name set to ${slug}`);
  res.json({ slug, links: linksFor(slug) });
});

// Save the working copy (autosaved by the customiser)
router.put('/site/draft', staff, async (req, res) => {
  const site = await loadSite(req.user.company_id);
  const draft = cleanDesign(req.body?.design, site.company_name);
  const json = JSON.stringify(draft);
  if (json.length > 12_000_000) return res.status(400).json({ error: 'The design is too large: use smaller images' });
  await saveSite(req.user.company_id, { draft: json });
  res.json({ ok: true, draft });
});

// Publish = the draft becomes what the public links show. With `kind`, the
// page being designed is switched on too, so one press makes it visible.
router.post('/site/publish', staff, async (req, res) => {
  const site = await loadSite(req.user.company_id);
  const kind = KINDS.includes(req.body?.kind) ? req.body.kind : null;
  const patch = { draft: JSON.stringify(site.draft), live: JSON.stringify(site.draft), published_at: new Date() };
  const flags = { jobs_published: site.jobs_published, talent_published: site.talent_published };
  if (kind && !flags[`${kind}_published`]) { patch[`${kind}_published`] = 1; flags[`${kind}_published`] = true; }
  await saveSite(req.user.company_id, patch);
  audit(req.user, 'careers_site_published', `Careers pages design published${patch[`${kind}_published`] ? ` and the ${kind} page switched on` : ''}`);
  res.json({ ok: true, live: site.draft, ...flags });
});

// Each page on or off by itself (the link keeps working, showing "not available")
router.put('/site/pages/:kind', staff, async (req, res) => {
  if (!KINDS.includes(req.params.kind)) return res.status(404).json({ error: 'Page not found' });
  const site = await loadSite(req.user.company_id);
  const on = !!req.body?.published;
  const patch = { [`${req.params.kind}_published`]: on ? 1 : 0 };
  // Publishing a page needs a live design: the first publish promotes the draft
  if (on && !site.live) { patch.live = JSON.stringify(site.draft); patch.draft = JSON.stringify(site.draft); patch.published_at = new Date(); }
  await saveSite(req.user.company_id, patch);
  audit(req.user, on ? 'careers_page_published' : 'careers_page_unpublished', `${req.params.kind} page ${on ? 'published' : 'unpublished'}`);
  res.json({ ok: true, published: on });
});

// Delete a page = back to the default design for that page, unpublished
router.delete('/site/pages/:kind', staff, async (req, res) => {
  if (!KINDS.includes(req.params.kind)) return res.status(404).json({ error: 'Page not found' });
  const site = await loadSite(req.user.company_id);
  const d = defaultDesign(site.company_name);
  site.draft.pages[req.params.kind] = d.pages[req.params.kind];
  const patch = { draft: JSON.stringify(site.draft), [`${req.params.kind}_published`]: 0 };
  if (site.live) { site.live.pages[req.params.kind] = d.pages[req.params.kind]; patch.live = JSON.stringify(site.live); }
  await saveSite(req.user.company_id, patch);
  audit(req.user, 'careers_page_deleted', `${req.params.kind} page reset and unpublished`);
  res.json({ ok: true });
});

// Reset everything (design, form, publish flags) to the defaults — admins only
router.delete('/site', staff, adminOnly, async (req, res) => {
  await pool.query('DELETE FROM career_site WHERE company_id = ?', [req.user.company_id]);
  audit(req.user, 'careers_site_reset', 'Careers site reset to defaults (unpublished)');
  res.json({ ok: true });
});

// kind 'jobs' (default) is the application form of the positions; kind
// 'talent' saves the talent pool's own questions, or { same: true } makes
// the talent pool ask the application form's questions again.
router.put('/site/form', staff, async (req, res) => {
  const kind = req.body?.kind === 'talent' ? 'talent' : 'jobs';
  if (kind === 'talent' && req.body?.same) {
    await saveSite(req.user.company_id, { talent_form: null });
    audit(req.user, 'careers_form_updated', 'Talent pool form: same questions as the application form');
    return res.json({ ok: true, kind, same: true, form: (await loadSite(req.user.company_id)).form });
  }
  const form = cleanForm(req.body?.form);
  await saveSite(req.user.company_id, { [kind === 'talent' ? 'talent_form' : 'form']: JSON.stringify(form) });
  audit(req.user, 'careers_form_updated', `${kind === 'talent' ? 'Talent pool' : 'Application'} form saved (${form.fields.length} fields)`);
  res.json({ ok: true, kind, same: false, form });
});

// ---- jobs
router.get('/jobs', staff, async (req, res) => {
  await ensureDefaultClient(req.user.company_id);
  const params = [req.user.company_id];
  let where = 'j.company_id = ? AND j.deleted_at IS NULL';
  if (req.query.client_id) { where += ' AND j.client_id = ?'; params.push(Number(req.query.client_id)); }
  const [rows] = await pool.query(
    `SELECT ${JOB_COLS}, ${CLIENT_COLS}, (SELECT COUNT(*) FROM applicants a WHERE a.job_id = j.id) AS applicant_count,
            (SELECT COUNT(*) FROM applicants a WHERE a.job_id = j.id AND a.status = 'new') AS new_count
     FROM jobs j ${CLIENT_JOIN} WHERE ${where} ORDER BY FIELD(j.status, 'published', 'draft', 'closed'), j.created_at DESC`, params
  );
  res.json(rows);
});

// The client a position belongs to: must be one of ours; missing = the default client
async function clientFor(companyId, raw, fallback) {
  if (raw === undefined && fallback) return fallback;
  if (raw) {
    const [[c]] = await pool.query('SELECT id FROM clients WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [Number(raw), companyId]);
    if (!c) throw Object.assign(new Error('Unknown client'), { status: 400 });
    return c.id;
  }
  return ensureDefaultClient(companyId);
}

function jobBody(b, cur = {}) {
  const title = str(b.title ?? cur.title, 150);
  const status = JOB_STATUS.includes(b.status) ? b.status : (cur.status || 'draft');
  const closes = b.closes_at === null ? null : b.closes_at === undefined ? (cur.closes_at ?? null) : String(b.closes_at).slice(0, 10);
  if (closes && !/^\d{4}-\d{2}-\d{2}$/.test(closes)) throw Object.assign(new Error('Closing date must be a date'), { status: 400 });
  return {
    title, status, closes_at: closes,
    department: str(b.department ?? cur.department, 100),
    location: str(b.location ?? cur.location, 100),
    employment_type: str(b.employment_type ?? cur.employment_type, 60),
    description: str(b.description ?? cur.description, 20000),
  };
}

// Client visibility: the client's guests see the candidates from this stage onwards
// (null = not shared, undefined = unchanged). Never the rejected stage.
async function guestStageFor(companyId, raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '' || Number(raw) === 0) return null;
  const [[st]] = await pool.query("SELECT id FROM pipeline_stages WHERE id = ? AND company_id = ? AND kind <> 'rejected'", [Number(raw), companyId]);
  if (!st) throw Object.assign(new Error('Unknown visibility stage'), { status: 400 });
  return st.id;
}

router.post('/jobs', staff, async (req, res) => {
  let j;
  try { j = jobBody(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  if (j.title.length < 3) return res.status(400).json({ error: 'Title is required' });
  if (j.status === 'published' && j.description.length < 20) return res.status(400).json({ error: 'Add a description before publishing' });
  let clientId;
  try { clientId = await clientFor(req.user.company_id, req.body?.client_id, null); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  let guestStage;
  try { guestStage = await guestStageFor(req.user.company_id, req.body?.guest_from_stage_id); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const [r] = await pool.query(
    'INSERT INTO jobs (company_id, client_id, title, department, location, employment_type, description, closes_at, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.company_id, clientId, j.title, j.department, j.location, j.employment_type, j.description, j.closes_at, j.status, req.user.id]
  );
  if (guestStage !== undefined) await pool.query('UPDATE jobs SET guest_from_stage_id = ? WHERE id = ?', [guestStage, r.insertId]);
  audit(req.user, 'job_created', `Job "${j.title}" created (${j.status})`);
  const [[row]] = await pool.query(`SELECT ${JOB_COLS}, ${CLIENT_COLS} FROM jobs j ${CLIENT_JOIN} WHERE j.id = ?`, [r.insertId]);
  res.status(201).json(row);
});

async function loadJob(req, res) {
  const [[job]] = await pool.query(`SELECT ${JOB_COLS} FROM jobs j WHERE j.id = ? AND j.company_id = ? AND j.deleted_at IS NULL`, [req.params.id, req.user.company_id]);
  if (!job) res.status(404).json({ error: 'Job not found' });
  return job;
}

router.put('/jobs/:id', staff, async (req, res) => {
  const cur = await loadJob(req, res);
  if (!cur) return;
  let j;
  try { j = jobBody(req.body || {}, cur); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  if (j.title.length < 3) return res.status(400).json({ error: 'Title is required' });
  if (j.status === 'published' && j.description.length < 20) return res.status(400).json({ error: 'Add a description before publishing' });
  let clientId;
  try { clientId = await clientFor(req.user.company_id, req.body?.client_id, cur.client_id); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  let guestStage;
  try { guestStage = await guestStageFor(req.user.company_id, req.body?.guest_from_stage_id); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  await pool.query('UPDATE jobs SET client_id = ?, title = ?, department = ?, location = ?, employment_type = ?, description = ?, closes_at = ?, status = ? WHERE id = ?',
    [clientId, j.title, j.department, j.location, j.employment_type, j.description, j.closes_at, j.status, cur.id]);
  if (guestStage !== undefined && guestStage !== cur.guest_from_stage_id) { await pool.query('UPDATE jobs SET guest_from_stage_id = ? WHERE id = ?', [guestStage, cur.id]); audit(req.user, 'job_visibility', `Job "${j.title}" ${guestStage ? 'shared with the client\'s guests from stage #' + guestStage : 'no longer shared with the client\'s guests'}`); }
  if (j.status !== cur.status) audit(req.user, 'job_status', `Job "${j.title}" ${j.status}`);
  const [[row]] = await pool.query(`SELECT ${JOB_COLS}, ${CLIENT_COLS} FROM jobs j ${CLIENT_JOIN} WHERE j.id = ?`, [cur.id]);
  res.json(row);
});

router.delete('/jobs/:id', staff, async (req, res) => {
  const cur = await loadJob(req, res);
  if (!cur) return;
  await pool.query('UPDATE jobs SET deleted_at = NOW(), status = ? WHERE id = ?', ['closed', cur.id]);
  audit(req.user, 'job_deleted', `Job "${cur.title}" deleted (applicants kept)`);
  res.json({ ok: true });
});

// ---- applicants
const APP_COLS = 'a.id, a.job_id, a.source, a.name, a.email, a.phone, a.cover_note, a.cv_name, a.cv_ext, a.cv_size, a.status, a.note, cu.id AS candidate_user_id, a.applied_at, a.updated_at, a.stage_id, a.stage_changed_at, a.drop_reason, a.ai_score, a.ai_status, a.talent_status, CASE WHEN JSON_VALID(a.files) THEN JSON_LENGTH(a.files) ELSE 0 END AS files_count, (SELECT COUNT(DISTINCT ts.client_id) FROM talent_shares ts JOIN clients tc ON tc.id = ts.client_id AND tc.deleted_at IS NULL WHERE ts.applicant_id = a.id) AS shared_clients, ps.name AS stage_name, ps.kind AS stage_kind, j.title AS job_title, j.client_id, cl.name AS client_name';

router.get('/applicants', staff, async (req, res) => {
  await ensureStages(req.user.company_id);
  const where = ['a.company_id = ?'];
  const params = [req.user.company_id];
  if (req.query.job_id === 'talent') where.push('a.job_id IS NULL');
  else if (req.query.job_id === 'positions') where.push('a.job_id IS NOT NULL');
  else if (req.query.job_id) { where.push('a.job_id = ?'); params.push(Number(req.query.job_id)); }
  if (TALENT_STATUS.includes(req.query.talent_status)) { where.push('a.talent_status = ?'); params.push(req.query.talent_status); }
  if (req.query.client_id) { where.push('j.client_id = ?'); params.push(Number(req.query.client_id)); }
  if (APP_STATUS.includes(req.query.status)) { where.push('a.status = ?'); params.push(req.query.status); }
  if (req.query.stage_id) { where.push('a.stage_id = ?'); params.push(Number(req.query.stage_id)); }
  const q = String(req.query.q || '').trim();
  if (q) { where.push('(a.name LIKE ? OR a.email LIKE ? OR a.cv_text LIKE ? OR a.answers LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  const [rows] = await pool.query(`SELECT ${APP_COLS} FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN clients cl ON cl.id = j.client_id LEFT JOIN pipeline_stages ps ON ps.id = a.stage_id LEFT JOIN users cu ON cu.id = a.candidate_user_id AND cu.deleted_at IS NULL WHERE ${where.join(' AND ')} ORDER BY a.applied_at DESC LIMIT 500`, params);
  res.json(rows);
});

async function loadApplicant(req, res) {
  const [[a]] = await pool.query(`SELECT a.*, j.title AS job_title, cu.id AS live_user_id FROM applicants a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN users cu ON cu.id = a.candidate_user_id AND cu.deleted_at IS NULL WHERE a.id = ? AND a.company_id = ?`, [req.params.id, req.user.company_id]);
  if (!a) res.status(404).json({ error: 'Applicant not found' });
  else { a.candidate_user_id = a.live_user_id || null; delete a.live_user_id; } // a deleted account does not count
  return a;
}

router.get('/applicants/:id', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const { cv_path, ip, files, answers, ai_review, ...out } = a;
  out.ai_review = reviewOf(a);
  const [emails] = await pool.query('SELECT id, subject, status, created_at FROM mail_outbox WHERE company_id = ? AND to_email = ? ORDER BY id DESC LIMIT 20', [req.user.company_id, a.email]);
  out.emails = emails;
  // a talent pool entry: the positions this person was considered for (or applied to)
  if (!a.job_id) [out.positions] = await pool.query('SELECT a2.id, a2.job_id, j.title AS job_title, ps.name AS stage_name, ps.kind AS stage_kind, a2.applied_at FROM applicants a2 JOIN jobs j ON j.id = a2.job_id LEFT JOIN pipeline_stages ps ON ps.id = a2.stage_id WHERE a2.company_id = ? AND a2.email = ? ORDER BY a2.applied_at DESC', [req.user.company_id, a.email]);
  const site = await loadSite(req.user.company_id);
  // labels from the form this entry came through (talent pool or positions), the other form as fallback
  const labels = Object.fromEntries([...site.form.fields, ...formFor(site, a.job_id ? 'jobs' : 'talent').fields].map((f) => [f.key, f.label]));
  const ans = parse(answers, {});
  const library = Object.fromEntries(FIELD_LIBRARY.map((f) => [f.key, f.label]));
  out.answers = Object.entries(ans).map(([key, value]) => ({ key, label: labels[key] || library[key] || key, value }));
  out.record = parse(a.record, null) || (a.record && typeof a.record === 'object' ? a.record : {});
  out.files = parse(files, []).map((f) => ({ key: f.key, label: f.label || labels[f.key] || f.key, name: f.name, ext: f.ext, size: f.size }));
  const stages = await ensureStages(req.user.company_id);
  const st = stages.find((x) => x.id === a.stage_id);
  out.stage_name = st?.name || null; out.stage_kind = st?.kind || null;
  out.history = await historyOf(a.id);
  out.attempts = []; out.interviews = [];
  if (a.candidate_user_id) {
    const [att] = await pool.query(
      `SELECT t.id, t.status, t.submitted_at, t.total_score, e.code AS exam_code, e.title AS exam_title, e.pass_mark,
              (SELECT COALESCE(SUM(q.marks), 0) FROM exam_questions eq JOIN questions q ON q.id = eq.question_id WHERE eq.exam_id = e.id) AS max_score
       FROM attempts t JOIN exams e ON e.id = t.exam_id WHERE t.candidate_id = ? AND e.company_id = ? ORDER BY t.started_at DESC LIMIT 10`, [a.candidate_user_id, req.user.company_id]);
    out.attempts = att;
    const [iv] = await pool.query(
      `SELECT v.id, v.status, v.submitted_at, i.id AS interview_id, i.title FROM interview_invites v JOIN interviews i ON i.id = v.interview_id
       WHERE v.user_id = ? AND i.company_id = ? AND i.deleted_at IS NULL ORDER BY v.id DESC LIMIT 10`, [a.candidate_user_id, req.user.company_id]);
    out.interviews = iv;
  }
  res.json(out);
});

router.put('/applicants/:id', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const status = APP_STATUS.includes(req.body?.status) ? req.body.status : a.status;
  const note = req.body?.note === undefined ? a.note : String(req.body.note || '').slice(0, 4000);
  await pool.query('UPDATE applicants SET note = ? WHERE id = ?', [note, a.id]);
  // the talent pool's own status (ignored for position applicants, who move through the pipeline)
  let talentStatus;
  if (!a.job_id) {
    talentStatus = TALENT_STATUS.includes(req.body?.talent_status) ? req.body.talent_status : a.talent_status;
    if (talentStatus !== a.talent_status) { await pool.query('UPDATE applicants SET talent_status = ? WHERE id = ?', [talentStatus, a.id]); audit(req.user, 'talent_status', `${a.name} (${a.email}) talent pool → ${talentStatus}`); }
  }
  if (status !== a.status) {
    const stage = await stageForStatus(req.user.company_id, status);
    if (stage) await moveApplicant({ applicant: a, stageId: stage.id, user: req.user, dropReason: req.body?.drop_reason });
    audit(req.user, 'applicant_status', `${a.name} (${a.email}) → ${status}`);
  }
  res.json({ ok: true, status, note, ...(a.job_id ? {} : { talent_status: talentStatus }) });
});

// "Consider for a position": a talent pool entry joins a position's applicants
// as a copy (profile, answers, CV and attachments, duplicated on disk so each
// record owns its files); the talent pool entry stays.
router.post('/applicants/:id/consider', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  if (a.job_id) return res.status(400).json({ error: 'Only talent pool entries can be considered for a position' });
  const [[job]] = await pool.query('SELECT id, title, status, closes_at FROM jobs WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [Number(req.body?.job_id), req.user.company_id]);
  if (!job) return res.status(404).json({ error: 'Position not found' });
  if (job.status === 'closed' || (job.closes_at && new Date(job.closes_at) < new Date(new Date().toDateString()))) return res.status(400).json({ error: 'That position is closed' });
  const [[dup]] = await pool.query('SELECT id FROM applicants WHERE company_id = ? AND job_id = ? AND email = ?', [req.user.company_id, job.id, a.email]);
  if (dup) return res.status(409).json({ error: `${a.name} is already among the applicants of ${job.title}` });
  const copyFile = async (rel, ext, kind) => { try { return await saveUpload({ companyId: req.user.company_id, kind, buffer: await readFile(uploadPath(rel)), ext }); } catch { return null; } };
  const cvPath = a.cv_path ? await copyFile(a.cv_path, a.cv_ext, 'cv') : null;
  if (!cvPath) return res.status(409).json({ error: 'Their CV is missing on the server; ask them to apply again' });
  const files = [];
  for (const x of parse(a.files, [])) { const p = await copyFile(x.path, x.ext, 'files'); if (p) files.push({ ...x, path: p }); }
  const [r] = await pool.query(
    `INSERT INTO applicants (company_id, job_id, source, name, email, phone, cover_note, cv_path, cv_name, cv_ext, cv_size, cv_text, answers, files, status, consent_at, ip, candidate_user_id, applied_at)
     VALUES (?, ?, 'talent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, NOW())`,
    [req.user.company_id, job.id, a.name, a.email, a.phone, a.cover_note, cvPath, a.cv_name, a.cv_ext, a.cv_size, a.cv_text, a.answers, JSON.stringify(files), a.consent_at, a.ip, a.candidate_user_id]
  );
  const first = await stageForStatus(req.user.company_id, 'new');
  if (first) await pool.query('UPDATE applicants SET stage_id = ?, stage_changed_at = NOW() WHERE id = ?', [first.id, r.insertId]);
  audit(req.user, 'applicant_considered', `${a.name} (${a.email}) considered for ${job.title} from the talent pool`);
  res.status(201).json({ ok: true, applicant_id: r.insertId, job_id: job.id, job_title: job.title });
});

// A talent pool entry can be shared with a client's guests, file by file,
// independently of any position (position applicants are shared from the
// client's Attachments instead).
const talentFiles = (a) => {
  const out = [];
  if (a.cv_name) out.push({ key: 'cv', label: 'CV', name: a.cv_name, ext: a.cv_ext, size: a.cv_size });
  for (const x of parse(a.files, [])) out.push({ key: x.key, label: x.label || x.key, name: x.name, ext: x.ext, size: x.size });
  return out;
};
router.get('/applicants/:id/shares', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  if (a.job_id) return res.status(400).json({ error: 'Only talent pool entries are shared this way' });
  const [rows] = await pool.query('SELECT s.client_id, c.name AS client_name, s.file_key, s.shared_at, u.name AS shared_by_name FROM talent_shares s JOIN clients c ON c.id = s.client_id AND c.deleted_at IS NULL LEFT JOIN users u ON u.id = s.shared_by WHERE s.applicant_id = ? ORDER BY c.name, s.file_key', [a.id]);
  const clients = new Map();
  for (const r of rows) {
    if (!clients.has(r.client_id)) clients.set(r.client_id, { client_id: r.client_id, client_name: r.client_name, keys: [], shared_at: r.shared_at, shared_by_name: r.shared_by_name });
    clients.get(r.client_id).keys.push(r.file_key);
  }
  res.json({ files: talentFiles(a), clients: [...clients.values()] });
});
router.post('/applicants/:id/share', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  if (a.job_id) return res.status(400).json({ error: 'Only talent pool entries are shared this way' });
  const [[c]] = await pool.query('SELECT id, name FROM clients WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [Number(req.body?.client_id), req.user.company_id]);
  if (!c) return res.status(404).json({ error: 'Client not found' });
  const on = req.body?.shared !== false;
  const all = talentFiles(a).map((x) => x.key);
  const keys = Array.isArray(req.body?.keys) ? req.body.keys.map(String).filter((k) => all.includes(k)) : all;
  if (!keys.length) return res.status(404).json({ error: 'No such file' });
  let n = 0;
  for (const key of keys) {
    const [r] = on
      ? await pool.query('INSERT IGNORE INTO talent_shares (applicant_id, client_id, file_key, shared_by) VALUES (?, ?, ?, ?)', [a.id, c.id, key, req.user.id])
      : await pool.query('DELETE FROM talent_shares WHERE applicant_id = ? AND client_id = ? AND file_key = ?', [a.id, c.id, key]);
    n += r.affectedRows;
  }
  audit(req.user, on ? 'talent_shared' : 'talent_unshared', `${on ? 'Shared' : 'Stopped sharing'} ${keys.length} file${keys.length === 1 ? '' : 's'} of ${a.name} (talent pool) with the guests of ${c.name}`);
  res.json({ ok: true, shared: on, files: keys.length, changed: n });
});

function sendStored(res, rel, ext, name, inline) {
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${String(name || `file.${ext}`).replace(/"/g, '')}"`);
  res.sendFile(uploadPath(rel), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
}

router.get('/applicants/:id/cv', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  if (!a.cv_path) return res.status(404).json({ error: 'No CV on file' });
  sendStored(res, a.cv_path, a.cv_ext, a.cv_name || `cv.${a.cv_ext}`, !!req.query.inline);
});

router.get('/applicants/:id/files/:key', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const f = parse(a.files, []).find((x) => x.key === req.params.key);
  if (!f) return res.status(404).json({ error: 'No such file' });
  sendStored(res, f.path, f.ext, f.name, !!req.query.inline);
});

// AI screening on demand (also runs by itself after each application). Synchronous: the
// recruiter waits a few seconds and gets the fresh review back.
router.post('/applicants/:id/screen', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const gate = await screeningGate(req.user.company_id);
  if (gate) return res.status(gate.status).json({ error: gate.error });
  await pool.query("UPDATE applicants SET ai_status = 'pending' WHERE id = ?", [a.id]);
  try {
    const r = await screenApplicant(a.id, { userId: req.user.id });
    audit(req.user, 'applicant_screened', `${a.name} (${a.email}) evaluated by AI${r.score != null ? `: ${r.score}%` : ''}${a.job_title ? ` for ${a.job_title}` : ''}`);
    res.json({ ok: true, ai_score: r.score, ai_review: r.review, ai_status: 'done', ai_scored_at: new Date().toISOString() });
  } catch (e) {
    if (e instanceof AIError) return res.status(e.status || 502).json({ error: e.message });
    await pool.query("UPDATE applicants SET ai_status = 'failed' WHERE id = ?", [a.id]).catch(() => {});
    console.error('CV screening failed:', e.message);
    res.status(502).json({ error: 'The AI review failed, try again' });
  }
});

// An email to the applicant, written by the recruiter (kept in the outbox like every mail)
router.post('/applicants/:id/email', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  const subject = String(req.body?.subject || '').trim().slice(0, 200);
  const body = String(req.body?.body || '').trim().slice(0, 10000);
  if (!subject || !body) return res.status(400).json({ error: 'A subject and a message are needed' });
  const r = await sendMail({ companyId: req.user.company_id, to: a.email, subject, body });
  audit(req.user, 'applicant_emailed', `Email to ${a.name} (${a.email}): ${subject}`);
  res.json({ ok: true, id: r.id, delivered: r.delivered, to: a.email });
});

router.delete('/applicants/:id', staff, adminOnly, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  await pool.query('DELETE FROM applicants WHERE id = ?', [a.id]);
  await deleteUpload(a.cv_path);
  for (const f of parse(a.files, [])) await deleteUpload(f.path);
  audit(req.user, 'applicant_deleted', `${a.name} (${a.email}) deleted with their files`);
  res.json({ ok: true });
});

// Hand the applicant to the hiring pipeline by hand (stages marked "creates a
// candidate account" do this by themselves on entry)
router.post('/applicants/:id/candidate', staff, async (req, res) => {
  const a = await loadApplicant(req, res);
  if (!a) return;
  try {
    const r = await ensureCandidateAccount({ applicant: a, actor: req.user });
    if (!r.created && !r.linked) return res.status(409).json({ error: 'A candidate account already exists for this applicant' });
    res.status(r.created ? 201 : 200).json({ ok: true, ...r });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

export default router;
