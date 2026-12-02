// e2e: psychometric assessment module (toggle, authoring, invite, answer, score, report, notices)
const B = (process.env.API_URL || 'http://localhost:4330') + '/api';
let out = [];
const ok = (n, c, x = '') => { out.push(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); if (!c) process.exitCode = 1; };
const j = async (path, opts = {}, token) => {
  const r = await fetch(B + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let d = null; const ct = r.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await r.json(); } catch {} } else d = await r.arrayBuffer();
  return { status: r.status, d, ct };
};
const login = async (email, password) => (await j('/auth/login', { method: 'POST', body: { email, password } })).d;

const S = (await login('super@signhire.local', 'super123')).token;
const A = (await login('admin@exam.local', 'admin123')).token;
const AS = (await login('assessor@exam.local', 'assess123')).token;
const C1 = (await login('candidate1@exam.local', 'cand1234')).token;

// ---- toggle ----
const companies = (await j('/super/companies', {}, S)).d;
const cid = companies[0].id;
await j(`/super/companies/${cid}/psychometric`, { method: 'POST', body: { enabled: false } }, S);
let st = await j('/psychometric/status', {}, A);
ok('status off by default', st.status === 200 && st.d.enabled === false, JSON.stringify(st.d));
let gated = await j('/psychometric/tests', {}, A);
ok('routes gated when off (403)', gated.status === 403);
const tg = await j(`/super/companies/${cid}/psychometric`, { method: 'POST', body: { enabled: true } }, S);
ok('superadmin toggle on', tg.status === 200);
st = await j('/psychometric/status', {}, A);
ok('status on after toggle', st.d.enabled === true);

// ---- organisations use the platform's assessments unless the owner allows their own
await j(`/super/companies/${cid}/psychometric-own`, { method: 'POST', body: { enabled: false } }, S);
const refused = await j('/psychometric/tests', { method: 'POST', body: { title: 'Our own test' } }, A);
ok('an organisation cannot create its own assessment', refused.status === 403 && /provided by the platform/.test(refused.d.error) && (await j('/psychometric/status', {}, A)).d.can_create === false, refused.d);
ok('only the superadmin can allow it', (await j(`/super/companies/${cid}/psychometric-own`, { method: 'POST', body: { enabled: true } }, A)).status === 403 && (await j(`/super/companies/${cid}/psychometric-own`, { method: 'POST', body: { enabled: true } }, S)).status === 200 && (await j('/psychometric/status', {}, A)).d.can_create === true && (await j('/psychometric/status', {}, S)).d.can_create === true);

// ---- authoring (admin only) ----
const asCreate = await j('/psychometric/tests', { method: 'POST', body: { title: 'X' } }, AS);
ok('assessor cannot create tests', asCreate.status === 403);
const created = await j('/psychometric/tests', { method: 'POST', body: { title: 'Work Style Inventory', intro: 'Answer honestly.', scale_points: 5 } }, A);
ok('admin creates test', created.status === 201 && created.d.id, JSON.stringify(created.d));
const tid = created.d.id;
const tpl = await j('/psychometric/tests/template', {}, A);
ok('template downloads as csv', tpl.status === 200 && tpl.ct.includes('csv'));
const tplText = Buffer.from(tpl.d).toString('utf8');
const up = await j(`/psychometric/tests/${tid}/upload`, { method: 'POST', body: { name: 'items.csv', text: tplText } }, A);
ok('csv upload imports template', up.status === 200 && up.d.dimensions === 2 && up.d.items === 4, JSON.stringify(up.d));
let test = (await j(`/psychometric/tests/${tid}`, {}, A)).d;
ok('test detail has dimensions with items', test.dimensions.length === 2 && test.dimensions[0].items.length === 2);
ok('scale labels defaulted (5)', Array.isArray(test.scale_labels) && test.scale_labels.length === 5, JSON.stringify(test.scale_labels));
const reverseItem = test.dimensions[0].items.find((i) => i.reverse);
ok('reverse flag imported', !!reverseItem);
// manual add
const dimAdd = await j(`/psychometric/tests/${tid}/dimensions`, { method: 'POST', body: { name: 'Drive', description: 'Energy and ambition' } }, A);
ok('add dimension', dimAdd.status === 201);
const itemAdd = await j(`/psychometric/tests/${tid}/items`, { method: 'POST', body: { dimension_id: dimAdd.d.id, prompt: 'I set myself demanding goals', reverse: false } }, A);
ok('add item', itemAdd.status === 201);
const badUpload = await j(`/psychometric/tests/${tid}/upload`, { method: 'POST', body: { name: 'x.csv', text: 'foo,bar\n1,2', replace: false } }, A);
ok('upload without required columns rejected', badUpload.status === 400, badUpload.d?.error);

