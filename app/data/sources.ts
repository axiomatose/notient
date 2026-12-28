/**
 * Component: everything the app reads from and writes to the server, one function a source
 * Documentation: documentation/frontend/exact3-data.md
 */
import { ask, sendWaiting, settleRefused, waitingNow } from './offline';
import { findNotes, labelClock, labelDay, labelLong, labelMonth, labelMonthYear, labelTime, labelWeekday, newId, pickImages, prepareLive, readText, saveExport, send, setBadge, softenBlur, upload } from './platform';
import type { Store } from './platform';
import { linkedTitles, noteBlocks, previewText } from './noteText';
import { firstWords, textBlocks } from './taskText';
import type { AgentMade, Blocker, EventLabel, Pull, Result, Sources } from './types';

// Servers typed before (the build's own is not listed): kept as a JSON array beside the current one.
const savedOf = (store: Store): string[] => {
  try {
    const a: unknown = JSON.parse(store.get('servers') || '[]');
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const OFFLINE = 'Can’t reach the server. Check your connection and try again.';
type Answered = { ok: true; body: unknown; stale: boolean; waits: boolean } | { ok: false; error: string; status?: number };

// One request, as the person's login. Reads for one address at the same moment share it (Notient.swift).
async function call(store: Store, path: string, init: { method?: string; body?: string } = {}): Promise<Answered> {
  const signed = store.get('token') !== '';
  const got = await ask(store, init.method ?? 'GET', path, init.body ?? '');
  if (got.status === 0) return { ok: false, error: OFFLINE };
  let body: unknown = {};
  try {
    body = JSON.parse(got.body);
  } catch { /* an empty or non-JSON answer */ }
  if (got.status >= 200 && got.status < 300) return { ok: true, body, stale: got.stale, waits: got.waits };
  const said = (typeof body === 'object' && body !== null ? body : {}) as { error?: unknown; message?: unknown };
  const code = typeof said.error === 'string' ? said.error : '';
  // With a login already kept, `invalid_token` and `user_not_found` mean that login is no longer good: see the 401 below.
  if (code === 'invalid_credentials' || (code === 'user_not_found' && !signed)) return { ok: false, error: 'Wrong email or password.' };
  if (got.status === 401) {
    // The server does not know this login any more (account removed, token expired, database reset): forget it, and the
    // session read after it puts the app back on sign-in.
    if (signed) {
      store.set('token', '');
      store.set('name', '');
      store.set('email', '');
    }
    return { ok: false, error: 'Sign in again.' };
  }
  if (typeof said.message === 'string' && said.message !== '') return { ok: false, error: said.message, status: got.status };
  return { ok: false, error: friendly(code), status: got.status };
}

// One request answers a board: its sections, tasks, every task's subtasks and the people on the list.
// loadTasks, loadBoardSubtasks, loadSections and loadMembers each read it; `call` makes them share one fetch.
// Built-in templates: a note is a title and body; a list is sections and tasks (task.section indexes sections, -1 none).
type ListTpl = { icon?: string; color?: string; viewMode?: 'list' | 'board'; sections: { name: string; icon?: string; color?: string }[]; tasks: { title: string; section: number; priority?: number; flagged?: boolean; tags?: string[]; subtasks?: string[] }[] };
const builtinNotes = (): { id: string; name: string; blurb: string; title: string; body: string }[] => [
  { id: 'builtin-meeting', name: 'Meeting notes', blurb: 'Agenda, decisions, action items', title: 'Meeting notes', body: '## Agenda\n\n- \n\n## Notes\n\n\n## Decisions\n\n\n## Action items\n\n- [ ] \n' },
  { id: 'builtin-weekly', name: 'Weekly review', blurb: 'Wins, lessons, next week', title: 'Weekly review', body: '## Wins\n\n- \n\n## What I learned\n\n- \n\n## What got in the way\n\n- \n\n## Next week\n\n- [ ] \n- [ ] \n- [ ] \n' },
  { id: 'builtin-project', name: 'Project brief', blurb: 'Goal, scope, milestones, risks', title: 'Project brief', body: '## Goal\n\n\n## Scope\n\n- In: \n- Out: \n\n## Milestones\n\n- [ ] \n\n## Risks\n\n- \n' },
  { id: 'builtin-journal', name: 'Daily journal', blurb: 'Gratitude, highlights, tomorrow', title: 'Journal', body: '## Grateful for\n\n- \n\n## Highlights\n\n- \n\n## Tomorrow\n\n- [ ] \n' },
];
const builtinLists = (): { id: string; name: string; blurb: string; tpl: ListTpl }[] => [
  { id: 'builtin-packing', name: 'Packing list', blurb: 'Clothes, toiletries, documents, tech', tpl: { icon: 'luggage', color: '#007AFF', sections: [{ name: 'Clothes' }, { name: 'Toiletries' }, { name: 'Documents' }, { name: 'Tech' }], tasks: [
    { title: 'Tops', section: 0 }, { title: 'Bottoms', section: 0 }, { title: 'Underwear and socks', section: 0 }, { title: 'Pajamas', section: 0 }, { title: 'Toothbrush and toothpaste', section: 1 }, { title: 'Deodorant', section: 1 }, { title: 'Medications', section: 1 },
    { title: 'Passport or ID', section: 2, priority: 3 }, { title: 'Tickets and reservations', section: 2 }, { title: 'Phone charger', section: 3 }, { title: 'Headphones', section: 3 }] } },
  { id: 'builtin-project-plan', name: 'Project plan', blurb: 'To do, in progress, done. Kanban style.', tpl: { icon: 'kanban', color: '#AF52DE', viewMode: 'board', sections: [{ name: 'To Do', color: '#FF9500' }, { name: 'In Progress', color: '#007AFF' }, { name: 'Done', color: '#34C759' }], tasks: [
    { title: 'Define the goal', section: 0, priority: 3 }, { title: 'List the milestones', section: 0, subtasks: ['First draft', 'Review'] }, { title: 'Assign owners', section: 0 }, { title: 'Set a check-in date', section: 0 }] } },
  { id: 'builtin-moving', name: 'Moving checklist', blurb: 'Before, moving day, after', tpl: { icon: 'truck', color: '#FF9500', sections: [{ name: 'Before' }, { name: 'Moving day' }, { name: 'After' }], tasks: [
    { title: 'Book movers or a truck', section: 0, priority: 3 }, { title: 'Pack room by room', section: 0 }, { title: 'Change your address', section: 0, subtasks: ['Post office', 'Bank', 'Insurance'] }, { title: 'Set up utilities', section: 0 },
    { title: 'Walk through the old place', section: 1 }, { title: 'Hand over the keys', section: 1 }, { title: 'Unpack essentials first', section: 2 }, { title: 'Meet the neighbours', section: 2 }] } },
];
const listSummary = (t: ListTpl): string => `${t.sections.length} section${t.sections.length === 1 ? '' : 's'} · ${t.tasks.length} task${t.tasks.length === 1 ? '' : 's'}`;


// Files are lines of "id<TAB>file name" from the native module, which alone knows where they are. '' asks the person to pick.
type Uploaded = { ok: boolean; error: string; urls: { url: string; name: string }[] };
async function uploadImages(store: Store, path: string, field: string, noteId: string, files: string, many: boolean): Promise<Uploaded> {
  const chosen = (files === '' ? await pickImages({ many }) : files).split('\n').filter((f) => f !== '');
  const urls: Uploaded['urls'] = [];
  let error = '';
  for (const line of chosen) {
    const [file = '', name = ''] = line.split('\t');
    const got = await upload({ server: store.server, path, field, noteId, file });
    if (got.status >= 200 && got.status < 300) {
      const said = JSON.parse(got.body) as { file?: { url?: string } };
      urls.push({ url: said.file?.url ?? '', name });
    } else {
      error = got.status === 0 ? OFFLINE : got.status === 401 ? 'Sign in again.' : got.status === 403 ? 'You can’t change this one.' : got.status === 413 ? 'The image is larger than 10 MB.' : got.status === 415 ? 'This kind of image can’t be used.' : 'The image could not be uploaded. Try again.';
    }
  }
  return { ok: urls.length > 0, error: urls.length > 0 && error !== '' ? `Some images could not be uploaded. ${error}` : error, urls };
}

const NOTE_EXT = /\.(md|markdown|mdown|txt)$/i;
const noteFromText = (file: string, text: string): { title: string; body: string } => {
  const base = file.replace(NOTE_EXT, '').trim();
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // The heading runs to the end of its line: without that anchor the lazy match keeps one letter.
  const m = /^(?:\s*\n)*#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*(?:\n|$)/.exec(clean);
  if (m && m[1].trim() !== '') return { title: m[1].trim().slice(0, 200), body: clean.slice(m[0].length).replace(/^\n+/, '') };
  return { title: (base === '' ? 'Untitled' : base).slice(0, 200), body: clean };
};
const folderOf = (parts: string[]): string => {
  const joined = parts.join('/');
  return joined.length > 120 ? joined.slice(joined.length - 120).replace(/^[^/]*\//, '') : joined;
};

// Boards linked to a Forgejo repo.
type RepoPerson = { login: string; name: string; avatarUrl: string; isBot: boolean; onBoard: boolean };
const repoPeople = (v: unknown) =>
  (Array.isArray(v) ? (v as RepoPerson[]) : []).map((p) => ({ login: p.login, name: p.name, photo: p.avatarUrl ?? '', isBot: p.isBot === true, onBoard: p.onBoard === true }));
const repoPath = (name: string): string => name.split('/').map(encodeURIComponent).join('/');
const chosenPeople = (people: string[], bots: string[]) => people.map((login) => ({ login, isBot: bots.includes(login) }));

const boardOf = (store: Store, listId: string): Promise<Answered> => callWith(store, `/tasks/board?listId=${encodeURIComponent(listId)}`);

const friendly = (code: string): string => {
  if (code === 'invalid_credentials' || code === 'user_not_found') return 'Wrong email or password.';
  if (code === 'email_in_use') return 'That email is already registered.';
  if (code === 'too_many_attempts') return 'Too many attempts. Wait a minute and try again.';
  if (code === 'invalid_body' || code === 'invalid_query') return 'Check what you entered and try again.';
  return 'The server had a problem. Try again.';
};
const reply = (r: Answered) => (r.ok ? { ok: true, error: '' } : { ok: false, error: r.error });

// Fallback only: the API returns the raw Markdown as `bodyMarkdown`; HTML-only
// responses (older servers) are converted once at this seam.
const toMarkdown = (html: string): string => html
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
  .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
  .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
  .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n')
  .replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, '\n##### $1\n')
  .replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, '\n###### $1\n')
  .replace(/<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*>/gi, '![$2]($1)')
  .replace(/<img[^>]*src="([^"]*)"[^>]*>/gi, '![]($1)')
  .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
  .replace(/<(strong|b)\s*>([\s\S]*?)<\/\1>/gi, '**$2**')
  .replace(/<(em|i)\s*>([\s\S]*?)<\/\1>/gi, '*$2*')
  .replace(/<del\s*>([\s\S]*?)<\/del>/gi, '~~$1~~')
  .replace(/<pre\s*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, inner: string) => `\n\`\`\`\n${inner.replace(/^\n|\n$/g, '')}\n\`\`\`\n`)
  .replace(/<code\s*>([\s\S]*?)<\/code>/gi, '`$1`')
  .replace(/<hr\s*\/?>/gi, '\n---\n')
  .replace(/<blockquote\s*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => `${String(inner).trim().split('\n').map((l) => `> ${l.trim()}`).join('\n')}\n`)
  .replace(/<li\s*>([\s\S]*?)<\/li>/gi, '- $1\n')
  .replace(/<\/?(ul|ol)\s*>/gi, '\n')
  .replace(/<\/(p|div)>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

const markdownOf = (md: unknown, html: unknown): string =>
  typeof md === 'string' ? md : toMarkdown(String(html ?? ''));

const bearer = (store: Store): string => store.get('token');
const who = (store: Store): string => store.get('email');

type NoteBody = { id: string; title: string; body: string; bodyMarkdown?: unknown; isPinned?: boolean; updatedAt: number; tags?: unknown; folder?: string | null; deletedAt?: number | null; version?: number };
const isNoteBody = (v: unknown): v is NoteBody =>
  typeof v === 'object' && v !== null && typeof (v as NoteBody).id === 'string'
  && typeof (v as NoteBody).title === 'string' && typeof (v as NoteBody).body === 'string';
const tagsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);

type ListBody = { id: string; name: string; icon?: string | null; color?: string | null };
// A linked list shows its service's mark (serviceOf in app.contract).
const iconOf = (l: { icon?: unknown; provider?: unknown }): string => (typeof l.provider === 'string' ? `service:${l.provider}` : String(l.icon ?? ''));
const isListBody = (v: unknown): v is ListBody =>
  typeof v === 'object' && v !== null && typeof (v as ListBody).id === 'string' && typeof (v as ListBody).name === 'string';

type TaskBody = { id: string; title: string; isDone: boolean; notes?: string | null; noteId?: string | null; startAt?: number | null; dueAt?: number | null; dueHasTime?: boolean; remindAt?: number | null; flagged?: boolean; recurrence?: string | null; url?: string | null; priority?: number | null; sectionId?: string | null; tags?: unknown; version?: number; sortOrder?: number | null; subtaskCount?: number; latestNote?: { body: string; userId: string | null; createdAt: number } | null; parentId?: string | null; assigneeId?: string | null; completedAt?: number | null; assigneeIds?: string[]; issueNumber?: number; pulls?: Pull[]; blockedBy?: Partial<Blocker>[]; blocks?: Partial<Blocker>[] };
// A server from before them sends none.
const blockerOf = (b: Partial<Blocker>): Blocker => ({ repo: b.repo ?? '', number: b.number ?? 0, title: b.title ?? '', url: b.url ?? '', open: b.open === true, taskId: b.taskId ?? '' });
const isTaskBody = (v: unknown): v is TaskBody =>
  typeof v === 'object' && v !== null && typeof (v as TaskBody).id === 'string'
  && typeof (v as TaskBody).title === 'string' && typeof (v as TaskBody).isDone === 'boolean';
