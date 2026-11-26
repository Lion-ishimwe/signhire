// Attachments a user can send with an Ask AI question: images and PDFs as
// content blocks, Word/Excel/text extracted to text.
import AdmZip from 'adm-zip';

// Attachment types Ask AI accepts alongside a question
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_ATTACH_B64 = 7 * 1024 * 1024; // ~5MB raw, fits the 8mb JSON limit

// An .xlsx is a zip; cell values live in xl/worksheets/*.xml with strings in
// xl/sharedStrings.xml. Extract each sheet as CSV-like text for Claude.
export function xlsxToText(base64) {
  const zip = new AdmZip(Buffer.from(base64, 'base64'));
  const stripXml = (s) => s.replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const sharedRaw = zip.getEntry('xl/sharedStrings.xml')?.getData().toString('utf8') || '';
  const shared = [...sharedRaw.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => stripXml(m[1]));
  const colIndex = (ref) => {
    let n = 0;
    for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  };
  const sheets = zip.getEntries().filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.entryName)).sort((a, b) => a.entryName.localeCompare(b.entryName));
  if (!sheets.length) throw new Error('Not a valid Excel (.xlsx) file');
  const parts = [];
  for (const sheet of sheets) {
    const xml = sheet.getData().toString('utf8');
    const lines = [];
    for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = c[1];
        const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1];
        const type = attrs.match(/t="(\w+)"/)?.[1];
        let value = '';
        const v = c[2].match(/<v>([\s\S]*?)<\/v>/)?.[1];
        if (type === 's') value = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') value = stripXml(c[2].match(/<is>([\s\S]*?)<\/is>/)?.[1] || '');
        else value = v != null ? stripXml(v) : '';
        const idx = ref ? colIndex(ref) : cells.length;
        cells[idx] = value;
      }
      lines.push(Array.from(cells, (x) => x ?? '').join(','));
    }
    parts.push(`Sheet ${sheet.entryName.match(/sheet(\d+)/)[1]}:\n${lines.join('\n')}`);
  }
  return parts.join('\n\n');
}

// A .docx is a zip; the text lives in word/document.xml. Extract readable
// text (paragraphs and tabs preserved) — Claude reads it as inlined text.
export function docxToText(base64) {
  const zip = new AdmZip(Buffer.from(base64, 'base64'));
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('Not a valid Word (.docx) file');
  return entry.getData().toString('utf8')
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Build the content blocks for a user turn with an optional attachment
export function userContent(prompt, att) {
  if (!att) return prompt;
  const name = String(att.name || 'attachment').slice(0, 120);
  if (typeof att.text === 'string') {
    // text-like file (csv, txt, log…) inlined as text
    return `Attached file "${name}":\n---\n${att.text.slice(0, 200_000)}\n---\n\n${prompt}`;
  }
  const data = String(att.data || '');
  if (!data || data.length > MAX_ATTACH_B64) {
    throw Object.assign(new Error('Attachment too large — maximum 5MB'), { status: 400 });
  }
  if (IMAGE_TYPES.includes(att.media_type)) {
    return [
      { type: 'image', source: { type: 'base64', media_type: att.media_type, data } },
      { type: 'text', text: `The image above is the attached file "${name}".\n\n${prompt}` },
    ];
  }
  if (att.media_type === 'application/pdf') {
    return [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } },
      { type: 'text', text: `The document above is the attached file "${name}".\n\n${prompt}` },
    ];
  }
  if (att.media_type === DOCX_TYPE || /\.docx$/i.test(name)) {
    let text;
    try { text = docxToText(data); }
    catch { throw Object.assign(new Error('Could not read that Word file — save it as .docx and try again'), { status: 400 }); }
    return `Attached Word document "${name}":\n---\n${text.slice(0, 200_000)}\n---\n\n${prompt}`;
  }
  if (att.media_type === XLSX_TYPE || /\.xlsx$/i.test(name)) {
    let text;
    try { text = xlsxToText(data); }
    catch { throw Object.assign(new Error('Could not read that Excel file — save it as .xlsx and try again'), { status: 400 }); }
    return `Attached Excel spreadsheet "${name}" (as CSV per sheet):\n---\n${text.slice(0, 200_000)}\n---\n\n${prompt}`;
  }
  throw Object.assign(new Error('Unsupported attachment type — use an image, PDF, Word (.docx), Excel (.xlsx), CSV or text file'), { status: 400 });
}