// ---- invite requires published ----
const earlyInvite = await j(`/psychometric/tests/${tid}/invite`, { method: 'POST', body: { candidate_ids: [1] } }, A);
ok('invite blocked while draft', earlyInvite.status === 400);
const pub = await j(`/psychometric/tests/${tid}`, { method: 'PUT', body: { status: 'published' } }, A);
ok('publish', pub.status === 200);
const users = (await j('/users', {}, A)).d;
const cand1 = users.find((u) => u.email === 'candidate1@exam.local');
const cand2 = users.find((u) => u.email === 'candidate2@exam.local');
const inv = await j(`/psychometric/tests/${tid}/invite`, { method: 'POST', body: { candidate_ids: [cand1.id, cand2.id] } }, AS);
ok('assessor invites two candidates', inv.status === 201 && inv.d.invited === 2, JSON.stringify(inv.d));
const inv2 = await j(`/psychometric/tests/${tid}/invite`, { method: 'POST', body: { candidate_ids: [cand1.id] } }, AS);
ok('duplicate invite skipped', inv2.d.invited === 0 && inv2.d.skipped === 1);
const invites = (await j(`/psychometric/tests/${tid}/invites`, {}, AS)).d;
ok('invites listed', invites.length === 2 && invites.every((v) => v.status === 'sent'));

// ---- candidate side ----
const cst = await j('/psychometric/status', {}, C1);
ok('candidate status shows pending', cst.d.enabled && cst.d.pending >= 1, JSON.stringify(cst.d));
const my = (await j('/psychometric/my', {}, C1)).d;
const mine = my.find((m) => m.title === 'Work Style Inventory');
ok('candidate sees invite', !!mine && mine.item_count === 5, JSON.stringify(my));
const inviteId = mine.id;
const q = (await j(`/psychometric/my/${inviteId}`, {}, C1)).d;
ok('questionnaire hides dimensions/reverse', q.items.length === 5 && !('dimension_id' in q.items[0]) && !('reverse' in q.items[0]));
const staffLocked = await j(`/psychometric/tests/${tid}/items`, { method: 'POST', body: { dimension_id: dimAdd.d.id, prompt: 'late item' } }, A);
ok('structure locked once a candidate started', staffLocked.status === 409, staffLocked.d?.error);
const badVal = await j(`/psychometric/my/${inviteId}/answer/${q.items[0].id}`, { method: 'PUT', body: { value: 9 } }, C1);
ok('out-of-scale answer rejected', badVal.status === 400);
const early = await j(`/psychometric/my/${inviteId}/submit`, { method: 'POST' }, C1);
ok('submit blocked until all answered', early.status === 400 && early.d.missing === 5, JSON.stringify(early.d));
// Answer: Emotional stability items → agree(4) on normal, disagree(2) on reverse (→ both adjusted 4)
// Team orientation → strongly agree(5) normal, strongly disagree(1) reverse (→ both adjusted 5)
// Drive → 3
const detail = (await j(`/psychometric/tests/${tid}`, {}, A)).d;
const planned = {};
for (const d of detail.dimensions) for (const it of d.items) {
  if (d.name === 'Emotional stability') planned[it.id] = it.reverse ? 2 : 4;
  else if (d.name === 'Team orientation') planned[it.id] = it.reverse ? 1 : 5;
  else planned[it.id] = 3;
}
for (const it of q.items) {
  const r = await j(`/psychometric/my/${inviteId}/answer/${it.id}`, { method: 'PUT', body: { value: planned[it.id] } }, C1);
  if (r.status !== 200) ok(`answer item ${it.id}`, false, JSON.stringify(r.d));
}
const q2 = (await j(`/psychometric/my/${inviteId}`, {}, C1)).d;
ok('answers autosaved and reloaded', Object.keys(q2.responses).length === 5);
const sub = await j(`/psychometric/my/${inviteId}/submit`, { method: 'POST' }, C1);
ok('submit ok', sub.status === 200, JSON.stringify(sub.d));
const again = await j(`/psychometric/my/${inviteId}`, {}, C1);
ok('questionnaire closed after submit', again.status === 409);