// One task as the views read it. Times the person sees are cut here, in the device zone the
// editor parses them back in: dueDay "2026-11-20", dueTime "09:00" ("" when all-day), 0 for none.
const clockOf = (ms: number): string => labelClock(new Date(ms));
// Minutes from UTC here at that moment: a repeating task's next day is worked out in the person's own days.
const utcOffset = (ms: number): number => Math.round((Date.parse(`${dayKey(ms)}T${clockOf(ms)}:00Z`) - Math.floor(ms / 60000) * 60000) / 60000);
const taskRecord = (t: TaskBody) => {
  const due = typeof t.dueAt === 'number' ? t.dueAt : 0;
  const timed = t.dueHasTime !== false;
  const start = typeof t.startAt === 'number' ? t.startAt : 0;
  return { id: t.id, title: t.title, isDone: t.isDone, notes: t.notes ?? '', noteId: t.noteId ?? '', startAt: start, startDay: start === 0 ? '' : dayKey(start), dueAt: due, dueDay: due === 0 ? '' : dayKey(due), dueTime: due !== 0 && timed ? clockOf(due) : '', dueHasTime: timed, remindAt: t.remindAt ?? 0, flagged: t.flagged === true, recurrence: t.recurrence ?? 'none', url: t.url ?? '', priority: t.priority ?? 0, tags: tagsOf(t.tags), sectionId: t.sectionId ?? '', version: typeof t.version === 'number' ? t.version : 0, sortOrder: t.sortOrder ?? 0, subtaskCount: t.subtaskCount ?? 0, latestBody: firstWords(t.latestNote?.body ?? ''), latestBy: t.latestNote?.userId ?? '', latestAt: t.latestNote?.createdAt ?? 0, parentId: t.parentId ?? '', assigneeId: t.assigneeId ?? '', completedAt: t.completedAt ?? 0, assigneeIds: t.assigneeIds ?? (t.assigneeId ? [t.assigneeId] : []), issueNumber: t.issueNumber ?? 0, pulls: t.pulls ?? [], blockedBy: (t.blockedBy ?? []).map(blockerOf), blocks: (t.blocks ?? []).map(blockerOf) };
};

// A task's due date, time, reminder and repeat as the API takes them (create and update share it).
// Reminder: none, at the due time, or an hour / a day before it. 'keep' (a custom time) leaves remindAt as it is (undefined).
const dueBody = (startDay: string, dueDay: string, dueTime: string, reminder: string, recurrence: string): { error: string } | { startAt: number | null; dueAt: number | null; dueHasTime: boolean; remindAt?: number | null; recurrence: string | null } => {
  const day = dueDay.trim();
  const clock = dueTime.trim();
  const dueAt = day === '' ? 0 : Date.parse(`${day}T${clock === '' ? '09:00' : clock}:00`);
  if (day !== '' && !Number.isFinite(dueAt)) return { error: 'Enter the due date as YYYY-MM-DD.' };
  const startAt = startDay.trim() === '' ? null : Date.parse(`${startDay.trim()}T09:00:00`);
  if (startAt !== null && !Number.isFinite(startAt)) return { error: 'Enter the start date as YYYY-MM-DD.' };
  const due = dueAt === 0 ? null : dueAt;
  const before = reminder === '1h' ? 3600000 : reminder === '1d' ? 86400000 : 0;
  const remindAt = reminder === 'keep' ? undefined : due === null || reminder === 'none' ? null : due - before;
  return { startAt, dueAt: due, dueHasTime: clock !== '' && due !== null, remindAt, recurrence: due === null || recurrence === 'none' ? null : recurrence };
};

type EventBody = { id: string; title: string; startTime: number; endTime: number; allDay: boolean; location: string | null; description?: string | null; calendarId?: string; recurrence?: string | null; alertMinutes?: number | null; url?: string | null; attendees?: unknown };
const isEventBody = (v: unknown): v is EventBody =>
  typeof v === 'object' && v !== null && typeof (v as EventBody).id === 'string'
  && typeof (v as EventBody).title === 'string' && typeof (v as EventBody).startTime === 'number';

const dayKey = (ms: number): string => labelDay(new Date(ms));
// An all-day event is a day, not a moment, but it comes as one: midnight where it was made. A subscribed calendar's are at midnight
// UTC, which is the evening before in America. Here it becomes this device's midnight of the day that was meant.
const WHOLE_DAY = 86400000;
const onItsDay = <T extends { startTime: number; endTime?: number; allDay?: boolean }>(ev: T): T => {
  if (ev.allDay !== true) return ev;
  const at = new Date(ev.startTime);
  const here = at.getHours() === 0 && at.getMinutes() === 0;
  const days = Math.max(1, Math.round(((ev.endTime ?? ev.startTime) - ev.startTime) / WHOLE_DAY));
  const [y, m, d] = here ? [at.getFullYear(), at.getMonth(), at.getDate()] : [1970, 0, 1 + Math.round(ev.startTime / WHOLE_DAY)];
  return { ...ev, startTime: new Date(y, m, d).getTime(), endTime: new Date(y, m, d + days).getTime() };
};

// The editor's repeat choices as the API's rrule (none: no rule).
const eventRule = (repeat: string): string => new Map([['none', ''], ['daily', 'FREQ=DAILY'], ['weekly', 'FREQ=WEEKLY'], ['biweekly', 'FREQ=WEEKLY;INTERVAL=2'], ['monthly', 'FREQ=MONTHLY'], ['yearly', 'FREQ=YEARLY']]).get(repeat) ?? '';
// An event's start and end in the device zone (the editor's day and time strings). An all-day event runs
// from midnight of its start day to midnight after its end day; an end before the start is refused.
type EventSpan = { error: string } | { startTime: number; endTime: number };
const eventSpan = (allDay: boolean, startDay: string, startTime: string, endDay: string, endTime: string): EventSpan => {
  if (!Number.isFinite(Date.parse(`${startDay}T00:00:00`)) || !Number.isFinite(Date.parse(`${endDay}T00:00:00`))) return { error: 'Enter the dates as YYYY-MM-DD.' };
  if (allDay) {
    if (endDay < startDay) return { error: 'The event ends before it starts.' };
    const [y, m, d] = endDay.split('-').map(Number);
    const [sy, sm, sd] = startDay.split('-').map(Number);
    return { startTime: new Date(sy, sm - 1, sd).getTime(), endTime: new Date(y, m - 1, d + 1).getTime() };
  }
  const start = Date.parse(`${startDay}T${startTime}:00`);
  const end = Date.parse(`${endDay}T${endTime}:00`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { error: 'Enter the times as HH:MM.' };
  if (end < start) return { error: 'The event ends before it starts.' };
  return { startTime: start, endTime: end };
};
// The event fields the create and update requests share. Blank text is sent as null (cleared).
const eventFields = (title: string, notes: string, url: string, location: string, allDay: boolean, span: { startTime: number; endTime: number }, repeat: string, alert: string, attendees: string[]) => ({
  title: title.trim(),
  description: notes === '' ? null : notes,
  startTime: span.startTime,
  endTime: span.endTime,
  allDay,
  location: location.trim() === '' ? null : location.trim(),
  recurrence: eventRule(repeat) || null,
  alertMinutes: alert === 'none' ? null : Number(alert),
  url: url.trim() === '' ? null : url.trim(),
  attendees: attendees.filter((a) => a.includes('@')),
});

// A folder path "A/B/C" implies "A" and "A/B": the folder list carries every level, parents before their children.
const withAncestors = (folders: string[]): string[] => {
  const all = new Set<string>();
  for (const f of folders) {
    const parts = f.split('/');
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'));
  }
  return [...all].sort((a, b) => a.split('/').join('\u0000').toLowerCase().localeCompare(b.split('/').join('\u0000').toLowerCase()));
};

const dayLabel = (key: string): string => {
  const [y, m, d] = key.split('-').map(Number);
  const at = new Date(y, m - 1, d, 12);
  return `${labelWeekday(at)}, ${labelMonth(at)}`;
};
const timeLabel = (ms: number): string => labelTime(new Date(ms));
// One event as the calendar and the sidebar read it: its start day, clock and span (minutes from the start day's midnight; past midnight it ends at 1440).
const eventRowOf = (ev: EventBody): DayRow => {
  const from = new Date(ev.startTime);
  const to = new Date(ev.endTime);
  const key = dayKey(ev.startTime);
  const startMin = from.getHours() * 60 + from.getMinutes();
  const endMin = dayKey(ev.endTime) === key ? to.getHours() * 60 + to.getMinutes() : 1440;
  // The editor's day and clock strings: an all-day event's end day is its last day (the midnight after is its end).
  return { id: ev.id, title: ev.title, time: ev.allDay ? 'All day' : timeLabel(ev.startTime), location: ev.location ?? '', description: ev.description ?? '', calendarId: ev.calendarId ?? '', allDay: ev.allDay, startTime: ev.startTime, endTime: ev.endTime, recurrence: ev.recurrence ?? '', attendees: tagsOf(ev.attendees), startMin, endMin, lane: 0, lanes: 1, startDay: key, startClock: clockOf(ev.startTime), endDay: dayKey(ev.allDay ? ev.endTime - 1 : ev.endTime), endClock: clockOf(ev.endTime), url: ev.url ?? '', alertMinutes: ev.alertMinutes ?? -1, dayShort: `${from.getDate()} ${labelWeekday(from)}` };
};

// The last day an event is on: one that ends at midnight is not on the day that begins then. The server gives a task with a time an
// hour's length, which is no reason to be on the next day.
const lastDayOf = (ev: EventBody): string => dayKey(ev.id.startsWith('task-') ? ev.startTime : Math.max(ev.startTime, ev.endTime - 1));
// The event as a day after its first one shows it: from midnight on (`dayPart` in app.contract is the same for one just changed).
const laterDay = (row: DayRow, last: boolean): DayRow => {
  const ends = last && !row.allDay && row.endClock !== '00:00';
  const [h, m] = row.endClock.split(':').map(Number);
  return { ...row, startMin: 0, endMin: ends ? h * 60 + m : 1440, time: ends ? `Until ${timeLabel(row.endTime)}` : 'All day' };
};

async function callWith(store: Store, path: string, init?: { method?: string; body?: string }): Promise<Answered> {
  return call(store, path, init);
}

// Drag & drop placement: the moved row lands before `before` (or at the end). Its sortOrder is the
// midpoint of its new neighbours when that fits strictly between them; otherwise every row in the
// group is renumbered by STEP. The moved row always gets `extra` too (e.g. its section).
const STEP = 1024;
type Ordered = { id: string; sortOrder?: number | null };
async function placeRow(store: Store, base: string, rows: Ordered[], id: string, before: string, extra: Record<string, unknown>): Promise<{ ok: boolean; error: string }> {
  const sorted = rows.map((r) => ({ id: r.id, order: r.sortOrder ?? 0 })).sort((a, b) => a.order - b.order);
  const others = sorted.filter((r) => r.id !== id);
  const found = before === '' ? -1 : others.findIndex((r) => r.id === before);
  const index = found < 0 ? others.length : found;
  const prev = (index === 0 ? undefined : others.at(index - 1))?.order;
  const next = others.at(index)?.order;
  let mid: number;
  if (prev === undefined && next === undefined) mid = 0;
  else if (next === undefined) mid = (prev as number) + STEP;
  else if (prev === undefined) mid = next - STEP;
  else mid = (prev + next) / 2;
  const fits = (prev === undefined || mid > prev) && (next === undefined || mid < next);
  const updates: [string, Record<string, unknown>][] = [];
  if (fits) {
    updates.push([id, { sortOrder: mid, ...extra }]);
  } else {
    const order = [...others.slice(0, index), { id, order: 0 }, ...others.slice(index)];
    order.forEach((row, position) => {
      const wanted = position * STEP;
      if (row.id === id) updates.push([id, { sortOrder: wanted, ...extra }]);
      else if (row.order !== wanted) updates.push([row.id, { sortOrder: wanted }]);
    });
  }
  for (const [rowId, data] of updates) {
    const p = await callWith(store, `${base}/${encodeURIComponent(rowId)}`, { method: 'PATCH', body: JSON.stringify(data) });
    if (!p.ok) return { ok: false, error: p.error };
  }
  return { ok: true, error: '' };
}

// One event of a day as the view reads it: minutes from midnight (device zone) and its lane.
type DayRow = { id: string; title: string; time: string; location: string; description: string; calendarId: string; allDay: boolean; startTime: number; endTime: number; recurrence: string; attendees: string[]; startMin: number; endMin: number; lane: number; lanes: number; startDay: string; startClock: string; endDay: string; endClock: string; url: string; alertMinutes: number; dayShort: string };

// Timed events in lanes: each takes the lowest lane free at its start (blocks are at least 30 minutes
// tall, as drawn), and a cluster of overlapping events shares as many lanes as its busiest moment needs.
function layoutDay(rows: DayRow[]): void {
  const timed = rows.filter((r) => !r.allDay).sort((a, b) => a.startMin - b.startMin);
  let cluster: DayRow[] = [];
  let clusterEnd = 0;
  const laneEnds: number[] = [];
  const closeCluster = () => {
    for (const r of cluster) r.lanes = laneEnds.length;
    cluster = [];
    laneEnds.length = 0;
  };
  for (const r of timed) {
    if (cluster.length > 0 && r.startMin >= clusterEnd) closeCluster();
    const end = Math.max(r.endMin, r.startMin + 30);
    let lane = laneEnds.findIndex((e) => e <= r.startMin);
    if (lane < 0) lane = laneEnds.push(end) - 1;
    else laneEnds.splice(lane, 1, end);
    r.lane = lane;
    cluster.push(r);
    clusterEnd = Math.max(clusterEnd, end);
  }
  closeCluster();
}


export const loadSessionSource: Sources['loadSession'] = (_args: [], store: Store) => {
  const token = bearer(store);
  return { signedIn: token !== '', name: String(store.get('name') ?? ''), email: who(store) };
};
export const signInSource: Sources['signIn'] = async ([email, password], store) => {
  const r = await callWith(store, '/auth/login', { method: 'POST', body: JSON.stringify({ email, password, rememberMe: true }) });
  if (!r.ok) return reply(r);
  const b = r.body as { token: string; user: { email: string; displayName: string | null } };
  store.set('token', b.token);
  store.set('name', b.user.displayName ?? b.user.email.split('@')[0]);
  store.set('email', b.user.email);
  return { ok: true, error: '' };
};
export const registerSource: Sources['register'] = async ([email, password, name], store) => {
  const body: Record<string, string> = { email, password };
  if (name.trim() !== '') body.name = name.trim();
  const r = await callWith(store, '/auth/register', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) return reply(r);
  const b = r.body as { token: string; user: { email: string; displayName: string | null } };
  store.set('token', b.token);
  store.set('name', b.user.displayName ?? (name.trim() !== '' ? name.trim() : b.user.email.split('@')[0]));
  store.set('email', b.user.email);
  return { ok: true, error: '' };
};
// Whether this server takes sign-ups, and its demo login when it has one. An old or unreachable server reads as open, no demo.
export const loadAuthOptionsSource: Sources['loadAuthOptions'] = async (_args: [], store): Promise<{ registration: boolean; demoEmail: string; demoPassword: string }> => {
  const r = await callWith(store, '/auth/options');
  const b = (r.ok ? r.body : {}) as { registration?: boolean; demo?: { email: string; password: string } | null };
  return { registration: b.registration !== false, demoEmail: b.demo?.email ?? '', demoPassword: b.demo?.password ?? '' };
};
// Asks the server the app is pointed at who this token is: its answer, or why there is none.
export const checkServerSource: Sources['checkServer'] = async (_args: [string, string], store): Promise<Result<'checkServer'>> => {
  const host = store.server.replace(/^https?:\/\//, '');
  if (bearer(store) === '') return { host, state: 'auth' };
  const got = await send(store, 'GET', '/profile', '');
  return { host, state: got.status === 0 ? 'down' : got.status === 401 ? 'auth' : got.status >= 200 && got.status < 300 ? 'ok' : 'error' };
};
export const loadServerSource: Sources['loadServer'] = (_args, store): Result<'loadServer'> => ({ server: store.get('server') === store.fallback ? '' : store.get('server'), fallback: store.fallback, saved: savedOf(store) });
// Blank returns to the build's server. Signing out is the caller's: a token belongs to one server.
export const saveServerSource: Sources['saveServer'] = ([url], store): Result<'saveServer'> => {
  const v = url.trim().replace(/\/+$/, '');
  if (v !== '' && !/^https?:\/\/[^\s/]+(:\d+)?(\/[^\s]*)?$/.test(v)) return { ok: false, error: 'Use an address like https://notes.example.com.' };
  // Blank means the build's own server. It is written out rather than left empty, so a stored empty answer can never fall back to an older address.
  store.set('server', v === '' ? store.fallback : v);
  // A new address is remembered, so it can be picked again from the list.
  const saved = savedOf(store);
  if (v !== '' && v !== store.fallback && !saved.includes(v)) store.set('servers', JSON.stringify([...saved, v]));
  store.set('token', '');
  store.set('name', '');
  store.set('email', '');
  return { ok: true, error: '' };
};
export const signOutSource: Sources['signOut'] = (_args, store) => {
  store.set('token', '');
  store.set('name', '');
  store.set('email', '');
  return { ok: true, error: '' };
};
// Changes that wait for the server, and what became of them (data/offline.ts).
export const loadWaitingSource: Sources['loadWaiting'] = async (_args, store): Promise<Result<'loadWaiting'>> => waitingNow(store);
export const sendWaitingSource: Sources['sendWaiting'] = async (_args, _store) => ({ ok: (await sendWaiting()) > 0, error: '' });
export const settleWaitingSource: Sources['settleWaiting'] = async ([what, key], store) => {
  await settleRefused(store, what, key);
  return { ok: true, error: '' };
};
export const loadNotesSource: Sources['loadNotes'] = async (_args, store): Promise<Result<'loadNotes'>> => {
  const owner = who(store);
  if (owner === '') return { owner, notes: [], folders: [], tags: [], stale: false };
  const r = await callWith(store, '/notes?includeDeleted=true');
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { notes?: unknown };
  if (!Array.isArray(body.notes) || !body.notes.every(isNoteBody)) throw new Error('The server returned an invalid note list.');
  // Pinned first, then the most recently updated: the order the list relies on.
  const notes = body.notes
    .map((n) => ({ id: n.id, title: n.title, body: markdownOf(n.bodyMarkdown, n.body), isPinned: n.isPinned === true, tags: tagsOf(n.tags), folder: n.folder ?? '', updatedAt: n.updatedAt, deletedAt: n.deletedAt ?? 0, version: typeof n.version === 'number' ? n.version : 0, links: [] as string[], preview: '' }))
    .map((n) => ({ ...n, links: linkedTitles(n.body), preview: previewText(n.body) }))
    .sort((a, b) => (a.isPinned === b.isPinned ? b.updatedAt - a.updatedAt : a.isPinned ? -1 : 1));
  // Folders made on purpose come along (an older server has none: that is no failure).
  const made = await callWith(store, '/note-folders');
  const extra = made.ok && Array.isArray((made.body as { folders?: unknown }).folders) ? ((made.body as { folders: unknown[] }).folders.filter((f) => typeof f === 'string') as string[]) : [];
  const folders = withAncestors([...new Set([...notes.filter((n) => n.folder !== '' && n.deletedAt === 0).map((n) => n.folder), ...extra])]);
  const tags = [...new Set(notes.filter((n) => n.deletedAt === 0).flatMap((n) => n.tags))].sort();
  return { owner, notes, folders, tags, stale: r.stale };
};
// A new note keeps the folder, tags and pin chosen before its first save.
export const createNoteDraftSource: Sources['createNoteDraft'] = async ([title, body, folder, tags, isPinned], store) => {
  const r = await callWith(store, '/notes', { method: 'POST', body: JSON.stringify({ id: await newId(), title, bodyMarkdown: body, ...(folder !== '' ? { folder } : {}), ...(tags.length > 0 ? { tags } : {}), ...(String(isPinned) === 'true' ? { isPinned: true } : {}) }) });
  const id = r.ok ? String((r.body as { note?: { id?: string } }).note?.id ?? '') : '';
  return { ok: r.ok && id !== '', error: r.ok ? '' : r.error, id, title, body };
};
/**
 * `base`: the text this one was made from. If the note only got more at its end meanwhile (something shared into it from another
 * app while it was open here), that is kept, and told as `added`. Any other change made elsewhere is written over, as
 * ever. Not `alone`: another save is on its way, and what it wrote would look like somebody else's.
 */
export const updateNoteSource: Sources['updateNote'] = async ([id, title, body, isPinned, tags, folder, base, alone], store): Promise<Result<'updateNote'>> => {
  const path = `/notes/${encodeURIComponent(id)}`;
  const put = (text: string, bases: string[]): Promise<Answered> => callWith(store, path, {
    method: 'PATCH',
    body: JSON.stringify({ title, bodyMarkdown: text, isPinned, tags, folder: folder === '' ? null : folder, ...(bases.length === 0 ? {} : { baseMarkdown: bases }) }),
  });
  let r = await put(body, !alone || base === body ? [] : [base]);
  let added = '';
  for (let i = 0; i < 3 && !r.ok && r.status === 409; i++) {
    const there = await callWith(store, path);
    const now = there.ok ? (there.body as { note?: { bodyMarkdown?: string } }).note?.bodyMarkdown ?? '' : '';
    const was = base.trimEnd();
    const more = now.startsWith(was) ? now.slice(was.length) : '';
    const apart = more.trim() !== '' && (was === '' || more.startsWith('\n'));
    added = !apart ? '' : (body.trim() === '' ? '' : '\n\n') + more.trimStart();
    r = await put(body + added, apart ? [now] : []);
  }
  if (!r.ok) added = '';
  return { ok: r.ok, error: reply(r).error, id, title, body: body + added, added };
};
// Pin, tags and folder alone, for the note context menu ("" folder = none).
export const patchNoteSource: Sources['patchNote'] = async ([id, isPinned, tags, folder], store) =>
  reply(await callWith(store, `/notes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ isPinned, tags, folder: folder === '' ? null : folder }) }));
export const trashNoteSource: Sources['trashNote'] = async ([id], store) =>
  reply(await callWith(store, `/notes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ deletedAt: 1 }) }));
