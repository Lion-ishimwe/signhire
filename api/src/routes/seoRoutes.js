// The addresses search engines and AI assistants ask for: robots.txt, the
// sitemap, the AI summary, and the public pages with their text written in
// (see seo.js). nginx sends exactly these addresses here; everything else of
// the web app is served as files.
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { landingPage, pricingPage, jobsPage, jobPage, talentPage, sitemap, robots, llms, page, SITE } from '../seo.js';

const router = Router();
// Only on the addresses below. This router is mounted at '/', so a router-wide limit would count every request of the whole platform.
const limit = rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => ipKeyGenerator(req.ip) });

// Pages are checked again on every visit (no-cache): a page kept from before a release would ask for script files that no longer exist
const send = (res, type, body, seconds = 0) => res.set('Cache-Control', seconds ? `public, max-age=${seconds}` : 'no-cache').type(type).send(body);
// A page that is not public (unpublished, closed, unknown): the plain app shell, kept out of search results
const closed = (req, res) => res.status(404).set('Cache-Control', 'no-store').type('html')
  .send(page({ title: 'Page not found | Signhire', description: 'This page is not available.', url: `${SITE}${req.path}`, body: '<h1>This page is not available</h1><p>The position may be closed, or the address may be wrong.</p>', index: false }));
const html = (make) => async (req, res) => {
  try {
    const out = await make(req);
    if (!out) return closed(req, res);
    send(res, 'html', out);
  } catch (e) {
    console.error('page for crawlers failed:', e.message);
    closed(req, res);
  }
};

router.get('/robots.txt', limit, (req, res) => send(res, 'text/plain; charset=utf-8', robots(), 3600));
router.get('/sitemap.xml', limit, async (req, res) => send(res, 'application/xml; charset=utf-8', await sitemap(), 900));
router.get('/llms.txt', limit, async (req, res) => send(res, 'text/plain; charset=utf-8', await llms(), 900));
router.get('/', limit, html(() => landingPage()));
router.get('/pricing', limit, html(() => pricingPage()));
router.get('/c/:slug/jobs', limit, html((req) => jobsPage(req.params.slug)));
router.get('/c/:slug/jobs/:jobId', limit, html((req) => jobPage(req.params.slug, req.params.jobId)));
router.get('/c/:slug/talent', limit, html((req) => talentPage(req.params.slug)));

export default router;
