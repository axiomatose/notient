/**
 * Component: renders the page backgrounds and their Settings thumbnails
 * Documentation: documentation/frontend/pages/backgrounds.md
 *
 * EXACT_ROOT=<exact checkout> bun tools/backgrounds/render.mjs     (needs `exact` and `cwebp` on PATH, and a Chromium for Playwright)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const WEBP = ['linen-weave', 'rain-prism'];
const here = import.meta.dir;
const out = join(here, '../../app/assets/backgrounds');
const { chromium } = await import(join(process.env.EXACT_ROOT ?? join(here, '../../../exact'), 'node_modules/playwright-core/index.mjs'));
const tmp = mkdtempSync(join(tmpdir(), 'backgrounds-'));
execFileSync('exact', ['--static-web', 'build', here, '--out', join(tmp, 'dist')], { stdio: ['ignore', 'ignore', 'inherit'] });
const server = Bun.serve({ port: 0, fetch: () => new Response(Bun.file(join(tmp, 'dist/index.html'))) });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 2560, height: 1600 } });
await page.goto(`http://localhost:${server.port}`);
await page.addStyleTag({ content: 'html,body{background:transparent!important}' });
const names = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="b-"]')].map((n) => n.dataset.testid.slice(2)));
for (const name of names) {
  const base = join(tmp, `${name}.png`);
  await page.locator(`[data-testid="b-${name}"]`).screenshot({ path: base });
  execFileSync('cwebp', ['-quiet', '-q', '92', '-sharp_yuv', base, '-o', join(out, `${name}.webp`)]);
  await page.locator(`[data-testid="t-${name}"]`).screenshot({ path: base, omitBackground: true });
  // Straight rows pack best as PNG, slanted lines as WebP. app.contract names each file, so keep `WEBP` and backdropTexture in step.
  if (WEBP.includes(name)) execFileSync('cwebp', ['-quiet', '-q', '70', '-alpha_q', '60', '-m', '6', base, '-o', join(out, `${name}-texture.webp`)]);
  else copyFileSync(base, join(out, `${name}-texture.png`));
  console.log(name, Math.round(statSync(join(out, `${name}.webp`)).size / 1024), 'KB', Math.round(statSync(join(out, `${name}-texture.${WEBP.includes(name) ? 'webp' : 'png'}`)).size / 1024), 'KB');
}
await browser.close();
server.stop();
rmSync(tmp, { recursive: true });