export const restoreNoteSource: Sources['restoreNote'] = async ([id], store) =>
  reply(await callWith(store, `/notes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ deletedAt: null }) }));
export const deleteNoteSource: Sources['deleteNote'] = async ([id], store) =>
  reply(await callWith(store, `/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }));
export const loadNoteLinksSource: Sources['loadNoteLinks'] = async ([noteId], store): Promise<Result<'loadNoteLinks'>> => {
  const owner = who(store);
  if (owner === '' || noteId === '') return { owner, links: [] };
  const r = await callWith(store, `/shareable-links/resource/note/${encodeURIComponent(noteId)}`);
  if (!r.ok) throw new Error(r.error);
  const links = (r.body as { links?: { id: string; slug: string }[] }).links ?? [];
  return { owner, links: links.map((l) => ({ id: l.id, slug: l.slug })) };
};
export const createShareLinkSource: Sources['createShareLink'] = async ([noteId], store) => {
  const r = await callWith(store, '/shareable-links', { method: 'POST', body: JSON.stringify({ resourceType: 'note', resourceId: noteId }) });
  if (!r.ok) return { ok: false, url: '', error: r.error };
  return { ok: true, url: String((r.body as { url?: unknown }).url ?? ''), error: '' };
};
export const revokeLinkSource: Sources['revokeLink'] = async ([linkId], store) =>
  reply(await callWith(store, `/shareable-links/${encodeURIComponent(linkId)}`, { method: 'DELETE' }));
export const loadNoteSharesSource: Sources['loadNoteShares'] = async ([noteId], store): Promise<Result<'loadNoteShares'>> => {
  const owner = who(store);
  if (owner === '' || noteId === '') return { owner, shares: [] };
  const r = await callWith(store, `/note-shares/note/${encodeURIComponent(noteId)}`);
  if (!r.ok) throw new Error(r.error);
  const shares = (r.body as { shares?: { id: string; sharedWithUserEmail?: string | null; permission?: string }[] }).shares ?? [];
  return { owner, shares: shares.map((s) => ({ id: s.id, email: s.sharedWithUserEmail ?? '', permission: s.permission ?? 'view' })) };
};
export const shareNoteSource: Sources['shareNote'] = async ([noteId, email, permission], store) =>
  reply(await callWith(store, '/note-shares', { method: 'POST', body: JSON.stringify({ noteId, sharedWithUserEmail: email, permission }) }));
