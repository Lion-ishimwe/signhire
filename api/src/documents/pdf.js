// Reads an uploaded PDF and, once everyone has signed, writes the signed copy:
// every field stamped where the sender placed it, plus a certificate page that
// lists who signed, when and how, and the fingerprint of the original file.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const NAVY = rgb(0.024, 0.016, 0.18), BLUE = rgb(0, 0.333, 1), GREY = rgb(0.36, 0.4, 0.52), LINE = rgb(0.88, 0.91, 0.95);
const TZ = 'Africa/Kigali';
export const when = (d) => (d ? `${new Date(d).toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' })} (Kigali time)` : '');
export const dayOf = (d) => new Date(d).toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });

// Page count of an uploaded PDF. Throws a readable error for files that cannot be signed.
export async function inspectPdf(buffer) {
  let pdf;
  try { pdf = await PDFDocument.load(buffer); }
  catch (e) {
    const locked = /encrypt/i.test(e.message || '');
    throw Object.assign(new Error(locked ? 'This PDF is password-protected. Remove the password and upload it again.' : 'This file could not be read as a PDF.'), { status: 400 });
  }
  const pages = pdf.getPageCount();
  if (!pages) throw Object.assign(new Error('This PDF has no pages.'), { status: 400 });
  if (pages > 200) throw Object.assign(new Error('This PDF has more than 200 pages.'), { status: 400 });
  return { pages };
}

const pngBytes = (dataUrl) => {
  const m = /^data:image\/png;base64,(.+)$/.exec(String(dataUrl || ''));
  return m ? Buffer.from(m[1], 'base64') : null;
};
// only characters the built-in font can draw
const latin = (v) => String(v ?? '').replace(/[^\x20-\x7E -ÿ]/g, '?');

export async function buildSignedPdf({ doc, original, signers, fields, organization, completedAt }) {
  const pdf = await PDFDocument.load(original);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages();
  const images = new Map(); // one embedded image per signer and kind
  const imageFor = async (signer, kind) => {
    const key = `${signer.id}:${kind}`;
    if (!images.has(key)) {
      const bytes = pngBytes(kind === 'initials' ? signer.initials : signer.signature);
      images.set(key, bytes ? await pdf.embedPng(bytes) : null);
    }
    return images.get(key);
  };

  for (const f of fields) {
    const page = pages[f.page - 1];
    const signer = signers.find((s) => s.id === f.signer_id);
    if (!page || !signer) continue;
    const { width: W, height: H } = page.getSize();
    const bx = Number(f.x) * W, bw = Number(f.w) * W, bh = Number(f.h) * H;
    const by = H - (Number(f.y) + Number(f.h)) * H; // PDF space starts at the bottom-left
    if (f.type === 'signature' || f.type === 'initials') {
      const img = await imageFor(signer, f.type);
      if (!img) continue;
      const k = Math.min(bw / img.width, bh / img.height);
      const w = img.width * k, h = img.height * k;
      page.drawImage(img, { x: bx + (bw - w) / 2, y: by + (bh - h) / 2, width: w, height: h });
    } else {
      const text = latin(f.type === 'name' ? signer.name : f.type === 'date' ? dayOf(signer.signed_at || completedAt) : f.value);
      if (!text) continue;
      let size = Math.min(12, Math.max(6, bh * 0.62));
      while (size > 6 && font.widthOfTextAtSize(text, size) > bw - 2) size -= 0.5;
      page.drawText(text, { x: bx + 1, y: by + (bh - size) / 2 + size * 0.18, size, font, color: NAVY, maxWidth: bw });
    }
  }

  // ---- certificate page
  const page = pdf.addPage([595.28, 841.89]);
  const M = 50; let y = 790;
  page.drawRectangle({ x: 0, y: 831.89, width: 595.28, height: 10, color: BLUE });
  page.drawText('Signing certificate', { x: M, y, size: 22, font: bold, color: NAVY }); y -= 22;
  page.drawText(latin(`${organization} · issued by Signhire`), { x: M, y, size: 10, font, color: GREY }); y -= 30;
  const row = (label, value) => {
    page.drawText(label, { x: M, y, size: 9, font, color: GREY });
    page.drawText(latin(value).slice(0, 96), { x: M + 110, y, size: 10, font, color: NAVY }); y -= 17;
  };
  row('Document', doc.title);
  row('Reference', `SH-${String(doc.id).padStart(6, '0')}`);
  row('Sent by', doc.created_by_name || organization);
  row('Sent on', when(doc.sent_at));
  row('Completed on', when(completedAt));
  row('Original file', `${doc.file_name} · ${doc.page_count} page(s)`);
  row('Fingerprint', doc.file_hash.slice(0, 64));
  page.drawText('SHA-256 of the original file: any change to it would give a different fingerprint.', { x: M + 110, y: y + 4, size: 7.5, font, color: GREY }); y -= 22;

  page.drawText('Signers, in the order they signed', { x: M, y, size: 12, font: bold, color: NAVY }); y -= 10;
  for (const s of [...signers].sort((a, b) => new Date(a.signed_at) - new Date(b.signed_at))) {
    if (y < 120) break;
    page.drawLine({ start: { x: M, y }, end: { x: 545, y }, thickness: 0.8, color: LINE }); y -= 18;
    page.drawText(latin(`${s.name}`), { x: M, y, size: 11, font: bold, color: NAVY });
    page.drawText(latin(`Level ${s.level}`), { x: 470, y, size: 9, font, color: GREY }); y -= 14;
    page.drawText(latin(s.email), { x: M, y, size: 9.5, font, color: NAVY }); y -= 13;
    page.drawText(latin(`Signed ${when(s.signed_at)}`), { x: M, y, size: 9, font, color: GREY }); y -= 12;
    const how = s.verified_by === 'account' ? 'Identified by signing in to their Signhire account' : 'Identified by a one-time code sent to this email address';
    page.drawText(latin(`${how}${s.ip ? ` · IP ${s.ip}` : ''}`), { x: M, y, size: 9, font, color: GREY }); y -= 6;
    const img = await imageFor(s, 'signature');
    if (img) {
      const k = Math.min(110 / img.width, 34 / img.height);
      page.drawImage(img, { x: 435, y: y + 4, width: img.width * k, height: img.height * k });
    }
    y -= 16;
  }
  page.drawLine({ start: { x: M, y }, end: { x: 545, y }, thickness: 0.8, color: LINE });
  page.drawText('Each signer confirmed that they had read the document and agreed to sign it electronically.', { x: M, y: 62, size: 8.5, font, color: GREY });
  page.drawText('Signhire keeps a record of every step: invitations, views, identity checks and signatures.', { x: M, y: 50, size: 8.5, font, color: GREY });

  pdf.setTitle(`${doc.title} (signed)`);
  pdf.setProducer('Signhire');
  return Buffer.from(await pdf.save());
}
