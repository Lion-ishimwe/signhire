// e2e: Careers add-on — superadmin switch, site design (draft → publish → live),
// per-page publish, application form builder, public pages by link, applications
// with a CV (+ extra files and answers), dedupe, staff jobs / applicants,
// permission for assessors, candidate account from an applicant.
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
let flushed = false;
const flush = () => { if (!flushed) { flushed = true; console.log(out.join('\n')); } };
process.on('exit', flush);
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await r.json(); } catch { /* empty */ } } else d = Buffer.from(await r.arrayBuffer());
  return { status: r.status, d, ct };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;
const payload = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNGB = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PNG = 'data:image/png;base64,' + PNGB.toString('base64');
const cv = (name = 'my-cv.pdf', buf = PDF) => ({ name, data: 'data:application/pdf;base64,' + buf.toString('base64') });
// A real PDF with readable text (one line per entry), so the AI screening has a CV to read
async function textPdf(lines) {
  const { default: PDFDocument } = await import('pdfkit');
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 }); const chunks = [];
    doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(11); for (const l of lines) doc.text(l || ' '); doc.end();
  });
}
const NADIA_CV = await textPdf([
  'Nadia Keza', 'HR Officer, Kigali, Rwanda', 'nadia@example.com  +250 788 111 222', '',
  'PROFILE', 'Human resources officer with 6 years of experience in recruitment, onboarding,', 'payroll administration and employee relations in Rwandan companies.', '',
  'EXPERIENCE', 'HR Officer, Kigali Logistics Ltd, 2021 to present', 'Runs end to end recruitment for 120 staff, onboarding, contracts and leave management.', 'Introduced an applicant tracking sheet that cut time to hire from 45 to 28 days.',
  'HR Assistant, Umurava Holdings, 2018 to 2021', 'Payroll inputs for 80 staff, RSSB declarations, staff files and induction sessions.', '',
  'EDUCATION', 'Bachelor of Business Administration, Human Resource Management, University of Rwanda, 2018', '',
  'SKILLS', 'Recruitment, onboarding, Rwandan labour law, payroll, Excel, Sage HR, interviewing, conflict resolution', 'Languages: Kinyarwanda (native), English (fluent), French (working)',
]);
const stamp = Date.now().toString().slice(-5);

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const companyId = payload(A).company_id;
const users = (await j('/users', {}, A)).d;
const assessor = users.find((u) => u.email === 'assessor@exam.local');

// ---- add-on switch
await j(`/super/companies/${companyId}/careers`, { method: 'POST', body: { enabled: false } }, S);
ok('without the add-on, staff cannot open Careers', (await j('/careers/site', {}, A)).status === 403);
ok('status says disabled', (await j('/careers/status', {}, A)).d.enabled === false);
ok('superadmin enables the add-on', (await j(`/super/companies/${companyId}/careers`, { method: 'POST', body: { enabled: true } }, S)).status === 200);
await j('/careers/site', { method: 'DELETE' }, A); // start from the defaults (repeatable on a used database)
const st = (await j('/careers/status', {}, A)).d;
ok('admin now sees Careers', st.enabled === true && st.can_view === true, JSON.stringify(st));

// ---- site: slug, links, default design + form
const site = (await j('/careers/site', {}, A)).d;
ok('a link name is generated from the company name', /^[a-z0-9-]{3,40}$/.test(site.slug) && site.links.jobs.endsWith(`/c/${site.slug}/jobs`) && site.links.talent.endsWith(`/c/${site.slug}/talent`), JSON.stringify(site.links));
ok('default design (draft) has both pages, no live version, nothing published', site.draft?.pages?.jobs?.hero?.heading && site.draft.pages.talent && site.live === null && !site.jobs_published && !site.talent_published);
ok('default form has the three locked fields plus phone and cover letter', site.form.fields.map((f) => f.key).join(',') === 'name,email,phone,cv,cover_letter' && site.form.fields.find((f) => f.key === 'cv').locked, site.form.fields.map((f) => f.key).join(','));
ok('field library and fonts are offered', Array.isArray(site.library) && site.library.length > 10 && site.fonts.includes('Poppins'));
const slug = `acme-${stamp}`;
ok('admin renames the link', (await j('/careers/site/slug', { method: 'PUT', body: { slug } }, A)).d?.slug === slug);
ok('bad link names are refused', (await j('/careers/site/slug', { method: 'PUT', body: { slug: 'a b!' } }, A)).status === 400);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), manage_careers: false } } }, A);
ok('assessor without the grant is refused', (await j('/careers/site', {}, AS)).status === 403);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), manage_careers: true } } }, A);
ok('granted assessor can open Careers', (await j('/careers/site', {}, AS)).status === 200);
ok('…but cannot rename the link (admins only)', (await j('/careers/site/slug', { method: 'PUT', body: { slug: 'x-' + slug } }, AS)).status === 403);

// ---- public while unpublished
const pub0 = await j(`/careers/public/${slug}/jobs`);
ok('unpublished page answers "not available" by link, without leaking anything', pub0.status === 200 && pub0.d.published === false && pub0.d.company?.name && !pub0.d.jobs && !pub0.d.global, JSON.stringify(pub0.d));
ok('unknown link is 404', (await j('/careers/public/no-such-company-xyz/jobs')).status === 404);
ok('unknown page kind is 404', (await j(`/careers/public/${slug}/whatever`)).status === 404);
ok('applying to an unpublished page is refused', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { consent: true, answers: { name: 'Aline Uwase', email: `aline-${stamp}@example.com`, cv: cv() } } })).status === 404);

// ---- design: draft, publish, live
const design = site.draft;
design.global.accent = '#0a7ea4'; design.global.font = 'Poppins'; design.global.logo = PNG; design.global.nav.links = [{ label: 'Our website', url: 'https://example.com' }, { label: 'Bare domain', url: 'www.example.rw/jobs' }, { label: 'Section', url: '#top' }];
design.pages.jobs.hero.heading = 'Work with Acme'; design.pages.jobs.hero.background = PNG; design.pages.jobs.intro.title = 'Shape the future with us';
design.pages.talent.form.title = 'Leave your CV';
const dr = await j('/careers/site/draft', { method: 'PUT', body: { design } }, A);
ok('a link typed without https:// is made absolute, internal ones stay', dr.d.draft.global.nav.links[1]?.url === 'https://www.example.rw/jobs' && dr.d.draft.global.nav.links[2]?.url === '#top', JSON.stringify(dr.d.draft?.global?.nav));
ok('draft saved and cleaned', dr.status === 200 && dr.d.draft.global.accent === '#0a7ea4' && dr.d.draft.global.font === 'Poppins' && dr.d.draft.pages.jobs.hero.heading === 'Work with Acme' && dr.d.draft.global.nav.links.length === 3, JSON.stringify(dr.d.draft?.global).slice(0, 120));
const bad = await j('/careers/site/draft', { method: 'PUT', body: { design: { ...design, global: { ...design.global, accent: 'red', font: 'Comic Sans' } } } }, A);
ok('invalid colour / font fall back to defaults', bad.d.draft.global.accent === '#0055FF' && bad.d.draft.global.font === 'System');
await j('/careers/site/draft', { method: 'PUT', body: { design } }, A);
ok('publishing the jobs page promotes the draft to live', (await j('/careers/site/pages/jobs', { method: 'PUT', body: { published: true } }, A)).d?.published === true && (await j('/careers/site', {}, A)).d.live?.global?.accent === '#0a7ea4');
ok('talent page published by the granted assessor', (await j('/careers/site/pages/talent', { method: 'PUT', body: { published: true } }, AS)).d?.published === true);
const pubJobsPage = (await j(`/careers/public/${slug}/jobs`)).d;
ok('public jobs page carries the live design and the form', pubJobsPage.published && pubJobsPage.global.accent === '#0a7ea4' && pubJobsPage.page.hero.heading === 'Work with Acme' && pubJobsPage.page.hero.background === PNG && pubJobsPage.form.fields.length === 5 && pubJobsPage.other_published === true);
design.pages.jobs.hero.heading = 'Work with Acme (draft 2)';
await j('/careers/site/draft', { method: 'PUT', body: { design } }, A);
ok('a draft change is not public until published', (await j(`/careers/public/${slug}/jobs`)).d.page.hero.heading === 'Work with Acme');
ok('Publish makes it public', (await j('/careers/site/publish', { method: 'POST' }, A)).status === 200 && (await j(`/careers/public/${slug}/jobs`)).d.page.hero.heading === 'Work with Acme (draft 2)');
await j('/careers/site/pages/talent', { method: 'PUT', body: { published: false } }, A);
ok('an unpublished page shows "not available"', (await j(`/careers/public/${slug}/talent`)).d?.published === false);
const pubKind = await j('/careers/site/publish', { method: 'POST', body: { kind: 'talent' } }, A);
ok('Publish from the designer switches that page on too', pubKind.status === 200 && pubKind.d.talent_published === true && pubKind.d.jobs_published === true && (await j(`/careers/public/${slug}/talent`)).d?.published === true, JSON.stringify(pubKind.d && { j: pubKind.d.jobs_published, t: pubKind.d.talent_published }));
await j('/careers/site/pages/jobs', { method: 'PUT', body: { published: false } }, A);
ok('the talent page knows when the jobs page is off (no Open positions link)', (await j(`/careers/public/${slug}/jobs`)).d.published === false && (await j(`/careers/public/${slug}/talent`)).d.published === true && (await j(`/careers/public/${slug}/talent`)).d.other_published === false);
await j('/careers/site/pages/jobs', { method: 'PUT', body: { published: true } }, A);
ok('and when it is back on', (await j(`/careers/public/${slug}/talent`)).d.other_published === true);
ok('Publish with an unknown kind only publishes the design', (await j('/careers/site/publish', { method: 'POST', body: { kind: 'nope' } }, A)).status === 200);