export const unshareNoteSource: Sources['unshareNote'] = async ([shareId], store) =>
  reply(await callWith(store, `/note-shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' }));
export const loadSharedSource: Sources['loadShared'] = async (_args, store): Promise<Result<'loadShared'>> => {
  const owner = who(store);
  if (owner === '') return { owner, notes: [] };
  const r = await callWith(store, '/note-shares/shared-with-me');
  if (!r.ok) throw new Error(r.error);
  const notes = (r.body as { notes?: Record<string, unknown>[] }).notes ?? [];
  return {
    owner,
    notes: notes.map((n) => ({
      id: String(n.id ?? ''),
      title: String(n.title ?? ''),
      body: markdownOf(n.bodyMarkdown, n.body),
      sharedBy: String(n.sharedByDisplayName || n.sharedByEmail || ''),
    })),
  };
};
export const loadPublicNoteSource: Sources['loadPublicNote'] = async ([slug], store): Promise<Result<'loadPublicNote'>> => {
  if (slug === '') return { found: false, title: '', body: '' };
  const r = await callWith(store, `/public/notes/${encodeURIComponent(slug)}`);
  if (!r.ok) return { found: false, title: '', body: '' }; // gone or expired
  const b = r.body as { title?: unknown; content?: unknown; bodyMarkdown?: unknown };
  return { found: true, title: String(b.title ?? ''), body: markdownOf(b.bodyMarkdown, b.content) };
};
// One upload after another; the answers come back as lines of "url<TAB>file name".
export const uploadNoteImagesSource: Sources['uploadNoteImages'] = async ([noteId, files], store) => {
  const r = await uploadImages(store, '/uploads/images', 'image', noteId, files, true);
  return { ok: r.ok, url: r.urls.map((u) => `${u.url}\t${u.name.replace(/[\[\]()]/g, ' ').trim()}`).join('\n'), error: r.error };
};
export const importNotesSource: Sources['importNotes'] = async ([files], store) => {
  const found = JSON.parse(await findNotes({ files })) as { files: { id: string; name: string; folder: string[] }[]; skipped: number };
  let imported = 0;
  let skipped = found.skipped;
  let error = '';
  for (const file of found.files) {
    let text = '';
    try {
      text = await readText({ file: file.id });
    } catch {
      skipped++;
      continue;
    }
    const n = noteFromText(file.name, text);
    const folder = folderOf(file.folder);
    const r = await callWith(store, '/notes', { method: 'POST', body: JSON.stringify({ title: n.title, bodyMarkdown: n.body, ...(folder !== '' ? { folder } : {}) }) });
    if (r.ok) imported++;
    else {
      skipped++;
      error = r.error;
    }
  }
  return { ok: imported > 0, imported, skipped, error: imported === 0 && error === '' ? 'No Markdown or text files found.' : error };
};
// The native module downloads the file and asks where to keep it. Not ok without an error: the person cancelled.
export const exportNotesSource: Sources['exportNotes'] = async ([kind, id, folder, name, vaults], store) => {
  const safe = (name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim() || 'Notient notes').slice(0, 100);
  const query = [kind === 'folder' && folder !== '' ? `folder=${encodeURIComponent(folder)}` : '', vaults ? 'includeVaults=1' : ''].filter((q) => q !== '').join('&');
  const path = kind === 'note' ? `/notes/${encodeURIComponent(id)}/export` : `/notes/export${query === '' ? '' : `?${query}`}`;
  const r = await saveExport({ server: store.server, path, name: `${safe}.${kind === 'note' ? 'md' : 'zip'}` });
  const error = r.saved || r.status === 200 ? '' : r.status === 0 ? OFFLINE : r.status === -1 ? 'The file could not be saved there.' : r.status === 401 ? 'Sign in again.' : `The server answered ${r.status}.`;
  return { ok: r.saved, error, count: r.count, skipped: r.skipped };
};
// `supported` is false on a server without Forgejo boards: the menu leaves them out.
export const loadForgejoSource: Sources['loadForgejo'] = async (_args, store): Promise<Result<'loadForgejo'>> => {
  const owner = who(store);
  const r = owner === '' ? null : await callWith(store, '/forgejo/integrations');
  if (!r?.ok) return { owner, supported: false, providers: [], accounts: [] };
  const b = r.body as { providers?: Result<'loadForgejo'>['providers']; accounts?: { id: string; provider?: string; baseUrl: string; login: string; avatarUrl?: string; boards?: number }[] };
  return { owner, supported: true, providers: (b.providers ?? []).map((p) => ({ ...p, home: p.home ?? '' })), accounts: (b.accounts ?? []).map((a) => ({ id: a.id, provider: a.provider ?? 'forgejo', baseUrl: a.baseUrl, login: a.login, photo: a.avatarUrl ?? '', boards: a.boards ?? 0 })) };
};
// AI agents (documentation/backend/services/agents.md). `supported` is false on a server that has none.
const agoText = (at: number): string => {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 2) return 'just now';
  if (min < 60) return `${min} minutes ago`;
  if (min < 120) return 'an hour ago';
  if (min < 1440) return `${Math.floor(min / 60)} hours ago`;
  return min < 2880 ? 'yesterday' : `${Math.floor(min / 1440)} days ago`;
};
export const loadAgentsSource: Sources['loadAgents'] = async (_args, store): Promise<Result<'loadAgents'>> => {
  const owner = who(store);
  const r = owner === '' ? null : await callWith(store, '/agents');
  if (!r?.ok) return { owner, supported: false, agents: [] };
  const rows = (r.body as { agents?: { id: string; name: string; app: string; color: string | null; listIds: string[]; seenAt: number | null }[] }).agents ?? [];
  return { owner, supported: true, agents: rows.map((a) => ({ id: a.id, name: a.name, app: a.app, color: a.color ?? '', listIds: a.listIds, connected: a.seenAt !== null, seen: a.seenAt === null ? '' : agoText(a.seenAt) })) };
};
const agentMade = (r: Answered): AgentMade => {
  if (!r.ok) return { ok: false, error: r.error, id: '', steps: [], block: '', ask: '', again: '' };
  const { agent, setup } = r.body as { agent: { id: string }; setup: { steps: string[]; block: string; ask: string; again: string } };
  return { ok: true, error: '', id: agent.id, steps: setup.steps, block: setup.block, ask: setup.ask, again: setup.again };
};
export const createAgentSource: Sources['createAgent'] = async ([name, app, listIds], store) => agentMade(await callWith(store, '/agents', { method: 'POST', body: JSON.stringify({ name, app, listIds }) }));
export const newAgentKeySource: Sources['newAgentKey'] = async ([id], store) => agentMade(await callWith(store, `/agents/${encodeURIComponent(id)}/key`, { method: 'POST' }));
export const saveAgentBoardsSource: Sources['saveAgentBoards'] = async ([id, listIds], store) => reply(await callWith(store, `/agents/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ listIds }) }));
export const removeAgentSource: Sources['removeAgent'] = async ([id], store) => reply(await callWith(store, `/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }));
export const loadForgejoLinkSource: Sources['loadForgejoLink'] = async ([listId], store): Promise<Result<'loadForgejoLink'>> => {
  const none = { listId, linked: false, provider: 'forgejo', live: false, baseUrl: '', name: '', url: '', synced: 0, error: '', canEdit: false, isOwner: false, hookUrl: '', hookSecret: '', columns: [], starters: [] };
  if (listId === '') return none;
  const r = await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}`);
  const link = r.ok ? (r.body as { link: null | { provider?: string; live?: boolean; baseUrl: string; owner: string; repo: string; url: string; syncedAt: number | null; error: string | null; canEdit: boolean; isOwner: boolean; webhook?: { url: string; secret: string }; columns?: { sectionId: string; labelName: string }[]; starters?: string[] } }).link : null;
  if (!link) return none;
  return { listId, linked: true, provider: link.provider ?? 'forgejo', live: link.live === true, baseUrl: link.baseUrl, name: `${link.owner}/${link.repo}`, url: link.url, synced: link.syncedAt ?? 0, error: link.error ?? '', canEdit: link.canEdit, isOwner: link.isOwner, hookUrl: link.webhook?.url ?? '', hookSecret: link.webhook?.secret ?? '', columns: (link.columns ?? []).map((c) => ({ sectionId: c.sectionId, label: c.labelName })), starters: link.starters ?? [] };
};
export const loadForgejoReposSource: Sources['loadForgejoRepos'] = async ([accountId], store): Promise<Result<'loadForgejoRepos'>> => {
  if (accountId === '') return { accountId, repos: [], open: 0, error: '' };
  const r = await callWith(store, `/forgejo/accounts/${encodeURIComponent(accountId)}/repos`);
  if (!r.ok) return { accountId, repos: [], open: 0, error: r.error };
  const rows = (r.body as { repos?: { fullName: string; canWrite: boolean; openIssues: number }[] }).repos ?? [];
  return { accountId, open: rows.reduce((n, x) => n + (x.canWrite ? x.openIssues : 0), 0), repos: rows.filter((x) => x.canWrite).map((x) => ({ name: x.fullName, open: x.openIssues })).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())), error: '' };
};
// Several accounts at once (ids, one a line). One resource, not one per account: with `for ... in` resources in the app,
// Exact's web build never starts the module's streams (the live channel, dropped files, dragged cards).
export const loadAccountReposSource: Sources['loadAccountRepos'] = async ([ids], store): Promise<Result<'loadAccountRepos'>> => ({
  rows: await Promise.all(ids.split('\n').filter((id) => id !== '').map((id) => loadForgejoReposSource([id], store))),
});
export const loadForgejoRepoSource: Sources['loadForgejoRepo'] = async ([accountId, name], store): Promise<Result<'loadForgejoRepo'>> => {
  if (accountId === '' || name === '') return { name, labels: [], people: [], starters: [], error: '' };
  const r = await callWith(store, `/forgejo/accounts/${encodeURIComponent(accountId)}/repos/${repoPath(name)}`);
  if (!r.ok) return { name, labels: [], people: [], starters: [], error: r.error };
  const b = r.body as { labels?: { id: number; name: string; color: string; column: boolean }[]; people?: unknown; starters?: string[] };
  return { name, labels: (b.labels ?? []).map((l) => ({ id: String(l.id), name: l.name, color: l.color, column: l.column })), people: repoPeople(b.people), starters: b.starters ?? [], error: '' };
};
export const loadForgejoPeopleSource: Sources['loadForgejoPeople'] = async ([listId], store): Promise<Result<'loadForgejoPeople'>> => {
  if (listId === '') return { listId, people: [], error: '' };
  const r = await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}/people`);
  return r.ok ? { listId, people: repoPeople((r.body as { people?: unknown }).people), error: '' } : { listId, people: [], error: r.error };
};
// Empty `listId`: not known (a server without it, or the repo out of reach), and tags are typed instead.
export const loadRepoTagsSource: Sources['loadRepoTags'] = async ([listId], store): Promise<Result<'loadRepoTags'>> => {
  const r = listId === '' ? null : await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}/tags`);
  const rows = r?.ok ? (r.body as { tags?: { name: string; color: string; exclusive: boolean }[] | null }).tags : null;
  if (!rows) return { listId: '', tags: [] };
  return { listId, tags: rows.map((t) => ({ name: t.name, chip: eventLabel(t), exclusive: t.exclusive })) };
};
export const connectForgejoSource: Sources['connectForgejo'] = async ([provider, address, token], store) => reply(await callWith(store, '/forgejo/accounts', { method: 'POST', body: JSON.stringify({ provider, baseUrl: address.trim(), token: token.trim() }) }));
export const disconnectForgejoSource: Sources['disconnectForgejo'] = async ([accountId], store) => reply(await callWith(store, `/forgejo/accounts/${encodeURIComponent(accountId)}`, { method: 'DELETE' }));
export const linkForgejoSource: Sources['linkForgejo'] = async ([listId, accountId, name, labelIds, columns, people, bots], store) => {
  const [owner = '', repo = ''] = name.split('/');
  const r = await callWith(store, '/forgejo/links', { method: 'POST', body: JSON.stringify({ ...(listId === '' ? {} : { listId }), accountId, owner, repo, labelIds: labelIds.map(Number), newColumns: columns, people: chosenPeople(people, bots) }) });
  return r.ok ? { ok: true, error: '', id: (r.body as { link: { listId: string } }).link.listId } : { ok: false, error: r.error, id: '' };
};
// Labels in the repo for columns: ones the board has, and new ones by name (`kind`: sectionIds or names).
export const labelColumnsSource: Sources['labelColumns'] = async ([listId, kind, values], store) =>
  reply(await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}/columns`, { method: 'POST', body: JSON.stringify(kind === 'names' ? { names: values } : { sectionIds: values }) }));
export const saveForgejoPeopleSource: Sources['saveForgejoPeople'] = async ([listId, people, bots], store) =>
  reply(await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}/people`, { method: 'PUT', body: JSON.stringify({ people: chosenPeople(people, bots) }) }));
export const watchForgejoSource: Sources['watchForgejo'] = async ([listId], store) => reply(await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}/webhook`, { method: 'POST' }));
export const syncForgejoSource: Sources['syncForgejo'] = async ([listId], store) => reply(await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}/sync`, { method: 'POST' }));
export const unlinkForgejoSource: Sources['unlinkForgejo'] = async ([listId], store) => reply(await callWith(store, `/forgejo/links/${encodeURIComponent(listId)}`, { method: 'DELETE' }));
export const loadListsSource: Sources['loadLists'] = async (_args, store): Promise<Result<'loadLists'>> => {
  const owner = who(store);
  if (owner === '') return { owner, lists: [] };
  const r = await callWith(store, '/task-lists');
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { lists?: unknown };
  if (!Array.isArray(body.lists) || !body.lists.every(isListBody)) throw new Error('The server returned an invalid list.');
  return { owner, lists: body.lists.map((l) => ({ id: l.id, name: l.name, folderId: (l as { folderId?: string | null }).folderId ?? '', icon: iconOf(l), color: l.color ?? '', uncategorizedName: (l as { uncategorizedName?: string | null }).uncategorizedName ?? '', grocery: (l as { groceryMode?: boolean }).groceryMode === true, viewMode: (l as { viewMode?: string | null }).viewMode ?? '' })) };
};
// New list: the name, its folder ("" or "-" for none), icon and color.
// `id` comes back with the blocks, so that a note's text is never shown under another one's title.
export const readNoteSource: Sources['readNote'] = async ([id, body]): Promise<Result<'readNote'>> => ({ id, blocks: noteBlocks(body) });
// The note of a day (yyyy-mm-dd), made the first time: from the person's own template named "Daily note", or the journal.
export const openDailySource: Sources['openDaily'] = async ([day, title, folder], store): Promise<Result<'openDaily'>> => {
  const own = await callWith(store, '/templates');
  const saved = own.ok ? ((own.body as { templates?: { kind: string; name: string; payload: { body?: string } }[] }).templates ?? []) : [];
  const mine = saved.filter((t) => t.kind === 'note' && t.name.trim().toLowerCase() === 'daily note').at(-1);
  const bodyMarkdown = mine ? String(mine.payload.body ?? '') : (builtinNotes().find((t) => t.name === 'Daily journal')?.body ?? '');
  const r = await callWith(store, '/notes/daily', { method: 'POST', body: JSON.stringify({ day, title, bodyMarkdown, folder }) });
  const id = r.ok ? String((r.body as { note?: { id?: string } }).note?.id ?? '') : '';
  return { ok: id !== '', error: r.ok ? '' : r.error, id };
};
export const renameNoteLinksSource: Sources['renameNoteLinks'] = async ([id, from, to], store): Promise<Result<'renameNoteLinks'>> => {
  const r = await callWith(store, '/notes/rename-links', { method: 'POST', body: JSON.stringify({ id, from, to }) });
  if (!r.ok) return { ok: false, error: r.error, notes: [] };
  return { ok: true, error: '', notes: ((r.body as { notes?: { id: string; bodyMarkdown: string }[] }).notes ?? []).map((n) => ({ id: n.id, body: n.bodyMarkdown })) };
};
export const loadVersionsSource: Sources['loadVersions'] = async ([noteId], store): Promise<Result<'loadVersions'>> => {
  if (noteId === '') return { noteId, versions: [], error: '' };
  const r = await callWith(store, `/notes/${encodeURIComponent(noteId)}/versions`);
  if (!r.ok) return { noteId, versions: [], error: r.error };
  const rows = (r.body as { versions?: { id: string; savedAt: number; byName: string | null; title: string; words: number }[] }).versions ?? [];
  return { noteId, versions: rows.map((v) => ({ id: v.id, when: `${labelMonth(new Date(v.savedAt))}${new Date(v.savedAt).getFullYear() === new Date().getFullYear() ? '' : ` ${new Date(v.savedAt).getFullYear()}`}, ${labelTime(new Date(v.savedAt))}`, by: v.byName ?? '', title: v.title, words: v.words })), error: '' };
};
export const loadVersionSource: Sources['loadVersion'] = async ([noteId, id], store): Promise<Result<'loadVersion'>> => {
  if (noteId === '' || id === '') return { id, title: '', body: '', blocks: [], error: '' };
  const r = await callWith(store, `/notes/${encodeURIComponent(noteId)}/versions/${encodeURIComponent(id)}`);
  if (!r.ok) return { id, title: '', body: '', blocks: [], error: r.error };
  const { title, body } = (r.body as { version: { title: string; body: string } }).version;
  return { id, title, body, blocks: noteBlocks(body), error: '' };
};
export const restoreVersionSource: Sources['restoreVersion'] = async ([noteId, id], store): Promise<Result<'restoreVersion'>> => {
  const r = await callWith(store, `/notes/${encodeURIComponent(noteId)}/versions/${encodeURIComponent(id)}/restore`, { method: 'POST' });
  if (!r.ok) return { ok: false, error: r.error, id: noteId, title: '', body: '' };
  const { note } = r.body as { note: { title: string; bodyMarkdown: string } };
  return { ok: true, error: '', id: noteId, title: note.title, body: note.bodyMarkdown };
};
export const clearVersionsSource: Sources['clearVersions'] = async ([noteId], store) =>
  reply(await callWith(store, `/notes/${encodeURIComponent(noteId)}/versions`, { method: 'DELETE' }));