// ---- report ----
const rep = await j(`/psychometric/invites/${inviteId}/report`, {}, AS);
ok('assessor reads report', rep.status === 200, JSON.stringify(rep.d).slice(0, 200));
const byName = Object.fromEntries((rep.d.dimensions || []).map((d) => [d.name, d]));
ok('Emotional stability = raw 4 → 7.8/10 high (75%)', byName['Emotional stability']?.score10 === 7.8 && byName['Emotional stability']?.pct === 75 && byName['Emotional stability']?.band === 'high', JSON.stringify(byName['Emotional stability']));
ok('Team orientation = raw 5 → 10/10 high', byName['Team orientation']?.score10 === 10 && byName['Team orientation']?.band === 'high');
ok('Drive = raw 3 (neutral) → 5.5/10 moderate (50%)', byName['Drive']?.score10 === 5.5 && byName['Drive']?.pct === 50 && byName['Drive']?.band === 'moderate', JSON.stringify(byName['Drive']));
ok('report uses participant key + indicators', !!rep.d.participant?.name && rep.d.indicators?.highest?.[0]?.name === 'Team orientation' && rep.d.indicators?.lowest?.[0]?.name === 'Drive' && rep.d.indicators?.clusters?.length === 3, JSON.stringify(rep.d.indicators));
ok('average indicator', rep.d.indicators?.average === 7.8, String(rep.d.indicators?.average));
// participant access to own report: off by default, staff toggle, notes stay private
ok('participant report hidden by default', (await j(`/psychometric/my/${inviteId}/report`, {}, C1)).status === 403);
ok('assessor enables participant report', (await j(`/psychometric/invites/${inviteId}/share`, { method: 'POST', body: { enabled: true } }, AS)).status === 200);
ok('assessor saves comments', (await j(`/psychometric/invites/${inviteId}/notes`, { method: 'PUT', body: { notes: 'Strong fit for the team lead role.' } }, AS)).status === 200);
const mineRep = await j(`/psychometric/my/${inviteId}/report`, {}, C1);
ok('participant reads own report once shared', mineRep.status === 200 && mineRep.d.dimensions?.length === 3, String(mineRep.status));
ok('participant never sees assessor comments', mineRep.d.notes === undefined);
ok('staff sees comments + share flag', (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).d.notes === 'Strong fit for the team lead role.' && (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).d.share_report === true);
ok('my list carries share flag', (await j('/psychometric/my', {}, C1)).d.find((m) => m.id === inviteId)?.share_report === 1);
ok('invites list carries share flag', (await j(`/psychometric/tests/${tid}/invites`, {}, AS)).d.find((v) => v.id === inviteId)?.share_report === 1);
ok('share can be disabled', (await j(`/psychometric/invites/${inviteId}/share`, { method: 'POST', body: { enabled: false } }, A)).status === 200 && (await j(`/psychometric/my/${inviteId}/report`, {}, C1)).status === 403);
ok('candidate cannot read report', (await j(`/psychometric/invites/${inviteId}/report`, {}, C1)).status === 403);
const pdf = await j(`/psychometric/invites/${inviteId}/report.pdf`, {}, A);
ok('pdf export (multi-page with radar)', pdf.status === 200 && pdf.ct.includes('pdf') && Buffer.from(pdf.d).slice(0, 4).toString() === '%PDF' && pdf.d.byteLength > 8000, `${pdf.status} ${pdf.ct} ${pdf.d.byteLength}b`);
// narrative: wait up to 90s for AI (if enabled) else 'skipped'
let final = rep.d.narrative_status;
for (let i = 0; i < 45 && final === 'pending'; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  final = (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).d.narrative_status;
}
const rep2 = (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).d;
ok(`narrative finished (${final})`, ['ready', 'skipped'].includes(final));
if (final === 'ready') {
  ok('overall narrative present, no dashes', !!rep2.overall && !/[—–]/.test(rep2.overall + Object.values(rep2.dimensions.map((d) => d.interpretation || '')).join('')), (rep2.overall || '').slice(0, 120));
  ok('per-dimension interpretation present', rep2.dimensions.every((d) => d.interpretation));
}
// notices reach the inviter (assessor) and admin
const nA = (await j('/company/notifications', {}, A)).d;
const nAS = (await j('/company/notifications', {}, AS)).d;
const noticeA = nA.find((n) => String(n.id).startsWith('n') && n.subject.includes('Assessment submitted'));
const noticeAS = nAS.find((n) => String(n.id).startsWith('n') && n.subject.includes('Assessment submitted'));
ok('admin got bell notice with link', !!noticeA && noticeA.link === `/psychometric/report/${inviteId}`, JSON.stringify(noticeA));
ok('inviting assessor got bell notice', !!noticeAS);
const rd = await j('/company/notifications/read', { method: 'POST', body: { ids: [noticeAS.id] } }, AS);
const nAS2 = (await j('/company/notifications', {}, AS)).d;
ok('assessor notice marked read', rd.status === 200 && nAS2.find((n) => n.id === noticeAS.id)?.is_read === true);
const outbox = (await j('/company/outbox', {}, A)).d;
ok('invite + submission emails in outbox', outbox.some((m) => m.subject.startsWith('Assessment invitation')) && outbox.some((m) => m.subject.startsWith('Assessment submitted')));

