// What search engines and AI assistants read. The web app is drawn in the
// browser, so a crawler that does not run scripts would see an empty page.
// For the pages anyone may open (the start page and the public careers pages)
// the server writes the real text, a title, a description and structured data
// into the page before sending it. People get the same page; the app then
// takes over. Nothing private is ever written here.
import fs from 'node:fs';
import path from 'node:path';
import { pool } from './db.js';
import { APP_URL } from './mailer.js';

export const SITE = APP_URL;
const EMAIL = 'signhirecompany@gmail.com';
const NAME = 'Signhire';
const TAGLINE = 'Online assessments, interviews and hiring in one platform';
const DESCRIPTION = 'Signhire brings proctored online exams, recorded and live interviews, psychometric assessments, careers pages, a hiring pipeline, offer letters with e-signature and HR tools into one secure platform, so organisations can compare candidates fairly and decide with evidence.';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Text people typed, as plain words: tags and control characters removed
const plain = (s, max = 5000) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
const paragraphs = (s) => plain(s, 20000).split(/\n\s*\n|\r\n\s*\r\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('\n');
// Dates are read from the database as 'YYYY-MM-DD' text (DATE_FORMAT), so no time zone can move them by a day
const day = (d) => (/^\d{4}-\d{2}-\d{2}/.test(String(d || '')) ? String(d).slice(0, 10) : null);
const nice = (d) => (day(d) ? new Date(`${day(d)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
// JSON inside a <script> tag must not be able to close the tag
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;

// ---- the page shell: the built web app's index.html
let shell = { file: '', mtime: 0, html: '' };
function readShell() {
  const places = [process.env.WEB_DIR && path.join(process.env.WEB_DIR, 'index.html'), path.resolve('../web/index.html'), path.resolve('../web/dist/index.html')].filter(Boolean);
  for (const file of places) {
    try {
      const st = fs.statSync(file);
      if (shell.file !== file || shell.mtime !== st.mtimeMs) shell = { file, mtime: st.mtimeMs, html: fs.readFileSync(file, 'utf8') };
      // the unbuilt source page loads /src/main.jsx, which only the dev server can serve
      if (shell.html.includes('/src/main.jsx')) continue;
      return shell.html;
    } catch { /* try the next place */ }
  }
  return null;
}

// Write title, description, address, structured data and readable text into the shell
export function page({ title, description, url, body, data = [], index = true, image = null }) {
  const html = readShell();
  const head = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    `<meta name="robots" content="${index ? 'index, follow, max-snippet:-1, max-image-preview:large' : 'noindex, nofollow'}" />`,
    `<meta property="og:site_name" content="${NAME}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${esc(image || `${SITE}/apple-touch-icon.png`)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`,
    // The readable text is for search engines and AI assistants. In a browser it would flash for a moment
    // before the app draws the real page, so it is kept out of sight while the app loads (and shown
    // after a few seconds if the app never starts).
    `<script>document.documentElement.classList.add('app-loading');setTimeout(function(){document.documentElement.classList.remove('app-loading')},5000)</script>`,
    `<style>.app-loading [data-prerender]{visibility:hidden}</style>`,
    ...data.map(ld),
  ].join('\n    ');
  const text = `<div id="root"><main data-prerender style="max-width:760px;margin:40px auto;padding:0 20px;font-family:system-ui,sans-serif;line-height:1.6;color:#06042E">\n${body}\n</main></div>`;
  if (!html) return `<!doctype html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    ${head}\n</head><body>${text}</body></html>`;
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name="description"[^>]*>/i, '')
    .replace(/<\/head>/i, `    ${head}\n  </head>`)
    .replace(/<div id="root">\s*<\/div>/i, text);
}