// Where a task linked in a note is now.
export const findTaskSource: Sources['findTask'] = async ([id], store): Promise<Result<'findTask'>> => {
  const r = await callWith(store, `/tasks/${encodeURIComponent(id)}`);
  const listId = r.ok ? String((r.body as { task?: { listId?: string } }).task?.listId ?? '') : '';
  return { ok: listId !== '', error: r.ok || r.error !== OFFLINE ? 'That task is gone, or not shared with you.' : r.error, id, listId };
};
// A task from a line of a note, which it stays linked to.
export const makeNoteTaskSource: Sources['makeNoteTask'] = async ([listId, title, noteId], store): Promise<Result<'makeNoteTask'>> => {
  const r = await callWith(store, '/tasks', { method: 'POST', body: JSON.stringify({ id: await newId(), listId, title, noteId }) });
  const id = r.ok ? String((r.body as { task?: { id?: string } }).task?.id ?? '') : '';
  return { ok: id !== '', error: r.ok ? '' : r.error, id };
};
export const createListSource: Sources['createList'] = async ([name, folderId, icon, color, grocery], store) => {
  const body: Record<string, unknown> = { name, groceryMode: String(grocery) === 'true' };
  if (folderId !== '' && folderId !== '-') body.folderId = folderId;
  if (icon !== '') body.icon = icon;
  if (color !== '') body.color = color;
  return reply(await callWith(store, '/task-lists', { method: 'POST', body: JSON.stringify(body) }));
};
// Templates: the built-ins, then the person's own (GET /templates). `json` is a list template's payload as text.
export const loadTemplatesSource: Sources['loadTemplates'] = async (_args, store): Promise<Result<'loadTemplates'>> => {
  const owner = who(store);
  if (owner === '') return { owner, notes: [], lists: [] };
  const notes: Result<'loadTemplates'>['notes'] = builtinNotes().map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, builtin: true, title: t.title, body: t.body, json: '' }));
  const lists: Result<'loadTemplates'>['lists'] = builtinLists().map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, builtin: true, title: '', body: '', json: JSON.stringify(t.tpl) }));
  const r = await callWith(store, '/templates');
  if (r.ok) {
    const saved = (r.body as { templates?: { id: string; kind: string; name: string; payload: Record<string, unknown> }[] }).templates ?? [];
    for (const t of saved) {
      if (t.kind === 'note') notes.push({ id: t.id, name: t.name, blurb: 'Your template', builtin: false, title: String(t.payload.title ?? ''), body: String(t.payload.body ?? ''), json: '' });
      else if (t.kind === 'list') lists.push({ id: t.id, name: t.name, blurb: listSummary(t.payload as unknown as ListTpl), builtin: false, title: '', body: '', json: JSON.stringify(t.payload) });
    }
  }
  return { owner, notes, lists };
};
// Search across the person's own notes, tasks and events (the server decides what matches).
export const searchAllSource: Sources['searchAll'] = async ([q], store): Promise<Result<'searchAll'>> => {
  const query = String(q).trim();
  if (who(store) === '' || query === '') return { q: query, notes: [], tasks: [], events: [], folders: [], lists: [] };
  const r = await callWith(store, `/search?q=${encodeURIComponent(query)}&limit=8`);
  if (!r.ok) return { q: query, notes: [], tasks: [], events: [], folders: [], lists: [] };
  const b = r.body as { notes?: { id: string; title: string; folder?: string; snippet?: string; vault?: boolean }[]; tasks?: { id: string; title: string; listId: string; listName: string; isDone?: boolean }[]; events?: { id: string; title: string; startTime: number; allDay?: boolean; location?: string | null }[]; folders?: string[]; lists?: { id: string; name: string }[] };
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const when = (ms: number, allDay: boolean) => {
    const d = new Date(ms);
    const day = `${months.at(d.getMonth())} ${d.getDate()}, ${d.getFullYear()}`;
    return allDay ? day : `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  return {
    q: query,
    notes: (b.notes ?? []).map((n) => ({ id: n.id, title: n.title, sub: n.snippet && n.snippet !== '' ? n.snippet : n.vault ? 'Vault note' : (n.folder ?? '') })),
    tasks: (b.tasks ?? []).map((t) => ({ id: t.id, title: t.title, listId: t.listId, sub: t.listName, done: t.isDone === true })),
    folders: (b.folders ?? []).map((f) => ({ id: f, title: f.split('/').at(-1) ?? f, sub: f.includes('/') ? f : '' })),
    lists: (b.lists ?? []).map((l) => ({ id: l.id, title: l.name, sub: '' })),
    events: (b.events ?? []).map(onItsDay).map((e) => ({ id: e.id, title: e.title, sub: `${when(e.startTime, e.allDay === true)}${e.location ? ` · ${e.location}` : ''}` })),
  };
};
// A folder made on purpose, before any note is filed in it; the parent path is optional.
export const makeNoteFolderSource: Sources['makeNoteFolder'] = async ([name, parent], store) =>
  reply(await callWith(store, '/note-folders', { method: 'POST', body: JSON.stringify({ name, parent }) }));
// An empty folder (and its empty subfolders) goes; the server refuses while a note is still in it.
export const deleteNoteFolderSource: Sources['deleteNoteFolder'] = async ([path], store) => reply(await callWith(store, `/note-folders?path=${encodeURIComponent(path)}`, { method: 'DELETE' }));
export const saveNoteTemplateSource: Sources['saveNoteTemplate'] = async ([name, title, body], store) =>
  reply(await callWith(store, '/templates', { method: 'POST', body: JSON.stringify({ kind: 'note', name, payload: { title, body } }) }));
// A list becomes a template: its sections in order and its open tasks (with their open subtasks), without dates or people.
export const saveListTemplateSource: Sources['saveListTemplate'] = async ([listId, name], store) => {
  const r = await boardOf(store, listId);
  if (!r.ok) return { ok: false, error: r.error };
  const b = r.body as { sections?: { id: string; name: string; icon?: string | null; color?: string | null; sortOrder?: number | null }[]; tasks?: { id: string; title: string; sectionId?: string | null; priority?: number | null; flagged?: boolean; tags?: unknown; isDone?: boolean; sortOrder?: number | null; parentId?: string | null }[]; subtasks?: { title: string; parentId?: string | null; isDone?: boolean }[] };
  const sections = [...(b.sections ?? [])].sort((x, y) => (x.sortOrder ?? 0) - (y.sortOrder ?? 0));
  const tasks = (b.tasks ?? []).filter((t) => !t.isDone && !t.parentId).sort((x, y) => (x.sortOrder ?? 0) - (y.sortOrder ?? 0));
  const subs = (b.subtasks ?? []).filter((t) => !t.isDone);
  const payload = {
    sections: sections.map((x) => ({ name: x.name, icon: x.icon ?? '', color: x.color ?? '' })),
    tasks: tasks.map((t) => ({
      title: t.title,
      section: sections.findIndex((x) => x.id === t.sectionId),
      priority: Math.min(3, Math.max(0, t.priority ?? 0)),
      flagged: t.flagged === true,
      tags: tagsOf(t.tags),
      subtasks: subs.filter((x) => x.parentId === t.id).map((x) => x.title),
    })),
  };
  return reply(await callWith(store, '/templates', { method: 'POST', body: JSON.stringify({ kind: 'list', name, payload }) }));
};
export const deleteTemplateSource: Sources['deleteTemplate'] = async ([id], store) => reply(await callWith(store, `/templates/${encodeURIComponent(id)}`, { method: 'DELETE' }));
// A new list from a list template: the list, its sections, then its tasks and subtasks, one after another.
export const makeListFromTemplateSource: Sources['makeListFromTemplate'] = async ([name, json], store) => {
  let tpl: ListTpl;
  try {
    tpl = JSON.parse(json) as ListTpl;
  } catch {
    return { ok: false, error: 'That template could not be read.', id: '' };
  }
  const made = await callWith(store, '/task-lists', { method: 'POST', body: JSON.stringify({ name, groceryMode: false, ...(tpl.icon ? { icon: tpl.icon } : {}), ...(tpl.color ? { color: tpl.color } : {}), ...(tpl.viewMode ? { viewMode: tpl.viewMode } : {}) }) });
  const listId = made.ok ? String((made.body as { list?: { id?: string } }).list?.id ?? '') : '';
  if (listId === '') return { ok: false, error: made.ok ? 'The list was not created.' : made.error, id: '' };
  const sectionIds: string[] = [];
  for (const [i, sec] of tpl.sections.entries()) {
    const r = await callWith(store, '/task-sections', { method: 'POST', body: JSON.stringify({ listId, name: sec.name, sortOrder: (i + 1) * STEP, ...(sec.icon ? { icon: sec.icon } : {}), ...(sec.color ? { color: sec.color } : {}) }) });
    sectionIds.push(r.ok ? String((r.body as { section?: { id?: string } }).section?.id ?? '') : '');
  }
  for (const t of tpl.tasks) {
    const sectionId = t.section >= 0 ? sectionIds.at(t.section) ?? '' : '';
    const r = await callWith(store, '/tasks', { method: 'POST', body: JSON.stringify({ listId, title: t.title, ...(sectionId !== '' ? { sectionId } : {}), ...(t.priority ? { priority: t.priority } : {}), ...(t.flagged ? { flagged: true } : {}), ...(t.tags && t.tags.length > 0 ? { tags: t.tags } : {}) }) });
    const taskId = r.ok ? String((r.body as { task?: { id?: string } }).task?.id ?? '') : '';
    if (taskId !== '') for (const sub of t.subtasks ?? []) await callWith(store, '/tasks', { method: 'POST', body: JSON.stringify({ listId, parentId: taskId, title: sub }) });
  }
  return { ok: true, error: '', id: listId };
};
// The name of a list's Uncategorized section ("" restores the default).
export const renameUncategorizedSource: Sources['renameUncategorized'] = async ([id, name], store) =>
  reply(await callWith(store, `/task-lists/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ uncategorizedName: name }) }));
export const loadTasksSource: Sources['loadTasks'] = async ([listId], store): Promise<Result<'loadTasks'>> => {
  const owner = who(store);
  if (owner === '' || listId === '') return { owner, listId, tasks: [] };
  const r = await boardOf(store, listId);
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { tasks?: unknown };
  if (!Array.isArray(body.tasks) || !body.tasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  // Not done first, in the server's order: the order the list relies on.
  const tasks = body.tasks
    .map((t) => taskRecord(t))
    .sort((a, b) => (a.isDone === b.isDone ? 0 : a.isDone ? 1 : -1));
  return { owner, listId, tasks };
};
export const createTaskSource: Sources['createTask'] = async ([listId, sectionId, title], store) => {
  const body: Record<string, unknown> = { id: await newId(), listId, title };
  if (sectionId !== '') body.sectionId = sectionId;
  return reply(await callWith(store, '/tasks', { method: 'POST', body: JSON.stringify(body) }));
};
export const createTaskFullSource: Sources['createTaskFull'] = async ([listId, sectionId, title, notes, url, startDay, dueDay, dueTime, reminder, recurrence, flagged, priority, tags], store) => {
  const due = dueBody(startDay, dueDay, dueTime, reminder, recurrence);
  if ('error' in due) return { ok: false, error: due.error };
  return reply(await callWith(store, '/tasks', {
    method: 'POST',
    body: JSON.stringify({ id: await newId(), listId, sectionId: sectionId === '' ? null : sectionId, title, notes, url: url.trim() === '' ? null : url.trim(), ...due, flagged, priority: priority === 0 ? null : priority, tags }),
  }));
};
export const updateTaskSource: Sources['updateTask'] = async ([id, title, notes, url, startDay, dueDay, dueTime, reminder, recurrence, flagged, priority, tags, listId, sectionId], store) => {
  const due = dueBody(startDay, dueDay, dueTime, reminder, recurrence);
  if ('error' in due) return { ok: false, error: due.error };
  // A task's notes are its own thread (loadTaskNotes), not part of this save.
  return reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title, url: url.trim() === '' ? null : url.trim(), ...due, flagged, priority: priority === 0 ? null : priority, tags, listId, sectionId: sectionId === '' ? null : sectionId }),
  }));
};
// Finishing a task in a list with a Done section moves it there (`doneSection` "" leaves it where it is); unchecking a task
// that sits in Done (`doneSection` "-") puts it back in Uncategorized.
export const setTaskDoneInSource: Sources['setTaskDoneIn'] = async ([id, done, doneSection], store) => {
  const body: Record<string, unknown> = { isDone: String(done) === 'true', utcOffset: utcOffset(Date.now()) };
  if (doneSection === '-') body.sectionId = null;
  else if (doneSection !== '') body.sectionId = doneSection;
  return reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }));
};
export const setTaskDoneSource: Sources['setTaskDone'] = async ([id, done], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ isDone: done, utcOffset: utcOffset(Date.now()) }) }));
// Flag and priority alone (0 clears the priority), for the task context menu.
export const patchTaskSource: Sources['patchTask'] = async ([id, flagged, priority], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ flagged, priority: priority === 0 ? null : priority }) }));
export const moveTaskSource: Sources['moveTask'] = async ([id, listId, sectionId], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ listId, sectionId: sectionId === '' ? null : sectionId }) }));
export const deleteTaskSource: Sources['deleteTask'] = async ([id], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ deletedAt: 1 }) }));
export const reorderTasksSource: Sources['reorderTasks'] = async ([listId, dragged, before], store): Promise<Result<'reorderTasks'>> => {
  const owner = who(store);
  if (owner === '' || listId === '') return { owner, listId, order: [] };
  const r = await callWith(store, `/tasks?listId=${encodeURIComponent(listId)}`);
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { tasks?: unknown };
  if (!Array.isArray(body.tasks) || !body.tasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  const draggedRow = body.tasks.find((t) => t.id === dragged);
  if (!draggedRow) return { owner, listId, order: body.tasks.map((t) => t.id) };
  const group = body.tasks
    .filter((t) => t.isDone === draggedRow.isDone && (t.sectionId ?? '') === (draggedRow.sectionId ?? ''))
    .sort((a, b) => ((a.sortOrder ?? 0) - (b.sortOrder ?? 0)))
    .map((t) => t.id);
  const from = group.indexOf(dragged);
  if (from >= 0) group.splice(from, 1);
  const at = before === '' || !group.includes(before) ? group.length : group.indexOf(before);
  group.splice(at < 0 ? group.length : at, 0, dragged);
  let moved = 0;
  for (let i = 0; i < group.length; i++) {
    const row = body.tasks.find((t) => t.id === (group.at(i) as string));
    const wanted = i * 100;
    if (row && (row.sortOrder ?? 0) !== wanted) {
      await callWith(store, `/tasks/${encodeURIComponent((group.at(i) as string))}`, { method: 'PATCH', body: JSON.stringify({ sortOrder: wanted }) });
      moved++;
    }
  }
  return { owner, listId, order: group };
};
export const loadSubtasksSource: Sources['loadSubtasks'] = async ([parentId], store): Promise<Result<'loadSubtasks'>> => {
  const owner = who(store);
  if (owner === '' || parentId === '') return { owner, parentId, tasks: [] };
  const r = await callWith(store, `/tasks?parentId=${encodeURIComponent(parentId)}`);
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { tasks?: unknown };
  if (!Array.isArray(body.tasks) || !body.tasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  return { owner, parentId, tasks: body.tasks.map((t) => taskRecord(t)) };
};
// The board shows every card's subtasks at once: the list call returns only top-level tasks,
// so each parent with subtasks is fetched in parallel; each Task carries its `parentId`.
// The people on a list (its owner and who it is shared with), for the assignee picker and the row avatars.
export const loadMembersSource: Sources['loadMembers'] = async ([listId], store): Promise<Result<'loadMembers'>> => {
  const owner = who(store);
  if (owner === '' || listId === '') return { owner, listId, members: [] };
  const r = await boardOf(store, listId);
  if (!r.ok) return { owner, listId, members: [] };
  const rows = (r.body as { members?: Record<string, unknown>[] }).members ?? [];
  return { owner, listId, members: rows.map((m) => ({ id: String(m.id ?? ''), role: String(m.role ?? ''), name: String(m.displayName || m.email || ''), email: String(m.email ?? ''), icon: String(m.avatarIcon ?? ''), color: String(m.avatarColor ?? ''), photo: m.avatarUrl ? `${m.avatarUrl}?v=${m.avatarUpdatedAt ?? 0}` : '' })) };
};
export const assignTaskSource: Sources['assignTask'] = async ([id, people], store) => {
  const assigneeIds = people.split(',').filter((x) => x !== '');
  // Both: a server from before several people reads the first.
  return reply(await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ assigneeId: assigneeIds[0] ?? null, assigneeIds }) }));
};
export const addBlockerSource: Sources['addBlocker'] = async ([id, taskId], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}/blockers`, { method: 'POST', body: JSON.stringify({ taskId }) }));
export const removeBlockerSource: Sources['removeBlocker'] = async ([id, repo, number], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}/blockers?repo=${encodeURIComponent(repo)}&number=${number}`, { method: 'DELETE' }));
export const loadNotificationsSource: Sources['loadNotifications'] = async (_args, store): Promise<Result<'loadNotifications'>> => {
  const owner = who(store);
  if (owner === '') return { owner, items: [] };
  const r = await callWith(store, '/notifications');
  if (!r.ok) return { owner, items: [] };
  const rows = (r.body as { notifications?: Record<string, unknown>[] }).notifications ?? [];
  return {
    owner,
    items: rows.map((n) => ({
      id: String(n.id ?? ''),
      type: String(n.type ?? ''),
      title: String(n.title ?? ''),
      message: String(n.message ?? ''),
      isRead: n.isRead === true,
      createdAt: typeof n.createdAt === 'number' ? n.createdAt : 0,
      resourceId: String(n.resourceId ?? ''),
      resourceType: String(n.resourceType ?? ''),
      listId: String(n.listId ?? ''),
    })),
  };
};
export const markNotificationsReadSource: Sources['markNotificationsRead'] = async (_args, store) =>
  reply(await callWith(store, '/notifications/read-all', { method: 'PATCH' }));
