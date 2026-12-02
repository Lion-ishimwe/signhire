// Careers → Clients: the employers you recruit for. One client has many
// positions; the client record keeps its description, website, industry,
// location, address, contacts, owner and creator. Mounted at /api/careers/clients.
import { Router } from 'express';
import { pool } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth } from '../auth.js';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { sendMail, APP_URL, L } from '../mailer.js';
import { decodeFile, sniffDoc, saveUpload, uploadPath, deleteUpload, MAX_CV_BYTES, MIME } from '../uploads.js';
import { staff, adminOnly, str, img, ensureDefaultClient, hiringMode } from '../careers/access.js';
import { clientGuests, grantPatch, grantsOf, GRANTS, scopePatch } from '../careers/guests.js';

const router = Router();
router.use(requireAuth, staff);

const STAGES = ['prospect', 'active', 'inactive'];
const CLIENT_COLS = `c.id, c.name, c.logo, c.description, c.website, c.industry, c.location, c.address, c.stage, c.is_default, c.owner_id, c.created_by, c.created_at, c.updated_at,
  o.name AS owner_name, cr.name AS created_by_name,
  (SELECT COUNT(*) FROM jobs j WHERE j.client_id = c.id AND j.deleted_at IS NULL) AS position_count,
  (SELECT COUNT(*) FROM jobs j WHERE j.client_id = c.id AND j.deleted_at IS NULL AND j.status = 'published') AS open_count,
  (SELECT COUNT(*) FROM client_contacts k WHERE k.client_id = c.id) AS contact_count,
  (SELECT COUNT(*) FROM applicants a JOIN jobs j ON j.id = a.job_id WHERE j.client_id = c.id) AS applicant_count`;
const FROM = 'FROM clients c LEFT JOIN users o ON o.id = c.owner_id LEFT JOIN users cr ON cr.id = c.created_by';

function clientBody(b, cur = {}) {
  const website = str(b.website ?? cur.website, 300);
  return {
    name: str(b.name ?? cur.name, 150),
    description: str(b.description ?? cur.description, 5000),
    website: website && !/^https?:\/\//i.test(website) ? `https://${website}` : website,
    industry: str(b.industry ?? cur.industry, 100),
    location: str(b.location ?? cur.location, 150),
    address: str(b.address ?? cur.address, 300),
    stage: STAGES.includes(b.stage) ? b.stage : (cur.stage || 'active'),
    logo: b.logo === null ? null : b.logo === undefined ? (cur.logo ?? null) : img(b.logo),
    owner_id: b.owner_id === undefined ? (cur.owner_id ?? null) : (b.owner_id ? Number(b.owner_id) : null),
  };
}

async function loadClient(req, res) {
  const [[c]] = await pool.query(`SELECT ${CLIENT_COLS} ${FROM} WHERE c.id = ? AND c.company_id = ? AND c.deleted_at IS NULL`, [req.params.id, req.user.company_id]);
  if (!c) res.status(404).json({ error: 'Client not found' });
  return c;
}

router.get('/', async (req, res) => {
  await ensureDefaultClient(req.user.company_id);
  const [rows] = await pool.query(`SELECT ${CLIENT_COLS} ${FROM} WHERE c.company_id = ? AND c.deleted_at IS NULL ORDER BY c.is_default DESC, c.name`, [req.user.company_id]);
  res.json(rows);
});

router.post('/', async (req, res) => {
  if ((await hiringMode(req.user.company_id)) === 'own') return res.status(403).json({ error: 'Your organisation hires for itself, so it has no clients. Contact Signhire to recruit for clients.' });
  const b = clientBody(req.body || {});
  if (b.name.length < 2) return res.status(400).json({ error: 'Client name is required' });
  if (b.owner_id) {
    const [[o]] = await pool.query("SELECT id FROM users WHERE id = ? AND company_id = ? AND role IN ('admin','assessor') AND deleted_at IS NULL", [b.owner_id, req.user.company_id]);
    if (!o) return res.status(400).json({ error: 'The owner must be an admin or assessor of your organisation' });
  }
  const [r] = await pool.query(
    'INSERT INTO clients (company_id, name, logo, description, website, industry, location, address, stage, owner_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.company_id, b.name, b.logo, b.description, b.website, b.industry, b.location, b.address, b.stage, b.owner_id || req.user.id, req.user.id]
  );
  audit(req.user, 'client_created', `Client "${b.name}" created`);
  req.params.id = r.insertId;
  const c = await loadClient(req, res);
  if (c) res.status(201).json(c);
});

