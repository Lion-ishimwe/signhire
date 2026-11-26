// Talent Insights content import: CSV/XLSX rows or a reviewed JSON
// structure into dimensions with statements.

// ---- Spreadsheet import ----
// Minimal CSV reader: quoted fields, doubled quotes, CRLF.
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

const truthy = (v) => /^(1|y|yes|true|r|reverse|reversed)$/i.test(String(v || '').trim());

// Turn a header + rows table into dimensions with items. Accepts the column
// names of the template (case-insensitive) with a few friendly aliases.
export function rowsToStructure(rows) {
  if (rows.length < 2) throw new Error('The file has no data rows');
  const header = rows[0].map((h) => String(h).trim().toLowerCase().replace(/\s+/g, '_'));
  const col = (...names) => { for (const n of names) { const i = header.indexOf(n); if (i !== -1) return i; } return -1; };
  const cDim = col('dimension', 'trait', 'scale', 'factor');
  const cDesc = col('dimension_description', 'description', 'trait_description');
  const cStmt = col('statement', 'item', 'question', 'prompt', 'text');
  const cRev = col('reverse', 'reversed', 'reverse_scored', 'reverse_scoring');
  const cClu = col('cluster', 'group', 'category');
  if (cDim === -1 || cStmt === -1) {
    throw new Error('The file needs at least the columns "dimension" and "statement" (download the template to see the format)');
  }
  const dims = new Map();
  for (const r of rows.slice(1)) {
    const name = String(r[cDim] || '').trim();
    const stmt = String(r[cStmt] || '').trim();
    if (!name || !stmt) continue;
    if (!dims.has(name)) {
      dims.set(name, {
        name: name.slice(0, 190),
        description: cDesc !== -1 ? String(r[cDesc] || '').trim() || null : null,
        cluster: cClu !== -1 ? String(r[cClu] || '').trim().slice(0, 120) || null : null,
        items: [],
      });
    }
    const d = dims.get(name);
    if (!d.description && cDesc !== -1 && String(r[cDesc] || '').trim()) d.description = String(r[cDesc]).trim();
    if (!d.cluster && cClu !== -1 && String(r[cClu] || '').trim()) d.cluster = String(r[cClu]).trim().slice(0, 120);
    d.items.push({ prompt: stmt, reverse: cRev !== -1 && truthy(r[cRev]) });
  }
  const list = [...dims.values()];
  if (!list.length) throw new Error('No statements found in the file');
  return list;
}

// A structure sent as JSON (e.g. reviewed AI drafts): validate and trim
export function cleanStructure(list) {
  if (!Array.isArray(list)) throw new Error('dimensions must be a list');
  const out = [];
  for (const d of list) {
    const name = String(d?.name || '').trim();
    if (!name) continue;
    const items = (Array.isArray(d.items) ? d.items : [])
      .map((it) => ({ prompt: String(it?.prompt || '').trim(), reverse: !!it?.reverse }))
      .filter((it) => it.prompt);
    if (!items.length) continue;
    out.push({
      name: name.slice(0, 190),
      description: String(d.description || '').trim() || null,
      cluster: String(d.cluster || '').trim().slice(0, 120) || null,
      items,
    });
  }
  if (!out.length) throw new Error('No statements to add');
  return out;
}