// ---- form builder
const form = { fields: [
  ...site.form.fields,
  { key: 'gender', type: 'select', label: 'Gender', options: ['Female', 'Male', 'Prefer not to say'], required: true },
  { key: 'diploma_file', type: 'file', label: 'Diploma (PDF or image)', required: false },
  { key: 'motivation', type: 'textarea', label: 'Why do you want to join us?', required: true },
  { key: 'current_position', type: 'text', label: 'Current position' },
  { key: 'bad key!', type: 'text', label: 'ignored' },
  { key: 'cv', type: 'text', label: 'cannot change the CV type', required: false },
] };
const fr = await j('/careers/site/form', { method: 'PUT', body: { form } }, A);

// ---- the talent pool may ask its own questions
ok('by default the talent pool asks the same questions as the positions', (await j('/careers/site', {}, A)).d.talent_form === null && (await j(`/careers/public/${slug}/talent`)).d.form.fields.map((x) => x.key).join() === (await j(`/careers/public/${slug}/jobs`)).d.form.fields.map((x) => x.key).join());
const tform = { fields: [...form.fields, { key: 'availability', type: 'select', label: 'When could you start?', options: ['Immediately', 'In 1 month', 'In 3 months'], required: true }] };
const tf = await j('/careers/site/form', { method: 'PUT', body: { kind: 'talent', form: tform } }, A);
ok('the talent pool gets its own form', tf.status === 200 && tf.d.kind === 'talent' && tf.d.same === false && tf.d.form.fields.some((x) => x.key === 'availability'), JSON.stringify(tf.d).slice(0, 160));
ok('the public talent page asks the extra question, the positions do not', (await j(`/careers/public/${slug}/talent`)).d.form.fields.some((x) => x.key === 'availability') && !(await j(`/careers/public/${slug}/jobs`)).d.form.fields.some((x) => x.key === 'availability'));
const siteTf = (await j('/careers/site', {}, A)).d;
ok('staff see the talent form beside the application form', siteTf.talent_form?.fields.length === siteTf.form.fields.length + 1, JSON.stringify([siteTf.form.fields.length, siteTf.talent_form?.fields.length]));
ok('form saved: new fields kept, bad key dropped, locked fields stay locked', fr.status === 200 && fr.d.form.fields.length === 9 && fr.d.form.fields.find((f) => f.key === 'gender').required && fr.d.form.fields.find((f) => f.key === 'cv').type === 'file' && fr.d.form.fields.find((f) => f.key === 'cv').required, fr.d.form?.fields.map((f) => f.key).join(','));
ok('public page shows the new form', (await j(`/careers/public/${slug}/jobs`)).d.form.fields.some((f) => f.key === 'motivation'));
ok('removing a locked field is impossible', (await j('/careers/site/form', { method: 'PUT', body: { form: { fields: [{ key: 'phone', type: 'tel', label: 'Phone' }] } } }, A)).d.form.fields.map((f) => f.key).sort().join(',') === 'cv,email,name,phone');
await j('/careers/site/form', { method: 'PUT', body: { form } }, A);

// ---- jobs
const draft = (await j('/careers/jobs', { method: 'POST', body: { title: 'HR Assistant', department: 'People', location: 'Kigali', employment_type: 'Full-time', description: 'Support the HR team with recruitment coordination and records.' } }, A)).d;
ok('position created as draft', draft?.id && draft.status === 'draft');
ok('publishing needs a description', (await j('/careers/jobs', { method: 'POST', body: { title: 'Empty', status: 'published' } }, A)).status === 400);
ok('position published', (await j(`/careers/jobs/${draft.id}`, { method: 'PUT', body: { status: 'published' } }, A)).d.status === 'published');
const closedJob = (await j('/careers/jobs', { method: 'POST', body: { title: 'Old role', description: 'This one closed yesterday, long enough description.', status: 'published', closes_at: '2020-01-01' } }, A)).d;
const draft2 = (await j('/careers/jobs', { method: 'POST', body: { title: 'Secret role', description: 'Not yet announced, long enough description here.' } }, A)).d;
const pubJobs = (await j(`/careers/public/${slug}/jobs`)).d;
ok('public jobs page lists the open published position, not the closed or draft ones', pubJobs.jobs.some((x) => x.id === draft.id) && !pubJobs.jobs.some((x) => x.id === closedJob.id || x.id === draft2.id), JSON.stringify(pubJobs.jobs.map((x) => x.title)));
ok('public job detail carries the description and the design', (await j(`/careers/public/${slug}/jobs/${draft.id}`)).d?.job?.description?.includes('recruitment') && (await j(`/careers/public/${slug}/jobs/${draft.id}`)).d.global.accent === '#0a7ea4');
ok('closed and draft positions are not reachable by link', (await j(`/careers/public/${slug}/jobs/${closedJob.id}`)).status === 404 && (await j(`/careers/public/${slug}/jobs/${draft2.id}`)).status === 404);

// ---- apply (no login) against the custom form
const email = `aline-${stamp}@example.com`;
const base = { job_id: draft.id, consent: true };
const ans = (extra = {}) => ({ name: 'Aline Uwase', email, phone: '+250 788 000 000', cv: cv(), cover_letter: 'I would love to join.', gender: 'Female', motivation: 'Growth and impact.', ...extra });
ok('validation: name and email', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, answers: ans({ name: 'A', email: 'nope' }) } })).status === 400);
ok('validation: consent required', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, consent: false, answers: ans() } })).status === 400);
ok('validation: CV must be PDF or Word by its bytes', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, answers: ans({ cv: cv('cv.pdf', Buffer.from('hello')) }) } })).status === 400);
const miss = await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, answers: ans({ gender: '' }) } });
ok('validation: a required custom field', miss.status === 400 && /Gender/.test(miss.d.error), miss.d?.error);
ok('validation: select must be one of the options', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, answers: ans({ gender: 'Other' }) } })).status === 400);
ok('honeypot filled = silently ignored', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, website: 'http://spam', answers: ans({ email: `bot-${stamp}@example.com` }) } })).d?.reference === 'APP-0');
const app1 = await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, answers: ans({ diploma_file: { name: 'diploma.png', data: PNG } }) } });
ok('application accepted with a reference', app1.status === 201 && /^APP-\d{5}$/.test(app1.d.reference) && app1.d.updated === false, JSON.stringify(app1.d));
const app1b = await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { ...base, answers: ans({ cv: cv('newer.pdf') }) } });
ok('applying again for the same position updates, not duplicates', app1b.status === 201 && app1b.d.updated === true && app1b.d.reference === app1.d.reference);
ok('the talent pool checks its own required question', /start/.test((await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { consent: true, answers: ans({ name: 'Eric Mugisha', email: `eric-${stamp}@example.com`, cv: cv('eric.pdf'), gender: 'Male', motivation: 'x' }) } })).d?.error || ''));
const talent = await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { consent: true, answers: ans({ name: 'Eric Mugisha', email: `eric-${stamp}@example.com`, cv: cv('eric.pdf'), gender: 'Male', motivation: `Open to data roles ${stamp}`, availability: 'In 3 months' }) } });
ok('talent pool submission accepted', talent.status === 201 && talent.d.reference, JSON.stringify(talent.d));
ok('same person may also be in the talent pool', (await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { consent: true, answers: ans({ diploma_file: { name: 'd.png', data: PNG }, availability: 'In 1 month' }) } })).d?.updated === false);

