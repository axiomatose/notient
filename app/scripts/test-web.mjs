/**
 * Component: the web app's test (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/test-web.mjs <built web app> [server folder]
 *
 * Runs the built app in headless Chromium against the real API on an empty database: every page draws, a note saves, a card and
 * a note drag, a change made elsewhere shows by itself, tasks are planned, filtered and changed together, notes link to each other. With
 * SHOTS=<folder> it takes pictures of the notes' pages. Needs playwright-core in the server folder, and its Chromium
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

  // Planning: a start date, a repeat, a saved filter, and several tasks changed at once.
  const id = (name) => `[data-testid="${name}"]`;
  const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const at = (days) => Date.parse(`${iso(days)}T09:00:00`);
  const plan = (await call('POST', '/task-lists', { name: 'Plans' })).list;
  const [later, doneCol] = [(await call('POST', '/task-sections', { listId: plan.id, name: 'Later' })).section, (await call('POST', '/task-sections', { listId: plan.id, name: 'Done' })).section];
  for (const [title, more] of [['Prune roses', { dueAt: at(3), dueHasTime: false }], ['Oil hinges', { priority: 3 }], ['Clear gutters', { priority: 3, dueAt: at(40), dueHasTime: false }]]) await call('POST', '/tasks', { listId: plan.id, title, ...more });
  const rows = async () => (await call('GET', `/tasks/board?listId=${plan.id}`)).tasks;
  const row = async (title) => (await rows()).find((t) => t.title === title);
  const roses = await row('Prune roses');
  await page.goto(`${base}/tasks/${plan.id}`);
  await page.click(id(`task-open-${roses.id}`));
  await page.click(id('panel-start-add'));
  check('a start date is saved', await until(async () => (await row('Prune roses')).startAt === at(0)), await row('Prune roses'));
  await page.click(id('panel-repeat-open'));
  await page.click(id('panel-repeat-custom'));
  check('a custom repeat starts at every 2 days', await until(async () => (await row('Prune roses')).recurrence === 'FREQ=DAILY;INTERVAL=2'));
  await page.click(id('panel-unit-open'));
  await page.click(id('panel-unit-WEEKLY'));
  await page.click(id('panel-every-open'));
  await page.click(id('panel-every-3'));
  await page.click(id('panel-repeat-done'));
  check('it repeats every 3 weeks from the day it is done', await until(async () => (await row('Prune roses')).recurrence === 'FREQ=WEEKLY;INTERVAL=3;FROM=DONE'), await row('Prune roses'));
  check('the menu says so', await until(() => page.locator(id('panel-repeat-open')).getByText('Every 3 weeks').isVisible()));
  await page.click(id('drawer-grabber'));
  await page.click(id(`task-${roses.id}`));
  check('checked off, it moves to three weeks from today and stays open', await until(async () => { const t = await row('Prune roses'); return !t.isDone && t.sectionId === null && t.dueAt === at(21) && t.startAt === at(18); }), await row('Prune roses'));

  await page.click(id('side-due'));
  check('Today and Upcoming shows a task on the day it starts', await until(() => page.isVisible(id(`due-day-${iso(18)}`))));

  await page.click(id('side-tab-tasks'));
  await page.click(id('pane-new-filter'));
  await page.selectOption(id('filter-priority'), '3');
  await page.selectOption(id('filter-list-pick'), plan.id);
  await page.click(id('filter-save'));
  check('a new filter opens, named after what it asks', await until(() => page.getByText('High priority, In Plans').first().isVisible()));
  const filter = await until(async () => (await call('GET', '/task-filters')).filters[0]);
  check('it finds its tasks in every list', await until(async () => (await page.locator(`${id('filter-list')} [data-testid^="due-open-"]`).allTextContents()).map((t) => t.includes('Clear gutters') || t.includes('Oil hinges')).join() === 'true,true'));
  await page.click(id('filter-edit'));
  await page.fill(id('filter-name'), 'Urgent');
  await page.selectOption(id('filter-due'), 'none');
  await page.click(id('filter-save'));
  check('an edited filter shows its new name and tasks', await until(async () => (await page.locator(id(`side-filter-${filter.id}`)).innerText()).includes('Urgent') && (await page.locator('[data-testid^="due-open-"]').count()) === 1));
  await page.click(`[data-testid="due-check-${(await row('Oil hinges')).id}"]`);
  check('a task is checked off on a filter', await until(async () => (await row('Oil hinges')).sectionId === doneCol.id && (await page.isVisible(id('filter-empty')))));

  const select = async () => {
    await page.goto(`${base}/tasks/${plan.id}`);
    await page.click(id('list-menu'));
    await page.click(id('menu-select'));
    await page.click(id('select-all'));
  };
  await select();
  check('select all takes the open tasks', await until(async () => (await page.locator(id('select-count')).innerText()) === '2 selected'));
  await page.click(id('select-change'));
  await page.selectOption(id('change-day-mode'), 'set');
  await page.fill(id('change-day'), iso(5));
  await page.fill(id('change-tags'), 'garden, #spring');
  await page.selectOption(id('change-section'), later.id);
  await page.click(id('change-apply'));
  check('a day, tags and a section go to all of them', await until(async () => (await rows()).filter((t) => t.dueAt === at(5) && t.tags.join() === 'garden,spring' && t.sectionId === later.id).length === 2), await rows());
  await select();
  await page.click(id('select-delete'));
  await page.click(id('delete-tasks-confirm'));
  check('selected tasks are deleted', await until(async () => (await rows()).length === 1), await rows());

  // Notes that know each other: links, footnotes, callouts and folds, the outline, versions, today's note, a task from a line.
  const shot = async (name) => process.env.SHOTS && (await page.waitForTimeout(400)) === undefined && page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) });
  const write = async (title, bodyMarkdown) => (await call('POST', '/notes', { title, bodyMarkdown })).note;
  const text = async (n) => (await call('GET', `/notes/${n.id}`)).note.bodyMarkdown;
  const seen = (what) => until(() => page.locator(id(what)).first().isVisible());
  const gone = (what) => until(async () => (await page.locator(id(what)).count()) === 0);
  const shed = await write('The shed', 'Old and green.');
  const source = [
    '# Spring', 'Paint **the** [[The shed]], says [[the shed|the old plan]].[^why] And [[Fence]].', '', '- [ ] ask [[The shed]]', '',
    '> [!warning]- Mind the bees', '>   - [ ] Call the keeper', '> They sleep in `box 3`.', '',
    '## Tools', 'A brush.', '', '## Paint', 'Green, two tins.', '', '# Autumn', ...Array.from({ length: 40 }, (_, i) => `Line ${i}\n`), '## Leaves', 'Rake them.', '', '[^why]: It peels.',
  ].join('\n');
  const garden = await write('Garden year', source);
  await page.goto(`${base}/note/${garden.id}`);
  check('a note draws its links, callout and footnote', (await seen('view-note-link-1-p2')) && (await seen('view-callout-5')) && (await seen('view-footnote-1')));
  await shot('note');
  await page.click(id('view-fold-5'));
  await page.click(id('view-task-6'));
  check('a box in a folded callout is ticked in its own line', await until(async () => (await text(garden)).split('\n')[6] === '>   - [x] Call the keeper'), await text(garden));
  await shot('callout');
  await page.click(id('view-fold-0'));
  check('a heading folds what is under it', (await gone('view-head-9')) && (await page.locator(id('view-head-15')).isVisible()));
  await page.click(id('note-outline-open'));
  await shot('outline');
  await page.click(id('outline-12'));
  check('the outline unfolds and goes to a heading', await seen('view-head-12'));
  await page.click(id('note-outline-open'));
  await page.click(`${id('note-outline')} >> text="Leaves"`);
  check('and scrolls to one further down', await until(async () => { const box = await page.locator(id('note-body-view')).getByText('Leaves').boundingBox(); return box && box.y > 0 && box.y < 800; }));
  await page.locator(id('view-note-link-1-p2')).click();
  check('a link opens the other note', await until(() => page.url().endsWith(`/note/${shed.id}`)));
  check('which says what links to it', await seen(`note-backlink-${garden.id}`));
  await shot('backlinks');

  await page.click(id('note-edit'));
  await page.click(id('note-title-display'));
  await page.fill(id('note-title'), 'The barn');
  await page.click(id('note-save'));
  check('links follow a new title', await until(async () => (await text(garden)).includes('Paint **the** [[The barn]], says [[The barn|the old plan]].')), await text(garden));

  await page.click(id('note-edit'));
  await page.click(id('note-body'));
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n\nSee [[gard');
  await seen('link-suggest-0');
  await shot('suggest');
  await page.click(id('link-suggest-0'));
  await page.keyboard.type(' too\n\n- [ ] Buy nails');
  check('a title is offered while a link is typed', await until(async () => (await text(shed)).includes('See [[Garden year]] too')), await text(shed));
  await page.click(id('fmt-totask'));
  await page.selectOption(id('note-task-list'), plan.id);
  await shot('make-task');
  await page.click(id('note-task-make'));
  const nails = await until(async () => (await row('Buy nails')));
  check('a line becomes a task and a link to it', nails?.noteId === shed.id && (await until(async () => (await text(shed)).endsWith(`- [Buy nails](task:${nails.id})`))), await text(shed));
  await page.click(id('note-save'));
  await page.click('[data-testid^="view-task-link-"]');
  check('the link opens the task, which names its note', await until(() => page.locator(id('task-from-note')).getByText('The barn').isVisible()));
  await shot('task');
  await page.click(id('task-from-note'));
  await until(() => page.url().endsWith(`/note/${shed.id}`));

  await page.click(id('note-more'));
  await page.click(id('note-history-open'));
  const versions = page.locator('[data-testid^="history-"]').filter({ hasText: / words? · / });
  await versions.last().waitFor();
  await shot('history');
  await versions.last().click();
  check('an earlier version is shown', await until(() => page.locator(id('history-text')).getByText('Old and green.').isVisible()));
  await shot('version');
  await page.click(id('history-restore'));
  check('and brought back', await until(async () => (await text(shed)) === 'Old and green.'), await text(shed));
  check('on the page too', await until(async () => (await page.locator(id('note-body-view')).innerText()).trim() === 'Old and green.'));

  await page.click(id('note-more'));
  await page.click(id('note-history-open'));
  await versions.first().waitFor();
  await page.click(id(`side-note-${garden.id}`));
  check('another note does not keep the versions of the one before', (await until(() => page.url().endsWith(`/note/${garden.id}`))) && (await gone('history-back')));

  // A new title that only autosave wrote, and links that follow into the note opened next.
  const retitle = async (n, title) => {
    await page.click(id(`side-note-${n.id}`));
    await page.click(id('note-edit'));
    await page.click(id('note-title-display'));
    await page.fill(id('note-title'), title);
  };
  await retitle(shed, 'The hut');
  await until(async () => (await call('GET', `/notes/${shed.id}`)).note.title === 'The hut');
  await page.click(id(`side-note-${shed.id}`));
  check('links follow a title that was only autosaved', await until(async () => (await text(garden)).includes('[[The hut]]')), await text(garden));
  await retitle(shed, 'The den');
  await page.click(id(`side-note-${garden.id}`));
  check('and one left at once, which is saved', (await until(async () => (await text(garden)).includes('[[The den]]'))) && (await call('GET', `/notes/${shed.id}`)).note.title === 'The den', await text(garden));
  await page.click(id('view-task-3'));
  check('a box ticked there keeps the new links', await until(async () => (await text(garden)).split('\n')[3] === '- [x] ask [[The den]]'), await text(garden));

  await page.click(id('side-daily'));
  const daily = await until(async () => (await call('GET', '/notes')).notes.find((n) => n.folder === 'Daily'));
  check("today's note is made and opened", daily?.title === iso(0) && (await until(() => page.url().endsWith(`/note/${daily.id}`))) && (await until(() => page.getByText('Grateful for').first().isVisible())), daily);
  await shot('daily');
  await page.goto(base);
  await page.click(id('side-daily'));
  check('and opened again, not made twice', (await until(() => page.url().endsWith(`/note/${daily.id}`))) && (await call('GET', '/notes')).notes.filter((n) => n.folder === 'Daily').length === 1);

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