// ---- the start page
const FEATURES = [
  ['Proctored online exams', 'Build exams from your own item bank with multiple choice, written, coding and case-study questions. The camera and screen are monitored while candidates work, and objective questions are marked automatically.'],
  ['Recorded and live interviews', 'Candidates record their answers when it suits them, or book a time and meet your panel in the built-in video room. Every interviewer scores against the same competencies.'],
  ['Psychometric assessments', 'Assessments that show how a person works and what motivates them, with a clear report per candidate and comparison against a norm group.'],
  ['Careers pages and hiring pipeline', 'Publish your open positions on your own branded careers page, receive applications, and move each applicant through your stages from first screening to offer. An AI match score shows how well each candidate fits the position.'],
  ['Offer letters, contracts and e-signature', 'Send offer letters and contracts from your own templates. The candidate signs online, then your signer, and everyone receives the signed copy.'],
  ['People and leave management', 'Turn a hired candidate into an employee record with their documents, and manage leave requests, balances and approvals.'],
  ['Surveys and feedback', 'Ask candidates and staff what they think, with ready-made templates and results shown as charts.'],
  ['Reports you can act on', 'Pass rates, score distribution, question quality and integrity events for every exam, ready to export to PDF or Excel.'],
];
const STEPS = [
  ['Set up', 'Create your exam, interview or assessment, or start from a template.'],
  ['Invite', 'Candidates get an email with their sign-in details and a step-by-step guide.'],
  ['Assess', 'Follow sessions live, then mark and score with your team.'],
  ['Decide', 'Compare results side by side and move the right people forward.'],
];
const TRUST = [
  ['Monitored sessions', 'Camera and screen sharing during exams, with rules you choose for what ends an exam.'],
  ['Evidence, not suspicion', 'Every integrity event is recorded with the time and a snapshot, and candidates can appeal a result.'],
  ['The right access for each person', 'Admins, assessors, interview panels, guests and candidates each see only what they should. Two-step sign-in is available.'],
  ['English and French', 'Every person chooses the language they work in.'],
];
const FAQ = [
  ['What is Signhire?', 'Signhire is an online platform for assessing and hiring people. It combines proctored exams, video interviews, psychometric assessments, careers pages, an applicant pipeline, offer letters with e-signature, and HR tools such as employee records and leave management.'],
  ['Who is Signhire for?', 'HR and recruitment firms that hire on behalf of clients, and organisations such as companies and NGOs that hire for themselves. Each organisation switches on only the parts it needs.'],
  ['What do candidates need?', 'A computer, a camera and a web browser. There is nothing to install.'],
  ['How does Signhire keep exams fair?', 'Exams are monitored through the camera and screen sharing. Every integrity event is recorded with the time and a snapshot, and candidates can appeal a result.'],
  ['Which languages does Signhire support?', 'English and French.'],
  ['How much does Signhire cost?', `There are three plans, billed per month in Rwandan francs: Basic at RWF 179,000, Premium at RWF 279,000 and Gold at RWF 449,000. Psychometric assessments are paid per use. The full list is on ${SITE}/pricing.`],
  ['How do I get Signhire for my organisation?', `Contact the Signhire team through the form on ${SITE} or by email at ${EMAIL}.`],
];
const list = (rows, tag = 'h3') => rows.map(([a, b]) => `<${tag}>${esc(a)}</${tag}>\n<p>${esc(b)}</p>`).join('\n');

// ---- the price list. The same figures are shown by web/src/pages/public/Pricing.jsx: change both together.
export const PRICE_PLANS = [
  { name: 'Basic', price: 179000, summary: 'Recruit and assess candidates from application to signed offer.',
    points: ['Careers page and hiring pipeline', 'Proctored online exams and item bank', 'Recorded and live video interviews', 'Offer letters and contracts with e-signature', 'Psychometric assessments, paid per use'] },
  { name: 'Premium', price: 279000, summary: 'Everything in Basic, with AI, surveys and e-signature for any document. The preferred plan.',
    points: ['Everything in Basic', 'AI: exam drafting, marking suggestions, candidate match score, Ask AI', 'Surveys and feedback', 'E-signature for any document, not only recruitment'] },
  { name: 'Gold', price: 449000, summary: 'Everything in Premium, plus managing the people you hire.',
    points: ['Everything in Premium', 'People: employee records and documents', 'Leave requests, balances and approvals'] },
];
const rwf = (n) => `RWF ${n.toLocaleString('en-US')}`;
const PRICE_DESCRIPTION = `${NAME} pricing: ${PRICE_PLANS.map((p) => `${p.name} ${rwf(p.price)}`).join(', ')} per month. Recruitment, proctored exams, interviews, e-signature, AI and HR tools.`;