// ---- lists / cleanup ----
const list = (await j('/psychometric/tests', {}, AS)).d;
const row = list.find((t) => t.id === tid);
ok('list counts', row && row.item_count === 5 && row.invite_count === 2 && row.submitted_count === 1, JSON.stringify(row));
const delAs = await j(`/psychometric/invites/${inviteId}`, { method: 'DELETE' }, AS);
ok('assessor cannot delete submitted invite', delAs.status === 403);
const delT = await j(`/psychometric/tests/${tid}`, { method: 'DELETE' }, A);
ok('admin deletes test (soft)', delT.status === 200);
ok('report hidden after delete', (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).status === 404);
ok('deleted assessment hidden from candidate', !(await j('/psychometric/my', {}, C1)).d.some((m) => m.id === inviteId));
const delA = (await j('/super/deleted', {}, S)).d.find((x) => x.type === 'assessment' && x.id === tid);
ok('superadmin sees assessment in Deleted', !!delA && delA.deleted_by_role === 'admin', JSON.stringify(delA));
ok('superadmin restores assessment', (await j('/super/restore', { method: 'POST', body: { type: 'assessment', id: tid } }, S)).status === 200);
ok('report back after restore', (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).status === 200);
await j(`/psychometric/tests/${tid}`, { method: 'DELETE' }, A);
ok('superadmin purges assessment', (await j('/super/purge', { method: 'POST', body: { type: 'assessment', id: tid } }, S)).status === 200);
ok('report gone after purge', (await j(`/psychometric/invites/${inviteId}/report`, {}, A)).status === 404);

