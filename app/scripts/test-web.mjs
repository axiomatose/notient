/**
 * Component: the web app's test (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/test-web.mjs <built web app> [server folder]
 *
 * Runs the built app in headless Chromium against the real API on an empty database: every page draws, a note saves, a card and
 * a note drag, a change made elsewhere shows by itself. Needs playwright-core in the server folder, and its Chromium
 * (CHROMIUM names another).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = resolve(process.argv[2] ?? 'dist');
const server = resolve(process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '../../server'));
const { chromium } = createRequire(join(server, 'package.json'))('playwright-core');

const port = 8797;
const base = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), 'notient-test-'));
const api = spawn('node', ['index.js'], {
  cwd: server,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, DB_PATH: join(data, 'data.db'), WEB_DIST: dist, PUBLIC_URL: base, API_RATE_MAX: '100000', JWT_SECRET: 'test-secret-test-secret-test-secret', ENCRYPTION_MASTER_KEY: 'test-master-key-32-characters!!!' },
});

let failed = 0;
const check = (name, good, seen = '') => {
  if (!good) failed += 1;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : ` ${JSON.stringify(seen)}`}`);
};
const until = async (ask, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
    const v = await Promise.resolve(ask()).catch(() => null);
    if (v) return v;
  }
  return null;
};

let browser;
try {
  if (!(await until(async () => (await fetch(`${base}/`)).ok, 20000))) throw new Error('the server did not start');
  const person = { email: 'web@example.com', password: 'Passw0rd!23', displayName: 'Web' };
  const joined = await (await fetch(`${base}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(person) })).json();
  const token = joined.accessToken ?? joined.token;
  const call = async (method, path, body) => (await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto(base);
  await page.fill('[aria-label="Email"]', person.email);
  await page.fill('[aria-label="Password"]', person.password);
  await page.keyboard.press('Enter');
  check('signs in', await until(() => page.isVisible('[data-testid="side-tasks-fold"], [data-testid="sidebar"]')));

  await page.click('[data-testid="pane-add-note"], [data-testid="empty-add-note"], [data-testid="side-new-note"]');
  await page.click('[data-testid="note-body"]');
  await page.keyboard.type('# From the web\n\nTyped **here**');
  const note = await until(async () => (await call('GET', '/notes')).notes.find((n) => n.body.includes('<strong>here</strong>')));
  check('a typed note is saved', note);

  const list = (await call('GET', '/task-lists')).lists.find((l) => l.viewMode === 'board');
  const board = await call('GET', `/tasks/board?listId=${list.id}`);
  const column = (id) => `[id="board-list-${id}"]`;
  const card = board.tasks.find((t) => !t.isDone && t.sectionId);
  const other = board.sections.find((s) => s.id !== card.sectionId && !/done/i.test(s.name));

  // Each page opened by its address: one unknown icon or image keeps a whole page from drawing.
  for (const [path, mark] of [
    ['/', '[data-testid="notes-recent"]'],
    [`/note/${note?.id}`, 'text="From the web"'],
    ['/tasks', '[data-testid="tasks-recent"]'],
    ['/calendar', '[data-testid="today-button"]'],
    ['/settings', '[data-testid="settings-tab-integrations"]'],
    ['/trash', '[data-testid="sidebar"]'],
    ['/due', '[data-testid="side-due"]'],
    ['/archive', '[data-testid="sidebar"]'],
    [`/task/${card.id}`, '[aria-label="Add a comment"], [aria-label="New note"]'],
    [`/tasks/${list.id}`, column(other.id)],
  ]) {
    await page.goto(base + path);
    check(`draws ${path.replace(/[\w-]{15,}/, ':id')}`, await until(() => page.locator(mark).first().isVisible()), errors);
  }

  await until(() => page.isVisible(`[data-testid="board-grip-${card.id}"]`));
  await page.waitForTimeout(500);
  await page.dragAndDrop(`[data-testid="board-grip-${card.id}"]`, column(other.id));
  check('a dragged card moves', await until(async () => (await call('GET', `/tasks/board?listId=${list.id}`)).tasks.find((t) => t.id === card.id)?.sectionId === other.id));

  await call('POST', '/tasks', { listId: list.id, title: 'Made elsewhere' });
  check('a change made elsewhere shows by itself', await until(() => page.locator('text="Made elsewhere"').first().isVisible(), 5000));

  await page.click('[aria-label="List options"]');
  const menu = await until(async () => (await page.locator('[popover]:popover-open').first().boundingBox())?.x > 700);
  check('a menu opens at its button', menu);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('archive');
  const command = await until(() => page.isVisible('[data-testid="found-command-archive"]'));
  await page.keyboard.press('Enter');
  check('the search box runs a command', command && (await until(() => page.url().endsWith('/archive'))));

  check('no errors in the console', errors.length === 0, errors);
} catch (e) {
  failed += 1;
  console.error(e);
} finally {
  await browser?.close();
  api.kill();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