router.get('/:id', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [contacts] = await pool.query('SELECT id, name, title, email, phone, is_primary, created_at FROM client_contacts WHERE client_id = ? ORDER BY is_primary DESC, name', [c.id]);
  const [positions] = await pool.query(
    `SELECT j.id, j.title, j.department, j.location, j.employment_type, j.closes_at, j.status, j.created_at, j.guest_from_stage_id,
            (SELECT COUNT(*) FROM applicants a WHERE a.job_id = j.id) AS applicant_count,
            (SELECT COUNT(*) FROM applicants a WHERE a.job_id = j.id AND a.status = 'new') AS new_count
     FROM jobs j WHERE j.client_id = ? AND j.deleted_at IS NULL ORDER BY FIELD(j.status, 'published', 'draft', 'closed'), j.created_at DESC`, [c.id]
  );
  res.json({ ...c, contacts, positions, guests: await clientGuests(c.id) });
});

router.put('/:id', async (req, res) => {
  const cur = await loadClient(req, res);
  if (!cur) return;
  const b = clientBody(req.body || {}, cur);
  if (b.name.length < 2) return res.status(400).json({ error: 'Client name is required' });
  if (req.body?.logo && !img(req.body.logo)) return res.status(400).json({ error: 'The logo must be a PNG, JPG or WebP image up to 2 MB' });
  await pool.query('UPDATE clients SET name = ?, logo = ?, description = ?, website = ?, industry = ?, location = ?, address = ?, stage = ?, owner_id = ? WHERE id = ?',
    [b.name, b.logo, b.description, b.website, b.industry, b.location, b.address, b.stage, b.owner_id, cur.id]);
  audit(req.user, 'client_updated', `Client "${b.name}" updated`);
  res.json(await loadClient(req, res));
});

// Soft delete; refused while the client still has positions that are not closed
router.delete('/:id', adminOnly, async (req, res) => {
  const cur = await loadClient(req, res);
  if (!cur) return;
  if (cur.is_default) return res.status(400).json({ error: 'Your own organisation cannot be deleted' });
  const [[open]] = await pool.query("SELECT COUNT(*) AS n FROM jobs WHERE client_id = ? AND deleted_at IS NULL AND status <> 'closed'", [cur.id]);
  if (open.n) return res.status(409).json({ error: `Close or delete the client's ${open.n} open position${open.n === 1 ? '' : 's'} first` });
  await pool.query('UPDATE clients SET deleted_at = NOW() WHERE id = ?', [cur.id]);
  audit(req.user, 'client_deleted', `Client "${cur.name}" deleted (closed positions and applicants kept)`);
  res.json({ ok: true });
});

// ---- contacts
const contactBody = (b, cur = {}) => ({
  name: str(b.name ?? cur.name, 120), title: str(b.title ?? cur.title, 120),
  email: str(b.email ?? cur.email, 190).toLowerCase(), phone: str(b.phone ?? cur.phone, 40),
  is_primary: b.is_primary === undefined ? !!cur.is_primary : !!b.is_primary,
});

router.post('/:id/contacts', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const k = contactBody(req.body || {});
  if (k.name.length < 2) return res.status(400).json({ error: 'Contact name is required' });
  if (k.is_primary) await pool.query('UPDATE client_contacts SET is_primary = 0 WHERE client_id = ?', [c.id]);
  const [r] = await pool.query('INSERT INTO client_contacts (client_id, name, title, email, phone, is_primary) VALUES (?, ?, ?, ?, ?, ?)', [c.id, k.name, k.title, k.email, k.phone, k.is_primary ? 1 : 0]);
  res.status(201).json({ id: r.insertId, ...k });
});