// ---- standard instruments and norms (superadmin-owned, frozen, normed) ----
const std = await j('/psychometric/tests', { method: 'POST', body: { title: 'Work Style Standard', intro: 'Standard instrument.', scale_points: 5 } }, S);
ok('superadmin creates a standard instrument', std.status === 201, JSON.stringify(std.d));
const sid = std.d.id;
const sdim = (await j(`/psychometric/tests/${sid}/dimensions`, { method: 'POST', body: { name: 'Resilience', cluster: 'Work style' } }, S)).d;
await j(`/psychometric/tests/${sid}/items`, { method: 'POST', body: { dimension_id: sdim.id, prompt: 'I recover quickly from setbacks.' } }, S);
await j(`/psychometric/tests/${sid}/items`, { method: 'POST', body: { dimension_id: sdim.id, prompt: 'Pressure makes me lose focus.', reverse: true } }, S);
const grp = await j(`/psychometric/tests/${sid}/norm-groups`, { method: 'POST', body: { name: 'Graduate applicants' } }, S);
ok('superadmin adds a norm group', grp.status === 201);
ok('draft standard instrument hidden from companies', !(await j('/psychometric/tests', {}, A)).d.some((x) => x.id === sid));
const pubS = await j(`/psychometric/tests/${sid}`, { method: 'PUT', body: { status: 'published' } }, S);
const sdet = (await j(`/psychometric/tests/${sid}`, {}, S)).d;
ok('publishing freezes the standard instrument', pubS.status === 200 && !!sdet.locked_at && sdet.locked === true && sdet.version === 1, JSON.stringify({ locked_at: sdet.locked_at, locked: sdet.locked }));
ok('superadmin cannot edit a frozen version', (await j(`/psychometric/tests/${sid}/items`, { method: 'POST', body: { dimension_id: sdim.id, prompt: 'late' } }, S)).status === 409);
ok('frozen version cannot go back to draft', (await j(`/psychometric/tests/${sid}`, { method: 'PUT', body: { status: 'draft' } }, S)).status === 409);
const aList = (await j('/psychometric/tests', {}, A)).d;
ok('published standard instrument visible to the company, flagged', aList.some((x) => x.id === sid && x.is_standard === true));
const aDet = (await j(`/psychometric/tests/${sid}`, {}, A)).d;
ok('company sees it read-only with its norm groups, and nothing of how it is built', aDet.can_edit === false && aDet.norm_groups.length === 1 && aDet.dimensions.length === 0 && aDet.content_hidden === true);
ok('company cannot edit a standard instrument', (await j(`/psychometric/tests/${sid}/items`, { method: 'POST', body: { dimension_id: sdim.id, prompt: 'x' } }, A)).status === 403);
ok('invite without a norm group is refused', (await j(`/psychometric/tests/${sid}/invite`, { method: 'POST', body: { candidate_ids: [cand1.id] } }, A)).status === 400);
const sInv = await j(`/psychometric/tests/${sid}/invite`, { method: 'POST', body: { candidate_ids: [cand1.id], norm_group_id: grp.d.id } }, A);
ok('invite with norm group', sInv.status === 201 && sInv.d.invited === 1, JSON.stringify(sInv.d));
ok('superadmin cannot invite', (await j(`/psychometric/tests/${sid}/invite`, { method: 'POST', body: { candidate_ids: [cand2.id], norm_group_id: grp.d.id } }, S)).status === 403);
const sMine = (await j('/psychometric/my', {}, C1)).d.find((m) => m.title === 'Work Style Standard');
const sq = (await j(`/psychometric/my/${sMine.id}`, {}, C1)).d;
for (const it of sq.items) await j(`/psychometric/my/${sMine.id}/answer/${it.id}`, { method: 'PUT', body: { value: it.prompt.startsWith('Pressure') ? 2 : 4 } }, C1);
ok('candidate submits the standard instrument', (await j(`/psychometric/my/${sMine.id}/submit`, { method: 'POST' }, C1)).status === 200);
const sInvites = (await j(`/psychometric/tests/${sid}/invites`, {}, A)).d;
ok('company invites list carries the norm group', sInvites.length === 1 && sInvites[0].norm_group === 'Graduate applicants');
ok('superadmin sees participants of every company with the company name', (await j(`/psychometric/tests/${sid}/invites`, {}, S)).d[0].company === 'Acme Assessments Ltd');
const repBefore = (await j(`/psychometric/invites/${sMine.id}/report`, {}, S)).d;
ok('report has no norm before activation', repBefore.norm === null && repBefore.dimensions[0].percentile === null && repBefore.test.is_standard === true);
const groupsS = (await j(`/psychometric/tests/${sid}/norm-groups`, {}, S)).d;
ok('norm group counts submissions', groupsS[0].submitted === 1 && groupsS[0].active === false);
const comp = await j(`/psychometric/tests/${sid}/norm-groups/${grp.d.id}/compute`, { method: 'POST' }, S);
ok('norm computed', comp.status === 200 && comp.d.n === 1, JSON.stringify(comp.d));
const norms = (await j(`/psychometric/tests/${sid}/norms`, {}, S)).d;
ok('norm table: one dimension, n 1, mean 7.8', norms.length === 1 && norms[0].n === 1 && norms[0].mean === 7.8 && norms[0].dist['7.8'] === 1, JSON.stringify(norms));
const actNo = await j(`/psychometric/tests/${sid}/norm-groups/${grp.d.id}`, { method: 'PUT', body: { active: true } }, S);
ok('activation below the minimum sample is refused', actNo.status === 409 && actNo.d.min_n >= 1, JSON.stringify(actNo.d));
ok('activation forced as provisional', (await j(`/psychometric/tests/${sid}/norm-groups/${grp.d.id}`, { method: 'PUT', body: { active: true, force: true } }, S)).status === 200);
const repAfter = (await j(`/psychometric/invites/${sMine.id}/report`, {}, S)).d;
ok('report normed: percentile 50, sten 5, provisional group', repAfter.norm?.provisional === true && repAfter.norm?.n === 1 && repAfter.dimensions[0].percentile === 50 && repAfter.dimensions[0].sten === 5 && repAfter.dimensions[0].band === 'moderate', JSON.stringify({ norm: repAfter.norm, d: repAfter.dimensions[0] }));
ok('superadmin can read the report', (await j(`/psychometric/invites/${sMine.id}/report`, {}, S)).status === 200);
const pdfS = await j(`/psychometric/invites/${sMine.id}/report.pdf`, {}, S);
ok('normed pdf exports', pdfS.status === 200 && pdfS.ct.includes('pdf'));
// ---- an organisation gets the summary only of a platform assessment
const lim = (await j(`/psychometric/invites/${sMine.id}/report`, {}, A)).d;
ok('the organisation reads a summary: the average, the general profile and its comments, nothing per dimension', lim.limited === true && lim.dimensions.length === 0 && lim.indicators.average === repAfter.indicators.average && lim.indicators.highest.length === 0
  && lim.indicators.lowest.length === 0 && lim.indicators.clusters.length === 0 && lim.norm === null && lim.items === null && lim.test.version === null && 'overall' in lim && 'notes' in lim && lim.participant.email === repAfter.participant.email
  && !JSON.stringify(lim).includes(repAfter.dimensions[0].name), JSON.stringify(lim).slice(0, 300));
