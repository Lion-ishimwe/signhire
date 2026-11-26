// Copies the browser runtimes we self-host from node_modules into public/ so
// candidates never load anything from a third-party CDN:
//   /mediapipe/wasm  MediaPipe vision (face check on interviews)
//   /pyodide         Pyodide core (Python code questions)
//   /sqljs           sql.js (SQL code questions)
// Runs before `dev` and `build`; the copied files are git-ignored.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');
const pub = path.join(root, 'public');
let n = 0;
function copy(srcDir, dstDir, keep) {
  if (!existsSync(srcDir)) { console.error(`copy-runtimes: missing ${srcDir} (run npm install)`); process.exit(1); }
  mkdirSync(dstDir, { recursive: true });
  for (const f of readdirSync(srcDir)) {
    if (!keep(f)) continue;
    copyFileSync(path.join(srcDir, f), path.join(dstDir, f));
    n++;
  }
}
copy(path.join(nm, '@mediapipe', 'tasks-vision', 'wasm'), path.join(pub, 'mediapipe', 'wasm'), (f) => /^vision_wasm_(nosimd_)?internal\.(js|wasm)$/.test(f));
copy(path.join(nm, 'pyodide'), path.join(pub, 'pyodide'), (f) => ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].includes(f));
// sql.js ships a Node build (sql-wasm.*) and a browser build (sql-wasm-browser.*); bundlers pick the browser one
copy(path.join(nm, 'sql.js', 'dist'), path.join(pub, 'sqljs'), (f) => ['sql-wasm.js', 'sql-wasm.wasm', 'sql-wasm-browser.js', 'sql-wasm-browser.wasm'].includes(f));
console.log(`copy-runtimes: ${n} files -> public/{mediapipe,pyodide,sqljs}`);
