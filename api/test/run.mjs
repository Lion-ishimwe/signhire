#!/usr/bin/env node
// End-to-end test runner. Runs every suite in test/e2e once, in order,
// against a running API (API_URL, default http://localhost:4330), and can
// seed the database and start the API itself for CI:
//
//   node test/run.mjs                      run against an API already up
//   node test/run.mjs --seed --start-api   fresh database: seed, start, test
//   node test/run.mjs review psych         only these suites
//
// Suites print PASS/FAIL lines (and SKIP when a feature is not available,
// e.g. no AI key); the run fails on any FAIL or crashed suite. The suites
// share the seeded accounts, so run them on a freshly seeded database.
import 'dotenv/config';
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const wanted = args.filter((a) => !a.startsWith('--'));
const API_URL = process.env.API_URL || `http://localhost:${process.env.PORT || 4330}`;
// livemsg expects nobody to be sitting INF-201 yet, so it runs right after review (which needs an exam with no attempts) and before the suites that leave attempts open
const ORDER = ['review', 'livemsg', 'casestudy', 'misc', 'psych', 'bulkmark', 'superask', 'survey', 'interview'];

const suites = readdirSync(path.join(here, 'e2e')).filter((f) => f.endsWith('.mjs')).map((f) => f.replace(/\.mjs$/, ''))
  .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99))
  .filter((s) => !wanted.length || wanted.includes(s));

async function waitForApi(ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(`${API_URL}/api/ai/status`); if (r.status === 401) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

let api = null;
if (flag('--seed')) {
  console.log('== seeding');
  const r = spawnSync(process.execPath, ['src/seed.js'], { cwd: apiDir, stdio: 'inherit', env: process.env });
  if (r.status !== 0) { console.error('seed failed'); process.exit(1); }
}
if (flag('--start-api')) {
  console.log('== starting API');
  api = spawn(process.execPath, ['src/index.js'], { cwd: apiDir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  api.stdout.on('data', (d) => process.stdout.write(`[api] ${d}`));
  api.stderr.on('data', (d) => process.stderr.write(`[api] ${d}`));
}
if (!(await waitForApi())) { console.error(`API not reachable at ${API_URL}`); api?.kill(); process.exit(1); }

let totalPass = 0, totalFail = 0, totalSkip = 0, crashed = 0;
for (const s of suites) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(here, 'e2e', `${s}.mjs`)], { cwd: apiDir, encoding: 'utf8', env: { ...process.env, API_URL } });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const pass = (out.match(/^PASS /gm) || []).length, fail = (out.match(/^FAIL /gm) || []).length, skip = (out.match(/^SKIP/gm) || []).length;
  totalPass += pass; totalFail += fail; totalSkip += skip;
  const ok = r.status === 0 && fail === 0;
  if (!ok && fail === 0 && skip === 0) crashed++;
  console.log(`== ${s}: ${ok ? 'OK' : 'FAILED'}  pass ${pass}  fail ${fail}${skip ? `  skip ${skip}` : ''}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  for (const line of out.split('\n')) if (/^(FAIL |SKIP)/.test(line) || (!ok && !/^PASS /.test(line) && line.trim())) console.log('   ' + line);
}
api?.kill();
console.log(`\n== total: ${totalPass} passed, ${totalFail} failed, ${totalSkip} skipped${crashed ? `, ${crashed} suite(s) crashed` : ''}`);
process.exit(totalFail || crashed ? 1 : 0);