ok('the platform owner still reads the full report', repAfter.limited === undefined && repAfter.dimensions.length === 1 && repAfter.indicators.highest.length === 1);
ok('the organisation can still keep its comments', (await j(`/psychometric/invites/${sMine.id}/notes`, { method: 'PUT', body: { notes: 'Good fit' } }, A)).status === 200 && (await j(`/psychometric/invites/${sMine.id}/report`, {}, A)).d.notes === 'Good fit');
const pdfLim = await j(`/psychometric/invites/${sMine.id}/report.pdf`, {}, A);
ok('its PDF is the summary too: much shorter than the full one', pdfLim.status === 200 && pdfLim.ct.includes('pdf') && pdfLim.d.byteLength > 800 && pdfLim.d.byteLength < pdfS.d.byteLength, `${pdfLim.d.byteLength} vs ${pdfS.d.byteLength}`);
await j(`/psychometric/invites/${sMine.id}/share`, { method: 'POST', body: { enabled: true } }, A);
const shared = await j(`/psychometric/my/${sMine.id}/report`, {}, (await login('candidate1@exam.local', 'cand1234')).token);
ok('a participant given their report gets the same summary, not the detail', shared.status === 404 || (shared.status === 200 && shared.d.limited === true && shared.d.dimensions.length === 0 && shared.d.notes === undefined), JSON.stringify(shared.d).slice(0, 200));
ok('norm group in use cannot be deleted', (await j(`/psychometric/tests/${sid}/norm-groups/${grp.d.id}`, { method: 'DELETE' }, S)).status === 409);
const v2 = await j(`/psychometric/tests/${sid}/new-version`, { method: 'POST' }, S);
const v2det = (await j(`/psychometric/tests/${v2.d.id}`, {}, S)).d;
ok('new version is an editable draft copy with the norm groups', v2.status === 201 && v2.d.version === 2 && v2det.status === 'draft' && v2det.locked === false && v2det.dimensions[0].items.length === 2 && v2det.norm_groups.length === 1, JSON.stringify({ v: v2.d, status: v2det.status }));
ok('v2 accepts edits', (await j(`/psychometric/tests/${v2.d.id}/items`, { method: 'POST', body: { dimension_id: v2det.dimensions[0].id, prompt: 'I stay calm under deadlines.' } }, S)).status === 201);
for (const id of [sid, v2.d.id]) { await j(`/psychometric/tests/${id}`, { method: 'DELETE' }, S); await j('/super/purge', { method: 'POST', body: { type: 'assessment', id } }, S); }
ok('standard instruments removed', !(await j('/psychometric/tests', {}, S)).d.some((x) => x.id === sid || x.id === v2.d.id));