// ---- staff: applicants
const list = (await j('/careers/applicants', {}, A)).d.filter((a) => a.email.includes(`-${stamp}@`));
ok('applicants listed (job + talent), no bot', list.length === 3 && !list.some((a) => a.name === 'Bot'), JSON.stringify(list.map((a) => [a.name, a.job_title || 'talent'])));
const aline = list.find((a) => a.email === email && a.job_id === draft.id);
ok('row carries the refreshed CV name and status new', aline && aline.cv_name === 'newer.pdf' && aline.status === 'new' && aline.cv_ext === 'pdf');
ok('filter by position', (await j(`/careers/applicants?job_id=${draft.id}`, {}, A)).d.length === 1);
ok('filter talent pool', (await j('/careers/applicants?job_id=talent', {}, A)).d.filter((a) => a.email.includes(`-${stamp}@`)).length === 2);
ok('job list shows applicant counts', (await j('/careers/jobs', {}, A)).d.find((x) => x.id === draft.id)?.applicant_count === 1);
const file = await j(`/careers/applicants/${aline.id}/cv`, {}, AS);
ok('granted assessor downloads the CV bytes', file.status === 200 && file.ct.includes('pdf') && Buffer.isBuffer(file.d) && file.d.equals(PDF), `${file.status} ${file.ct}`);
ok('CV download needs a login', (await j(`/careers/applicants/${aline.id}/cv`)).status === 401);
ok('status + note updated', (await j(`/careers/applicants/${aline.id}`, { method: 'PUT', body: { status: 'shortlisted', note: 'Strong profile' } }, A)).d?.status === 'shortlisted');
const detail = (await j(`/careers/applicants/${aline.id}`, {}, A)).d;
ok('detail shows the custom answers with labels and hides the file path', detail.note === 'Strong profile' && detail.cv_path === undefined && detail.answers.some((x) => x.key === 'gender' && x.label === 'Gender' && x.value === 'Female') && detail.answers.some((x) => x.key === 'motivation'), JSON.stringify(detail.answers));
ok('the second application (no diploma) replaced the first: no extra file left', Array.isArray(detail.files) && detail.files.length === 0, JSON.stringify(detail.files));
const alineTalent = list.find((a) => a.email === email && !a.job_id);
const td = (await j(`/careers/applicants/${alineTalent.id}`, {}, A)).d;
ok('talent entry keeps its diploma file', td.files.length === 1 && td.files[0].key === 'diploma_file' && td.files[0].ext === 'png', JSON.stringify(td.files));
ok('talent entry shows its own question with its label', td.answers.some((x) => x.key === 'availability' && x.label === 'When could you start?' && x.value === 'In 1 month'), JSON.stringify(td.answers));
ok('back to the same questions as the positions', (await j('/careers/site/form', { method: 'PUT', body: { kind: 'talent', same: true } }, A)).d?.same === true && (await j('/careers/site', {}, A)).d.talent_form === null && !(await j(`/careers/public/${slug}/talent`)).d.form.fields.some((x) => x.key === 'availability'));
const dl = await j(`/careers/applicants/${alineTalent.id}/files/diploma_file`, {}, A);
ok('extra file downloads with its bytes', dl.status === 200 && dl.ct.includes('png') && Buffer.isBuffer(dl.d) && dl.d.equals(PNGB));
ok('search by answer text', (await j(`/careers/applicants?q=roles%20${stamp}`, {}, A)).d.length === 1);

// ---- the talent pool: its own list, a simple status, "consider for a position"
const eric = (await j('/careers/applicants?job_id=talent', {}, A)).d.find((x) => x.email === `eric-${stamp}@example.com`);
const positionsOnly = (await j('/careers/applicants?job_id=positions', {}, A)).d;
ok('the positions list leaves the talent pool out', !!eric && !positionsOnly.some((x) => x.id === eric.id) && positionsOnly.some((x) => x.id === aline.id));
ok('talent entries start as new and carry their attachment count', eric.talent_status === 'new' && eric.files_count === 0 && (await j('/careers/applicants?job_id=talent', {}, A)).d.find((x) => x.id === alineTalent.id)?.files_count === 1, JSON.stringify([eric.talent_status, eric.files_count]));
ok('talent status: contacted', (await j(`/careers/applicants/${eric.id}`, { method: 'PUT', body: { talent_status: 'contacted' } }, A)).d?.talent_status === 'contacted' && (await j('/careers/applicants?job_id=talent&talent_status=contacted', {}, A)).d.some((x) => x.id === eric.id));
ok('talent status refuses unknown values', (await j(`/careers/applicants/${eric.id}`, { method: 'PUT', body: { talent_status: 'hired' } }, A)).d?.talent_status === 'contacted');
ok('a position applicant has no talent status', (await j(`/careers/applicants/${aline.id}`, { method: 'PUT', body: { talent_status: 'archived' } }, A)).d?.talent_status === undefined);
ok('consider: unknown position is 404', (await j(`/careers/applicants/${eric.id}/consider`, { method: 'POST', body: { job_id: 999999 } }, A)).status === 404);
ok('consider: a closed position is refused', (await j(`/careers/applicants/${eric.id}/consider`, { method: 'POST', body: { job_id: closedJob.id } }, A)).status === 400);
ok('consider: only talent pool entries', (await j(`/careers/applicants/${aline.id}/consider`, { method: 'POST', body: { job_id: draft2.id } }, A)).status === 400);
const cons = await j(`/careers/applicants/${eric.id}/consider`, { method: 'POST', body: { job_id: draft2.id } }, A);
ok('a talent pool entry is considered for a position', cons.status === 201 && cons.d.job_title === 'Secret role' && cons.d.applicant_id !== eric.id, JSON.stringify(cons.d));
const ericJob = (await j(`/careers/applicants/${cons.d.applicant_id}`, {}, A)).d;
ok('the copy carries the profile, answers and CV and lands in the first stage', ericJob.job_id === draft2.id && ericJob.email === eric.email && ericJob.source === 'talent' && ericJob.answers.some((x) => x.key === 'availability') && ericJob.cv_name === 'eric.pdf' && !!ericJob.stage_name && ericJob.status === 'new', JSON.stringify([ericJob.stage_name, ericJob.cv_name, ericJob.source]));
ok('the copied CV downloads on its own', (await j(`/careers/applicants/${cons.d.applicant_id}/cv`, {}, A)).status === 200);
ok('considered twice is refused', (await j(`/careers/applicants/${eric.id}/consider`, { method: 'POST', body: { job_id: draft2.id } }, A)).status === 409);
ok('the talent entry lists the positions it was considered for', (await j(`/careers/applicants/${eric.id}`, {}, A)).d.positions?.some((p) => p.job_id === draft2.id && p.job_title === 'Secret role'));
ok('the talent entry stays in the pool', (await j('/careers/applicants?job_id=talent', {}, A)).d.some((x) => x.id === eric.id));