router.put('/:id/contacts/:cid', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [[cur]] = await pool.query('SELECT * FROM client_contacts WHERE id = ? AND client_id = ?', [req.params.cid, c.id]);
  if (!cur) return res.status(404).json({ error: 'Contact not found' });
  const k = contactBody(req.body || {}, cur);
  if (k.is_primary) await pool.query('UPDATE client_contacts SET is_primary = 0 WHERE client_id = ?', [c.id]);
  await pool.query('UPDATE client_contacts SET name = ?, title = ?, email = ?, phone = ?, is_primary = ? WHERE id = ?', [k.name, k.title, k.email, k.phone, k.is_primary ? 1 : 0, cur.id]);
  res.json({ id: cur.id, ...k });
});

router.delete('/:id/contacts/:cid', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  await pool.query('DELETE FROM client_contacts WHERE id = ? AND client_id = ?', [req.params.cid, c.id]);
  res.json({ ok: true });
});

// ---- attachments: every file the client's applicants sent, by position
router.get('/:id/attachments', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const params = [c.id];
  let where = 'j.client_id = ?';
  if (req.query.job_id) { where += ' AND a.job_id = ?'; params.push(Number(req.query.job_id)); }
  const [rows] = await pool.query(
    `SELECT a.id AS applicant_id, a.name AS applicant_name, a.email, a.status, a.applied_at, a.cv_name, a.cv_ext, a.cv_size, a.files, j.id AS job_id, j.title AS job_title
     FROM applicants a JOIN jobs j ON j.id = a.job_id WHERE ${where} ORDER BY a.applied_at DESC LIMIT 1000`, params
  );
  // which files are shared with the client's guests, by whom and since when
  const shares = new Map();
  if (rows.length) {
    const [sh] = await pool.query('SELECT s.applicant_id, s.file_key, s.shared_at, u.name AS shared_by_name FROM applicant_file_shares s LEFT JOIN users u ON u.id = s.shared_by WHERE s.applicant_id IN (?)', [rows.map((r) => r.applicant_id)]);
    for (const x of sh) shares.set(`${x.applicant_id}:${x.file_key}`, x);
  }
  const out = [];
  const push = (r, file) => { const x = shares.get(`${r.applicant_id}:${file.key}`); out.push({ applicant_id: r.applicant_id, applicant_name: r.applicant_name, job_id: r.job_id, job_title: r.job_title, ...file, at: r.applied_at, status: r.status, shared_at: x?.shared_at || null, shared_by_name: x?.shared_by_name || null }); };
  for (const r of rows) {
    if (r.cv_name) push(r, { kind: 'cv', key: 'cv', label: 'CV', name: r.cv_name, ext: r.cv_ext, size: r.cv_size });
    let files = []; try { files = JSON.parse(r.files || '[]'); } catch { /* none */ }
    for (const f of files) push(r, { kind: 'file', key: f.key, label: f.label, name: f.name, ext: f.ext, size: f.size });
  }
  res.json(out);
});