// ---- ready-made templates to start an assessment from
{
  const list = await j('/psychometric/templates', {}, S);
  const ws = list.d.find((x) => x.key === 'work_style');
  ok('the platform owner is offered ready-made templates', list.status === 200 && list.d.length >= 5 && !!ws && ws.dimensions === 6 && ws.statements === 36 && ws.dimension_names.length === 6 && list.d.every((x) => x.name && x.description && x.statements >= 20));
  ok('only whoever may create an assessment sees them', (await j('/psychometric/templates', {}, AS)).status === 403);
  const made = await j('/psychometric/tests', { method: 'POST', body: { title: 'Template Check', template: 'work_style' } }, S);
  const det = (await j(`/psychometric/tests/${made.d.id}`, {}, S)).d;
  const items = det.dimensions.flatMap((d) => d.items);
  ok('starting from a template copies its dimensions and statements into a draft', made.status === 201 && made.d.statements === 36 && det.status === 'draft' && det.dimensions.length === 6 && items.length === 36
    && det.dimensions[0].name === 'Organisation and reliability' && det.dimensions[0].cluster === 'Getting things done' && !!det.dimensions[0].description && /There are no right or wrong answers/.test(det.intro));
  ok('reversed statements are marked, and the order is kept', items.filter((i) => i.reverse).length === 12 && items[0].prompt === 'I plan my work before I start it.' && det.dimensions.every((d) => d.items.some((i) => i.reverse)));
  const first = det.dimensions[0].items[0];
  ok('the copy is the organisation\'s own to edit', (await j(`/psychometric/tests/${made.d.id}/items/${first.id}`, { method: 'PUT', body: { prompt: 'I plan my day before I start it.', reverse: false } }, S)).status === 200
    && (await j(`/psychometric/tests/${made.d.id}`, { method: 'PUT', body: { status: 'published' } }, S)).status === 200);
  const own = await j('/psychometric/tests', { method: 'POST', body: { title: 'With my intro', intro: 'My own words', template: 'integrity' } }, S);
  ok('an introduction typed by the person is kept', (await j(`/psychometric/tests/${own.d.id}`, {}, S)).d.intro === 'My own words' && own.d.statements === 20);
  ok('an unknown template is refused, and a blank assessment still starts empty', (await j('/psychometric/tests', { method: 'POST', body: { title: 'X', template: 'nope' } }, S)).status === 400
    && (await j('/psychometric/tests', { method: 'POST', body: { title: 'X', template: '__proto__' } }, S)).status === 400);
  const blank = await j('/psychometric/tests', { method: 'POST', body: { title: 'Blank Check' } }, S);
  ok('a blank one has no content', blank.d.statements === 0 && (await j(`/psychometric/tests/${blank.d.id}`, {}, S)).d.dimensions.length === 0);
  for (const id of [made.d.id, own.d.id, blank.d.id]) { await j(`/psychometric/tests/${id}`, { method: 'DELETE' }, S); }
}

console.log(out.join('\n'));
