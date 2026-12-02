// A client's templates (client page -> Templates): the offer letter and the
// contract used for the positions of that client. They are ordinary document
// templates (Docs -> Templates) attached to a client with a kind.
//   offer    : sent by itself when a candidate of one of the client's positions
//              enters the Offer stage (unless the position has its own letter)
//   contract : kept ready to send to a candidate from "Make offer"
import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { audit } from '../audit.js';
import { staff } from '../careers/access.js';
import { decodeFile } from '../uploads.js';
import { inspectPdf } from '../documents/pdf.js';
import { asPdf } from '../documents/convert.js';
import { MAX_PDF_BYTES, canSend, createDraft } from '../documents/core.js';

const router = Router();
export const TEMPLATE_KINDS = ['offer', 'contract'];
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
const COLS = `d.id, d.title, d.file_name, d.page_count, d.template_kind AS kind, d.created_by_name, d.created_at,
  (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id) AS signers,
  (SELECT COUNT(*) FROM sign_signers s WHERE s.document_id = d.id AND (s.email IS NULL OR s.email = '')) AS open_signers,
  (SELECT COUNT(*) FROM sign_fields f WHERE f.document_id = d.id) AS fields,
  (SELECT COUNT(*) FROM sign_fields f JOIN sign_signers s ON s.id = f.signer_id WHERE f.document_id = d.id AND f.type = 'signature' AND (s.email IS NULL OR s.email = '')) AS open_signatures`;
// ready = it can carry an offer: a signer left open for the candidate, with a signature field
const shape = (t) => ({ ...t, ready: t.open_signers > 0 && t.open_signatures > 0 });

async function loadClient(req, res) {
  const [[c]] = await pool.query('SELECT id, name FROM clients WHERE id = ? AND company_id = ? AND deleted_at IS NULL', [req.params.id, req.user.company_id]);
  if (!c) res.status(404).json({ error: 'Client not found' });
  return c;
}
const sender = async (req, res, next) => {
  if (!(await canSend(req.user))) return res.status(403).json({ error: 'You do not have access to Documents, which templates are kept in' });
  next();
};

router.get('/clients/:id/templates', requireAuth, staff, async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  if (!(await canSend(req.user))) return res.json({ can_send: false, offer: [], contract: [], available: [] });
  const [mine] = await pool.query(`SELECT ${COLS} FROM sign_documents d WHERE d.company_id = ? AND d.deleted_at IS NULL AND d.is_template = 1 AND d.client_id = ? ORDER BY d.created_at DESC, d.id DESC`, [req.user.company_id, c.id]);
  const [free] = await pool.query('SELECT d.id, d.title FROM sign_documents d WHERE d.company_id = ? AND d.deleted_at IS NULL AND d.is_template = 1 AND d.client_id IS NULL ORDER BY d.title', [req.user.company_id]);
  const list = mine.map(shape);
  res.json({ can_send: true, offer: list.filter((t) => t.kind === 'offer'), contract: list.filter((t) => t.kind === 'contract'), available: free });
});

// Upload a PDF as a new template of the client (the fields are then placed in the document editor)
router.post('/clients/:id/templates', requireAuth, staff, sender, async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  if (!TEMPLATE_KINDS.includes(req.body?.kind)) return res.status(400).json({ error: 'Say whether this is an offer letter or a contract' });
  let buffer = decodeFile(req.body?.file);
  if (!buffer || !buffer.length) return res.status(400).json({ error: 'Choose a file' });
  if (buffer.length > MAX_PDF_BYTES) return res.status(400).json({ error: 'The file is larger than 5 MB' });
  let fileName = str(req.body?.file_name, 190) || 'document.pdf';
  const given = fileName;
  let info;
  try {
    ({ buffer, fileName } = await asPdf({ buffer, fileName, maxBytes: MAX_PDF_BYTES, what: 'used as a template' }));
    info = await inspectPdf(buffer);
  } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const title = str(req.body?.title, 190) || given.replace(/\.(pdf|docx?|xlsx?)$/i, '');
  const id = await createDraft({ user: req.user, title, fileName, buffer, pageCount: info.pages, template: true });
  await pool.query('UPDATE sign_documents SET client_id = ?, template_kind = ? WHERE id = ?', [c.id, req.body.kind, id]);
  audit(req.user, 'client_template_added', `${req.body.kind === 'offer' ? 'Offer letter' : 'Contract'} template "${title}" added for ${c.name}`);
  res.status(201).json({ id });
});

async function loadTemplate(req, res) {
  const [[t]] = await pool.query('SELECT id, title, client_id FROM sign_documents WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND is_template = 1', [req.params.docId, req.user.company_id]);
  if (!t) res.status(404).json({ error: 'Template not found' });
  return t;
}
// Attach a template that already exists in Docs, or change its kind
router.put('/clients/:id/templates/:docId', requireAuth, staff, sender, async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const t = await loadTemplate(req, res);
  if (!t) return;
  if (!TEMPLATE_KINDS.includes(req.body?.kind)) return res.status(400).json({ error: 'Say whether this is an offer letter or a contract' });
  if (t.client_id && t.client_id !== c.id) return res.status(409).json({ error: 'This template already belongs to another client' });
  await pool.query('UPDATE sign_documents SET client_id = ?, template_kind = ? WHERE id = ?', [c.id, req.body.kind, t.id]);
  audit(req.user, 'client_template_added', `Template "${t.title}" set as ${req.body.kind === 'offer' ? 'offer letter' : 'contract'} of ${c.name}`);
  res.json({ ok: true });
});
// Take a template off the client: it stays in Docs -> Templates
router.delete('/clients/:id/templates/:docId', requireAuth, staff, sender, async (req, res) => {
  const c = await loadClient(req, res);
  if (!c) return;
  const t = await loadTemplate(req, res);
  if (!t) return;
  if (t.client_id !== c.id) return res.status(404).json({ error: 'This template is not one of the client\'s' });
  await pool.query('UPDATE sign_documents SET client_id = NULL, template_kind = NULL WHERE id = ?', [t.id]);
  audit(req.user, 'client_template_removed', `Template "${t.title}" removed from ${c.name}`);
  res.json({ ok: true });
});

export default router;