export const loadBoardSubtasksSource: Sources['loadBoardSubtasks'] = async ([listId], store): Promise<Result<'loadBoardSubtasks'>> => {
  const owner = who(store);
  if (owner === '' || listId === '') return { owner, listId, tasks: [] };
  const r = await boardOf(store, listId);
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { subtasks?: unknown };
  const rows = body.subtasks ?? [];
  if (!Array.isArray(rows) || !rows.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  return { owner, listId, tasks: rows.map((t) => taskRecord(t)) };
};
export const createSubtaskSource: Sources['createSubtask'] = async ([listId, parentId, title], store) =>
  reply(await callWith(store, '/tasks', { method: 'POST', body: JSON.stringify({ id: await newId(), listId, parentId, title }) }));
type TaskRow = Result<'loadTasks'>['tasks'][number];
export const loadSectionsSource: Sources['loadSections'] = async ([listId], store): Promise<Result<'loadSections'>> => {
  const owner = who(store);
  if (owner === '' || listId === '') return { owner, listId, sections: [] };
  const r = await boardOf(store, listId);
  if (!r.ok) throw new Error(r.error);
  const rawSections = [...((r.body as { sections?: { id: string; name: string; icon?: string | null; color?: string | null; sortOrder?: number | null }[] }).sections ?? [])];
  const rawTasks = (r.body as { tasks?: unknown }).tasks ?? [];
  if (!Array.isArray(rawTasks) || !rawTasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  // Each section carries its own tasks, so the view never filters per row.
  const bySection = new Map<string, TaskRow[]>();
  for (const raw of rawTasks) {
    const bucket = bySection.get(raw.sectionId ?? '') ?? [];
    bucket.push(taskRecord(raw));
    bySection.set(raw.sectionId ?? '', bucket);
  }
  const ordered = (rows: TaskRow[]): TaskRow[] => rows.sort((a, b) => (a.isDone === b.isDone ? 0 : a.isDone ? 1 : -1));
  const sections = rawSections
    .sort((a, b) => ((a.sortOrder ?? 0) - (b.sortOrder ?? 0)))
    .map((s) => ({ id: s.id, name: s.name, icon: s.icon ?? '', color: s.color ?? '', tasks: ordered(bySection.get(s.id) ?? []) }));
  return { owner, listId, sections };
};
// A new section goes after the list's others: the server lists equal sortOrders newest first, so it is given the next position.
export const createSectionSource: Sources['createSection'] = async ([listId, name, icon, color], store) => {
  const existing = await callWith(store, `/task-sections?listId=${encodeURIComponent(listId)}`);
  const rows = existing.ok ? ((existing.body as { sections?: { sortOrder?: number | null }[] }).sections ?? []) : [];
  const sortOrder = Math.max(0, ...rows.map((x) => x.sortOrder ?? 0)) + STEP;
  const r = await callWith(store, '/task-sections', { method: 'POST', body: JSON.stringify({ listId, name, sortOrder, ...(icon !== '' ? { icon } : {}), ...(color !== '' ? { color } : {}) }) });
  // On a repo's board the column gets a label there; when that fails the column is still made.
  const labelError = r.ok ? ((r.body as { labelError?: string }).labelError ?? '') : '';
  return labelError === '' ? reply(r) : { ok: true, error: `The section was added, but only in Notient. ${labelError}` };
};
// Section rename: PATCH /task-sections/:id { name } (the server accepts name on update).
export const renameSectionSource: Sources['renameSection'] = async ([, sectionId, name], store) =>
  reply(await callWith(store, `/task-sections/${encodeURIComponent(sectionId)}`, { method: 'PATCH', body: JSON.stringify({ name }) }));
// Section style: PATCH /task-sections/:id { icon, color }; "" clears either.
export const updateSectionSource: Sources['updateSection'] = async ([, sectionId, icon, color], store) =>
  reply(await callWith(store, `/task-sections/${encodeURIComponent(sectionId)}`, { method: 'PATCH', body: JSON.stringify({ icon, color }) }));
// Lucide icons: GET /lucide/:name (paths, 24x24 stroke icons). Answers are cached per name; a
// failure (unknown name, offline) is an icon with no paths, and is not cached.
// (names, one a line; one resource for the reason at loadAccountRepos)
export const lucideIconsSource: Sources['lucideIcons'] = async ([names], store): Promise<Result<'lucideIcons'>> => ({
  icons: await Promise.all(
    names.split('\n').filter((name) => name !== '').map(async (name) => {
      const r = await callWith(store, `/lucide/${encodeURIComponent(name)}`);
      const paths = r.ok ? (r.body as { paths?: unknown }).paths : [];
      return { name, paths: Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [] };
    }),
  ),
});
// Icon search: GET /lucide-search?q= (names). An empty query asks nothing.
export const lucideSearchSource: Sources['lucideSearch'] = async ([q], store): Promise<Result<'lucideSearch'>> => {
  if (q.trim() === '') return { names: [] };
  const r = await callWith(store, `/lucide-search?q=${encodeURIComponent(q.trim())}`);
  if (!r.ok) return { names: [] };
  const names = (r.body as { names?: unknown }).names;
  return { names: Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [] };
};
export const loadTaskFoldersSource: Sources['loadTaskFolders'] = async (_args, store): Promise<Result<'loadTaskFolders'>> => {
  const owner = who(store);
  if (owner === '') return { owner, folders: [] };
  const r = await callWith(store, '/tasklist-folders');
  if (!r.ok) throw new Error(r.error);
  const folders = (r.body as { folders?: { id: string; name: string }[] }).folders ?? [];
  return { owner, folders: folders.map((f) => ({ id: f.id, name: f.name })) };
};
export const createFolderSource: Sources['createFolder'] = async ([name], store) =>
  reply(await callWith(store, '/tasklist-folders', { method: 'POST', body: JSON.stringify({ name }) }));
export const updateListSource: Sources['updateList'] = async ([id, name, folderId, icon, color, grocery], store) => {
  const body: Record<string, unknown> = { name, color, groceryMode: String(grocery) === 'true' };
  if (!icon.startsWith('service:')) body.icon = icon;
  if (folderId === '-') body.folderId = null;
  else if (folderId !== '') body.folderId = folderId;
  return reply(await callWith(store, `/task-lists/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }));
};
export const deleteListSource: Sources['deleteList'] = async ([id], store) =>
  reply(await callWith(store, `/task-lists/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ deletedAt: 1 }) }));
export const loadListSharesSource: Sources['loadListShares'] = async ([listId], store): Promise<Result<'loadListShares'>> => {
  const owner = who(store);
  if (owner === '' || listId === '') return { owner, shares: [] };
  const r = await callWith(store, `/task-list-shares/list/${encodeURIComponent(listId)}`);
  if (!r.ok) throw new Error(r.error);
  const shares = (r.body as { shares?: { id: string; sharedWithUserEmail?: string | null; permission?: string }[] }).shares ?? [];
  return { owner, shares: shares.map((s) => ({ id: s.id, email: s.sharedWithUserEmail ?? '', permission: s.permission ?? 'view' })) };
};
export const shareListWithSource: Sources['shareListWith'] = async ([listId, email, permission], store) =>
  reply(await callWith(store, '/task-list-shares', { method: 'POST', body: JSON.stringify({ listId, sharedWithUserEmail: email, permission }) }));
export const unshareListSource: Sources['unshareList'] = async ([shareId], store) =>
  reply(await callWith(store, `/task-list-shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' }));
export const loadSharedListsSource: Sources['loadSharedLists'] = async (_args, store): Promise<Result<'loadSharedLists'>> => {
  const owner = who(store);
  if (owner === '') return { owner, lists: [] };
  const r = await callWith(store, '/task-list-shares/shared-with-me');
  if (!r.ok) throw new Error(r.error);
  const lists = (r.body as { lists?: Record<string, unknown>[] }).lists ?? [];
  return { owner, lists: lists.map((l) => ({ id: String(l.id ?? ''), name: String(l.name ?? ''), sharedBy: String(l.sharedByDisplayName || l.sharedByEmail || ''), permission: String(l.permission ?? 'view'), icon: iconOf(l), color: String(l.color ?? ''), uncategorizedName: String(l.uncategorized_name ?? ''), grocery: l.grocery_mode === 1, viewMode: String(l.view_mode ?? '') })) };
};
// The list a task is in ("" when it is not found), for a task opened by its address with no list open.
export const loadTaskHomeSource: Sources['loadTaskHome'] = async ([taskId], store): Promise<string> => {
  if (who(store) === '' || taskId === '') return '';
  const r = await callWith(store, '/tasks');
  if (!r.ok) throw new Error(r.error);
  const rows = (r.body as { tasks?: { id?: string; listId?: string }[] }).tasks ?? [];
  return rows.find((t) => t.id === taskId)?.listId ?? '';
};
// A task's notes: one entry per note, with who wrote it and when.
export const loadTaskNotesSource: Sources['loadTaskNotes'] = async ([taskId], store): Promise<Result<'loadTaskNotes'>> => {
  const owner = who(store);
  if (owner === '' || taskId === '') return { owner, taskId, notes: [] };
  const r = await callWith(store, `/tasks/${encodeURIComponent(taskId)}/notes`);
  if (!r.ok) throw new Error(r.error);
  const rows = (r.body as { notes?: { id: string; body: string; createdAt: number; userId: string; author?: { name?: string; email?: string; avatarIcon?: string | null; avatarColor?: string | null; avatarUrl?: string | null; avatarUpdatedAt?: number | null } }[] }).notes ?? [];
  const repoUrl = (r.body as { repoUrl?: string }).repoUrl ?? '';
  return { owner, taskId, notes: rows.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt, userId: n.userId, name: n.author?.name || n.author?.email || '', email: n.author?.email ?? '', icon: n.author?.avatarIcon ?? '', color: n.author?.avatarColor ?? '', photo: n.author?.avatarUrl ? `${n.author.avatarUrl}?v=${n.author.avatarUpdatedAt ?? 0}` : '', blocks: textBlocks(n.body, repoUrl) })) };
};
// A label's name in its two parts, and whether dark words read better on its colour.
const eventLabel = (l: { name: string; color: string }): EventLabel => {
  const cut = l.name.lastIndexOf('/');
  const real = l.color.split('|').at(-1) ?? '';
  const [red, green, blue] = [1, 3, 5].map((i) => parseInt(real.slice(i, i + 2), 16));
  return { scope: cut > 0 ? l.name.slice(0, cut) : '', name: l.name.slice(cut > 0 ? cut + 1 : 0), color: l.color, dark: (red ?? 0) * 0.299 + (green ?? 0) * 0.587 + (blue ?? 0) * 0.114 > 160 };
};
type HistoryBody = { id: string; kind: string; at: number; actor: { name: string; avatarColor?: string | null; avatarUrl?: string | null; avatarUpdatedAt?: number | null }; added: { name: string; color: string }[]; removed: { name: string; color: string }[]; who: string; self?: boolean; text?: string; number: number; url: string };
// An older server has none, and a service that cannot be reached just now leaves the notes as they are.
export const loadTaskHistorySource: Sources['loadTaskHistory'] = async ([taskId], store): Promise<Result<'loadTaskHistory'>> => {
  if (who(store) === '' || taskId === '') return { taskId, events: [] };
  const r = await callWith(store, `/tasks/${encodeURIComponent(taskId)}/history`);
  const rows = r.ok ? ((r.body as { history?: HistoryBody[] }).history ?? []) : [];
  return {
    taskId,
    events: rows.map((e) => ({
      id: e.id, kind: e.kind, at: e.at, name: e.actor.name, color: e.actor.avatarColor ?? '', photo: e.actor.avatarUrl ? `${e.actor.avatarUrl}?v=${e.actor.avatarUpdatedAt ?? 0}` : '',
      added: e.added.map(eventLabel), removed: e.removed.map(eventLabel), who: e.who, self: e.self === true, number: e.number, url: e.url,
      text: e.kind === 'due' ? labelDate(e.text ?? '') : (e.text ?? ''),
    })),
  };
};
// "2027-01-11" as "Jan 11, 2027".
const labelDate = (day: string): string => {
  const [y = '', m = '', d = ''] = day.split('-');
  return `${'JanFebMarAprMayJunJulAugSepOctNovDec'.slice((Number(m) - 1) * 3, Number(m) * 3)} ${Number(d)}, ${y}`;
};
// The number on the app's icon (and on the iPhone's bell).
export const showUnreadSource: Sources['showUnread'] = async ([count]) => ({ ok: await setBadge({ count }), error: '' });
export const softenBackdropSource: Sources['softenBackdrop'] = async () => ({ ok: await softenBlur(), error: '' });
export const tickNoteSource: Sources['tickNote'] = async ([taskId, noteId, index, line, checked], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(taskId)}/notes/${encodeURIComponent(noteId)}/checkbox`, { method: 'PATCH', body: JSON.stringify({ index, line, checked }) }));
export const addTaskNoteSource: Sources['addTaskNote'] = async ([taskId, body], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(taskId)}/notes`, { method: 'POST', body: JSON.stringify({ body }) }));
export const removeTaskNoteSource: Sources['removeTaskNote'] = async ([taskId, noteId], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(taskId)}/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }));
export const loadAttachmentsSource: Sources['loadAttachments'] = async ([taskId], store): Promise<Result<'loadAttachments'>> => {
  const owner = who(store);
  if (owner === '' || taskId === '') return { owner, taskId, items: [] };
  const r = await callWith(store, `/task-attachments/task/${encodeURIComponent(taskId)}`);
  if (!r.ok) throw new Error(r.error);
  const items = (r.body as { attachments?: { id: string; url?: string | null }[] }).attachments ?? [];
  return { owner, taskId, items: items.filter((a) => a.url).map((a) => ({ id: a.id, url: String(a.url) })) };
};
export const uploadTaskImagesSource: Sources['uploadTaskImages'] = async ([taskId, files], store) => {
  const r = await uploadImages(store, `/task-attachments/task/${encodeURIComponent(taskId)}/images`, 'image', '', files, true);
  return { ok: r.ok, url: '', error: r.error };
};
// The profile (GET /profile). The photo's file name never changes on the server, so its url
// carries the update time: a new photo is a new address for the image cache.
export const loadProfileSource: Sources['loadProfile'] = async (_args, store): Promise<Result<'loadProfile'>> => {
  const owner = who(store);
  if (owner === '') return { owner, displayName: '', avatarUrl: '', avatarIcon: '', avatarColor: '' };
  const r = await callWith(store, '/profile');
  if (!r.ok) throw new Error(r.error);
  const b = r.body as { displayName?: string | null; avatarIcon?: string | null; avatarColor?: string | null; avatar?: { url?: string; updatedAt?: number } | null };
  const url = b.avatar?.url ?? '';
  return {
    owner,
    displayName: b.displayName ?? '',
    avatarUrl: url === '' ? '' : `${url}?v=${b.avatar?.updatedAt ?? 0}`,
    avatarIcon: b.avatarIcon ?? '',
    avatarColor: b.avatarColor ?? '',
  };
};
export const updateNameSource: Sources['updateName'] = async ([name], store): Promise<Result<'updateName'>> => {
  const r = await callWith(store, '/profile', { method: 'PUT', body: JSON.stringify({ displayName: name }) });
  if (!r.ok) return reply(r);
  // Sign-in keeps the shown name in the store; the same name shows from here on.
  store.set('name', name);
  return { ok: true, error: '' };
};
// An empty icon or color clears it (the server's "" clears; the initials show again).
export const updateStyleSource: Sources['updateStyle'] = async ([icon, color], store): Promise<Result<'updateStyle'>> =>
  reply(await callWith(store, '/profile', { method: 'PUT', body: JSON.stringify({ avatarIcon: icon, avatarColor: color }) }));
export const uploadAvatarSource: Sources['uploadAvatar'] = async (_args, store) => {
  const r = await uploadImages(store, '/profile/avatar', 'avatar', '', '', false);
  return { ok: r.ok, error: r.error };
};
export const removeAvatarSource: Sources['removeAvatar'] = async (_args, store): Promise<Result<'removeAvatar'>> =>
  reply(await callWith(store, '/profile/avatar', { method: 'DELETE' }));
// The server answers a wrong current password with invalid_credentials (shown as the sign-in text by `call`).
export const changePasswordSource: Sources['changePassword'] = async ([current, next], store): Promise<Result<'changePassword'>> => {
  const r = await callWith(store, '/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: current, newPassword: next }) });
  if (r.ok) return { ok: true, error: '' };
  if (r.error === friendly('invalid_credentials')) return { ok: false, error: 'Wrong current password.' };
  if (r.error === friendly('invalid_body')) return { ok: false, error: 'Use at least 8 characters.' };
  return { ok: false, error: r.error };
};
// The appearance the person chose: "auto" follows the system, "light" or "dark" pins it.
export const loadPrefsSource: Sources['loadPrefs'] = (_args, store): Result<'loadPrefs'> => ({ appearance: String(store.get('appearance') ?? 'auto'), boards: String(store.get('boards') ?? ''), background: String(store.get('background') ?? 'none'), backgroundDark: String(store.get('background-dark') ?? 'none') });
export const saveBackgroundSource: Sources['saveBackground'] = ([scheme, value], store): Result<'saveBackground'> => {
  store.set(scheme === 'dark' ? 'background-dark' : 'background', value);
  return { ok: true, error: '' };
};
export const saveAppearanceSource: Sources['saveAppearance'] = ([value], store): Result<'saveAppearance'> => {
  store.set('appearance', value);
  return { ok: true, error: '' };
};
// A list's view ("list", "board" or "timeline") is kept on the server, so every device shows it the same.
export const setListViewSource: Sources['setListView'] = async ([id, mode], store) =>
  reply(await callWith(store, `/task-lists/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ viewMode: mode }) }));