// Share applicants' files with the client's guests, or stop sharing them: one
// file (applicant_id + keys), every file of one applicant (applicant_id), or
// every file of the client's applicants (optionally one position: job_id).
// A shared file is downloadable by the guests who can see that candidate.
router.post('/:id/attachments/share', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const on = req.body?.shared !== false;
  const params = [c.id];
  let where = 'j.client_id = ?';
  if (req.body?.job_id) { where += ' AND a.job_id = ?'; params.push(Number(req.body.job_id)); }
  if (req.body?.applicant_id) { where += ' AND a.id = ?'; params.push(Number(req.body.applicant_id)); }
  const [rows] = await pool.query(`SELECT a.id, a.name, a.cv_name, a.files FROM applicants a JOIN jobs j ON j.id = a.job_id WHERE ${where} LIMIT 2000`, params);
  if (req.body?.applicant_id && !rows.length) return res.status(404).json({ error: 'Applicant not found' });
  const only = Array.isArray(req.body?.keys) ? new Set(req.body.keys.map(String)) : null;
  const pairs = [];
  for (const r of rows) {
    if (r.cv_name && (!only || only.has('cv'))) pairs.push([r.id, 'cv']);
    let files = []; try { files = JSON.parse(r.files || '[]'); } catch { /* none */ }
    for (const fl of files) if (!only || only.has(String(fl.key))) pairs.push([r.id, String(fl.key).slice(0, 60)]);
  }
  if (only && !pairs.length) return res.status(404).json({ error: 'No such file' });
  let n = 0;
  for (const [aid, key] of pairs) {
    const [r] = on
      ? await pool.query('INSERT IGNORE INTO applicant_file_shares (applicant_id, file_key, shared_by) VALUES (?, ?, ?)', [aid, key, req.user.id])
      : await pool.query('DELETE FROM applicant_file_shares WHERE applicant_id = ? AND file_key = ?', [aid, key]);
    n += r.affectedRows;
  }
  const scope = req.body?.applicant_id ? `${rows[0].name}'s ${only ? 'file' : 'files'}` : req.body?.job_id ? 'every applicant file of a position' : 'every applicant file';
  audit(req.user, on ? 'applicant_files_shared' : 'applicant_files_unshared', `${on ? 'Shared' : 'Stopped sharing'} ${scope} with the guests of ${c.name} (${n} file${n === 1 ? '' : 's'})`);
  res.json({ ok: true, shared: on, files: pairs.length, changed: n });
});

// ---------------- guests: people at the client who follow its positions ----------------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hoursOf = (days) => Math.round(Math.min(365, Math.max(0.5, Number(days) || 7)) * 24);

