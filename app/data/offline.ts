/**
 * Component: requests that outlive a lost connection: answers kept on the device, and changes that wait for the server
 * Documentation: documentation/frontend/offline.md
 *
 * Reads the app needs are kept as the server sent them. A note or task changed while the server cannot be reached waits here,
 * is laid over every answer until it is sent, and goes out in order. app.ts keeps nothing between calls and has several under
 * way at a time, so the queue is only ever changed in one step (`swapCache`).
 */
import { loadCache, newId, openStore, saveCache, send, sendShared, settleShared, shared, swapCache, tellShare } from './platform';
import type { Store } from './platform';

type Row = Record<string, unknown>;
/**
 * `rev` grows when more is typed into a change that may be on its way. `bases`: what the note may say on the server for its text to
 * be replaced: what it was changed from, and any text sent without an answer. `out`: the text of now may have been sent.
 */
type Waiting = { key: string; rev: number; out: boolean; kind: 'note' | 'task'; id: string; method: 'POST' | 'PATCH'; body: Row; bases: string[]; title: string; copyId: string; tries: number; at: number };
type Refused = Waiting & { error: string };
type Copy = { key: string; id: string; copyId: string; title: string };
/** `busy`: one call is sending until then, unless it was cut off. */
type Queue = { who: string; busy: number; waiting: Waiting[]; refused: Refused[]; copies: Copy[] };
export type Got = { status: number; body: string; stale: boolean; waits: boolean };

// A send can be cut off (the app closed), and then holds the others up this long. Two at a time do no harm: the server takes each
// change once.
const LEASE = 30000;
const OWN = Object.freeze(['baseMarkdown', 'utcOffset', 'doneFor']); // told to the server only

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const parsed = (s: string): Row => {
  try {
    const v: unknown = JSON.parse(s);
    return isRow(v) ? v : {};
  } catch {
    return {};
  }
};
const field = (row: Row, name: string): unknown => new Map(Object.entries(row)).get(name);
const has = (row: Row, name: string): boolean => Object.keys(row).includes(name);
const without = (row: Row, names: readonly string[]): Row => Object.fromEntries(Object.entries(row).filter(([k]) => !names.includes(k)));
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);