export function pricingPage() {
  const body = `<h1>${NAME} pricing</h1>
<p>Three plans, billed per month in Rwandan francs (RWF).</p>
${PRICE_PLANS.map((p) => `<h2>${p.name}: ${rwf(p.price)} per month</h2>\n<p>${esc(p.summary)}</p>\n<ul>${p.points.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`).join('\n')}
<h2>Good to know</h2>
<p>Psychometric assessments are available on every plan and paid per use: each assessment shows its own price per participant.</p>
<p>Every plan works in English and French, in a web browser, with nothing to install.</p>
<p><a href="${SITE}/">About ${NAME}</a> · <a href="${SITE}/#contact">Contact us</a> · Email: <a href="mailto:${EMAIL}">${EMAIL}</a></p>`;
  return page({
    title: `Pricing | ${NAME}`, description: PRICE_DESCRIPTION.slice(0, 300), url: `${SITE}/pricing`, body,
    data: [{ '@context': 'https://schema.org', '@type': 'Product', name: NAME, description: DESCRIPTION, brand: { '@type': 'Brand', name: NAME }, url: `${SITE}/pricing`,
      offers: PRICE_PLANS.map((p) => ({ '@type': 'Offer', name: `${NAME} ${p.name}`, description: p.summary, price: String(p.price), priceCurrency: 'RWF', url: `${SITE}/pricing`, availability: 'https://schema.org/InStock',
        priceSpecification: { '@type': 'UnitPriceSpecification', price: String(p.price), priceCurrency: 'RWF', billingDuration: 'P1M', unitText: 'month' } })) }],
  });
}

export function landingPage() {
  const body = `<h1>${NAME}: hire with confidence, assess with integrity</h1>
<p>${esc(DESCRIPTION)}</p>
<p><a href="${SITE}/login">Sign in</a> · <a href="${SITE}/pricing">Pricing</a> · <a href="${SITE}/#contact">Contact us</a> · Email: <a href="mailto:${EMAIL}">${EMAIL}</a></p>
<h2>Everything you need to assess and hire</h2>
${list(FEATURES)}
<h2>From invitation to decision in four steps</h2>
<ol>${STEPS.map(([a, b]) => `<li><strong>${esc(a)}.</strong> ${esc(b)}</li>`).join('')}</ol>
<h2>Built for results you can defend</h2>
${list(TRUST)}
<h2>Questions and answers</h2>
${list(FAQ)}`;
  const org = { '@type': 'Organization', '@id': `${SITE}/#organization`, name: NAME, url: SITE, logo: `${SITE}/apple-touch-icon.png`, description: DESCRIPTION, email: EMAIL, contactPoint: { '@type': 'ContactPoint', email: EMAIL, contactType: 'sales', availableLanguage: ['English', 'French'] } };
  return page({
    title: `${NAME} | ${TAGLINE}`, description: DESCRIPTION.slice(0, 300), url: `${SITE}/`, body,
    data: [
      { '@context': 'https://schema.org', '@graph': [
        org,
        { '@type': 'WebSite', '@id': `${SITE}/#website`, url: SITE, name: NAME, description: TAGLINE, publisher: { '@id': `${SITE}/#organization` }, inLanguage: ['en', 'fr'] },
        { '@type': 'SoftwareApplication', name: NAME, url: SITE, applicationCategory: 'BusinessApplication', applicationSubCategory: 'Recruitment and assessment software', operatingSystem: 'Web browser', description: DESCRIPTION, featureList: FEATURES.map(([a]) => a), publisher: { '@id': `${SITE}/#organization` } },
        { '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
      ] },
    ],
  });
}

// ---- public careers pages: only organisations that published them, only open positions
const OPEN = "j.status = 'published' AND j.deleted_at IS NULL AND (j.closes_at IS NULL OR j.closes_at >= CURDATE())";
const parse = (v) => { if (!v) return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };

async function site(slug) {
  const [[c]] = await pool.query('SELECT id, name, slug, careers_enabled, is_active FROM companies WHERE slug = ?', [String(slug || '').toLowerCase()]);
  if (!c || !c.careers_enabled || !c.is_active) return null;
  const [[row]] = await pool.query('SELECT live, jobs_published, talent_published FROM career_site WHERE company_id = ?', [c.id]);
  const live = parse(row?.live);
  if (!row || !live) return null;
  return { ...c, live, jobs: !!row.jobs_published, talent: !!row.talent_published };
}
const hiring = (j, c) => (j.client_name && !j.client_is_default ? j.client_name : c.name);
const facts = (j) => [j.department, j.location, j.employment_type, j.closes_at ? `Apply by ${nice(j.closes_at)}` : null].filter(Boolean).map((x) => esc(plain(x, 120))).join(' · ');
const KIND = [[/intern/i, 'INTERN'], [/part/i, 'PART_TIME'], [/contract|consult|freelance/i, 'CONTRACTOR'], [/temp/i, 'TEMPORARY'], [/volunt/i, 'VOLUNTEER'], [/full/i, 'FULL_TIME']];

export async function jobsPage(slug) {
  const c = await site(slug);
  if (!c || !c.jobs) return null;
  const [jobs] = await pool.query(`SELECT j.id, j.title, j.department, j.location, j.employment_type, DATE_FORMAT(j.closes_at, '%Y-%m-%d') AS closes_at, cl.name AS client_name, cl.is_default AS client_is_default FROM jobs j LEFT JOIN clients cl ON cl.id = j.client_id WHERE j.company_id = ? AND ${OPEN} ORDER BY j.created_at DESC LIMIT 500`, [c.id]);
  const p = c.live.pages?.jobs || {};
  const url = `${SITE}/c/${c.slug}/jobs`;
  const heading = plain(p.hero?.heading, 200) || `Open positions at ${c.name}`;
  const body = `<h1>${esc(heading)}</h1>
${p.hero?.body ? paragraphs(p.hero.body) : ''}
${p.intro?.title ? `<h2>${esc(plain(p.intro.title, 200))}</h2>` : ''}${p.intro?.body ? paragraphs(p.intro.body) : ''}
<h2>${esc(plain(p.list?.title, 200) || `Jobs at ${c.name}`)}</h2>
${jobs.length ? `<ul>${jobs.map((j) => `<li><a href="${url}/${j.id}">${esc(plain(j.title, 200))}</a>${hiring(j, c) !== c.name ? ` at ${esc(plain(hiring(j, c), 150))}` : ''}${facts(j) ? `<br>${facts(j)}` : ''}</li>`).join('\n')}</ul>` : `<p>${esc(plain(p.list?.emptyText, 400) || 'There are no open positions right now.')}</p>`}
${c.talent ? `<p><a href="${SITE}/c/${c.slug}/talent">Join the talent pool of ${esc(c.name)}</a></p>` : ''}`;
  return page({
    title: `Jobs at ${c.name}${jobs.length ? ` (${jobs.length} open position${jobs.length === 1 ? '' : 's'})` : ''} | ${NAME}`,
    description: `${jobs.length ? `${jobs.length} open position${jobs.length === 1 ? '' : 's'} at ${c.name}: ${jobs.slice(0, 6).map((j) => plain(j.title, 80)).join(', ')}.` : `Careers at ${c.name}.`} Apply online.`.slice(0, 300),
    url, body,
    data: [{ '@context': 'https://schema.org', '@type': 'ItemList', name: `Jobs at ${c.name}`, itemListElement: jobs.slice(0, 100).map((j, i) => ({ '@type': 'ListItem', position: i + 1, url: `${url}/${j.id}`, name: plain(j.title, 200) })) }],
  });
}

export async function jobPage(slug, jobId) {
  const c = await site(slug);
  if (!c || !c.jobs || !/^\d+$/.test(String(jobId))) return null;
  const [[j]] = await pool.query(`SELECT j.id, j.title, j.department, j.location, j.employment_type, j.description, DATE_FORMAT(j.closes_at, '%Y-%m-%d') AS closes_at, DATE_FORMAT(j.created_at, '%Y-%m-%d') AS created_at, cl.name AS client_name, cl.is_default AS client_is_default FROM jobs j LEFT JOIN clients cl ON cl.id = j.client_id WHERE j.id = ? AND j.company_id = ? AND ${OPEN}`, [jobId, c.id]);
  if (!j) return null;
  const url = `${SITE}/c/${c.slug}/jobs/${j.id}`;
  const employer = plain(hiring(j, c), 150);
  const title = plain(j.title, 200);
  const text = plain(j.description, 20000);
  const body = `<p><a href="${SITE}/c/${c.slug}/jobs">All positions at ${esc(c.name)}</a></p>
<h1>${esc(title)}</h1>
<p><strong>${esc(employer)}</strong>${facts(j) ? `<br>${facts(j)}` : ''}</p>
${paragraphs(j.description) || ''}
<p><a href="${url}">Apply for this position</a></p>`;
  const remote = /remote|work from home|télétravail/i.test(j.location || '');
  const posting = {
    '@context': 'https://schema.org', '@type': 'JobPosting', title, description: paragraphs(j.description) || `<p>${esc(title)} at ${esc(employer)}</p>`,
    datePosted: day(j.created_at), url, directApply: true,
    identifier: { '@type': 'PropertyValue', name: c.name, value: String(j.id) },
    hiringOrganization: { '@type': 'Organization', name: employer },
  };
  if (j.closes_at) posting.validThrough = `${day(j.closes_at)}T23:59:59`;
  const kind = KIND.find(([re]) => re.test(j.employment_type || ''));
  if (kind) posting.employmentType = kind[1];
  if (remote) posting.jobLocationType = 'TELECOMMUTE';
  if (j.location && !remote) posting.jobLocation = { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: plain(j.location, 120) } };
  if (j.department) posting.occupationalCategory = plain(j.department, 120);
  return page({
    title: `${title} at ${employer} | ${NAME}`,
    description: `${title} at ${employer}${j.location ? `, ${plain(j.location, 80)}` : ''}${j.closes_at ? `. Apply by ${nice(j.closes_at)}` : ''}. ${text.slice(0, 180)}`.replace(/\s+/g, ' ').trim().slice(0, 300),
    url, body, data: [posting],
  });
}

export async function talentPage(slug) {
  const c = await site(slug);
  if (!c || !c.talent) return null;
  const p = c.live.pages?.talent || {};
  const url = `${SITE}/c/${c.slug}/talent`;
  const heading = plain(p.hero?.heading, 200) || `Join the talent pool of ${c.name}`;
  const body = `<h1>${esc(heading)}</h1>
${p.hero?.body ? paragraphs(p.hero.body) : ''}
${p.intro?.title ? `<h2>${esc(plain(p.intro.title, 200))}</h2>` : ''}${p.intro?.body ? paragraphs(p.intro.body) : ''}
<p><a href="${url}">Share your CV with ${esc(c.name)}</a></p>
${c.jobs ? `<p><a href="${SITE}/c/${c.slug}/jobs">See the open positions at ${esc(c.name)}</a></p>` : ''}`;
  return page({ title: `Talent pool of ${c.name} | ${NAME}`, description: `Share your CV with ${c.name} and be contacted when a position matches your experience.`, url, body });
}

// ---- every public address, for the sitemap and the AI summary
export async function publicPages() {
  const [sites] = await pool.query(`SELECT c.id, c.name, c.slug, s.jobs_published, s.talent_published, DATE_FORMAT(COALESCE(s.published_at, s.updated_at), '%Y-%m-%d') AS changed FROM companies c JOIN career_site s ON s.company_id = c.id
    WHERE c.careers_enabled = 1 AND c.is_active = 1 AND s.live IS NOT NULL AND (s.jobs_published = 1 OR s.talent_published = 1) ORDER BY c.name LIMIT 2000`);
  const out = [];
  for (const s of sites) {
    const base = `${SITE}/c/${s.slug}`;
    const when = day(s.changed);
    if (s.jobs_published) {
      const [jobs] = await pool.query(`SELECT j.id, j.title, j.location, DATE_FORMAT(j.updated_at, '%Y-%m-%d') AS updated_at FROM jobs j WHERE j.company_id = ? AND ${OPEN} ORDER BY j.created_at DESC LIMIT 2000`, [s.id]);
      out.push({ url: `${base}/jobs`, name: `Jobs at ${s.name}`, changed: day(jobs[0]?.updated_at) || when, often: 'daily', weight: '0.8' });
      for (const j of jobs) out.push({ url: `${base}/jobs/${j.id}`, name: `${plain(j.title, 200)} at ${s.name}${j.location ? ` (${plain(j.location, 80)})` : ''}`, changed: day(j.updated_at), often: 'weekly', weight: '0.7', job: true });
    }
    if (s.talent_published) out.push({ url: `${base}/talent`, name: `Talent pool of ${s.name}`, changed: when, often: 'monthly', weight: '0.4' });
  }
  return out;
}

export async function sitemap() {
  const rows = [{ url: `${SITE}/`, often: 'weekly', weight: '1.0' }, { url: `${SITE}/pricing`, often: 'monthly', weight: '0.9' }, ...(await publicPages())];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.map((r) => `  <url><loc>${esc(r.url)}</loc>${r.changed ? `<lastmod>${r.changed}</lastmod>` : ''}<changefreq>${r.often}</changefreq><priority>${r.weight}</priority></url>`).join('\n')}\n</urlset>\n`;
}

// Private areas no crawler should spend time on; the public pages stay open to all
const PRIVATE = ['/api/', '/sign/', '/leave/', '/reset/', '/take/', '/interview/', '/interviews', '/results/', '/onboarding', '/my', '/admin', '/super', '/settings', '/guest', '/exams', '/bank', '/reports', '/monitor', '/appeals', '/attendance', '/card/', '/psychometric', '/surveys', '/careers', '/documents', '/people', '/help'];
// Search engines and AI assistants, named so that it is plain they are welcome
const WELCOME = ['Googlebot', 'Bingbot', 'DuckDuckBot', 'Applebot', 'Applebot-Extended', 'Google-Extended', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'anthropic-ai', 'PerplexityBot', 'Perplexity-User', 'Meta-ExternalAgent', 'Amazonbot', 'CCBot', 'cohere-ai', 'MistralAI-User', 'YouBot'];
export function robots() {
  const rules = ['Allow: /$', 'Allow: /pricing', 'Allow: /c/', 'Allow: /login', 'Allow: /llms.txt', ...PRIVATE.map((p) => `Disallow: ${p}`)].join('\n');
  return `# ${NAME}: search engines and AI assistants are welcome to read the public pages.\n# The start page and the public careers pages (/c/...) are open. Signed-in areas are not.\n\n${WELCOME.map((b) => `User-agent: ${b}`).join('\n')}\n${rules}\n\nUser-agent: *\n${rules}\n\nSitemap: ${SITE}/sitemap.xml\n`;
}

