/**
 * Component: network, login, settings, offline cache, live updates and files for app.ts, in the browser (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * The same operations as apple/Notient.swift. The page is served by its own Notient server, so that is the server unless the
 * person chose another. The login is in localStorage, which any script of this origin could read: there is no better place in a page.
 */
import { colorsIn, colorsOut } from './paints.mjs';

const NAME = 'notient3';
const MB = 1024 * 1024;

const kept = (key) => {
  try {
    return JSON.parse(localStorage.getItem(`${NAME}.${key}`) ?? '{}');
  } catch {
    return {};
  }
};
const keep = (key, value) => {
  try {
    if (Object.keys(value).length === 0) localStorage.removeItem(`${NAME}.${key}`);
    else localStorage.setItem(`${NAME}.${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage is full, or off
  }
};

const originOf = (text) => {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username) throw new Error('not a web address');
  return url.origin;
};
function address(server, path) {
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('not a path');
  return originOf(server) + path;
}
// Only the server that gave the token gets it back.
const authorization = (server) => {
  const login = kept('login');
  return login.token && login.server === originOf(server) ? { Authorization: `Bearer ${login.token}` } : {};
};

async function send(url, init, seconds) {
  try {
    const res = await fetch(url, { cache: 'no-store', credentials: 'omit', ...init, signal: AbortSignal.timeout(seconds * 1000) });
    return { status: res.status, body: colorsIn(await res.text()) };
  } catch {
    return { status: 0, body: '' };
  }
}

// Reads for one address on their way at the same time share the answer; a write empties this before and after.
const reading = new Map();

export async function request({ server, method, path, body }) {
  const url = address(server, path);
  const headers = { ...authorization(server), ...(body === '' ? {} : { 'Content-Type': 'application/json' }) };
  if (method !== 'GET') {
    reading.clear();
    const answer = await send(url, { method, headers, body: body === '' ? undefined : colorsOut(body) }, 120);
    reading.clear();
    return answer;
  }
  const key = `${headers.Authorization ?? ''} ${url}`;
  if (!reading.has(key)) {
    const asked = send(url, { headers }, 15).finally(() => {
      if (reading.get(key) === asked) reading.delete(key);
    });
    reading.set(key, asked);
  }
  return reading.get(key);
}

/** `home`: the server this page came from. The token itself stays here. */
export async function settings() {
  return JSON.stringify({ ...kept('settings'), home: location.origin, ...(kept('login').token ? { token: 'kept' } : {}) });
}

export async function saveSettings({ changes }) {
  const next = { ...kept('settings'), ...JSON.parse(changes) };
  delete next.token;
  delete next.home;
  return keep('settings', Object.fromEntries(Object.entries(next).filter(([, v]) => v !== '')));
}

export async function signedIn({ server, token }) {
  reading.clear();
  return keep('login', { server: originOf(server), token });
}

/** The number on an installed web app's icon, where the browser has one. */
export async function setBadge({ count }) {
  try {
    await (count > 0 ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.());
  } catch { /* not installed, or not allowed */ }
  return 'setAppBadge' in navigator;
}

/** The page's stylesheet has the blur behind Settings as it should be (web/look.css). */
export async function softenBlur() {
  return true;
}

export async function signedOut() {
  reading.clear();
  return keep('login', {});
}

// What is kept for a lost connection, and the changes that wait for the server. IndexedDB: larger than localStorage takes,
// there on plain http too, and one step for all of the browser's tabs.
let opened = null;
const cacheStore = async (mode, work) => {
  opened ??= new Promise((ok, no) => {
    const ask = indexedDB.open(NAME, 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore('cache');
    ask.onsuccess = () => {
      ask.result.onversionchange = () => ask.result.close();
      ok(ask.result);
    };
    ask.onerror = () => no(ask.error);
  });
  opened.catch(() => (opened = null));
  const run = (await opened).transaction('cache', mode);
  const answer = work(run.objectStore('cache'));
  return new Promise((ok, no) => {
    run.oncomplete = () => ok(answer());
    run.onabort = run.onerror = () => no(run.error);
  });
};
globalThis.caches?.delete(NAME).catch(() => {}); // where the notes were kept before

export async function saveCache({ name, text }) {
  return cacheStore('readwrite', (all) => (all.put(text, name), () => true)).catch(() => false);
}

export async function loadCache({ name }) {
  return cacheStore('readonly', (all) => {
    const found = all.get(name);
    return () => found.result ?? '';
  }).catch(() => '');
}

// A browser's page is not in the list of what can be shared to (documentation/frontend/sharing.md).
export const tellShare = async () => false;
export const shared = async () => '[]';
export const sendShared = async () => 0;
export const settleShared = async () => false;

/** Writes `text` only over `before`, in one step: false when something else was written since it was read (see Notient.swift). */
export async function swapCache({ name, before, text }) {
  return cacheStore('readwrite', (all) => {
    let same = false;
    const found = all.get(name);
    found.onsuccess = () => {
      same = (found.result ?? '') === before;
      if (same) all.put(text, name);
    };
    return () => same;
  });
}

/** app.ts has no random numbers. crypto.randomUUID is only there on https. */
export async function newId() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a callback reports, as the async iterator a module stream is. */
async function* events(signal, start) {
  const waiting = [];
  let wake = () => {};
  let over = false;
  const stop = start(
    (value) => (waiting.push(value), wake()),
    () => ((over = true), wake()),
  );
  const abort = () => ((over = true), wake());
  signal?.addEventListener('abort', abort);
  try {
    while (true) {
      while (waiting.length > 0) yield waiting.shift();
      if (over) return;
      await new Promise((done) => (wake = done));
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    stop?.();
  }
}

let live = null;
let liveTicks = 0;

export async function prepareLive({ server, ticket }) {
  live = { server: originOf(server), ticket };
  return true;
}

export function liveEvents({ signal } = {}) {
  return events(signal, (emit, end) => {
    const wanted = live;
    live = null;
    const closed = () => {
      emit({ status: 'close', ticks: liveTicks, text: '' });
      end();
    };
    if (!wanted) return closed();
    const url = new URL('/live', wanted.server);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('ticket', wanted.ticket);
    const socket = new WebSocket(url);
    socket.onopen = () => emit({ status: 'open', ticks: liveTicks, text: '' });
    socket.onmessage = (e) => {
      reading.clear();
      liveTicks += 1;
      if (typeof e.data === 'string') emit({ status: 'open', ticks: liveTicks, text: e.data });
    };
    socket.onclose = closed;
    return () => {
      socket.onclose = null;
      socket.close();
    };
  });
}

/** An installed app with its title bar given to the page keeps clear of the window's buttons. */
export function titlebar({ signal } = {}) {
  return events(signal, (emit) => {
    const bar = navigator.windowControlsOverlay;
    const report = () => emit({ left: bar?.visible ? bar.getTitlebarAreaRect().x : 0 });
    report();
    bar?.addEventListener('geometrychange', report);
    return () => bar?.removeEventListener('geometrychange', report);
  });
}

// --- files: app.ts knows them by an id, as on the Mac

const files = new Map();
let fileCount = 0;
const handOut = (list) =>
  list
    .map((file) => {
      const id = `f${++fileCount}`;
      files.set(id, file);
      return `${id}\t${file.name.replace(/[\t\r\n]/g, ' ')}`;
    })
    .join('\n');
const known = (id) => {
  if (!files.has(id)) throw new Error('not a file that was picked');
  return files.get(id);
};

export function pickImages({ many }) {
  return new Promise((done) => {
    const input = document.createElement('input');
    Object.assign(input, { type: 'file', accept: 'image/*', multiple: many });
    input.onchange = () => done(handOut([...input.files]));
    input.oncancel = () => done('');
    input.click();
  });
}

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** As it is when the server takes its type, else as JPEG where the browser can read it. A profile photo over 2 MB is made smaller. */
async function webImage(file, photo) {
  const ext = TYPES[file.type];
  if (ext && !(photo && (ext === 'gif' || file.size > 2 * MB))) return { blob: file, ext };
  let image;
  try {
    image = await createImageBitmap(file);
  } catch {
    return null;
  }
  const scale = photo ? Math.min(1, 1024 / Math.max(image.width, image.height)) : 1;
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((made) => canvas.toBlob(made, 'image/jpeg', 0.9));
  return blob && { blob, ext: 'jpg' };
}

export async function upload({ server, path, field, noteId, file }) {
  const picked = known(file);
  const image = await webImage(picked, field === 'avatar');
  if (!image) return { status: 415, body: '' };
  if (image.blob.size > 10 * MB) return { status: 413, body: '' };
  const form = new FormData();
  if (noteId !== '') form.append('noteId', noteId);
  const base = picked.name.replace(/\.[^.]*$/, '').replace(/[^\w .-]/g, '_');
  form.append(field, image.blob, `${base || 'image'}.${image.ext}`);
  reading.clear();
  const answer = await send(address(server, path), { method: 'POST', headers: authorization(server), body: form }, 120);
  reading.clear();
  return answer;
}

const isNote = (name) => /\.(md|markdown|mdown|txt)$/i.test(name);

/** Everything in a dropped folder; a file is itself. `folder` is the path from the dropped folder, with it. */
async function inside(entry, folder) {
  if (entry.isFile) return [{ file: await new Promise((ok, no) => entry.file(ok, no)), folder }];
  if (entry.name.startsWith('.') || entry.name === 'node_modules') return [];
  const reader = entry.createReader();
  const rows = [];
  while (true) {
    const some = await new Promise((ok, no) => reader.readEntries(ok, no)); // at most 100 at a time
    if (some.length === 0) break;
    for (const e of some.sort((a, b) => a.name.localeCompare(b.name))) rows.push(...(await inside(e, [...folder, entry.name])));
  }
  return rows;
}

export async function findNotes({ files: list }) {
  const found = { files: [], skipped: 0 };
  for (const line of list.split('\n').filter((l) => l !== '')) {
    const item = known(line.split('\t')[0]);
    let rows;
    try {
      rows = item.entry ? await inside(item.entry, []) : [{ file: item, folder: [] }];
    } catch {
      found.skipped += 1;
      continue;
    }
    for (const { file, folder } of rows) {
      if (!isNote(file.name) || file.name.startsWith('.')) {
        if (folder.length === 0) found.skipped += 1;
      } else if (file.size > 2 * MB || found.files.length >= 3000) found.skipped += 1;
      else {
        const [id] = handOut([file]).split('\t');
        found.files.push({ id, name: file.name, folder });
      }
    }
  }
  return JSON.stringify(found);
}

export async function readText({ file }) {
  return known(file).text();
}

/** The browser keeps it in its downloads, or asks where, as the person has set it. */
export async function saveExport({ server, path, name }) {
  let res;
  try {
    res = await fetch(address(server, path), { headers: authorization(server), cache: 'no-store', signal: AbortSignal.timeout(120_000) });
    if (!res.ok) return { status: res.status, saved: false, count: 0, skipped: 0 };
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    return { status: 0, saved: false, count: 0, skipped: 0 };
  }
  return { status: 200, saved: true, count: Number(res.headers.get('x-notes-exported') ?? 1), skipped: Number(res.headers.get('x-vault-skipped') ?? 0) };
}

export function fileDrops({ signal } = {}) {
  return events(signal, (emit) => {
    let ticks = 0;
    let depth = 0; // enter and leave come for every element passed
    const say = (status, images = '', notes = '') => emit({ status, ticks: ++ticks, images, notes });
    const carries = (e) => e.dataTransfer?.types.includes('Files');
    const on = {
      dragenter(e) {
        if (carries(e) && ++depth === 1) say('over');
      },
      dragleave(e) {
        if (carries(e) && --depth === 0) say('away');
      },
      dragover(e) {
        if (carries(e)) e.preventDefault();
      },
      drop(e) {
        if (!carries(e)) return;
        e.preventDefault();
        depth = 0;
        const images = [];
        const rest = [];
        for (const item of e.dataTransfer.items) {
          const file = item.getAsFile();
          const entry = item.webkitGetAsEntry?.();
          if (entry?.isDirectory) rest.push({ name: entry.name, entry });
          else if (file) (file.type.startsWith('image/') || /\.hei[cf]$/i.test(file.name) ? images : rest).push(file);
        }
        say('drop', handOut(images), handOut(rest));
      },
    };
    const drags = innerDrags(say);
    for (const [name, listen] of [...Object.entries(on), ...Object.entries(drags)]) addEventListener(name, listen);
    holdMenus(signal);
    return () => {
      for (const [name, listen] of [...Object.entries(on), ...Object.entries(drags)]) removeEventListener(name, listen);
    };
  });
}

/**
 * Exact places an open menu by its button once, in its style. Drawing the menu again (a tag was picked in it, the list was
 * read again) writes that style anew and drops the place, which leaves the menu in the middle of the page. This puts it back.
 */
function holdMenus(signal) {
  const PLACE = ['position', 'inset', 'margin', 'max-height', 'overflow-y'];
  const places = new WeakMap();
  const look = (menu) => {
    if (!menu.matches(':popover-open')) return places.delete(menu);
    if (menu.style.inset !== '') places.set(menu, PLACE.map((name) => [name, menu.style.getPropertyValue(name)]));
    else for (const [name, value] of places.get(menu) ?? []) if (value !== '') menu.style.setProperty(name, value);
  };
  const watch = new MutationObserver((all) => all.forEach((m) => look(m.target)));
  addEventListener('toggle', (e) => {
    const menu = e.target;
    if (!(menu instanceof HTMLElement) || !menu.hasAttribute('popover') || e.newState !== 'open') return;
    look(menu);
    watch.observe(menu, { attributes: true, attributeFilter: ['style'] });
  }, { capture: true, signal });
  signal?.addEventListener('abort', () => watch.disconnect());
}

/**
 * Dragging a task to a section, or a note to a folder. The app marks these up for the hosts that drag between elements;
 * the web build refuses that, so the page does it, finding things by the ids and test ids the app gives them.
 * What a drag is over carries `data-drop` ("before" a card, or "in" a column or folder), which web/look.css draws.
 */
function innerDrags(say) {
  const after = (text, start) => text.slice(start.length);
  let kind = '';
  let id = '';
  let mark = null;
  const point = (el, how) => {
    if (mark === el) return;
    mark?.removeAttribute('data-drop');
    mark = el;
    el?.setAttribute('data-drop', how);
  };
  // Where a drag over `target` would land: the element to mark, and what to tell the app.
  const landing = (target) => {
    if (kind === 'note') {
      const list = target.closest('[id^="side-notes:"]');
      return list && { el: list, how: 'in', to: after(list.id, 'side-notes:') };
    }
    const shut = target.closest('[data-testid^="board-add-open-"], [data-testid^="board-open-"]');
    if (shut) return { el: shut.closest('[data-testid^="board-col-"]') ?? shut, how: 'in', to: `${shut.dataset.testid.replace(/^board-(add-open|open)-/, '')}\t` };
    const list = target.closest('[id^="board-list-"], [id^="tasklist-"]');
    const column = list ?? target.closest('[data-testid^="board-col-"]')?.querySelector('[id^="board-list-"]');
    if (!column) return null;
    const section = column.id.replace(/^(board-list|tasklist)-/, '');
    const row = list && target.closest('li, [role="listitem"]');
    const card = row?.querySelector('[data-testid^="board-grip-"], [data-testid^="task-title-"]');
    if (!card) return { el: column.closest('[data-testid^="board-col-"]') ?? column, how: 'in', to: `${section}\t` };
    const before = card.dataset.testid.replace(/^(board-grip|task-title)-/, '');
    return { el: row, how: 'before', to: `${section}\t${before}` };
  };
  const end = () => {
    kind = '';
    id = '';
    point(null);
  };
  return {
    dragstart(e) {
      const el = e.target instanceof Element ? e.target.closest('[data-testid^="board-grip-"], [data-testid^="task-title-"], [data-testid^="side-note-"]') : null;
      const href = el?.getAttribute('href') ?? '';
      if (!href.startsWith('/task/') && !href.startsWith('/note/')) return;
      kind = href.startsWith('/task/') ? 'card' : 'note';
      id = decodeURIComponent(href.slice(6));
      e.dataTransfer.effectAllowed = 'move';
    },
    dragover(e) {
      if (kind === '' || !(e.target instanceof Element)) return;
      const spot = landing(e.target);
      point(spot?.el ?? null, spot?.how);
      if (!spot) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    },
    drop(e) {
      if (kind === '' || !(e.target instanceof Element)) return;
      const spot = landing(e.target);
      if (!spot) return;
      e.preventDefault();
      say(kind, id, spot.to);
      end();
    },
    dragend: end,
  };
}
