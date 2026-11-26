#!/usr/bin/env node
// Signhire operations page: a tiny standalone service, independent of the
// app, that shows the installed releases and switches between them. It is
// reached through nginx at /ops/ behind HTTP basic auth, and runs as the
// unprivileged "signhire-ops" user with one sudo right: switch.sh.
import http from 'node:http';
import fs from 'node:fs';
import { execFile } from 'node:child_process';

const BASE = '/opt/signhire';
const PORT = Number(process.env.OPS_PORT || 4399);
const SWITCH = `${BASE}/deploy/switch.sh`;
let busy = false;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const releases = () => {
  try {
    return fs.readdirSync(`${BASE}/releases`, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
      const p = `${BASE}/releases/${d.name}`;
      return { name: d.name, mtime: fs.statSync(p).mtime, complete: fs.existsSync(`${p}/api/src`) && fs.existsSync(`${p}/web/index.html`) };
    }).sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
};
const current = () => { try { return fs.readFileSync(`${BASE}/current-release`, 'utf8').trim(); } catch { return '?'; } };
const tailLog = () => { try { return fs.readFileSync('/var/log/signhire-switch.log', 'utf8').trim().split('\n').slice(-12).join('\n'); } catch { return '(no switches yet)'; } };
async function apiHealth() {
  try { const r = await fetch('http://127.0.0.1:4330/api/health', { signal: AbortSignal.timeout(3000) }); return r.status === 200 ? 'healthy' : `HTTP ${r.status}`; }
  catch { return 'DOWN'; }
}

async function page(msg = '') {
  const cur = current(); const health = await apiHealth();
  const rows = releases().map((r) => `<tr>
    <td><code>${esc(r.name)}</code>${r.name === cur ? ' <b style="color:#1a7f37">live</b>' : ''}${r.complete ? '' : ' <i>(incomplete)</i>'}</td>
    <td>${r.mtime.toISOString().slice(0, 16).replace('T', ' ')}</td>
    <td>${r.name === cur || !r.complete ? '' : `<form method="post" action="switch" onsubmit="return confirm('Switch the live site to ${esc(r.name)}? The API restarts (about 20 seconds).')"><input type="hidden" name="name" value="${esc(r.name)}"><button ${busy ? 'disabled' : ''}>Switch to this release</button></form>`}</td>
  </tr>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Signhire operations</title>
<style>body{font:15px system-ui,sans-serif;margin:0;background:#f5f7fb;color:#1f2a44}main{max-width:820px;margin:32px auto;padding:0 16px}
.card{background:#fff;border:1px solid #e3e8f0;border-radius:12px;padding:18px 20px;margin-bottom:14px}table{width:100%;border-collapse:collapse}td{padding:10px 8px;border-top:1px solid #e3e8f0;vertical-align:middle}
button{background:#9d1218;color:#fff;border:0;border-radius:8px;padding:8px 14px;font-weight:600;cursor:pointer}button[disabled]{opacity:.5}pre{background:#f5f7fb;padding:10px;border-radius:8px;font-size:12px;overflow:auto}
.ok{color:#1a7f37;font-weight:700}.bad{color:#c62828;font-weight:700}.msg{background:#fff7e6;border:1px solid #f5d58f;border-radius:8px;padding:10px 12px;margin-bottom:14px}</style>
<main><h1>Signhire operations</h1>
${msg ? `<div class="msg">${esc(msg)}</div>` : ''}
<div class="card"><b>Live release:</b> <code>${esc(cur)}</code> &nbsp;·&nbsp; <b>API:</b> <span class="${health === 'healthy' ? 'ok' : 'bad'}">${esc(health)}</span> &nbsp;·&nbsp; <a href="./">refresh</a></div>
<div class="card"><h2 style="margin:0 0 8px">Releases</h2><table>${rows || '<tr><td>No releases installed.</td></tr>'}</table>
<p style="color:#64748b;font-size:13px">Switching repoints the live site to the chosen release and restarts the API. If the API does not come back healthy within 60 seconds, the switch rolls back to the previous release by itself. Each switch is logged and emailed.</p></div>
<div class="card"><h2 style="margin:0 0 8px">Recent switches</h2><pre>${esc(tailLog())}</pre></div>
</main>`;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(await page(url.searchParams.get('msg') || ''));
  }
  if (req.method === 'POST' && url.pathname === '/switch') {
    let body = ''; req.on('data', (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => {
      const name = new URLSearchParams(body).get('name') || '';
      if (!/^[\w.-]{1,80}$/.test(name)) { res.writeHead(400); return res.end('bad release name'); }
      if (busy) { res.writeHead(303, { Location: './?msg=' + encodeURIComponent('A switch is already in progress.') }); return res.end(); }
      busy = true;
      execFile('sudo', ['-n', SWITCH, name], { timeout: 180000 }, (err, stdout, stderr) => {
        busy = false;
        const out = `${stdout || ''}${stderr || ''}`.trim().split('\n').slice(-3).join(' | ');
        const msg = err ? `Switch to ${name} failed: ${out}` : `Now on ${name}: ${out}`;
        res.writeHead(303, { Location: './?msg=' + encodeURIComponent(msg) });
        res.end();
      });
    });
    return;
  }
  res.writeHead(404); res.end('not found');
}).listen(PORT, '127.0.0.1', () => console.log(`ops page on 127.0.0.1:${PORT}`));
