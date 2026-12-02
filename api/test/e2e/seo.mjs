// What search engines and AI assistants are given: robots.txt, the sitemap, the
// AI summary (llms.txt), and the public pages with their text, titles and
// structured data. Nothing private or unpublished may appear in any of them.
import 'dotenv/config';
const { pool } = await import('../../src/db.js');

const ROOT = process.env.API_URL || 'http://localhost:4330';
const B = ROOT + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x && !c ? ' — ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 500) : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, d };
};
const get = async (path, agent = 'GPTBot/1.2') => { const r = await fetch(ROOT + path, { headers: { 'User-Agent': agent } }); return { status: r.status, type: r.headers.get('content-type') || '', cache: r.headers.get('cache-control') || '', text: await r.text() }; };
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d?.token;
const structured = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

const S = await login('super@signhire.local', 'super123');
const A = await login('admin@exam.local', 'admin123');
const companyId = JSON.parse(Buffer.from(A.split('.')[1], 'base64url').toString()).company_id;
await j(`/super/companies/${companyId}/careers`, { method: 'POST', body: { enabled: true } }, S);
const stamp = Date.now().toString().slice(-6);
const slug = `seo-${stamp}`;
await j('/careers/site', {}, A); // makes sure the organisation has a careers site row
await j('/careers/site/slug', { method: 'PUT', body: { slug } }, A);
const [[was]] = await pool.query('SELECT jobs_published, talent_published FROM career_site WHERE company_id = ?', [companyId]);