// Guest accounts of the organisation (Settings → Users) not yet attached to this
// client, with what they already follow, so the staff page can pick one.
router.get('/:id/guests/available', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.email, u.guest_expires_at, u.is_active,
            (SELECT COUNT(*) FROM guest_exams ge WHERE ge.guest_id = u.id) AS exam_count,
            (SELECT COUNT(*) FROM client_guests cg WHERE cg.user_id = u.id) AS client_count
     FROM users u WHERE u.company_id = ? AND u.role = 'guest' AND u.deleted_at IS NULL
       AND u.id NOT IN (SELECT user_id FROM client_guests WHERE client_id = ?)
     ORDER BY u.name`, [req.user.company_id, c.id]);
  res.json(rows.map((r) => ({ id: r.id, name: r.name, email: r.email, expires_at: r.guest_expires_at, expired: !!(r.guest_expires_at && new Date(r.guest_expires_at) < new Date()), active: !!r.is_active, exam_count: r.exam_count, client_count: r.client_count })));
});

// Add a guest: an existing guest account of the organisation (by user_id from the
// picker, or by email) keeps everything it already follows (exams, other clients)
// and is linked to this client at once; otherwise a new guest account is created
// (temporary password by email). Grants are per client.
router.post('/:id/guests', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  let email = String(req.body?.email || '').trim().toLowerCase();
  if (req.body?.user_id) {
    const [[pick]] = await pool.query("SELECT email FROM users WHERE id = ? AND company_id = ? AND role = 'guest' AND deleted_at IS NULL", [Number(req.body.user_id), req.user.company_id]);
    if (!pick) return res.status(404).json({ error: 'No such guest account in your organisation' });
    email = pick.email;
  }
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'A valid email is needed' });
  const name = str(req.body?.name, 120) || email.split('@')[0];
  const hours = hoursOf(req.body?.days);
  const grants = grantPatch(req.body);
  let scope;
  try { scope = await scopePatch({ job_ids: req.body?.job_ids ?? null }, c.id); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const [[existing]] = await pool.query('SELECT id, company_id, role, deleted_at FROM users WHERE email = ?', [email]);
  let userId, password = null, created = false;
  if (existing) {
    if (existing.company_id !== req.user.company_id || existing.deleted_at) return res.status(409).json({ error: 'This email belongs to an account outside your organisation, or to a deleted one' });
    if (existing.role !== 'guest') return res.status(409).json({ error: 'This email belongs to a staff or candidate account, not a guest' });
    userId = existing.id;
    // the account stays open at least this long from now
    await pool.query('UPDATE users SET guest_expires_at = GREATEST(COALESCE(guest_expires_at, NOW()), DATE_ADD(NOW(), INTERVAL ? HOUR)), is_active = 1 WHERE id = ?', [hours, userId]);
  } else {
    password = crypto.randomBytes(9).toString('base64url');
    const [r] = await pool.query(
      `INSERT INTO users (company_id, name, email, password_hash, role, must_change_password, profile_completed, guest_expires_at, created_by)
       VALUES (?, ?, ?, ?, 'guest', 1, 1, DATE_ADD(NOW(), INTERVAL ? HOUR), ?)`,
      [req.user.company_id, name, email, await bcrypt.hash(password, 10), hours, req.user.id]);
    userId = r.insertId; created = true;
  }
  await pool.query(
    `INSERT INTO client_guests (company_id, client_id, user_id, see_names, see_stages, see_cvs, see_contacts, see_notes, job_ids, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE see_names = VALUES(see_names), see_stages = VALUES(see_stages), see_cvs = VALUES(see_cvs), see_contacts = VALUES(see_contacts), see_notes = VALUES(see_notes), job_ids = VALUES(job_ids)`,
    [req.user.company_id, c.id, userId, grants.see_names, grants.see_stages, grants.see_cvs, grants.see_contacts, grants.see_notes, scope ? JSON.stringify(scope) : null, req.user.id]);
  const [[u]] = await pool.query('SELECT guest_expires_at FROM users WHERE id = ?', [userId]);
  const [[company]] = await pool.query('SELECT name FROM companies WHERE id = ?', [req.user.company_id]);
  const until = u.guest_expires_at ? new Date(u.guest_expires_at).toUTCString() : 'further notice';
  const closesFr = u.guest_expires_at
    ? `L'accès prend fin le ${new Date(u.guest_expires_at).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' })} UTC.`
    : "L'accès reste ouvert jusqu'à nouvel ordre.";
  try {
    await sendMail({
      companyId: req.user.company_id, to: email,
      subject: L(`${company?.name || 'Signhire'} — access to the positions of ${c.name}`, `${company?.name || 'Signhire'} : accès aux postes de ${c.name}`),
      body: created
        ? L(`Hello ${name},\n\n${company?.name || 'We'} gave you access to follow the recruitment for ${c.name}.\n\nLogin: ${APP_URL}/login\nEmail: ${email}\nTemporary password: ${password}\n\nYou will be asked to change this password on first login. The access closes on ${until}.`,
          `Bonjour ${name},\n\n${company?.name ? `${company.name} vous a donné` : 'Nous vous avons donné'} accès au suivi du recrutement pour ${c.name}.\n\nConnexion : ${APP_URL}/login\nE-mail : ${email}\nMot de passe temporaire : ${password}\n\nVous devrez changer ce mot de passe lors de votre première connexion. ${closesFr}`)
        : L(`Hello ${name},\n\nYour guest account now also follows the positions of ${c.name}.\n\nLogin: ${APP_URL}/login\nThe access closes on ${until}.`,
          `Bonjour ${name},\n\nVotre compte invité suit désormais aussi les postes de ${c.name}.\n\nConnexion : ${APP_URL}/login\n${closesFr}`),
    });
  } catch { /* best effort */ }
  audit(req.user, 'client_guest_added', `${email} follows ${c.name}${created ? ' (new guest account)' : ''}`);
  res.status(created ? 201 : 200).json({ ok: true, user_id: userId, created, temp_password: password, expires_at: u.guest_expires_at, grants: grantsOf(grants), job_ids: scope });
});

// Grants and access duration of one guest of the client
router.put('/:id/guests/:uid', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [[g]] = await pool.query('SELECT * FROM client_guests WHERE client_id = ? AND user_id = ?', [c.id, req.params.uid]);
  if (!g) return res.status(404).json({ error: 'This person is not a guest of the client' });
  const grants = grantPatch(req.body, g);
  let scope;
  try { scope = await scopePatch(req.body, c.id, g); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  await pool.query(`UPDATE client_guests SET ${GRANTS.map((k) => `${k} = ?`).join(', ')}, job_ids = ? WHERE id = ?`, [...GRANTS.map((k) => grants[k]), scope ? JSON.stringify(scope) : null, g.id]);
  if (req.body?.days !== undefined) await pool.query('UPDATE users SET guest_expires_at = DATE_ADD(NOW(), INTERVAL ? HOUR), is_active = 1 WHERE id = ?', [hoursOf(req.body.days), g.user_id]);
  const [[u]] = await pool.query('SELECT name, email, guest_expires_at FROM users WHERE id = ?', [g.user_id]);
  audit(req.user, 'client_guest_updated', `${u.email} on ${c.name}: ${GRANTS.filter((k) => grants[k]).map((k) => k.replace('see_', '')).join(', ') || 'nothing'}${req.body?.days !== undefined ? `, access ${req.body.days} day(s) from now` : ''}${req.body?.job_ids !== undefined ? `, ${scope ? `${scope.length} position(s)` : 'all positions'}` : ''}`);
  res.json({ ok: true, grants: grantsOf(grants), expires_at: u.guest_expires_at, job_ids: scope });
});

// Detach a guest from the client (the account itself stays; Settings → Users deletes it)
router.delete('/:id/guests/:uid', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [r] = await pool.query('DELETE FROM client_guests WHERE client_id = ? AND user_id = ?', [c.id, req.params.uid]);
  if (!r.affectedRows) return res.status(404).json({ error: 'This person is not a guest of the client' });
  audit(req.user, 'client_guest_removed', `Guest #${req.params.uid} no longer follows ${c.name}`);
  res.json({ ok: true });
});