// A plain summary for AI assistants (the llms.txt convention)
export async function llms() {
  const pages = await publicPages();
  const boards = pages.filter((p) => !p.job);
  const jobs = pages.filter((p) => p.job);
  return `# ${NAME}

> ${DESCRIPTION}

${NAME} is used by HR and recruitment firms that hire for clients, and by organisations (companies, NGOs) that hire for themselves. Each organisation switches on only the parts it needs. It works in English and French, in a web browser, with nothing to install.

## What it does

${FEATURES.map(([a, b]) => `- **${a}**: ${b}`).join('\n')}

## How it works

${STEPS.map(([a, b], i) => `${i + 1}. **${a}**: ${b}`).join('\n')}

## Pricing

Billed per month in Rwandan francs. Full list: ${SITE}/pricing

${PRICE_PLANS.map((p) => `- **${p.name}: ${rwf(p.price)} per month**. ${p.summary} Includes: ${p.points.join('; ')}.`).join('\n')}

Psychometric assessments are available on every plan and paid per use.

## Fairness and integrity

${TRUST.map(([a, b]) => `- **${a}**: ${b}`).join('\n')}

## Questions and answers

${FAQ.map(([q, a]) => `**${q}**\n${a}`).join('\n\n')}

## Pages

- [Start page](${SITE}/): overview of the platform and a contact form
- [Sign in](${SITE}/login): for organisations, candidates and employees with an account
${boards.length ? `\n## Careers pages published on ${NAME}\n\n${boards.map((p) => `- [${p.name}](${p.url})`).join('\n')}\n` : ''}${jobs.length ? `\n## Open positions\n\n${jobs.slice(0, 300).map((p) => `- [${p.name}](${p.url})`).join('\n')}\n` : ''}
## Contact

- Website: ${SITE}
- Email: ${EMAIL}
- Contact form: ${SITE}/#contact
`;
}
