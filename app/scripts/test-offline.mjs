/**
 * Component: the test of offline editing, in the web app (Exact 3)
 * Documentation: documentation/frontend/offline.md
 *
 * usage: node scripts/test-offline.mjs <built web app> [server folder]
 *
 * As test-web.mjs, with the connection cut in every way it can be: no server, a proxy's 503, a Wi-Fi's login page, and an
 * answer that is lost after the server did the work. Nothing may be lost, made twice, or written over somebody else's text.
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

const port = 8796;
const base = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), 'notient-offline-'));
const api = spawn('node', ['index.js'], {
  cwd: server,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, TMPDIR: data, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, DB_PATH: join(data, 'data.db'), WEB_DIST: dist, PUBLIC_URL: base, API_RATE_MAX: '100000', JWT_SECRET: 'test-secret-test-secret-test-secret', ENCRYPTION_MASTER_KEY: 'test-master-key-32-characters!!!' },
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
const id = (name) => `[data-testid="${name}"]`;

let browser;
try {
  if (!(await until(async () => (await fetch(`${base}/`)).ok, 20000))) throw new Error('the server did not start');
  const person = { email: 'web@example.com', password: 'Passw0rd!23', displayName: 'Web' };
  const joined = await (await fetch(`${base}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(person) })).json();
  const token = joined.accessToken ?? joined.token;
  const call = async (method, path, body) => (await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  const notes = async () => (await call('GET', '/notes')).notes;
  const note = async (title) => (await notes()).find((n) => n.title === title);

  const plan = (await call('POST', '/task-lists', { name: 'Plans' })).list;
  const rows = async () => (await call('GET', `/tasks/board?listId=${plan.id}`)).tasks;
  const task = async (title) => (await rows()).find((t) => t.title === title);
  const due = Date.parse('2099-01-10T09:00:00');
  for (const [title, more] of [['Oil hinges', {}], ['Clear gutters', { dueAt: due, recurrence: 'weekly' }], ['Old paint', {}]]) await call('POST', '/tasks', { listId: plan.id, title, ...more });
  const shed = (await call('POST', '/notes', { title: 'Shed', bodyMarkdown: 'Red.' })).note;
  const roof = (await call('POST', '/notes', { title: 'Roof', bodyMarkdown: 'Slate.' })).note;

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // How the connection is: "", "gone", "proxy", "wifi", "login"; or "lost": writes arrive, their answers do not.
  let line = '';
  const ours = (url) => /^\/(notes|note-|tasks|task-|tasklist-|profile|live|notifications|calendar|templates|auth|forgejo|agents)/.test(new URL(url).pathname);
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (line === '' || !['fetch', 'xhr'].includes(request.resourceType()) || !ours(request.url())) return route.continue();
    if (line === 'gone') return route.abort();
    if (line === 'proxy') return route.fulfill({ status: 503, contentType: 'text/html', body: '<h1>503</h1>' });
    if (line === 'wifi') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>Sign in to this Wi-Fi</p>' });
    if (line === 'login') return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"invalid_token"}' });
    if (request.method() !== 'GET') await route.fetch();
    return route.abort();
  });
  const signIn = async () => {
    await page.fill('[aria-label="Email"]', person.email);
    await page.fill('[aria-label="Password"]', person.password);
    await page.keyboard.press('Enter');
    return until(() => page.isVisible(id('sidebar')));
  };
  const sent = async () => {
    const good = await until(async () => !(await page.isVisible(id('side-waiting'))), 45000);
    if (!good) {
      failed += 1;
      console.log('FAIL it was not sent');
    }
    return good;
  };
  const waits = async (words) => {
    const good = await until(async () => (await page.innerText(id('side-waiting'))).includes(words), 12000);
    if (!good) {
      failed += 1;
      console.log(`FAIL nothing waits: ${words}`);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/waits-${Date.now()}.png` });
    }
    return good;
  };
  const write = async (n, text) => {
    await page.click(id(`side-note-${n.id}`));
    await page.click(id('note-edit'));
    await page.fill(id('note-body'), text);
  };
  const addTask = async (title) => {
    await page.click(id('add-task-fab')).catch(() => {});
    await page.fill(id('list-quick-draft'), title);
    await page.keyboard.press('Enter');
  };

  await page.goto(base);
  check('signs in', await signIn());
  await page.goto(`${base}/tasks/${plan.id}`);
  await until(() => page.getByText('Oil hinges').first().isVisible());

  // No server at all.
  line = 'gone';
  const hinges = await task('Oil hinges');
  await page.click(`[aria-label="Check off Oil hinges"]`);
  check('a task is ticked without a connection', await waits('1 change to send'));
  const gutters = await task('Clear gutters');
  await page.click(`[aria-label="Check off Clear gutters"]`);
  await waits('2 changes to send');
  await page.waitForTimeout(1500);
  check('and stays ticked on the page', !(await page.locator('[aria-label="Check off Oil hinges"]:not(:checked)').first().isVisible().catch(() => false)));
  await write(shed, 'Red.\n\nPaint it green.');
  check('a note is saved on the device', await until(async () => (await page.locator('text=/Saved on this device/').count()) > 0, 10000) && (await waits('3 changes')));
  await page.fill(id('note-body'), 'Red.\n\nPaint it green. Two coats.');
  await page.waitForTimeout(3500);
  await page.click(id(`side-note-${roof.id}`));
  await until(() => page.getByText('Slate.').first().isVisible());
  await page.click(id(`side-note-${shed.id}`));
  check('a note left and opened again has the new text', await until(() => page.getByText('Two coats.').first().isVisible()));
  await page.click(id('side-new-note'));
  await page.click(id('note-body'));
  await page.keyboard.type('Written on a train');
  check('a new note too', await waits('4 changes'), await page.innerText(id('side-waiting')).catch(() => ''));
  check('the server has none of it', (await call('GET', `/notes/${shed.id}`)).note.bodyMarkdown === 'Red.' && !(await note('Written on a train')) && !(await rows()).find((t) => t.id === hinges.id).isDone);
  await page.click(id(`side-note-${roof.id}`));
  await page.click(id(`side-note-${shed.id}`));
  check('the note reads as it was left', await until(() => page.getByText('Two coats.').first().isVisible()));

  line = '';
  check('it is all sent when the connection is back', await sent());
  check('the note, with the last words', (await call('GET', `/notes/${shed.id}`)).note.bodyMarkdown === 'Red.\n\nPaint it green. Two coats.', (await call('GET', `/notes/${shed.id}`)).note.bodyMarkdown);
  check('the new note, once', (await notes()).filter((n) => n.title === 'Written on a train').length === 1);
  check('the tick', (await rows()).find((t) => t.id === hinges.id)?.isDone ?? true);
  check('a repeating task went on by one week', (await rows()).find((t) => t.id === gutters.id)?.dueAt === due + 7 * 86400000, new Date((await task('Clear gutters'))?.dueAt ?? 0));

  // The server did the work, and the answer never came.
  line = 'lost';
  await page.click(id('side-new-note'));
  await page.click(id('note-body'));
  await page.keyboard.type('Half heard');
  await waits('1 change');
  check('a lost answer: the server has it already', await note('Half heard'));
  await page.keyboard.type(' and gone on');
  await page.waitForTimeout(3500);
  line = '';
  await sent();
  const heard = (await notes()).filter((n) => n.title === 'Half heard');
  check('there is one, with what was typed since', heard.length === 1 && heard[0].bodyMarkdown === 'Half heard and gone on', heard.map((n) => n.bodyMarkdown));

  // A proxy whose server is away, and a Wi-Fi that wants a login first.
  for (const [how, text] of [['proxy', 'Slate and tin.'], ['wifi', 'Slate, tin and moss.']]) {
    line = how;
    await write(roof, text);
    check(`${how}: the note waits`, await waits('1 change'));
    line = '';
    await sent();
    check(`${how}: and is sent`, (await call('GET', `/notes/${roof.id}`)).note.bodyMarkdown === text, (await call('GET', `/notes/${roof.id}`)).note.bodyMarkdown);
  }

  // Changed in two places.
  line = 'gone';
  await write(shed, 'My words.');
  await waits('1 change');
  await call('PATCH', `/notes/${shed.id}`, { bodyMarkdown: 'Their words.' });
  line = '';
  await sent();
  const mine = await until(() => note('Shed (edited offline)'));
  check('a note changed in two places keeps both texts', mine?.bodyMarkdown === 'My words.' && (await call('GET', `/notes/${shed.id}`)).note.bodyMarkdown === 'Their words.', mine);
  check('and the editor goes on in the copy', await until(() => page.url().endsWith(`/note/${mine?.id}`)), page.url());
  await page.waitForTimeout(3500);
  check('which leaves the other alone', (await call('GET', `/notes/${shed.id}`)).note.bodyMarkdown === 'Their words.' && (await note('Shed (edited offline)'))?.bodyMarkdown === 'My words.');
  line = 'gone';
  await write(roof, 'Only slate.');
  await waits('1 change');
  await call('PATCH', `/notes/${roof.id}`, { isPinned: true });
  line = '';
  await sent();
  check('a pin set elsewhere is no such thing', (({ bodyMarkdown, isPinned }) => bodyMarkdown === 'Only slate.' && isPinned)((await call('GET', `/notes/${roof.id}`)).note) && !(await note('Roof (edited offline)')), (await notes()).map((n) => [n.title, n.bodyMarkdown, n.isPinned]));

  // Closed and opened again with something waiting; refused; signed out.
  await page.goto(`${base}/tasks/${plan.id}`);
  await until(() => page.getByText('Old paint').first().isVisible());
  const paint = await task('Old paint');
  line = 'gone';
  await page.click(`[aria-label="Check off Old paint"]`);
  await waits('1 change');
  await call('PATCH', `/tasks/${paint.id}`, { listId: (await call('POST', '/task-lists', { name: 'Else' })).list.id });
  await page.goto(`${base}/tasks/${plan.id}`);
  check('it still waits after the app was closed', await waits('1 change'));
  check('and the list is there without a connection', await until(() => page.getByText('Clear gutters').first().isVisible()));
  line = 'login';
  await page.goto(base);
  // (The page shows its sign-in for a moment before the login is read.)
  await until(() => page.isVisible(id('sidebar')));
  check('a login the server does not know leads to sign-in', await until(async () => !(await page.isVisible(id('sidebar'))) && (await page.isVisible('[aria-label="Email"]')), 15000));
  line = '';
  check('it waits for the next sign-in', (await signIn()) && (await sent()) && (await until(async () => (await call('GET', `/tasks/${paint.id}`)).task.isDone)));

  await page.goto(`${base}/tasks/${plan.id}`);
  await until(() => page.getByText('Clear gutters').first().isVisible());
  const other = await (await fetch(`${base}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'two@example.com', password: person.password }) })).json();
  check('somebody else is there', other.token);
  line = 'gone';
  await write(roof, 'Too late.');
  await waits('1 change');
  await fetch(`${base}/notes/${roof.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  line = '';
  await sent();
  check('text for a note that is gone is kept too', (await until(() => note('Roof (edited offline)')))?.bodyMarkdown === 'Too late.');

  check('no errors on the page', errors.length === 0, errors);
} catch (e) {
  failed += 1;
  console.error(e);
} finally {
  await browser?.close();
  api.kill();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