// The calendar's cells for the viewed period: a month grid (padded to whole
// weeks), a week of seven days, or a single day — each cell with its events.
type Cell = Result<'loadCalendarView'>['cells'][number];
export const loadCalendarViewSource: Sources['loadCalendarView'] = async ([today, anchor, mode, offset], store): Promise<Result<'loadCalendarView'>> => {
  const owner = who(store);
  if (owner === '' || today === '' || anchor === '') return { owner, periodLabel: '', cells: [] };
  const day = 60 * 60 * 24 * 1000;
  const [y, m, d] = anchor.split('-').map(Number);
  const midnight = Date.parse(`${anchor}T00:00:00`);
  let start: number;
  let end: number;
  let title: string;
  let inMonthOf: { y: number; m: number } | null = null;
  if (mode === 'day') {
    start = midnight + offset * day;
    end = start + day;
    title = `${labelLong(new Date(start))}, ${new Date(start).getFullYear()}`;
  } else if (mode === 'week') {
    const weekday = new Date(midnight).getDay(); // 0 = Sunday
    start = midnight - weekday * day + offset * 7 * day;
    end = start + 7 * day;
    title = `${labelMonth(new Date(start))} – ${labelMonth(new Date(end - day))}, ${new Date(end - day).getFullYear()}`;
  } else {
    const first = new Date(y, m - 1 + offset, 1);
    inMonthOf = { y: first.getFullYear(), m: first.getMonth() + 1 };
    start = first.getTime() - new Date(first).getDay() * day;
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0); // the month's last day
    end = last.getTime() + (6 - new Date(last).getDay()) * day + day;
    title = labelMonthYear(first);
  }
  const e = await callWith(store, `/calendars/user/events?startTime=${start}&endTime=${end}`);
  if (!e.ok) throw new Error(e.error);
  const events = (e.body as { events?: unknown }).events ?? [];
  if (!Array.isArray(events) || !events.every(isEventBody)) throw new Error('The server returned an invalid events list.');
  const byDay = new Map<string, DayRow[]>();
  for (const ev of events.map(onItsDay)) {
    if (ev.endTime <= start || ev.startTime >= end) continue;
    const row = eventRowOf(ev);
    const last = lastDayOf(ev);
    // Every day it is on, from the first one in view.
    const from = new Date(Math.max(ev.startTime, start));
    for (let i = 0; ; i++) {
      const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i).getTime();
      const key = dayKey(at);
      if (key > last || at >= end) break;
      byDay.set(key, [...(byDay.get(key) ?? []), key === row.startDay ? row : laterDay(row, key === last)]);
    }
  }
  // All-day events first, then by start: the agenda and the week list read in this order.
  for (const rows of byDay.values()) {
    rows.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startTime - b.startTime);
    layoutDay(rows);
  }
  const cells: Cell[] = [];
  const cursor = new Date(start);
  const cellCount = Math.round((end - start) / day);
  for (let i = 0; i < cellCount; i++) {
    // Local date arithmetic: adding 24h-ms walks into DST and repeats a day.
    const t = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + i);
    const key = dayKey(t.getTime());
    const rows = byDay.get(key) ?? [];
    const inPeriod = inMonthOf == null ? true : t.getMonth() + 1 === inMonthOf.m && t.getFullYear() === inMonthOf.y;
    const short = mode === 'week' ? `${labelWeekday(t)} ${t.getDate()}` : String(t.getDate());
    cells.push({ day: key, label: mode === 'day' ? title : short, heading: labelLong(t), inPeriod, isToday: key === today, events: rows });
  }
  return { owner, periodLabel: title, cells };
};
// Live changes (documentation/backend/collaboration.md): an authorized request gets a single-use ticket, then
// `liveEvents` (asked for that attempt) opens the WebSocket with it. Each message bumps `ticks`.
export const liveTicketSource: Sources['liveTicket'] = async ([attempt], store) => {
  const r = await callWith(store, '/live/ticket', { method: 'POST' });
  if (!r.ok) throw new Error(r.error);
  const ticket = (r.body as { ticket?: unknown }).ticket;
  if (typeof ticket !== 'string' || ticket === '') throw new Error('The server returned no live ticket.');
  await prepareLive({ server: store.server, ticket });
  return attempt;
};
// The sidebar's open tasks, the five newest of each list (GET /tasks without listId returns all top-level tasks).
export const loadRecentTasksSource: Sources['loadRecentTasks'] = async (_args, store): Promise<Result<'loadRecentTasks'>> => {
  const owner = who(store);
  if (owner === '') return { owner, tasks: [] };
  const r = await callWith(store, '/tasks');
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { tasks?: unknown };
  if (!Array.isArray(body.tasks) || !body.tasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  const tasks = body.tasks
    .filter((t) => !t.isDone)
    .map((t) => ({ id: t.id, title: t.title, listId: (t as { listId?: string | null }).listId ?? '', updatedAt: (t as { updatedAt?: number }).updatedAt ?? 0 }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const perList = new Map<string, number>();
  const recent = tasks.filter((t) => {
    const n = perList.get(t.listId) ?? 0;
    perList.set(t.listId, n + 1);
    return n < 5;
  });
  return { owner, tasks: recent.map((t) => ({ id: t.id, title: t.title, listId: t.listId })) };
};
type DueBody = TaskBody & { listId: string; listName?: string | null; listColor?: string | null; parentId?: string | null; parentTitle?: string | null; doneSectionId?: string | null };
// A task or subtask on a page of its own, away from its list. `shown` is the day it stands under there ("": none), and `when`
// tells the rest: its time, when it starts or is due, and that it repeats.
const dueRow = (t: DueBody, today: string, shown: string): Result<'loadFilterTasks'>['tasks'][number] => {
  const task = taskRecord(t);
  const late = task.dueDay !== '' && task.dueDay < today;
  const short = (ms: number) => labelLong(new Date(ms)).split(', ').at(-1) ?? '';
  const day = task.dueDay === '' || task.dueDay === shown ? '' : late ? short(task.dueAt) : task.dueDay === today ? 'Today' : `due ${short(task.dueAt)}`;
  const start = task.startDay === '' || task.startDay < today ? '' : task.startDay === shown ? 'starts' : task.startDay === today ? 'starts today' : `starts ${short(task.startAt)}`;
  return {
    id: t.id, title: t.title, listId: t.listId, listName: t.listName ?? '', listColor: t.listColor ?? '', late,
    when: [start, day, task.dueTime, task.recurrence === 'none' ? '' : 'repeats'].filter((x) => x !== '').join(' · '),
    priority: task.priority, flagged: task.flagged, parentId: t.parentId ?? '', parentTitle: t.parentTitle ?? '', doneSection: t.parentId ? '' : (t.doneSectionId ?? ''),
  };
};
const midnightIn = (today: string, days: number) => {
  const d = new Date(`${today}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d;
};
// Today and Upcoming: open tasks of every list. Overdue ones first, then those due or starting today, then a group for each of
// the next 30 days, and last what was started and is due later or never. A task shows once.
export const loadDueSource: Sources['loadDue'] = async ([today], store): Promise<Result<'loadDue'>> => {
  const owner = who(store);
  if (owner === '' || today === '') return { owner, days: [] };
  const r = await callWith(store, `/tasks/due?before=${midnightIn(today, 31).getTime()}&starts=1`);
  if (!r.ok && r.status === 404) return { owner, days: [] }; // a server from before this
  if (!r.ok) throw new Error(r.error);
  const rows = (r.body as { tasks?: unknown }).tasks;
  if (!Array.isArray(rows) || !rows.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  const [tomorrow, last] = [labelDay(midnightIn(today, 1)), labelDay(midnightIn(today, 30))];
  const found = new Map<string, DueBody[]>();
  for (const t of rows as DueBody[]) {
    const { dueDay, startDay } = taskRecord(t);
    const key = dueDay !== '' && dueDay < today ? 'overdue' : dueDay === today || startDay === today ? today : startDay > today ? startDay : dueDay !== '' && dueDay <= last ? dueDay : 'started';
    found.set(key, [...(found.get(key) ?? []), t]);
  }
  const label = (key: string) => (key === 'overdue' ? 'Overdue' : key === 'started' ? 'Started' : key === today ? 'Today' : key === tomorrow ? 'Tomorrow' : labelLong(new Date(`${key}T00:00:00`)));
  const place = (key: string) => (key === 'overdue' ? '0' : key === 'started' ? '9999' : key);
  return {
    owner,
    days: [...found.keys()].sort((a, b) => (place(a) < place(b) ? -1 : 1)).map((key) => ({ key, label: label(key), tasks: (found.get(key) ?? []).map((t) => dueRow(t, today, key)) })),
  };
};
// Saved filters: what their tasks have in common, in words ("week"). `supported` is false with a server from before them.
export const loadTaskFiltersSource: Sources['loadTaskFilters'] = async (_args, store): Promise<Result<'loadTaskFilters'>> => {
  const owner = who(store);
  if (owner === '') return { owner, supported: false, filters: [] };
  const r = await callWith(store, '/task-filters');
  if (!r.ok && r.status === 404) return { owner, supported: false, filters: [] };
  if (!r.ok) throw new Error(r.error);
  const rows = (r.body as { filters?: { id: string; name: string; query: Omit<Result<'loadTaskFilters'>['filters'][number], 'id' | 'name'> }[] }).filters;
  if (!Array.isArray(rows)) throw new Error('The server returned an invalid list of filters.');
  return { owner, supported: true, filters: rows.map((f) => ({ id: f.id, name: f.name, text: f.query.text, tag: f.query.tag, listId: f.query.listId, priority: f.query.priority, flagged: f.query.flagged, assigned: f.query.assigned, due: f.query.due })) };
};
// The open tasks a filter finds. Overdue ones belong to "today", "week" and "month" too: they still have to be done.
export const loadFilterTasksSource: Sources['loadFilterTasks'] = async ([id, text, tag, listId, priority, flagged, assigned, due, today], store): Promise<Result<'loadFilterTasks'>> => {
  const owner = who(store);
  if (owner === '' || id === '' || today === '') return { owner, id, tasks: [] };
  const days = new Map([['overdue', 0], ['today', 1], ['week', 7], ['month', 30]]).get(due);
  const ask = [
    text === '' ? '' : `text=${encodeURIComponent(text)}`, tag === '' ? '' : `tag=${encodeURIComponent(tag)}`, listId === '' ? '' : `listId=${encodeURIComponent(listId)}`,
    `priority=${priority}`, flagged ? 'flagged=1' : '', `assigned=${assigned}`, due === 'none' ? 'undated=1' : '', days === undefined ? '' : `before=${midnightIn(today, days).getTime()}`,
  ].filter((x) => x !== '').join('&');
  const r = await callWith(store, `/tasks/find?${ask}`);
  if (!r.ok) throw new Error(r.error);
  const rows = (r.body as { tasks?: unknown }).tasks;
  if (!Array.isArray(rows) || !rows.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  return { owner, id, tasks: (rows as DueBody[]).map((t) => dueRow(t, today, '')) };
};
export const saveTaskFilterSource: Sources['saveTaskFilter'] = async ([id, name, text, tag, listId, priority, flagged, assigned, due], store) => {
  const body = JSON.stringify({ name, query: { text, tag, listId, priority, flagged, assigned, due } });
  const r = await callWith(store, id === '' ? '/task-filters' : `/task-filters/${encodeURIComponent(id)}`, { method: id === '' ? 'POST' : 'PUT', body });
  return { ...reply(r), id: r.ok ? ((r.body as { filter?: { id?: string } }).filter?.id ?? '') : '' };
};
export const deleteTaskFilterSource: Sources['deleteTaskFilter'] = async ([id], store) =>
  reply(await callWith(store, `/task-filters/${encodeURIComponent(id)}`, { method: 'DELETE' }));
// The same changes to several tasks, one after the other: each is done, archive or delete, or with a tab and its value day, tags,
// section or list. A task that refuses one keeps the others.
export const changeTasksSource: Sources['changeTasks'] = async ([ids, asked], store) => {
  const errors = new Map<string, string>();
  for (const one of asked) {
    const [what, value = ''] = one.split('\t');
    const day = what === 'day' && value !== '' ? Date.parse(`${value}T09:00:00`) : null;
    if (day !== null && !Number.isFinite(day)) return { ok: false, error: 'Enter the date as YYYY-MM-DD.' };
    const change = what === 'done' ? { isDone: true } : what === 'section' ? { sectionId: value === '' ? null : value } : what === 'list' ? { listId: value }
      : what === 'day' ? { dueAt: day } : what === 'tags' ? { addTags: value.split(',').map((t) => t.trim().replace(/^#/, '')).filter((t) => t !== '') } : what === 'archive' ? { archived: true } : { deleted: true };
    const r = await callWith(store, '/tasks/bulk', { method: 'POST', body: JSON.stringify({ ids, change, utcOffset: utcOffset(day ?? Date.now()) }) });
    if (!r.ok) return { ok: false, error: r.status === 404 ? 'Update the Notient server to change several tasks at once.' : r.error };
    for (const f of (r.body as { failed?: { id: string; error: string }[] }).failed ?? []) errors.set(f.id, f.error);
  }
  const first = [...errors.values()].at(0);
  return first === undefined ? { ok: true, error: '' } : { ok: false, error: `${errors.size} of ${ids.length} tasks could not be changed: ${first}` };
};
// What was put away, while its page is open.
export const loadArchivedSource: Sources['loadArchived'] = async ([open], store): Promise<Result<'loadArchived'>> => {
  const owner = who(store);
  if (owner === '' || !open) return { owner, lists: [], tasks: [] };
  const r = await callWith(store, '/tasks/archived');
  if (!r.ok && r.status === 404) return { owner, lists: [], tasks: [] };
  if (!r.ok) throw new Error(r.error);
  const body = r.body as { lists?: { id: string; name: string; archivedAt?: number }[]; tasks?: { id: string; title: string; listName?: string; archivedAt?: number }[] };
  const when = (ms?: number) => (ms ? `Archived ${labelLong(new Date(ms))}` : 'Archived');
  return {
    owner,
    lists: (body.lists ?? []).map((l) => ({ id: l.id, title: l.name, sub: when(l.archivedAt) })),
    tasks: (body.tasks ?? []).map((t) => ({ id: t.id, title: t.title, sub: `${t.listName ?? ''} · ${when(t.archivedAt)}` })),
  };
};
export const archiveTaskSource: Sources['archiveTask'] = async ([id, archived], store) =>
  reply(await callWith(store, `/tasks/${encodeURIComponent(id)}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }));
export const archiveListSource: Sources['archiveList'] = async ([id, archived], store) =>
  reply(await callWith(store, `/task-lists/${encodeURIComponent(id)}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }));
export const archiveDoneSource: Sources['archiveDone'] = async ([id], store) =>
  reply(await callWith(store, `/task-lists/${encodeURIComponent(id)}/archive-done`, { method: 'POST' }));
// The sidebar's ten events: what is on or coming from the start of today (soonest first), then the latest past ones from the last 90 days. Hidden calendars are left out.
export const loadRecentEventsSource: Sources['loadRecentEvents'] = async ([today, hidden], store): Promise<Result<'loadRecentEvents'>> => {
  const owner = who(store);
  if (owner === '' || today === '') return { owner, events: [] };
  const day = 60 * 60 * 24 * 1000;
  const start = Date.parse(`${today}T00:00:00`);
  const e = await callWith(store, `/calendars/user/events?startTime=${start - 90 * day}&endTime=${start + 366 * day}`);
  if (!e.ok) throw new Error(e.error);
  const events = (e.body as { events?: unknown }).events ?? [];
  if (!Array.isArray(events) || !events.every(isEventBody)) throw new Error('The server returned an invalid events list.');
  const visible = events.map(onItsDay).filter((ev) => !hidden.includes(ev.calendarId ?? ''));
  const upcoming = visible.filter((ev) => lastDayOf(ev) >= today).sort((a, b) => a.startTime - b.startTime);
  const past = visible.filter((ev) => lastDayOf(ev) < today).sort((a, b) => b.startTime - a.startTime);
  return { owner, events: upcoming.concat(past).slice(0, 10).map((ev) => eventRowOf(ev)) };
};
export const loadCalendarsSource: Sources['loadCalendars'] = async (_args, store): Promise<Result<'loadCalendars'>> => {
  const owner = who(store);
  if (owner === '') return { owner, calendars: [] };
  // ensure-defaults creates the default calendars once (not safe to run concurrently) and returns the list.
  const r = await callWith(store, '/calendars/ensure-defaults', { method: 'POST' });
  if (!r.ok) throw new Error(r.error);
  const list = (r.body as { calendars?: { id: string; name: string; color: string | null; type: string; isActive?: boolean; syncKind?: string | null; syncError?: string | null }[] }).calendars ?? [];
  return { owner, calendars: list.map((c) => ({ id: c.id, name: c.name, color: c.color ?? '', isActive: c.isActive !== false, type: c.type, syncKind: c.syncKind ?? '', syncError: c.syncError ?? '' })) };
};
// Subscriptions are read-only copies of a server's calendar: an ICS link (iCloud public calendar, Google's secret iCal address, Outlook) or a CalDAV account.
export const subscribeCalendarSource: Sources['subscribeCalendar'] = async ([url, name, username, password], store) =>
  reply(await callWith(store, '/calendars/subscribe', { method: 'POST', body: JSON.stringify({ url, name: name === '' ? undefined : name, username: username === '' ? undefined : username, password: password === '' ? undefined : password }) }));
export const discoverCaldavSource: Sources['discoverCaldav'] = async ([url, username, password], store): Promise<Result<'discoverCaldav'>> => {
  const r = await callWith(store, '/calendars/caldav/discover', { method: 'POST', body: JSON.stringify({ url, username, password }) });
  if (!r.ok) return { ok: false, error: r.error, found: [] };
  const list = (r.body as { calendars?: { url: string; name: string; color?: string }[] }).calendars ?? [];
  return { ok: true, error: '', found: list.map((c) => ({ url: c.url, name: c.name, color: c.color ?? '' })) };
};
// `picked` is the chosen calendars' urls, one per line (the account's calendars are looked up again, so names and colors are the server's).
export const connectCaldavSource: Sources['connectCaldav'] = async ([url, username, password, picked], store) => {
  const want = new Set(picked.split('\n').filter((u) => u !== ''));
  const found = await callWith(store, '/calendars/caldav/discover', { method: 'POST', body: JSON.stringify({ url, username, password }) });
  if (!found.ok) return reply(found);
  const list = ((found.body as { calendars?: { url: string; name: string; color?: string }[] }).calendars ?? []).filter((c) => want.has(c.url));
  if (list.length === 0) return { ok: false, error: 'Choose at least one calendar.' };
  return reply(await callWith(store, '/calendars/caldav/connect', { method: 'POST', body: JSON.stringify({ url, username, password, calendars: list }) }));
};
export const syncCalendarSource: Sources['syncCalendar'] = async ([id], store) =>
  reply(await callWith(store, `/calendars/${encodeURIComponent(id)}/sync`, { method: 'POST' }));
export const createCalendarSource: Sources['createCalendar'] = async ([name], store) =>
  reply(await callWith(store, '/calendars', { method: 'POST', body: JSON.stringify({ name, color: '#007AFF', type: 'internal' }) }));
// A full PATCH: the caller sends the calendar's name, color and visibility (hiding is isActive: false).
export const updateCalendarSource: Sources['updateCalendar'] = async ([id, name, color, isActive], store) =>
  reply(await callWith(store, `/calendars/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name, color, isActive }) }));
