// Checks that the English and French dictionaries hold exactly the same keys,
// that no key is defined twice, and that every t('key') used in the source
// exists. Exit code 1 on any problem.  Run: npm run check:i18n
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const langs = {};
const dups = {};
for (const lang of ['en', 'fr']) {
  const body = fs.readFileSync(path.join(ROOT, 'i18n', `${lang}.js`), 'utf8');
  const keys = new Set(); const seenTwice = [];
  // A key starts with a letter: a number before a colon inside French text ("0,30 :") is not a key
  for (const k of body.matchAll(/(?:^\s*|[,{]\s*)([a-z][a-z0-9_]*)\s*:/gim)) {
    if (keys.has(k[1])) seenTwice.push(k[1]);
    keys.add(k[1]);
  }
  langs[lang] = keys; dups[lang] = seenTwice;
}
const en = langs.en, fr = langs.fr;
let bad = false;
console.log(`en keys: ${en.size}, fr keys: ${fr.size}`);
const onlyEn = [...en].filter((k) => !fr.has(k)); const onlyFr = [...fr].filter((k) => !en.has(k));
if (onlyEn.length) { bad = true; console.log('IN EN NOT FR:', onlyEn.join(', ')); }
if (onlyFr.length) { bad = true; console.log('IN FR NOT EN:', onlyFr.join(', ')); }
for (const l of ['en', 'fr']) if (dups[l].length) { bad = true; console.log(`DUPLICATE KEYS IN ${l.toUpperCase()}:`, dups[l].join(', ')); }
const used = new Set(); const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f);
  fs.statSync(p).isDirectory() ? walk(p) : /\.jsx?$/.test(f) && files.push(p); } })(ROOT);
for (const f of files) { const c = fs.readFileSync(f, 'utf8');
  for (const m of c.matchAll(/\bt\(\s*'([a-z0-9_]+)'/g)) used.add(m[1]); }
const missing = [...used].filter((k) => !en.has(k) && !['role_', 'status_', 'violation_'].some((p) => k.startsWith(p)));
console.log(`used keys: ${used.size}`);
if (missing.length) { bad = true; console.log('USED BUT MISSING: ' + missing.join(', ')); }
console.log(bad ? 'i18n check FAILED' : 'parity, uniqueness and usage OK');
process.exit(bad ? 1 : 0);