const whoIs = (store: Store): string => (store.get('token') === '' || store.get('email') === '' ? '' : `${store.server} ${store.get('email')}`);
// File names take letters and digits only. Two sums, so that two addresses do not meet in one.
const named = (kind: string, s: string): string => {
  let [a, b] = [2166136261, 5381];
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = (Math.imul(b, 33) + s.charCodeAt(i)) | 0;
  }
  return `${kind}-${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
};

// --- Answers kept

const NOTES = '/notes?includeDeleted=true';
const SHARED = '/task-list-shares/shared-with-me';
const keeps = (path: string): boolean =>
  [NOTES, '/note-folders', '/task-lists', SHARED, '/note-shares/shared-with-me', '/tasklist-folders', '/tasks', '/profile'].includes(path)
  || ['/tasks/board?listId=', '/tasks?parentId=', '/tasks/due?'].some((p) => path.startsWith(p));
// (The notes keep the name they had before; a day's list of what is due replaces the last one's.)
const nameOf = (who: string, path: string): string => (path === NOTES ? 'notes' : named('read', `${who} ${path.startsWith('/tasks/due?') ? '/tasks/due' : path}`));
async function keep(who: string, path: string, body: string): Promise<void> {
  try {
    await saveCache({ name: nameOf(who, path), text: `${who}\n${body}` });
  } catch { /* best effort */ }
}
async function kept(who: string, path: string): Promise<string> {
  try {
    const found = await loadCache({ name: nameOf(who, path) });
    return found.startsWith(`${who}\n`) ? found.slice(who.length + 1) : '';
  } catch {
    return '';
  }
}

// The text saved last goes to the server without the notes being read again: the kept notes may be behind it.
type Last = { id: string; title: string; text: string; version: number };
async function lastSaved(who: string): Promise<Last> {
  const v = parsed(await kept(who, 'last'));
  return { id: text(v.id), title: text(v.title), text: text(v.text), version: typeof v.version === 'number' ? v.version : 0 };
}
async function noteSaved(who: string, body: string): Promise<void> {
  const note = parsed(body).note;
  if (isRow(note) && typeof note.bodyMarkdown === 'string') await keep(who, 'last', JSON.stringify({ id: note.id, title: note.title, text: note.bodyMarkdown, version: note.version }));
}
const caughtUp = (rows: Row[], last: Last): Row[] =>
  rows.map((n) => (n.id === last.id && last.version > (typeof n.version === 'number' ? n.version : 0) ? { ...n, title: last.title, bodyMarkdown: last.text, version: last.version } : n));

// --- The queue

const queueName = (who: string): string => named('waiting', who);
const queueFrom = (who: string, s: string): Queue => {
  const v = parsed(s) as Partial<Queue>;
  if (v.who !== who) return { who, busy: 0, waiting: [], refused: [], copies: [] };
  return { who, busy: v.busy ?? 0, waiting: v.waiting ?? [], refused: v.refused ?? [], copies: v.copies ?? [] };
};
async function readQueue(who: string): Promise<Queue> {
  return queueFrom(who, await loadCache({ name: queueName(who) }));
}
/** Changes the queue in one step; `work` may run again when another call was faster, and says null to leave it. */
async function change(who: string, work: (q: Queue) => Queue | null): Promise<Queue> {
  for (let i = 0; i < 50; i++) {
    const before = await loadCache({ name: queueName(who) });
    const next = work(queueFrom(who, before));
    if (next === null) return queueFrom(who, before);
    if (await swapCache({ name: queueName(who), before, text: JSON.stringify(next) })) return next;
  }
  throw new Error('The change could not be kept on this device.');
}

// --- What waits, laid over an answer

const laid = (row: Row, w: Waiting): Row => {
  const more = without(w.body, OWN);
  const done = has(more, 'isDone') ? { completedAt: more.isDone === true ? w.at : null } : {};
  const gone = has(more, 'deletedAt') ? { deletedAt: more.deletedAt === null ? null : w.at } : {};
  return { ...row, ...more, ...done, ...gone, updatedAt: w.at };
};
const made = (w: Waiting): Row =>
  w.kind === 'note'
    ? { isPinned: false, tags: [], folder: null, deletedAt: null, version: 0, ...w.body, body: '', createdAt: w.at, updatedAt: w.at }
    : { isDone: false, tags: [], deletedAt: null, version: 0, subtaskCount: 0, ...without(w.body, ['notes']), createdAt: w.at, updatedAt: w.at };
/** The rows with what waits for them. A new one comes first when `mine` says it belongs here; one that arrived already is left alone. */
function over(rows: Row[], waiting: Waiting[], mine: (row: Row) => boolean): Row[] {
  let all = rows;
  for (const w of waiting) {
    if (w.method === 'PATCH') all = all.map((r) => (r.id === w.id ? laid(r, w) : r));
    else if (!all.some((r) => r.id === w.id) && mine(w.body)) all = [made(w), ...all];
  }
  return all;
}
const query = (path: string, name: string): string => {
  const found = path.slice(path.indexOf('?') + 1).split('&').find((p) => p.startsWith(`${name}=`));
  return decodeURIComponent((found ?? '').slice(name.length + 1));
};
const there = (r: Row): boolean => r.deletedAt === null || r.deletedAt === undefined || r.deletedAt === 0;

async function lay(who: string, path: string, body: string, q: Queue): Promise<string> {
  if (q.waiting.length === 0) return body;
  const all = parsed(body);
  if (path === NOTES) return JSON.stringify({ ...all, notes: over(rowsOf(all.notes), q.waiting.filter((w) => w.kind === 'note'), () => true) });
  const tasks = q.waiting.filter((w) => w.kind === 'task');
  if (tasks.length === 0 || !path.startsWith('/tasks')) return body;
  if (path.startsWith('/tasks/board?')) {
    const listId = query(path, 'listId');
    const under = over(rowsOf(all.subtasks), tasks, (b) => b.listId === listId && text(b.parentId) !== '').filter(there);
    const top = over(rowsOf(all.tasks), tasks, (b) => b.listId === listId && text(b.parentId) === '').filter(there);
    const count = (id: unknown): number => under.filter((s) => s.parentId === id).length;
    return JSON.stringify({ ...all, tasks: top.map((t) => ({ ...t, subtaskCount: count(t.id) })), subtasks: under.filter((s) => top.some((t) => t.id === s.parentId)) });
  }
  if (path.startsWith('/tasks?parentId=')) {
    const parent = query(path, 'parentId');
    return JSON.stringify({ ...all, tasks: over(rowsOf(all.tasks), tasks, (b) => b.parentId === parent).filter(there) });
  }
  if (path.startsWith('/tasks/due?')) {
    // A task can be given a date, or a nearer one: its row may have to come from its list.
    const before = Number(query(path, 'before'));
    const near = (v: unknown): boolean => typeof v === 'number' && v > 0 && v < before;
    let rows = rowsOf(all.tasks);
    const lists = await listsOf(who);
    for (const id of new Set(tasks.map((w) => w.id))) {
      if (rows.some((r) => r.id === id)) continue;
      const row = await taskRow(who, id);
      const list = lists.find((l) => l.id === row?.listId);
      if (row) rows = [...rows, { ...row, listName: list?.name ?? '', listColor: list?.color ?? '' }];
    }
    return JSON.stringify({ ...all, tasks: over(rows, tasks, () => false).filter((r) => there(r) && r.isDone !== true && (near(r.dueAt) || near(r.startAt))) });
  }
  return JSON.stringify({ ...all, tasks: over(rowsOf(all.tasks), tasks, (b) => text(b.parentId) === '').filter(there) });
}

async function listsOf(who: string): Promise<Row[]> {
  const [own, shared] = [parsed(await kept(who, '/task-lists')), parsed(await kept(who, SHARED))];
  return [...rowsOf(own.lists), ...rowsOf(shared.lists)];
}
/** A task as it was last read, from the list it is in, or as it was made here. */
async function taskRow(who: string, id: string): Promise<Row | null> {
  for (const list of await listsOf(who)) {
    const board = parsed(await kept(who, `/tasks/board?listId=${encodeURIComponent(text(list.id))}`));
    const row = [...rowsOf(board.tasks), ...rowsOf(board.subtasks)].find((t) => t.id === id);
    if (row) return { ...row, listId: list.id };
  }
  for (const path of ['/tasks', '/tasks/due?']) {
    const row = rowsOf(parsed(await kept(who, path)).tasks).find((t) => t.id === id);
    if (row) return row;
  }
  const w = (await readQueue(who)).waiting.find((x) => x.id === id && x.method === 'POST');
  return w ? made(w) : null;
}

// --- Taking a change in

type Fresh = Omit<Waiting, 'key' | 'copyId' | 'out'>;

const blank = (v: unknown): string => JSON.stringify(v === undefined || v === '' || v === 0 || v === false || v === 'none' || (Array.isArray(v) && v.length === 0) ? null : v);
/** What a write really changes: the editors send every field, and one changed elsewhere meanwhile must not be put back. */
const differs = (body: Row, row: Row): Row => Object.fromEntries(Object.entries(body).filter(([k, v]) => !has(row, k) || blank(v) !== blank(field(row, k))));

/** The change as it would wait, or null when it only works with the server: boards of a repo, sorting, other lists, all else. */
async function waitable(who: string, method: string, path: string, body: string): Promise<Fresh | null> {
  const [, kinds, rawId] = path.split('/');
  const kind = kinds === 'notes' ? 'note' : kinds === 'tasks' ? 'task' : '';
  // (Which text it was made from is kept as `bases` here.)
  const asked = without(parsed(body), ['baseMarkdown']);
  const fresh = method === 'POST' && rawId === undefined && text(asked.id) !== '';
  if (kind === '' || path.includes('?') || path.split('/').length > 3 || (!fresh && (method !== 'PATCH' || rawId === undefined))) return null;
  const id = fresh ? text(asked.id) : decodeURIComponent(rawId ?? '');
  const plain = { rev: 1, kind, id, tries: 0, at: Date.now() } as const;
  if (kind === 'note') {
    if (fresh) return { ...plain, method: 'POST', body: asked, bases: [], title: text(asked.title) };
    const last = await lastSaved(who);
    const rows = caughtUp(rowsOf(parsed(await kept(who, NOTES)).notes), last);
    const waiting = (await readQueue(who)).waiting.filter((w) => w.id === id);
    const row = over(rows, waiting, () => true).find((n) => n.id === id);
    const title = text(asked.title) !== '' ? text(asked.title) : text(row?.title);
    if (!row) return { ...plain, method: 'PATCH', body: asked, bases: last.id === id ? [last.text] : [], title };
    return { ...plain, method: 'PATCH', body: has(asked, 'deletedAt') ? asked : differs(asked, row), bases: typeof row.bodyMarkdown === 'string' ? [row.bodyMarkdown] : [], title };
  }
  const row = fresh ? asked : await taskRow(who, id);
  const list = (await listsOf(who)).find((l) => l.id === row?.listId);
  if (!row || !list || typeof list.provider === 'string' || has(asked, 'sortOrder')) return null;
  if (fresh) return { ...plain, method: 'POST', body: asked, bases: [], title: text(asked.title) };
  const now = over([row], (await readQueue(who)).waiting.filter((w) => w.id === id && w.method === 'PATCH'), () => false).at(0) ?? row;
  const more = has(asked, 'deletedAt') ? asked : differs(asked, now);
  if (has(more, 'listId')) return null;
  const real = Object.keys(more).filter((k) => !OWN.includes(k));
  // A repeating task moves on from the date it was ticked for, once.
  const ticked = more.isDone === true ? { utcOffset: asked.utcOffset, doneFor: typeof now.dueAt === 'number' ? now.dueAt : null } : {};
  return { ...plain, method: 'PATCH', body: real.length === 0 ? {} : { ...without(more, OWN), ...ticked }, bases: [], title: text(asked.title) !== '' ? text(asked.title) : text(row.title) };
}

/** Whether `more` can go into `w`: a new task cannot be made deleted, and a tick stays apart from a new date. */
const joins = (w: Waiting, more: Row): boolean => {
  if (has(more, 'deletedAt') || has(w.body, 'deletedAt')) return false;
  if (w.kind === 'note') return true;
  const [was, is] = [has(w.body, 'isDone'), has(more, 'isDone')];
  return w.method === 'POST' ? !is : was === is;
};
/** `out`: it was sent, and no answer came. */
async function wait(who: string, w: Fresh, out: boolean): Promise<void> {
  if (Object.keys(w.body).length === 0) return;
  const [key, copyId] = [await newId(), await newId()];
  await change(who, (q) => {
    const last = q.waiting.filter((x) => x.id === w.id).at(-1);
    if (!last || w.method === 'POST' || !joins(last, w.body)) return { ...q, waiting: [...q.waiting, { ...w, bases: has(w.body, 'bodyMarkdown') ? w.bases : [], key, copyId, out }] };
    // An untick takes back what the tick asked for.
    const body = { ...(has(w.body, 'isDone') ? without(last.body, OWN) : last.body), ...w.body };
    const typed = has(w.body, 'bodyMarkdown');
    const had = has(last.body, 'bodyMarkdown');
    const bases = !typed ? last.bases : !had ? w.bases : last.out ? [...last.bases, text(last.body.bodyMarkdown)].slice(-20) : last.bases;
    return { ...q, waiting: q.waiting.map((x) => (x.key === last.key ? { ...x, rev: x.rev + 1, body, bases, title: w.title, at: w.at, out: typed ? out : x.out } : x)) };
  });
}

// --- Sending

/** No answer of Notient's own: nothing there, a proxy whose server is away, or the page of a Wi-Fi that wants a login. */
const away = (got: { status: number; body: string }): boolean => {
  const page = got.body.trim();
  return got.status === 0 || (got.status >= 502 && got.status <= 504 && text(parsed(page).error) === '') || (got.status >= 200 && got.status < 300 && page.startsWith('<'));
};
const said = (status: number, body: string): string => {
  const message = text(parsed(body).message);
  if (status === 404) return 'It is gone, or not shared with you any more.';
  if (status === 403) return 'You can’t change this one.';
  return message !== '' ? message : 'The server had a problem.';
};

/** The queue after `w` was answered; null: nothing more can be sent now. `w` may have grown since it was read. */
function answered(q: Queue, w: Waiting, got: { status: number; body: string }): Queue | null {
  const now = q.waiting.find((x) => x.key === w.key);
  if (!now) return q;
  const put = (more: Waiting[]): Waiting[] => q.waiting.flatMap((x) => (x.key === w.key ? more : [x]));
  const answer = parsed(got.body);
  const row = w.kind === 'note' ? answer.note : answer.task;
  if (got.status >= 200 && got.status < 300) {
    if (!isRow(row) || row.id !== w.id) return null;
    // Made before, by a send without an answer: the server then has the first of it. Or more was typed while it was on its way.
    const left = w.method === 'POST' ? differs(without(now.body, ['id', 'notes', 'parentId']), row) : now.rev === w.rev ? {} : now.body;
    if (Object.keys(left).length === 0) return { ...q, waiting: put([]) };
    return { ...q, waiting: put([{ ...now, method: 'PATCH', body: left, bases: [...now.bases, text(w.body.bodyMarkdown)], out: false, tries: 0 }]) };
  }
  if (away(got) || got.status === 401 || got.status === 429) return null;
  if (got.status >= 500 && now.tries < 4) return { ...q, busy: 0, waiting: put([{ ...now, tries: now.tries + 1 }]) };
  if (got.status === 404 && has(w.body, 'deletedAt')) return { ...q, waiting: put([]) };
  if (w.kind === 'note' && w.method === 'PATCH' && has(now.body, 'bodyMarkdown') && [403, 404, 409].includes(got.status)) {
    // The note says something else by now, or is gone: what was written here becomes a note of its own.
    const title = `${now.title.trim() === '' ? 'Untitled' : now.title.trim()} (edited offline)`;
    const copy: Waiting = { ...now, key: now.copyId, rev: 1, id: now.copyId, method: 'POST', body: { id: now.copyId, title, bodyMarkdown: now.body.bodyMarkdown }, bases: [], out: false, title, tries: 0 };
    const rest = without(now.body, ['title', 'bodyMarkdown']);
    const others: Waiting[] = got.status === 409 && Object.keys(rest).length > 0 ? [{ ...now, body: rest, bases: [], out: false, tries: 0 }] : [];
    return { ...q, waiting: put([copy, ...others]), copies: [...q.copies, { key: now.key, id: now.id, copyId: now.copyId, title: now.title }] };
  }
  return { ...q, waiting: put([]), refused: [...q.refused, { ...now, error: said(got.status, got.body) }] };
}

/** Taken for sending: what goes next is marked before it goes, so that a send that is cut off is known. */
const going = (q: Queue, busy: number): Queue => ({ ...q, busy: q.waiting.length === 0 ? 0 : busy, waiting: q.waiting.map((w, i) => (i === 0 ? { ...w, out: true } : w)) });

/** Sends what waits here, then what other apps shared to Notient (documentation/frontend/sharing.md). Says how many it settled. */
export async function sendWaiting(): Promise<number> {
  const settled = await sendChanges();
  const store = await openStore();
  return whoIs(store) === '' ? settled : settled + (await sendShared({ server: store.server, email: store.get('email') }));
}

/** In order, until it is done or the server is away. Only one call does so at a time. */
async function sendChanges(): Promise<number> {
  const who = whoIs(await openStore());
  if (who === '') return 0;
  let mine = 0;
  let q = await change(who, (x) => {
    mine = 0;
    if (x.waiting.length === 0 || x.busy > Date.now()) return null;
    mine = Date.now() + LEASE;
    return going(x, mine);
  });
  if (mine === 0) return 0;
  let settled = 0;
  for (let i = 0; i < 1000; i++) {
    const w = q.waiting.at(0);
    // Somebody else may have signed in meanwhile: their login is not to carry these.
    const store = await openStore();
    if (!w || whoIs(store) !== who) break;
    const body = w.bases.length === 0 || !has(w.body, 'bodyMarkdown') || w.method === 'POST' ? w.body : { ...w.body, baseMarkdown: w.bases };
    const got = await send(store, w.method, `/${w.kind}s${w.method === 'POST' ? '' : `/${encodeURIComponent(w.id)}`}`, JSON.stringify(body));
    let stop = false;
    q = await change(who, (x) => {
      const next = answered(x, w, got);
      stop = next === null || (got.status >= 500 && next.waiting.some((y) => y.key === w.key));
      return next === null ? { ...x, busy: 0 } : stop ? { ...next, busy: 0 } : going(next, Date.now() + LEASE);
    });
    if (stop) return settled;
    if (w.kind === 'note' && got.status >= 200 && got.status < 300) await noteSaved(who, got.body);
    settled += 1;
  }
  await change(who, (x) => ({ ...x, busy: 0 }));
  return settled;
}

/** What can be chosen where something is shared to Notient: titles of notes, newest first, and lists that are no repo's board. */
async function tellPlaces(store: Store, who: string): Promise<void> {
  try {
    const tagged = (n: Row): boolean => Array.isArray(n.tags) && n.tags.includes('vault');
    const when = (n: Row): number => (typeof n.updatedAt === 'number' ? n.updatedAt : 0);
    const notes = rowsOf(parsed(await kept(who, NOTES)).notes).filter((n) => there(n) && !tagged(n)).sort((a, b) => when(b) - when(a)).slice(0, 1000);
    const mayWrite = (l: Row): boolean => l.permission !== 'read' && l.permission !== 'view';
    const lists = (await listsOf(who)).filter((l) => there(l) && typeof l.provider !== 'string' && mayWrite(l));
    const row = (r: Row, name: unknown): { id: string; name: string } => ({ id: text(r.id), name: text(name).trim() === '' ? 'Untitled' : text(name) });
    await tellShare({ places: JSON.stringify({ server: store.server, email: store.get('email'), notes: notes.map((n) => row(n, n.title)), lists: lists.map((l) => row(l, l.name)) }) });
  } catch { /* best effort */ }
}

// --- The app's requests

/** One request. A read is answered from what was kept when the server is away (`stale`); a change then waits (`waits`). */
export async function ask(store: Store, method: string, path: string, body: string): Promise<Got> {
  const who = whoIs(store);
  const as = (got: { status: number; body: string }): Got => ({ status: away(got) ? 0 : got.status, body: got.body, stale: false, waits: false });
  if (who === '') return as(await send(store, method, path, body));
  if (method === 'GET') {
    const got = as(await send(store, method, path, body));
    if (!keeps(path)) return got;
    if (got.status === 0) {
      const found = await kept(who, path);
      if (found === '') return got;
      const now = parsed(found);
      const base = path === NOTES ? JSON.stringify({ ...now, notes: caughtUp(rowsOf(now.notes), await lastSaved(who)) }) : found;
      return { status: 200, body: await lay(who, path, base, await readQueue(who)), stale: true, waits: false };
    }
    if (got.status !== 200) return got;
    // (What waits is not sent from here: Exact drops a read that is asked for again, and the send would stop halfway.)
    await keep(who, path, got.body);
    if ([NOTES, '/task-lists', SHARED].includes(path)) await tellPlaces(store, who);
    return { ...got, body: await lay(who, path, got.body, await readQueue(who)) };
  }
  const waiting = (await readQueue(who)).waiting.length > 0;
  let w = waiting ? await waitable(who, method, path, body) : null;
  let out = false;
  if (w === null) {
    // It may be about something that still waits: that goes first.
    if (waiting) await sendChanges();
    if (waiting && (await readQueue(who)).waiting.length > 0) return { status: 0, body: '', stale: false, waits: false };
    const got = as(await send(store, method, path, body));
    if (got.status !== 0) {
      if (path.startsWith('/notes') && got.status < 300) await noteSaved(who, got.body);
      return got;
    }
    w = await waitable(who, method, path, body);
    if (w === null) return got;
    out = true;
  }
  await wait(who, w, out);
  return { status: 200, body: JSON.stringify(w.kind === 'note' ? { note: { id: w.id } } : { task: { id: w.id } }), stale: false, waits: true };
}

// --- What the app shows of it

const CAME = 'shared:'; // before the id of what another app shared
/** `came`: how many of `count` another app shared. */
export type WaitingNow = { owner: string; count: number; came: number; ids: string[]; refused: { key: string; title: string; error: string }[]; copies: { key: string; id: string; copyId: string; title: string }[] };
export async function waitingNow(store: Store): Promise<WaitingNow> {
  const who = whoIs(store);
  if (who === '') return { owner: '', count: 0, came: 0, ids: [], refused: [], copies: [] };
  const q = await readQueue(who);
  const ids = [...new Set(q.waiting.map((w) => w.id))];
  const came = JSON.parse(await shared({ server: store.server, email: store.get('email') })) as { id: string; title: string; error: string }[];
  const fresh = came.filter((c) => c.error === '').length;
  return {
    owner: store.get('email'),
    count: ids.length + fresh,
    came: fresh,
    ids,
    refused: [...q.refused.map((r) => ({ key: r.key, title: r.title.trim() === '' ? 'Untitled' : r.title, error: r.error })), ...came.filter((c) => c.error !== '').map((c) => ({ key: `${CAME}${c.id}`, title: c.title, error: c.error }))],
    copies: q.copies.map((c) => ({ key: c.key, id: c.id, copyId: c.copyId, title: c.title.trim() === '' ? 'Untitled' : c.title })),
  };
}
/** A refused change is sent once more ("again") or given up ("drop"); a copy's notice was read ("seen"). */
export async function settleRefused(store: Store, what: string, key: string): Promise<void> {
  const who = whoIs(store);
  if (who === '') return;
  if (key.startsWith(CAME)) {
    await settleShared({ id: key.slice(CAME.length), what });
    if (what === 'again') await sendWaiting();
    return;
  }
  await change(who, (q) => {
    if (what === 'seen') return { ...q, copies: q.copies.filter((c) => c.key !== key) };
    const back = what === 'again' ? q.refused.filter((r) => r.key === key).map((r): Waiting => ({ key: r.key, rev: r.rev + 1, kind: r.kind, id: r.id, method: r.method, body: r.body, bases: r.bases, out: true, title: r.title, copyId: r.copyId, tries: 0, at: r.at })) : [];
    return { ...q, waiting: [...q.waiting, ...back], refused: q.refused.filter((r) => r.key !== key) };
  });
  if (what === 'again') await sendWaiting();
}