// ---- candidate account from the applicant
const mk = await j(`/careers/applicants/${aline.id}/candidate`, { method: 'POST' }, A);
ok('candidate account created from the applicant', mk.status === 201 && /^C-\d+$/.test(mk.d.candidate_no) && mk.d.linked === false, JSON.stringify(mk.d));
const u = (await j('/users', {}, A)).d.find((x) => x.email === email);
ok('the new user is a candidate of this company with the applicant name', u && u.role === 'candidate' && u.name === 'Aline Uwase' && u.candidate_no === mk.d.candidate_no);
ok('second creation refused', (await j(`/careers/applicants/${aline.id}/candidate`, { method: 'POST' }, A)).status === 409);
ok('her talent-pool entry links to the same account', (await j(`/careers/applicants/${alineTalent.id}/candidate`, { method: 'POST' }, A)).d?.linked === true);

// ---- delete page, delete job, delete applicant (admin)
ok('deleting a page resets it and unpublishes it', (await j('/careers/site/pages/talent', { method: 'DELETE' }, A)).status === 200 && (await j(`/careers/public/${slug}/talent`)).d?.published === false);
ok('the jobs page is untouched by that', (await j(`/careers/public/${slug}/jobs`)).d.published === true && (await j('/careers/site', {}, A)).d.draft.pages.talent.form.title === 'Share your CV');
ok('assessor cannot reset the site', (await j('/careers/site', { method: 'DELETE' }, AS)).status === 403);
ok('assessor cannot delete applicants', (await j(`/careers/applicants/${alineTalent.id}`, { method: 'DELETE' }, AS)).status === 403);
ok('admin deletes an applicant with the files', (await j(`/careers/applicants/${alineTalent.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/careers/applicants/${alineTalent.id}/cv`, {}, A)).status === 404);
ok('deleting a position keeps its applicants', (await j(`/careers/jobs/${draft.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/careers/applicants?job_id=${draft.id}`, {}, A)).d.length === 1);
ok('a deleted position is gone from the public page', !(await j(`/careers/public/${slug}/jobs`)).d.jobs.some((x) => x.id === draft.id));

// ---- clients: every position belongs to one; a default "own organisation" client exists
const clients0 = (await j('/careers/clients', {}, A)).d;
const def = clients0.find((c) => c.is_default);
ok('a default client named after the organisation exists', def && /Acme/.test(def.name), JSON.stringify(clients0.map((c) => [c.name, c.is_default])));
ok('earlier positions were attached to the default client', (await j('/careers/jobs', {}, A)).d.every((x) => x.client_id), 'some job has no client');
const rsa = (await j('/careers/clients', { method: 'POST', body: { name: `Rwanda Space Agency ${stamp}`, website: 'rsa.gov.rw', industry: 'Government & public sector', location: 'Kigali, Rwanda', address: 'KG 7 Ave', description: 'National space agency', stage: 'prospect', logo: PNG } }, A));
ok('client created with its creator and owner', rsa.status === 201 && rsa.d.created_by_name && rsa.d.owner_name && rsa.d.website === 'https://rsa.gov.rw' && rsa.d.stage === 'prospect' && rsa.d.logo === PNG, JSON.stringify(rsa.d).slice(0, 160));
ok('client name required', (await j('/careers/clients', { method: 'POST', body: { name: 'X' } }, A)).status === 400);
ok('granted assessor can create a client', (await j('/careers/clients', { method: 'POST', body: { name: `Side client ${stamp}` } }, AS)).status === 201);
const k1 = await j(`/careers/clients/${rsa.d.id}/contacts`, { method: 'POST', body: { name: 'Jessica Uwimana', title: 'HR Manager', email: 'jessica@rsa.gov.rw', phone: '+250 788 111 222', is_primary: true } }, A);
ok('contact added', k1.status === 201 && k1.d.id);
await j(`/careers/clients/${rsa.d.id}/contacts`, { method: 'POST', body: { name: 'Second Person', is_primary: true } }, A);
const cd = (await j(`/careers/clients/${rsa.d.id}`, {}, A)).d;
ok('client detail: contacts (one primary), no positions yet', cd.contacts.length === 2 && cd.contacts.filter((x) => x.is_primary).length === 1 && cd.positions.length === 0, JSON.stringify(cd.contacts.map((x) => [x.name, x.is_primary])));
const cso = (await j('/careers/jobs', { method: 'POST', body: { client_id: rsa.d.id, title: 'Chief Strategy Officer', location: 'Kigali, Rwanda', employment_type: 'Full-time', status: 'published', description: 'Lead the strategy of the agency for the coming five years.' } }, A)).d;
ok('position created under the client', cso.client_id === rsa.d.id && cso.client_name === rsa.d.name, JSON.stringify([cso.client_id, cso.client_name]));
ok('position with an unknown client is refused', (await j('/careers/jobs', { method: 'POST', body: { client_id: 999999, title: 'Ghost role', description: 'Long enough description for a ghost.' } }, A)).status === 400);
ok('position without a client lands on the default client', (await j('/careers/jobs', { method: 'POST', body: { title: 'Own role', description: 'Long enough description for our own role.' } }, A)).d.client_id === def.id);
ok('client detail lists its position with counts', (await j(`/careers/clients/${rsa.d.id}`, {}, A)).d.positions.some((p) => p.id === cso.id && p.applicant_count === 0));
ok('jobs list filters by client', (await j(`/careers/jobs?client_id=${rsa.d.id}`, {}, A)).d.every((x) => x.client_id === rsa.d.id));
const pubWithClient = (await j(`/careers/public/${slug}/jobs`)).d;
ok('public page shows the client on the position and its logo once in the employers list', pubWithClient.jobs.find((x) => x.id === cso.id)?.client_name === rsa.d.name && !('client_logo' in pubWithClient.jobs[0]) && pubWithClient.employers.find((e) => e.id === rsa.d.id)?.logo === PNG, JSON.stringify(pubWithClient.employers?.map((e) => e.name)));
ok('public job detail carries the client logo', (await j(`/careers/public/${slug}/jobs/${cso.id}`)).d.job.client_logo === PNG);
ok('public job detail carries the client', (await j(`/careers/public/${slug}/jobs/${cso.id}`)).d.job.client_name === rsa.d.name);
ok('deleting a client with an open position is refused', (await j(`/careers/clients/${rsa.d.id}`, { method: 'DELETE' }, A)).status === 409);
ok('the default client cannot be deleted', (await j(`/careers/clients/${def.id}`, { method: 'DELETE' }, A)).status === 400);
ok('assessor cannot delete clients', (await j(`/careers/clients/${rsa.d.id}`, { method: 'DELETE' }, AS)).status === 403);
const upd = (await j(`/careers/clients/${rsa.d.id}`, { method: 'PUT', body: { stage: 'active', industry: 'Space' } }, A)).d;
ok('client updated', upd.stage === 'active' && upd.industry === 'Space' && upd.name === rsa.d.name);
await j(`/careers/jobs/${cso.id}`, { method: 'PUT', body: { status: 'closed' } }, A);
ok('once its positions are closed the client can be deleted', (await j(`/careers/clients/${rsa.d.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/careers/clients/${rsa.d.id}`, {}, A)).status === 404);
ok('the closed position still exists for the applicants list', (await j('/careers/jobs', {}, A)).d.some((x) => x.id === cso.id));

