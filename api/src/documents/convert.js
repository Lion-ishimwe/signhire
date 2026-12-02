// Word and Excel files sent for signature are turned into a PDF first, because
// signing works on fixed pages. The conversion is done by LibreOffice running
// on the server without a screen. Where it is not installed, the person is
// told to save the file as PDF instead.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const PLACES = [process.env.SOFFICE_PATH, '/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/lib/libreoffice/program/soffice',
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe', '/Applications/LibreOffice.app/Contents/MacOS/soffice'].filter(Boolean);
let found; // undefined = not looked for yet, null = not installed
export function converter() {
  if (found === undefined) found = PLACES.find((p) => { try { return fsSync.statSync(p).isFile(); } catch { return false; } }) || null;
  return found;
}

// Which kind of office file this is, from its first bytes and its name (both must agree)
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
export function officeKind(buffer, fileName = '') {
  const ext = (/\.([a-z0-9]+)$/i.exec(String(fileName)) || [])[1]?.toLowerCase();
  if (buffer.subarray(0, 4).equals(ZIP) && ['docx', 'xlsx'].includes(ext)) return ext;
  if (buffer.subarray(0, 8).equals(OLE) && ['doc', 'xls'].includes(ext)) return ext;
  return null;
}
export const isPdf = (buffer) => buffer.subarray(0, 5).toString('latin1') === '%PDF-';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
let queue = Promise.resolve(); // one conversion at a time: each one uses a lot of memory

function run(bin, args, ms) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: ms, windowsHide: true, killSignal: 'SIGKILL' }, (err) => (err ? reject(err) : resolve()));
  });
}

async function convert(buffer, kind) {
  const bin = converter();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'signhire-convert-'));
  try {
    const src = path.join(dir, `in-${crypto.randomBytes(6).toString('hex')}.${kind}`);
    await fs.writeFile(src, buffer);
    // its own settings folder, so nothing is shared between conversions or with another user
    const profile = pathToFileURL(path.join(dir, 'profile')).href;
    await run(bin, [`-env:UserInstallation=${profile}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--convert-to', 'pdf', '--outdir', dir, src], 90000);
    const out = src.replace(/\.[a-z]+$/, '.pdf');
    const pdf = await fs.readFile(out).catch(() => null);
    if (!pdf || !isPdf(pdf)) throw fail('This file could not be turned into a PDF. Save it as PDF and upload that instead.');
    return pdf;
  } catch (e) {
    if (e.status) throw e;
    console.error('document conversion failed:', e.message);
    throw fail(e.killed ? 'Turning this file into a PDF took too long. Save it as PDF and upload that instead.' : 'This file could not be turned into a PDF. Save it as PDF and upload that instead.');
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// What the upload routes call: a PDF comes back as it is; Word and Excel come back converted.
// Returns { buffer, fileName, converted_from } or throws { status, message }.
export async function asPdf({ buffer, fileName, maxBytes, what = 'sent for signature' }) {
  if (isPdf(buffer)) return { buffer, fileName, converted_from: null };
  const kind = officeKind(buffer, fileName);
  if (!kind) throw fail(`Only PDF, Word (.docx, .doc) and Excel (.xlsx, .xls) files can be ${what}`);
  if (!converter()) throw fail('Word and Excel files cannot be converted on this server. Save the file as PDF and upload that.');
  const job = queue.then(() => convert(buffer, kind));
  queue = job.catch(() => {});
  const pdf = await job;
  if (maxBytes && pdf.length > maxBytes) throw fail('As a PDF this file is larger than 5 MB. Reduce it (fewer or smaller images) and try again.');
  return { buffer: pdf, fileName: String(fileName).replace(/\.[a-z0-9]+$/i, '') + '.pdf', converted_from: kind };
}