export const deleteCalendarSource: Sources['deleteCalendar'] = async ([id], store) =>
  reply(await callWith(store, `/calendars/${encodeURIComponent(id)}`, { method: 'DELETE' }));
export const createEventSource: Sources['createEvent'] = async ([calendarId, title, notes, url, location, allDay, startDay, startTime, endDay, endTime, repeat, alert, attendees], store) => {
  const span = eventSpan(allDay, startDay, startTime, endDay, endTime);
  if ('error' in span) return { ok: false, error: span.error };
  return reply(await callWith(store, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    body: JSON.stringify(eventFields(title, notes, url, location, allDay, span, repeat, alert, attendees)),
  }));
};
export const updateEventSource: Sources['updateEvent'] = async ([eventId, title, notes, url, location, allDay, startDay, startTime, endDay, endTime, repeat, alert, attendees], store) => {
  const span = eventSpan(allDay, startDay, startTime, endDay, endTime);
  if ('error' in span) return { ok: false, error: span.error };
  return reply(await callWith(store, `/calendars/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    body: JSON.stringify(eventFields(title, notes, url, location, allDay, span, repeat, alert, attendees)),
  }));
};
export const deleteEventSource: Sources['deleteEvent'] = async ([eventId], store) =>
  reply(await callWith(store, `/calendars/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' }));
// Drag & drop: a fresh read, then one PATCH for the moved row (its new sortOrder and section).
// `doneFlag`: "done" when the target is the list's Done section (the task becomes done), "open" when it is another section while a
// Done section exists (a task dragged out of Done reopens), "" when the list has no Done section.
export const placeTaskSource: Sources['placeTask'] = async ([listId, taskId, sectionId, before, doneFlag], store) => {
  const r = await callWith(store, `/tasks?listId=${encodeURIComponent(listId)}`);
  if (!r.ok) return { ok: false, error: r.error };
  const body = r.body as { tasks?: unknown };
  if (!Array.isArray(body.tasks) || !body.tasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  const column = body.tasks.filter((t) => (doneFlag === 'done' ? t.isDone : !t.isDone) && (t.sectionId ?? '') === sectionId);
  const extra: Record<string, unknown> = { sectionId: sectionId === '' ? null : sectionId };
  if (doneFlag === 'done') Object.assign(extra, { isDone: true, utcOffset: utcOffset(Date.now()) });
  else if (doneFlag === 'open') extra.isDone = false;
  return placeRow(store, '/tasks', column, taskId, before, extra);
};
// Smart sort: `spec` is "Department|id id;Department|id id" in walking order. Each department becomes a section
// (an existing one of that name is reused) and its open tasks move there, in that order.
export const sortTasksSource: Sources['sortTasks'] = async ([listId, spec], store) => {
  const r = await callWith(store, `/tasks?listId=${encodeURIComponent(listId)}`);
  if (!r.ok) return { ok: false, error: r.error };
  const body = r.body as { tasks?: unknown };
  if (!Array.isArray(body.tasks) || !body.tasks.every(isTaskBody)) throw new Error('The server returned an invalid task list.');
  const open = new Set(body.tasks.filter((t) => !t.isDone).map((t) => t.id));
  const sr = await callWith(store, `/task-sections?listId=${encodeURIComponent(listId)}`);
  if (!sr.ok) return { ok: false, error: sr.error };
  const existing = (sr.body as { sections?: { id: string; name: string; sortOrder?: number | null }[] }).sections ?? [];
  const sections = new Map(existing.map((x) => [x.name.trim().toLowerCase(), x.id]));
  const groups = spec.split(';').map((g) => g.split('|')[0].trim().toLowerCase());
  // The departments follow the sections already there, in walking order (a new section would otherwise come first).
  const base = Math.max(0, ...existing.filter((x) => !groups.includes(x.name.trim().toLowerCase())).map((x) => x.sortOrder ?? 0));
  let slot = 0;
  for (const group of spec.split(';')) {
    const [name, list = ''] = group.split('|');
    const ids = list.split(' ').filter((id) => open.has(id));
    if (name.trim() === '' || ids.length === 0) continue;
    let sectionId = sections.get(name.trim().toLowerCase());
    if (sectionId === undefined) {
      const c = await callWith(store, '/task-sections', { method: 'POST', body: JSON.stringify({ listId, name: name.trim() }) });
      if (!c.ok) return { ok: false, error: c.error };
      sectionId = (c.body as { section?: { id: string } }).section?.id;
      if (sectionId === undefined) return { ok: false, error: 'The section could not be made.' };
      sections.set(name.trim().toLowerCase(), sectionId);
    }
    slot += 1;
    const o = await callWith(store, `/task-sections/${encodeURIComponent(sectionId)}`, { method: 'PATCH', body: JSON.stringify({ sortOrder: base + slot * STEP }) });
    if (!o.ok) return { ok: false, error: o.error };
    for (const [position, id] of ids.entries()) {
      const p = await callWith(store, `/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ sectionId, sortOrder: position * STEP }) });
      if (!p.ok) return { ok: false, error: p.error };
    }
  }
  return { ok: true, error: '' };
};
export const placeSectionSource: Sources['placeSection'] = async ([listId, id, before], store) => {
  const r = await callWith(store, `/task-sections?listId=${encodeURIComponent(listId)}`);
  if (!r.ok) return { ok: false, error: r.error };
  const raw = (r.body as { sections?: { id: string; sortOrder?: number | null }[] }).sections ?? [];
  return placeRow(store, '/task-sections', raw, id, before, {});
};

