/**
 * Component: the web app's build (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/build-web.mjs <out folder> [--check]     needs EXACT_ROOT and `exact` on the PATH
 *
 * Builds from a copy of the app (web-source.mjs changes a few things in it), then makes the result small enough to serve:
 * Exact writes the whole program into every page (15 MB, the same in each), so it moves to one file that is kept by the
 * browser, and everything big gets a .br and .gz beside it for the server to send as it is.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? join(app, 'dist'));

const work = mkdtempSync(join(tmpdir(), 'notient-web-'));
const parts = ['app.contract', 'app.forma', 'app.json', 'app.ts', 'data', 'modules', 'assets', 'package.json', 'tsconfig.json'];
try {
  for (const p of parts) if (existsSync(join(app, p))) cpSync(join(app, p), join(work, p), { recursive: true });
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: work, stdio: 'inherit' });
  run(process.execPath, join(app, 'scripts/web-source.mjs'), work);
  if (check) run('exact', 'check', 'web', 'app.contract');
  else {
    rmSync(out, { recursive: true, force: true });
    run('exact', 'build', 'web', '--out', out);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (check) process.exit(0);

const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const look = readFileSync(join(app, 'web/look.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, ' ');

const script = readFileSync(join(app, 'web/page.js'), 'utf8').replace(/^\/\*\*[\s\S]*?\*\/\s*/, '');

const programs = new Set();
for (const page of walk(out).filter((f) => f.endsWith('.html'))) {
  let html = readFileSync(page, 'utf8');
  html = html.replace(/<script>([\s\S]*?)<\/script>/g, (whole, js) => {
    if (js.length < 100_000) return whole;
    const name = `program.${createHash('sha256').update(js).digest('hex').slice(0, 16)}.js`;
    if (!programs.has(name)) writeFileSync(join(out, 'assets', name), js);
    programs.add(name);
    return `<script src="/assets/${name}"></script>`;
  });
  if (!html.includes('/assets/program.')) throw new Error(`build-web: ${page} has no program to move out`);
  html = html.replace('</head>', () => `<style>${look}</style><script>${script}</script></head>`);
  writeFileSync(page, html);
}
if (programs.size !== 1) throw new Error(`build-web: expected one program for all pages, found ${programs.size}`);

for (const file of walk(out).filter((f) => /\.(js|mjs|wasm|json|svg)$/.test(f) && statSync(f).size > 10_000)) {
  const body = readFileSync(file);
  writeFileSync(`${file}.gz`, gzipSync(body, { level: 9 }));
  writeFileSync(`${file}.br`, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }));
}
rmSync(join(out, 'provenance.json'), { force: true });
const size = walk(out).reduce((n, f) => n + statSync(f).size, 0);
console.log(`web app in ${basename(out)}: ${(size / 1e6).toFixed(0)} MB, program ${(statSync(join(out, 'assets', `${[...programs][0]}.br`)).size / 1e3).toFixed(0)} KB sent`);