// ---- the files crawlers ask for first
const robots = await get('/robots.txt');
ok('robots.txt welcomes search engines and AI assistants to the public pages', robots.status === 200 && /text\/plain/.test(robots.type) && ['Googlebot', 'GPTBot', 'ClaudeBot', 'PerplexityBot', 'OAI-SearchBot', 'Google-Extended'].every((b) => robots.text.includes(`User-agent: ${b}`)) && /User-agent: \*/.test(robots.text) && robots.text.includes('Allow: /c/') && /Sitemap: http\S+\/sitemap\.xml/.test(robots.text), robots.text.slice(0, 300));
ok('robots.txt keeps crawlers out of the signed-in areas and private links', ['/api/', '/sign/', '/leave/', '/reset/', '/my', '/super', '/settings', '/people'].every((p) => robots.text.includes(`Disallow: ${p}`)) && !/Disallow: \/\s*$/m.test(robots.text) && !/Disallow: \/c\//.test(robots.text));

// ---- the start page, as a crawler that runs no scripts reads it
const home = await get('/');
const homeData = structured(home.text).flatMap((d) => d['@graph'] || [d]);
ok('the start page has a real title, description and its own address', home.status === 200 && /text\/html/.test(home.type) && /<title>Signhire \| [^<]{10,}<\/title>/.test(home.text) && /<meta name="description" content="[^"]{80,300}"/.test(home.text) && /<link rel="canonical" href="http[^"]+\/"/.test(home.text) && /<meta name="robots" content="index, follow/.test(home.text) && (home.text.match(/<title>/g) || []).length === 1 && (home.text.match(/<meta name="description"/g) || []).length === 1, home.text.slice(0, 600));
ok('the start page carries its text in the page itself', /<h1>[^<]*Signhire[^<]*<\/h1>/.test(home.text) && ['Proctored online exams', 'Recorded and live interviews', 'Careers pages and hiring pipeline', 'People and leave management', 'What is Signhire?', 'English and French'].every((x) => home.text.includes(x)) && home.text.includes('<div id="root"><main'));
ok('the start page describes the organisation, the software and common questions as structured data', ['Organization', 'WebSite', 'SoftwareApplication', 'FAQPage'].every((t) => homeData.some((d) => d['@type'] === t)) && homeData.find((d) => d['@type'] === 'FAQPage').mainEntity.length >= 5 && homeData.find((d) => d['@type'] === 'SoftwareApplication').featureList.length >= 6);
ok('the contact shown is the email address, and no phone number', home.text.includes('mailto:signhirecompany@gmail.com') && homeData.find((d) => d['@type'] === 'Organization').contactPoint.email === 'signhirecompany@gmail.com' && !/\+250|telephone/.test(home.text) && (await get('/llms.txt')).text.includes('- Email: signhirecompany@gmail.com') && !/\+250|Phone:/.test((await get('/llms.txt')).text));
ok('pages are shared with link previews', /<meta property="og:title" content="[^"]+"/.test(home.text) && /<meta property="og:image" content="http[^"]+"/.test(home.text) && /<meta name="twitter:card"/.test(home.text));

// ---- a careers page that is not published is not shown to anyone
await pool.query('UPDATE career_site SET jobs_published = 0, talent_published = 0 WHERE company_id = ?', [companyId]);
const hidden = await get(`/c/${slug}/jobs`);
ok('an unpublished careers page is not given to crawlers', hidden.status === 404 && /noindex/.test(hidden.text) && !hidden.text.includes('Jobs at') && /no-store/.test(hidden.cache));
ok('an unknown organisation is not found', (await get('/c/no-such-organisation-xyz/jobs')).status === 404);
ok('unpublished pages are not in the sitemap or the AI summary', !(await get('/sitemap.xml')).text.includes(`/c/${slug}/`) && !(await get('/llms.txt')).text.includes(`/c/${slug}/`));

// ---- published: the list, a position and the talent pool
await j('/careers/site/publish', { method: 'POST', body: { kind: 'jobs' } }, A);
await j('/careers/site/publish', { method: 'POST', body: { kind: 'talent' } }, A);
const title = `Search Test Accountant ${stamp}`;
const text = 'We are hiring an accountant <script>alert(1)</script> for our Kigali office.\n\nYou will keep the books & prepare "monthly" reports.';
const made = await j('/careers/jobs', { method: 'POST', body: { title, description: text, location: 'Kigali, Rwanda', department: 'Finance', employment_type: 'Full-time', status: 'published', closes_at: '2099-12-31' } }, A);
const open = made.d;
if (!open?.id) { console.log(`FAIL could not create the test position — ${made.status} ${JSON.stringify(made.d)}`); process.exit(1); }
const draft = (await j('/careers/jobs', { method: 'POST', body: { title: `Secret Draft Role ${stamp}`, description: 'This position is still a draft and must stay private.', status: 'draft' } }, A)).d;
const closedJob = (await j('/careers/jobs', { method: 'POST', body: { title: `Closed Old Role ${stamp}`, description: 'This position closed long ago and is no longer open.', status: 'published', closes_at: '2020-01-01' } }, A)).d;

const board = await get(`/c/${slug}/jobs`);
ok('the published careers page lists the open positions with links', board.status === 200 && board.text.includes(title) && board.text.includes(`/c/${slug}/jobs/${open.id}"`) && /<title>Jobs at [^<]+\(\d+ open position/.test(board.text) && /Kigali, Rwanda/.test(board.text) && board.cache === 'no-cache' && /max-age=\d+/.test(robots.cache), board.text.slice(0, 400));
ok('drafts and closed positions are never listed', !board.text.includes('Secret Draft Role') && !board.text.includes('Closed Old Role'));
ok('the list is given as structured data', structured(board.text).some((d) => d['@type'] === 'ItemList' && d.itemListElement.some((i) => i.url.endsWith(`/c/${slug}/jobs/${open.id}`))));

const job = await get(`/c/${slug}/jobs/${open.id}`);
const posting = structured(job.text).find((d) => d['@type'] === 'JobPosting');
ok('a position has its own page with the full description', job.status === 200 && job.text.includes(`<h1>${title}</h1>`) && job.text.includes('keep the books &amp; prepare &quot;monthly&quot; reports') && new RegExp(`<title>${title} at [^<]+ \\| Signhire</title>`).test(job.text) && /Apply by 31 December 2099/.test(job.text), job.text.slice(0, 500));
ok('what people typed cannot inject code into the page', !job.text.includes('<script>alert(1)</script>') && !job.text.includes('alert(1)</script>') && !JSON.stringify(posting).includes('<script>'));
ok('the position is described as a job posting (title, dates, employer, place, type)', posting && posting.title === title && /^\d{4}-\d{2}-\d{2}$/.test(posting.datePosted) && posting.validThrough === '2099-12-31T23:59:59' && posting.hiringOrganization?.name && posting.jobLocation?.address?.addressLocality === 'Kigali, Rwanda' && posting.employmentType === 'FULL_TIME' && posting.directApply === true && posting.url.endsWith(`/c/${slug}/jobs/${open.id}`) && /keep the books/.test(posting.description), posting);
ok('a draft, a closed position, another id or a non-number is not found', (await get(`/c/${slug}/jobs/${draft.id}`)).status === 404 && (await get(`/c/${slug}/jobs/${closedJob.id}`)).status === 404 && (await get(`/c/${slug}/jobs/99999999`)).status === 404 && (await get(`/c/${slug}/jobs/1%20OR%201=1`)).status === 404);
const talent = await get(`/c/${slug}/talent`);
ok('the talent pool page is readable too', talent.status === 200 && /<title>Talent pool of /.test(talent.text) && talent.text.includes(`/c/${slug}/jobs"`));

// ---- sitemap and AI summary follow what is published
const map = await get('/sitemap.xml');
ok('the sitemap lists the start page, the careers pages and each open position', map.status === 200 && /xml/.test(map.type) && map.text.startsWith('<?xml') && /<loc>http[^<]+\/<\/loc>/.test(map.text) && map.text.includes(`/c/${slug}/jobs</loc>`) && map.text.includes(`/c/${slug}/jobs/${open.id}</loc>`) && map.text.includes(`/c/${slug}/talent</loc>`), map.text.slice(0, 400));
ok('the sitemap never lists drafts, closed positions or signed-in pages', !map.text.includes(`/jobs/${draft.id}<`) && !map.text.includes(`/jobs/${closedJob.id}<`) && !/\/(my|admin|super|settings|sign|api)\b/.test(map.text));
const llms = await get('/llms.txt');
ok('the AI summary explains the platform in plain text and links the public pages', llms.status === 200 && /text\/plain/.test(llms.type) && llms.text.startsWith('# Signhire') && /## What it does/.test(llms.text) && /## Questions and answers/.test(llms.text) && llms.text.includes(`/c/${slug}/jobs)`) && llms.text.includes(title) && !llms.text.includes('Secret Draft Role') && !llms.text.includes('Closed Old Role'), llms.text.slice(0, 300));

const homeText = (await get('/')).text;
ok('the readable text does not flash in a browser: it is hidden while the app loads, and still in the page for crawlers', homeText.includes('<main data-prerender') && homeText.includes('.app-loading [data-prerender]{visibility:hidden}') && homeText.includes("classList.add('app-loading')") && homeText.includes('<h1>') && homeText.indexOf('app-loading') < homeText.indexOf('<main data-prerender'));

// ---- the price list
const price = await get('/pricing');
const product = structured(price.text).find((d) => d['@type'] === 'Product');
ok('the price list has its own page with the three plans and their monthly prices', price.status === 200 && price.text.includes('<title>Pricing | Signhire</title>') && price.text.includes('Basic: RWF 150,000 per month') && price.text.includes('Premium: RWF 240,000 per month') && price.text.includes('Gold: RWF 385,000 per month') && price.text.includes('/pricing" />'));
ok('the prices are described as offers in Rwandan francs per month', product?.offers?.length === 3 && product.offers.map((o) => o.price).join() === '150000,240000,385000' && product.offers.every((o) => o.priceCurrency === 'RWF' && o.priceSpecification?.billingDuration === 'P1M'), product);
const sum = (await get('/llms.txt')).text;
ok('the price list is in the sitemap, open to crawlers, in the AI summary and linked from the start page', (await get('/sitemap.xml')).text.includes('/pricing</loc>') && (await get('/robots.txt')).text.includes('Allow: /pricing') && sum.includes('## Pricing') && sum.includes('Premium: RWF 240,000 per month') && (await get('/')).text.includes('/pricing">Pricing</a>'));

// ---- closing a position removes it everywhere
const shut = await j(`/careers/jobs/${open.id}`, { method: 'PUT', body: { status: 'closed', closes_at: '2099-12-31' } }, A);
ok('the position is closed by its organisation', shut.status === 200 && shut.d.status === 'closed', shut.d);
ok('a position that closes disappears from its page, the list, the sitemap and the summary', (await get(`/c/${slug}/jobs/${open.id}`)).status === 404 && !(await get(`/c/${slug}/jobs`)).text.includes(title) && !(await get('/sitemap.xml')).text.includes(`/jobs/${open.id}<`) && !(await get('/llms.txt')).text.includes(title));
let busy = 0; for (let i = 0; i < 320; i++) if ((await j('/health')).status !== 200) busy++;
ok('the limit on crawler pages does not count the requests of the platform itself', busy === 0, busy);
ok('the data routes of the app are untouched', (await j('/health')).d?.ok === true && (await j(`/careers/public/${slug}/jobs`)).d?.published === true);

// tidy up: the positions made here, and the page switches as they were
await pool.query('UPDATE jobs SET deleted_at = NOW() WHERE id IN (?)', [[open.id, draft.id, closedJob.id]]);
if (was) await pool.query('UPDATE career_site SET jobs_published = ?, talent_published = ? WHERE company_id = ?', [was.jobs_published, was.talent_published, companyId]);
console.log(out.join('\n'));
await pool.end();