// ---- pipeline: default stages, a position's board, moves with history and drop reasons
const stages = (await j('/careers/stages', {}, A)).d;
ok('default stages seeded in order with one hired and one rejected', stages.length === 10 && stages[0].name === 'New' && stages.filter((s) => s.kind === 'hired').length === 1 && stages.filter((s) => s.kind === 'rejected').length === 1, stages.map((s) => s.name).join(' → '));
const pjob = (await j('/careers/jobs', { method: 'POST', body: { title: `Pipeline role ${stamp}`, status: 'published', description: 'HR Officer for a logistics company in Kigali. Requirements: a degree in human resources or business administration, at least 4 years in recruitment and payroll administration, knowledge of Rwandan labour law, fluent English and Kinyarwanda. Sage HR experience is an advantage.' } }, A)).d;
const papp = await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { job_id: pjob.id, consent: true, answers: ans({ name: 'Nadia Keza', email: `nadia-${stamp}@example.com`, cv: cv('nadia.pdf', NADIA_CV), current_position: 'HR Officer' }) } });
ok('a new applicant lands in the first stage', papp.status === 201 && (await j(`/careers/applicants?job_id=${pjob.id}`, {}, A)).d[0]?.stage_name === 'New', JSON.stringify(papp.d));
const board0 = (await j(`/careers/jobs/${pjob.id}/board`, {}, A)).d;
ok('board groups candidates by stage with counters', board0.stages.length === 10 && board0.stages[0].candidates.length === 1 && board0.counters.in_pipeline === 1 && board0.counters.hired === 0 && board0.total === 1, JSON.stringify(board0.counters));
const nadia = board0.stages[0].candidates[0];
const interview = stages.find((s) => s.name === 'Interview');
const mv = await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: interview.id, note: 'Strong CV, invite to interview' } }, AS);
ok('granted assessor moves a candidate with a note', mv.status === 200 && mv.d.stage_name === 'Interview' && mv.d.status === 'shortlisted', JSON.stringify(mv.d));
ok('Assessment, Psychometrics and Interview create accounts by default, the other stages do not', stages.filter((s) => s.creates_account).map((s) => s.name).join(',') === 'Assessment,Psychometrics,Interview', JSON.stringify(stages.map((s) => [s.name, s.creates_account])));
const nadiaNow = (await j(`/careers/applicants/${nadia.id}`, {}, A)).d;
ok('entering Interview created the candidate account at once', mv.d.account_created === true && nadiaNow.candidate_user_id > 0 && (await j('/users', {}, A)).d.some((x) => x.id === nadiaNow.candidate_user_id && x.role === 'candidate' && x.name === 'Nadia Keza'), JSON.stringify([mv.d.account_created, nadiaNow.candidate_user_id]));
ok('a second move does not create another account', (await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: stages.find((s) => s.name === 'Assessment').id } }, A)).d.account_created === false && (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.candidate_user_id === nadiaNow.candidate_user_id);
ok('the manual button refuses a second account', (await j(`/careers/applicants/${nadia.id}/candidate`, { method: 'POST' }, A)).status === 409);
// the admin deletes the account: the link no longer counts, and the next entry restores it
ok('admin deletes the candidate account', (await j(`/users/${nadiaNow.candidate_user_id}`, { method: 'DELETE' }, A)).status === 200);
ok('a deleted account no longer counts as an account (detail, list, board)', (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.candidate_user_id === null && (await j(`/careers/applicants?job_id=${pjob.id}`, {}, A)).d[0].candidate_user_id === null && (await j(`/careers/jobs/${pjob.id}/board`, {}, A)).d.stages.find((s) => s.name === 'Assessment').candidates[0].candidate_user_id === null);
const back = await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: interview.id } }, A);
const restored = (await j('/users', {}, A)).d.find((x) => x.id === nadiaNow.candidate_user_id);
ok('entering Interview again restores the deleted account with a fresh login', back.d.account_created === true && back.d.account_restored === true && restored && restored.role === 'candidate' && restored.is_active === 1 && (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.candidate_user_id === nadiaNow.candidate_user_id, JSON.stringify(back.d));
ok('unknown stage refused', (await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: 999999 } }, A)).status === 400);
const rejected = stages.find((s) => s.kind === 'rejected');
await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: rejected.id, drop_reason: 'Salary expectations' } }, A);
const nd = (await j(`/careers/applicants/${nadia.id}`, {}, A)).d;
ok('rejected with a drop reason; legacy status follows; history keeps both moves with who and what', nd.stage_kind === 'rejected' && nd.status === 'rejected' && nd.drop_reason === 'Salary expectations' && nd.history.length === 4 && nd.history[0].to_name === 'Rejected' && nd.history[3].note === 'Strong CV, invite to interview' && nd.history[3].by_name, JSON.stringify(nd.history.map((h) => [h.from_name, h.to_name, h.by_name, h.note])));
// drop reasons: defaults stay, the organisation adds its own (Settings → Career → Drop reasons)
const dr0 = (await j('/careers/drop-reasons', {}, AS)).d;
ok('drop reasons list the defaults, then Other last', dr0.defaults.includes('Salary expectations') && dr0.all[dr0.all.length - 1] === 'Other' && dr0.all.length === dr0.defaults.length + dr0.custom.length + 1, JSON.stringify(dr0));
ok('assessor cannot add a drop reason', (await j('/careers/drop-reasons', { method: 'POST', body: { label: 'Relocation refused' } }, AS)).status === 403);
ok('an empty drop reason is refused', (await j('/careers/drop-reasons', { method: 'POST', body: { label: '  ' } }, A)).status === 400);
ok('a default cannot be added again', (await j('/careers/drop-reasons', { method: 'POST', body: { label: 'salary expectations' } }, A)).status === 409);
const dr1 = await j('/careers/drop-reasons', { method: 'POST', body: { label: `Relocation refused ${stamp}` } }, A);
ok('admin adds a drop reason', dr1.status === 201 && dr1.d.id > 0 && dr1.d.label === `Relocation refused ${stamp}`, JSON.stringify(dr1.d));
ok('the same reason twice is refused', (await j('/careers/drop-reasons', { method: 'POST', body: { label: `RELOCATION REFUSED ${stamp}` } }, A)).status === 409);
const dr2 = (await j('/careers/drop-reasons', {}, A)).d;
ok('the new reason sits after the defaults and before Other', dr2.custom.some((r) => r.id === dr1.d.id) && dr2.all.indexOf(`Relocation refused ${stamp}`) >= dr2.defaults.length && dr2.all.indexOf(`Relocation refused ${stamp}`) < dr2.all.length - 1 && dr2.all[dr2.all.length - 1] === 'Other', JSON.stringify(dr2.all));
ok('a custom reason can be renamed', (await j(`/careers/drop-reasons/${dr1.d.id}`, { method: 'PUT', body: { label: `Relocation declined ${stamp}` } }, A)).d.label === `Relocation declined ${stamp}` && (await j('/careers/drop-reasons', {}, A)).d.all.includes(`Relocation declined ${stamp}`));
await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: rejected.id, drop_reason: `Relocation declined ${stamp}` } }, A);
ok('a candidate can be dropped with the custom reason', (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.drop_reason === `Relocation declined ${stamp}`);
ok('removing the reason keeps it on the dropped candidate', (await j(`/careers/drop-reasons/${dr1.d.id}`, { method: 'DELETE' }, A)).status === 200 && !(await j('/careers/drop-reasons', {}, A)).d.all.includes(`Relocation declined ${stamp}`) && (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.drop_reason === `Relocation declined ${stamp}`);
ok('unknown drop reason id', (await j(`/careers/drop-reasons/${dr1.d.id}`, { method: 'DELETE' }, A)).status === 404);
await j(`/careers/applicants/${nadia.id}/stage`, { method: 'PUT', body: { stage_id: rejected.id, drop_reason: 'Salary expectations' } }, A);
const board1 = (await j(`/careers/jobs/${pjob.id}/board`, {}, A)).d;
ok('counters reflect the drop', board1.counters.dropped === 1 && board1.counters.in_pipeline === 0);
const hired = stages.find((s) => s.kind === 'hired');
ok('legacy status update maps onto the hired stage', (await j(`/careers/applicants/${nadia.id}`, { method: 'PUT', body: { status: 'hired' } }, A)).status === 200 && (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.stage_id === hired.id && (await j(`/careers/jobs/${pjob.id}/board`, {}, A)).d.counters.hired === 1);
ok('board card carries the headline from the form answers', board1.stages.find((s) => s.kind === 'rejected').candidates[0].headline === 'HR Officer');
// stage editing (admins only)
ok('assessor cannot change the pipeline', (await j('/careers/stages', { method: 'PUT', body: { stages } }, AS)).status === 403);
ok('two hired stages refused', (await j('/careers/stages', { method: 'PUT', body: { stages: stages.map((s) => ({ ...s, kind: s.kind === 'rejected' ? 'hired' : s.kind })) } }, A)).status === 400);
ok('removing a stage that holds candidates is refused', (await j('/careers/stages', { method: 'PUT', body: { stages: stages.filter((s) => s.kind !== 'hired').concat([{ name: 'Hired 2', kind: 'hired' }]) } }, A)).status === 409);
const renamed = (await j('/careers/stages', { method: 'PUT', body: { stages: stages.map((s) => (s.name === 'Screening' ? { ...s, name: 'Phone screen' } : s)).concat([]).filter((s) => s.name !== 'Client submission') } }, A));
ok('admin renames and removes an empty stage, order kept', renamed.status === 200 && renamed.d.length === 9 && renamed.d[1].name === 'Phone screen' && !renamed.d.some((s) => s.name === 'Client submission'), JSON.stringify(renamed.d.map((s) => s.name)));
const flagged = (await j('/careers/stages', { method: 'PUT', body: { stages: renamed.d.map((s) => ({ ...s, creates_account: s.name === 'Phone screen' ? 1 : s.name === 'Interview' ? 0 : s.creates_account })) } }, A)).d;
const keyed = (await j('/careers/stages', { method: 'PUT', body: { stages: flagged.map((s) => ({ ...s, key_guests: s.name === 'Shortlisted' ? 1 : 0, key_interview: s.name === 'Interview' ? 1 : 0, key_offer: s.name === 'Offered' ? 1 : 0 })) } }, A)).d;
ok('key pipeline stages are saved: guests from Shortlisted, interview at Interview, offer at Offered', keyed.find((s) => s.key_guests)?.name === 'Shortlisted' && keyed.find((s) => s.key_interview)?.name === 'Interview' && keyed.find((s) => s.key_offer)?.name === 'Offered', JSON.stringify(keyed.map((s) => [s.name, s.key_guests, s.key_interview, s.key_offer])));
const twice = (await j('/careers/stages', { method: 'PUT', body: { stages: keyed.map((s) => ({ ...s, key_offer: s.name === 'Assessment' || s.name === 'Offered' ? 1 : 0, key_guests: s.kind === 'rejected' ? 1 : 0 })) } }, A)).d;
ok('one stage per key milestone (first wins) and never the rejected stage', twice.filter((s) => s.key_offer).map((s) => s.name).join() === 'Assessment' && !twice.some((s) => s.key_guests), JSON.stringify(twice.map((s) => [s.name, s.key_offer, s.key_guests])));
await j('/careers/stages', { method: 'PUT', body: { stages: twice.map((s) => ({ ...s, key_offer: s.name === 'Offered' ? 1 : 0, key_guests: s.name === 'Shortlisted' ? 1 : 0 })) } }, A);
const kb = (await j(`/careers/jobs/${pjob.id}/board`, {}, A)).d;
ok('the board counts candidates who reached the interview and offer stages (Nadia was interviewed before being hired)', kb.counters.interviewed >= 1 && typeof kb.counters.offered === 'number', JSON.stringify(kb.counters));
ok('the account flag is editable per stage and the admin choice sticks', flagged.find((s) => s.name === 'Phone screen').creates_account === 1 && flagged.find((s) => s.name === 'Interview').creates_account === 0 && flagged.find((s) => s.name === 'Assessment').creates_account === 1 && (await j('/careers/stages', {}, A)).d.find((s) => s.name === 'Interview').creates_account === 0, JSON.stringify(flagged.map((s) => [s.name, s.creates_account])));
const added = (await j('/careers/stages', { method: 'PUT', body: { stages: [...renamed.d.slice(0, 7), { name: 'Client submission', kind: 'open' }, ...renamed.d.slice(7)] } }, A)).d;
ok('a stage can be added back before the final ones', added.length === 10 && added[7].name === 'Client submission' && added[8].kind === 'hired' && added.find((s) => s.name === 'Psychometrics')?.assigns === 'psychometric' && added.find((s) => s.name === 'Assessment')?.assigns === 'exam', JSON.stringify(added.map((s) => [s.name, s.assigns])));
ok('applicants list shows the stage and filters by it', (await j(`/careers/applicants?stage_id=${hired.id}`, {}, A)).d.some((x) => x.id === nadia.id && x.stage_name === 'Hired'));



// ---- guests per client: a person at the client follows its positions from the guest portal
const gclient = (await j('/careers/clients', { method: 'POST', body: { name: `Guest client ${stamp}`, industry: 'Logistics' } }, A)).d;
await j(`/careers/jobs/${pjob.id}`, { method: 'PUT', body: { client_id: gclient.id } }, A);
const gmail = `guest-${stamp}@client.example.com`;
const gadd = await j(`/careers/clients/${gclient.id}/guests`, { method: 'POST', body: { name: 'Chantal Client', email: gmail, days: 14 } }, A);
ok('guest account created for the client with a temporary password and an expiry', gadd.status === 201 && gadd.d.created === true && !!gadd.d.temp_password && !!gadd.d.expires_at && gadd.d.grants.see_names === true && gadd.d.grants.see_cvs === false, JSON.stringify(gadd.d));
let G = (await login(gmail, gadd.d.temp_password)).token;
await j('/auth/change-password', { method: 'POST', body: { current_password: gadd.d.temp_password, new_password: `Guest-${stamp}-Pass1` } }, G);
G = (await login(gmail, `Guest-${stamp}-Pass1`)).token;
const p0 = (await j('/guest/positions', {}, G)).d;
ok('guest signs in and sees the client, with no position shared yet', p0.clients?.length === 1 && p0.clients[0].client_name === gclient.name && p0.clients[0].positions.length === 0, JSON.stringify(p0));
ok('staff cannot use the guest endpoints', (await j('/guest/positions', {}, A)).status === 403);
ok('the rejected stage cannot be the visibility stage', (await j(`/careers/jobs/${pjob.id}`, { method: 'PUT', body: { guest_from_stage_id: rejected.id } }, A)).status === 400);
ok('a position is shared with the client from the Interview stage', (await j(`/careers/jobs/${pjob.id}`, { method: 'PUT', body: { guest_from_stage_id: interview.id } }, A)).d.guest_from_stage_id === interview.id);
await j(`/careers/public/${slug}/apply`, { method: 'POST', body: { job_id: pjob.id, consent: true, answers: ans({ name: 'Eric Early', email: `eric-${stamp}@example.com`, cv: cv('eric.pdf') }) } });
const p1 = (await j('/guest/positions', {}, G)).d;
ok('the shared position lists with its counts: only candidates from Interview onwards', p1.clients[0].positions.length === 1 && p1.clients[0].positions[0].candidate_count === 1 && p1.clients[0].positions[0].hired_count === 1 && p1.clients[0].positions[0].from_stage === 'Interview', JSON.stringify(p1.clients[0].positions));
const gp = (await j(`/guest/positions/${pjob.id}`, {}, G)).d;
ok('guest sees the hired candidate by name and stage (defaults) but no contact, CV or note', gp.candidates.length === 1 && gp.candidates[0].label === 'Nadia Keza' && gp.candidates[0].stage_name === 'Hired' && gp.candidates[0].hired === true && gp.candidates[0].email === undefined && gp.candidates[0].has_cv === undefined && gp.candidates[0].note === undefined && gp.grants.see_cvs === false, JSON.stringify(gp.candidates[0]));
ok('an applicant still in New is never visible', !gp.candidates.some((c) => c.label === 'Eric Early'));
ok('CV download refused without the grant', (await j(`/guest/applicants/${nadia.id}/cv`, {}, G)).status === 403);
await j(`/careers/applicants/${nadia.id}`, { method: 'PUT', body: { note: 'Client reference checked' } }, A);
ok('names hidden when that grant is off: an anonymous label', (await j(`/careers/clients/${gclient.id}/guests/${gadd.d.user_id}`, { method: 'PUT', body: { see_names: false } }, A)).status === 200 && /^Candidate \d+$/.test((await j(`/guest/positions/${pjob.id}`, {}, G)).d.candidates[0].label));
await j(`/careers/clients/${gclient.id}/guests/${gadd.d.user_id}`, { method: 'PUT', body: { see_names: true, see_cvs: true, see_contacts: true, see_notes: true } }, A);
const gp2 = (await j(`/guest/positions/${pjob.id}`, {}, G)).d;
ok('with the grants: contact, note and CV are shown', gp2.candidates[0].email === `nadia-${stamp}@example.com` && gp2.candidates[0].note === 'Client reference checked' && gp2.candidates[0].has_cv === true, JSON.stringify(gp2.candidates[0]));
const gcv = await j(`/guest/applicants/${nadia.id}/cv`, {}, G);
ok('guest downloads the CV bytes once granted', gcv.status === 200 && Buffer.isBuffer(gcv.d) && gcv.d.equals(NADIA_CV), `${gcv.status}`);
// ---- sharing attachments with the client's guests: one file, every file of one candidate, every file at once
{
  await j(`/careers/clients/${gclient.id}/guests/${gadd.d.user_id}`, { method: 'PUT', body: { see_cvs: false } }, A);
  const files = async () => (await j(`/guest/positions/${pjob.id}`, {}, G)).d.candidates.find((c) => c.id === nadia.id)?.files || [];
  ok('without the CVs grant the guest sees no file', (await files()).length === 0);
  const att0 = (await j(`/careers/clients/${gclient.id}/attachments?job_id=${pjob.id}`, {}, A)).d;
  ok('attachments list carries the share state (nothing shared yet)', Array.isArray(att0) && att0.some((f) => f.applicant_id === nadia.id && f.key === 'cv') && att0.every((f) => !f.shared_at), JSON.stringify(att0.map((f) => [f.applicant_name, f.key, f.shared_at])));
  const shareUrl = `/careers/clients/${gclient.id}/attachments/share`;
  const sh1 = await j(shareUrl, { method: 'POST', body: { applicant_id: nadia.id, keys: ['cv'], shared: true } }, A);
  ok('share one file', sh1.status === 200 && sh1.d.changed === 1 && sh1.d.files === 1, JSON.stringify(sh1.d));
  let gf = await files();
  ok('the guest now sees that file', gf.length === 1 && gf[0].key === 'cv' && !!gf[0].name, JSON.stringify(gf));
  const gdl = await j(`/guest/applicants/${nadia.id}/files/cv`, {}, G);
  ok('and downloads it', gdl.status === 200 && Buffer.isBuffer(gdl.d) && gdl.d.equals(NADIA_CV), `${gdl.status}`);
  ok('the CV route honours the share too', (await j(`/guest/applicants/${nadia.id}/cv`, {}, G)).status === 200);
  ok('sharing again changes nothing', (await j(shareUrl, { method: 'POST', body: { applicant_id: nadia.id, keys: ['cv'], shared: true } }, A)).d.changed === 0);
  ok('an unknown file key is 404', (await j(shareUrl, { method: 'POST', body: { applicant_id: nadia.id, keys: ['nope'], shared: true } }, A)).status === 404);
  ok('an applicant of another client is 404', (await j(shareUrl, { method: 'POST', body: { applicant_id: 999999999, shared: true } }, A)).status === 404);
  const att1 = (await j(`/careers/clients/${gclient.id}/attachments?job_id=${pjob.id}`, {}, A)).d.find((f) => f.applicant_id === nadia.id && f.key === 'cv');
  ok('staff list shows who shared it and when', !!att1?.shared_at && att1.shared_by_name === 'Alice Admin', JSON.stringify(att1));
  ok('stop sharing one file', (await j(shareUrl, { method: 'POST', body: { applicant_id: nadia.id, keys: ['cv'], shared: false } }, A)).d.changed === 1 && (await files()).length === 0 && (await j(`/guest/applicants/${nadia.id}/files/cv`, {}, G)).status === 403);
  const shAll = await j(shareUrl, { method: 'POST', body: { applicant_id: nadia.id, shared: true } }, A);
  ok('share every file of one candidate', shAll.status === 200 && shAll.d.changed >= 1 && (await files()).length === shAll.d.files, JSON.stringify(shAll.d));
  ok('stop sharing every file of the position', (await j(shareUrl, { method: 'POST', body: { job_id: pjob.id, shared: false } }, A)).d.changed >= 1 && (await files()).length === 0);
  const shClient = await j(shareUrl, { method: 'POST', body: { shared: true } }, A);
  const eric = (await j(`/careers/applicants?job_id=${pjob.id}`, {}, A)).d.find((x) => x.email === `eric-${stamp}@example.com`);
  ok('share every file of every candidate of the client', shClient.status === 200 && shClient.d.changed >= 2 && (await files()).length >= 1, JSON.stringify(shClient.d));
  ok('a shared file of a candidate below the visibility stage stays hidden', !!eric && (await j(`/guest/applicants/${eric.id}/files/cv`, {}, G)).status === 404);
  ok('guest list of a position carries the files', (await j('/guest/positions', {}, G)).d.clients[0].positions[0].candidate_count === 1);
  ok('stop sharing everything', (await j(shareUrl, { method: 'POST', body: { shared: false } }, A)).d.changed >= 2 && (await files()).length === 0);
  await j(`/careers/clients/${gclient.id}/guests/${gadd.d.user_id}`, { method: 'PUT', body: { see_cvs: true } }, A);
  ok('the CVs grant alone still lists the CV as a file', (await files()).some((f) => f.key === 'cv'));
}
// ---- talent pool entries shared with the client's guests, file by file
{
  const ericTalent = (await j('/careers/applicants?job_id=talent', {}, A)).d.find((x) => x.email === `eric-${stamp}@example.com`);
  ok('a guest sees no talent pool person before anything is shared', !!ericTalent && (await j('/guest/talent', {}, G)).d.clients.every((c) => c.people.length === 0));
  ok('position applicants are not shared this way', (await j(`/careers/applicants/${aline.id}/share`, { method: 'POST', body: { client_id: gclient.id } }, A)).status === 400);
  ok('sharing with an unknown client is 404', (await j(`/careers/applicants/${ericTalent.id}/share`, { method: 'POST', body: { client_id: 999999 } }, A)).status === 404);
  const sh = await j(`/careers/applicants/${ericTalent.id}/share`, { method: 'POST', body: { client_id: gclient.id, keys: ['cv'] } }, A);
  ok('a talent pool CV is shared with a client', sh.status === 200 && sh.d.changed === 1 && sh.d.files === 1, JSON.stringify(sh.d));
  const gt = (await j('/guest/talent', {}, G)).d.clients.find((c) => c.client_id === gclient.id);
  ok('the guest sees the person with the shared file only', gt?.people.length === 1 && gt.people[0].name === 'Eric Mugisha' && gt.people[0].files.length === 1 && gt.people[0].files[0].key === 'cv', JSON.stringify(gt?.people));
  ok('contact details follow the contacts grant', (gt.people[0].email !== null) === !!(await j('/guest/positions', {}, G)).d.clients.find((c) => c.client_id === gclient.id)?.grants?.see_contacts);
  ok('and downloads it', (await j(`/guest/talent/${ericTalent.id}/files/cv`, {}, G)).status === 200);
  ok('an unshared file is 404 for the guest', (await j(`/guest/talent/${ericTalent.id}/files/nope`, {}, G)).status === 404);
  ok('staff see with whom it is shared', (await j(`/careers/applicants/${ericTalent.id}/shares`, {}, A)).d.clients.some((c) => c.client_id === gclient.id && c.keys.includes('cv') && c.shared_by_name === 'Alice Admin'));
  ok('the talent list counts the clients it is shared with', (await j('/careers/applicants?job_id=talent', {}, A)).d.find((x) => x.id === ericTalent.id)?.shared_clients === 1);
  ok('sharing again changes nothing', (await j(`/careers/applicants/${ericTalent.id}/share`, { method: 'POST', body: { client_id: gclient.id } }, A)).d.changed === 0);
  ok('stop sharing', (await j(`/careers/applicants/${ericTalent.id}/share`, { method: 'POST', body: { client_id: gclient.id, shared: false } }, A)).d.changed === 1 && (await j(`/guest/talent/${ericTalent.id}/files/cv`, {}, G)).status === 404 && (await j('/guest/talent', {}, G)).d.clients.find((c) => c.client_id === gclient.id)?.people.length === 0);
}
ok('extending access moves the expiry', new Date((await j(`/careers/clients/${gclient.id}/guests/${gadd.d.user_id}`, { method: 'PUT', body: { days: 60 } }, A)).d.expires_at) > new Date(gadd.d.expires_at));
const cg = (await j(`/careers/clients/${gclient.id}`, {}, A)).d;
ok('client page lists the guest with grants and expiry; the position shows its visibility stage', cg.guests.length === 1 && cg.guests[0].email === gmail && cg.guests[0].grants.see_cvs === true && !!cg.guests[0].expires_at && cg.positions.find((p) => p.id === pjob.id)?.guest_from_stage_id === interview.id, JSON.stringify(cg.guests));
ok('adding the same email again reuses the account (no second account)', (await j(`/careers/clients/${gclient.id}/guests`, { method: 'POST', body: { email: gmail, days: 1 } }, A)).d.created === false && (await j(`/careers/clients/${gclient.id}`, {}, A)).d.guests.length === 1);
// a guest created in Settings → Users (with an exam shared) is picked from the list and keeps that access
const anyExam = (await j('/exams', {}, A)).d.find((x) => x.id);
const ug = await j('/users', { method: 'POST', body: { name: 'Olivier Observer', email: `olivier-${stamp}@client.example.com`, role: 'guest', guest_hours: 48, guest_exam_ids: anyExam ? [anyExam.id] : [] } }, A);
ok('guest account created from Settings → Users', ug.status === 201 && !!ug.d.temp_password, JSON.stringify(ug.d));
const avail = (await j(`/careers/clients/${gclient.id}/guests/available`, {}, A)).d;
ok('the picker lists that account with its exam count, not the guest already on the client', avail.some((u) => u.id === ug.d.id && u.exam_count === (anyExam ? 1 : 0)) && !avail.some((u) => u.email === gmail), JSON.stringify(avail.map((u) => [u.email, u.exam_count])));
const link = await j(`/careers/clients/${gclient.id}/guests`, { method: 'POST', body: { user_id: ug.d.id, days: 10, see_cvs: true } }, A);
ok('picked account is linked at once (no new account) with its grants', link.status === 200 && link.d.created === false && link.d.user_id === ug.d.id && link.d.grants.see_cvs === true && (await j(`/careers/clients/${gclient.id}`, {}, A)).d.guests.some((g) => g.user_id === ug.d.id), JSON.stringify(link.d));
ok('once linked, it leaves the picker', !(await j(`/careers/clients/${gclient.id}/guests/available`, {}, A)).d.some((u) => u.id === ug.d.id));
let O = (await login(`olivier-${stamp}@client.example.com`, ug.d.temp_password)).token;
await j('/auth/change-password', { method: 'POST', body: { current_password: ug.d.temp_password, new_password: `Olivier-${stamp}-Pass1` } }, O);
O = (await login(`olivier-${stamp}@client.example.com`, `Olivier-${stamp}-Pass1`)).token;
const oex = (await j('/guest/exams', {}, O)).d;
ok('that guest keeps its exam access and now also follows the client', (!anyExam || oex.exams.some((x) => x.id === anyExam.id)) && (await j('/guest/positions', {}, O)).d.clients.some((x) => x.client_id === gclient.id && x.grants.see_cvs === true), JSON.stringify({ exams: oex.exams?.length }));
ok('unknown user id refused', (await j(`/careers/clients/${gclient.id}/guests`, { method: 'POST', body: { user_id: 999999 } }, A)).status === 404);
ok('a staff email cannot become a client guest', (await j(`/careers/clients/${gclient.id}/guests`, { method: 'POST', body: { email: 'assessor@exam.local' } }, A)).status === 409);
ok('detached guest no longer sees the client nor the position', (await j(`/careers/clients/${gclient.id}/guests/${gadd.d.user_id}`, { method: 'DELETE' }, A)).status === 200 && (await j('/guest/positions', {}, G)).d.clients.length === 0 && (await j(`/guest/positions/${pjob.id}`, {}, G)).status === 404);

// ---- client files
const cf = await j(`/careers/clients/${gclient.id}/files`, { method: 'POST', body: { name: 'contract.pdf', data: 'data:application/pdf;base64,' + PDF.toString('base64'), label: 'Contract' } }, A);
ok('a file is attached to the client', cf.status === 201 && cf.d.name === 'contract.pdf' && cf.d.ext === 'pdf', JSON.stringify(cf.d));
ok('an unsupported file type is refused', (await j(`/careers/clients/${gclient.id}/files`, { method: 'POST', body: { name: 'x.exe', data: 'data:application/octet-stream;base64,' + Buffer.from('MZ not a document').toString('base64') } }, A)).status === 400);
const cfl = (await j(`/careers/clients/${gclient.id}/files`, {}, AS)).d;
ok('client files are listed with their uploader', cfl.length === 1 && cfl[0].uploaded_by_name === 'Alice Admin' && cfl[0].label === 'Contract', JSON.stringify(cfl));
const cfd = await j(`/careers/clients/${gclient.id}/files/${cf.d.id}`, {}, AS);
ok('a client file downloads with its bytes', cfd.status === 200 && Buffer.isBuffer(cfd.d) && cfd.d.equals(PDF));
ok('a client file can be removed', (await j(`/careers/clients/${gclient.id}/files/${cf.d.id}`, { method: 'DELETE' }, A)).status === 200 && (await j(`/careers/clients/${gclient.id}/files`, {}, A)).d.length === 0);
// ---- AI screening and emails to applicants
ok('board cards and list rows carry the AI score fields', 'ai_score' in board1.stages.find((s) => s.kind === 'rejected').candidates[0] && 'ai_status' in (await j(`/careers/applicants?job_id=${pjob.id}`, {}, A)).d[0]);
const scr = await j(`/careers/applicants/${nadia.id}/screen`, { method: 'POST' }, AS);
if (scr.status === 403 || scr.status === 503) out.push(`SKIP careers AI screening (AI not enabled/funded: ${scr.d?.error})`);
else if (scr.status === 422 || (scr.status === 502 && /Could not reach/.test(scr.d?.error || ''))) out.push(`SKIP careers AI screening (${scr.d?.error})`);
else {
  ok('AI screening returns a 0..100 score with the basics, strengths and gaps', scr.status === 200 && scr.d.ai_score >= 0 && scr.d.ai_score <= 100 && scr.d.ai_review?.basics && Array.isArray(scr.d.ai_review.strengths), JSON.stringify(scr.d).slice(0, 300));
  const after = (await j(`/careers/applicants/${nadia.id}`, {}, A)).d;
  ok('the score and review are stored on the applicant and shown on the board', after.ai_score === scr.d.ai_score && after.ai_status === 'done' && after.ai_review?.summary && (await j(`/careers/jobs/${pjob.id}/board`, {}, A)).d.stages.find((s) => s.kind === 'hired').candidates[0].ai_score === scr.d.ai_score);
}
ok('an email needs a subject and a message', (await j(`/careers/applicants/${nadia.id}/email`, { method: 'POST', body: { subject: '', body: 'x' } }, A)).status === 400);
const em = await j(`/careers/applicants/${nadia.id}/email`, { method: 'POST', body: { subject: `Interview invitation ${stamp}`, body: 'Hello Nadia,\n\nWe would like to meet you next week.' } }, AS);
ok('granted assessor emails the applicant; it lands in the outbox', em.status === 200 && em.d.to === `nadia-${stamp}@example.com` && (await j(`/careers/applicants/${nadia.id}`, {}, A)).d.emails.some((m) => m.subject === `Interview invitation ${stamp}`), JSON.stringify(em.d));
ok('removing an applicant stays admin-only', (await j(`/careers/applicants/${nadia.id}`, { method: 'DELETE' }, AS)).status === 403);
// ---- switch off again: public links stop, staff locked out
await j(`/super/companies/${companyId}/careers`, { method: 'POST', body: { enabled: false } }, S);
ok('with the add-on off the public link is 404', (await j(`/careers/public/${slug}/jobs`)).status === 404);
await j(`/users/${assessor.id}/permissions`, { method: 'PUT', body: { permissions: { ...(assessor.permissions || {}), manage_careers: false } } }, A);