// ---------------- client files: contracts, briefs, anything about the client ----------------
router.get('/:id/files', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [rows] = await pool.query('SELECT f.id, f.name, f.label, f.ext, f.size, f.created_at, u.name AS uploaded_by_name FROM client_files f LEFT JOIN users u ON u.id = f.uploaded_by WHERE f.client_id = ? ORDER BY f.created_at DESC', [c.id]);
  res.json(rows);
});

router.post('/:id/files', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const buffer = decodeFile(req.body?.data);
  if (!buffer || !buffer.length) return res.status(400).json({ error: 'No file received' });
  if (buffer.length > MAX_CV_BYTES) return res.status(400).json({ error: `Files up to ${Math.round(MAX_CV_BYTES / 1024 / 1024)} MB` });
  const ext = sniffDoc(buffer, { images: true });
  if (!ext) return res.status(400).json({ error: 'Only PDF, Word (.docx), JPG and PNG files are accepted' });
  const name = str(req.body?.name, 150) || `file.${ext}`;
  const label = str(req.body?.label, 100) || null;
  const rel = await saveUpload({ companyId: req.user.company_id, kind: 'client', buffer, ext });
  const [r] = await pool.query('INSERT INTO client_files (company_id, client_id, name, label, ext, size, path, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [req.user.company_id, c.id, name, label, ext, buffer.length, rel, req.user.id]);
  audit(req.user, 'client_file_added', `${name} added to ${c.name}`);
  res.status(201).json({ id: r.insertId, name, label, ext, size: buffer.length });
});

router.get('/:id/files/:fid', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [[f]] = await pool.query('SELECT * FROM client_files WHERE id = ? AND client_id = ?', [req.params.fid, c.id]);
  if (!f) return res.status(404).json({ error: 'No such file' });
  res.setHeader('Content-Type', MIME[f.ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${String(f.name).replace(/"/g, '')}"`);
  res.sendFile(uploadPath(f.path), (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server' }); });
});

router.delete('/:id/files/:fid', async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const [[f]] = await pool.query('SELECT * FROM client_files WHERE id = ? AND client_id = ?', [req.params.fid, c.id]);
  if (!f) return res.status(404).json({ error: 'No such file' });
  await pool.query('DELETE FROM client_files WHERE id = ?', [f.id]);
  await deleteUpload(f.path);
  audit(req.user, 'client_file_removed', `${f.name} removed from ${c.name}`);
  res.json({ ok: true });
});

export default router;
