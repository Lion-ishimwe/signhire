// Files kept on the server disk (CVs from the public careers pages).
// UPLOAD_DIR must live OUTSIDE the release folders (they are pruned):
// production sets UPLOAD_DIR=/opt/signhire/shared/uploads. Files are never
// served by a public URL; staff download them through an authenticated route.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { docxToText } from './assistant/attachments.js';

const DIR = path.resolve(process.env.UPLOAD_DIR || 'uploads');
export const MAX_CV_BYTES = 5 * 1024 * 1024;

export function uploadDir() { return DIR; }

// 'pdf' | 'docx' | 'jpg' | 'png' | null — decided from the bytes, not the file name
export function sniffDoc(buffer, { images = false } = {}) {
  if (buffer.length > 4 && buffer.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) return 'docx';
  if (images && buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (images && buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  return null;
}
export const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', jpg: 'image/jpeg', png: 'image/png' };

// Accepts a data URL or bare base64; returns a Buffer or null
export function decodeFile(data) {
  if (typeof data !== 'string' || !data) return null;
  const b64 = data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data;
  try { return Buffer.from(b64, 'base64'); } catch { return null; }
}

export async function saveUpload({ companyId, kind, buffer, ext }) {
  const rel = path.posix.join(kind, String(companyId), `${crypto.randomUUID()}.${ext}`);
  const abs = path.join(DIR, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, buffer, { mode: 0o600 });
  return rel;
}

export function uploadPath(rel) {
  const abs = path.resolve(DIR, rel);
  if (!abs.startsWith(DIR + path.sep)) throw Object.assign(new Error('Bad path'), { status: 400 });
  return abs;
}

export async function deleteUpload(rel) {
  if (!rel) return;
  try { await fs.unlink(uploadPath(rel)); } catch { /* already gone */ }
}

// Plain text of a CV for search and later AI screening; null when unreadable
export async function extractText(buffer, ext) {
  try {
    if (ext === 'pdf') {
      const parse = (await import('pdf-parse/lib/pdf-parse.js')).default;
      // a zero-offset copy: Node keeps small Buffers in a shared pool (byteOffset > 0), which this pdf.js build ignores and then misreads every offset ("bad XRef entry")
      const out = await parse(Uint8Array.from(buffer));
      return String(out?.text || '').trim().slice(0, 200_000) || null;
    }
    if (ext === 'docx') return String(docxToText(buffer.toString('base64')) || '').trim().slice(0, 200_000) || null;
  } catch { /* unreadable file: the download still works */ }
  return null;
}
