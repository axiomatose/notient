# Task Management System

**Status:** ✅ Implemented | Lists, sections, subtasks, attachments

## Overview

Organize tasks in lists with sections. Subtasks, priorities, due dates, reminders, attachments.

## Key Details

### Task List Model

```typescript
interface TaskList {
  id: string;
  userId: string;
  name: string;
  icon: string;
  color: string;
  folderId: string | null;
  sortOrder: number;
  sharedWith: string[];
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  version: number;
}
```

### Task Section Model

```typescript
interface TaskSection {
  id: string;
  userId: string;
  listId: string;
  name: string;
  icon: string | null;        // Lucide icon name (e.g. "star")
  color: string | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  version: number;
}
```

### Task Section CRUD

```
POST /api/task-sections
Body: { listId, name, icon?, color?, sortOrder? }   (icon/color trim, max 32; "" clears to null on PATCH)
Response: 201 { section }
PATCH /api/task-sections/:id
Body: { name?, listId?, icon?, color?, sortOrder?, deletedAt? }
Response: { section } (404 task_section_not_found)
```

### Task Model

```typescript
interface Task {
  id: string;
  userId: string;
  listId: string;
  parentId: string | null;
  sectionId: string | null;
  title: string;
  notes: string;
  isDone: boolean;
  startAt: number | null;     // the day work starts, 09:00 local
  dueAt: number | null;
  dueHasTime: boolean;        // false = all-day (due at 09:00 local)
  remindAt: number | null;
  flagged: boolean;
  recurrence: string;         // see Recurrence Rule; stored NULL for none
  url: string | null;
  priority: number | null;    // 0 none, 1 low, 2 medium, 3 high
  tags: string[];
  sortOrder: number;
  subtaskCount?: number;      // list responses only (GET /tasks?listId)
  locationName: string | null;
  locationLat: number | null;
  locationLng: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  version: number;
  sharedWith: string[];
}
```

### CRUD Operations

**Create Task List**

```
POST /api/task-lists
Body: { name, icon?, color?, folderId?, sortOrder? }
Response: { taskList }
```

**Create Task**

```
POST /api/tasks
Body: { listId, title, sectionId?, parentId?, notes?, noteId? (the note it was made from), startAt?, dueAt?, dueHasTime?, remindAt?, flagged?, recurrence?, url?, priority?, tags?, sortOrder? }
Response: { task }
```

**Update Task**

```
PATCH /api/tasks/:id
Body: { title?, notes? (legacy column; the app uses the notes thread), listId?, sectionId? (null = Uncategorized), parentId?, isDone?, utcOffset? (minutes, with isDone), noteId?, startAt?, dueAt?, dueHasTime?, remindAt?, flagged?, recurrence?, url? ("" or null clears), priority?, tags?, sortOrder?, deletedAt? }
Validation: `isRecurrence` (else 400 invalid_body). listId: only a list of the same owner (400 invalid_list).
Recurrence advance: see Recurrence Rule below.
Response: { task }
```

**Delete Task**

```
DELETE /api/tasks/:id
Response: { success }
```

### Recurrence Rule (server, PATCH /tasks/:id)
- Trigger: `isDone` true on a task that was open, recurrence set (not none), dueAt set, and body has no `dueAt`.
- Values: `none`, `daily`, `weekdays`, `weekly`, `monthly`, `yearly`, or `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY[;INTERVAL=1-999][;BYDAY=<-1,1-4><SU-SA>][;FROM=DONE]` in that order. `BYDAY` with MONTHLY only (-1 = last). `FROM=DONE` counts from the day it was finished, at the due time of day.
- Effect: one update; `dueAt` moves to the next occurrence, `startAt` and `remindAt` shift by the same delta, `isDone` stays false, a `sectionId` in the body is ignored (it would land in Done while open), version +1.
- Step (`server/src/lib/recurrence.js`), in the person's days: `utcOffset` of the body; without it an all-day task tells it (due at 09:00 local), else UTC. Monthly clamps to the month's end. No time zone name is known, so a repeat across a clock change is an hour off.
- Skips past occurrences: repeats the step until dueAt > now.
- Sync push (`applySync`) does not advance; only the REST PATCH does.

### Lucide Icons (list/section icons)

- Lists and sections store `icon` (Lucide name) and `color` (free string, max 32).
- `GET /api/lucide/:name` (auth) → `{ name, paths: string[] }`; every SVG shape (path/circle/ellipse/rect/line/polyline/polygon) converted to path `d` (viewBox 0 0 24 24, stroke-based). Invalid or unknown name → 404 `{ error: "icon_not_found" }`.
- `GET /api/lucide-search?q=` (auth) → `{ names: string[] }`, up to 24 icon names (prefix matches first, then substring; cached dir listing from `lucide-static`).
- Code: `server/src/lib/lucide.js`, `server/src/routes/lucide.js`.

### Today and Upcoming (`/due`)
- `GET /api/tasks/due?before=<ms>` → `{ tasks }`: open tasks and subtasks due before then, from own and shared lists, soonest first, with `listName`, `listColor`, `parentTitle`, `doneSectionId`. Left out: done, deleted, archived, and what is assigned to somebody else only. The app sends local midnight 31 days ahead.
- App: `loadDue(today)` → groups `overdue`, then one per day; `dueDays`, `dueCount` (overdue + today: sidebar "Today", list overview). A check-off sends `setTaskDoneIn` with the list's Done section; a repeating task moves on.

- `&starts=1` adds tasks with `startAt` before then. Groups: overdue, today (due or starting), a day each, `started` last (started, due later or never). A task shows once; `when` (data/sources.ts, `dueRow`) says the rest.

### Saved filters (`/filter/:id`, `/edit-filter/:id|new`)
- `task_filters` (migration 45): `{id, name, query: {text, tag, listId, priority 0-3 (least), flagged, assigned any|me|none, due any|overdue|today|week|month|none}}`, one person's own, at most 50.
- `GET /api/task-filters` → `{filters}` · `POST /` · `PUT /:id {name, query}` · `DELETE /:id`.
- `GET /api/tasks/find?text&tag&listId&priority&flagged=1&assigned&before=<ms>&undated=1` → `{tasks}` as `/due` gives them: open, any list the person can see. The app turns `due` into its own midnight; overdue tasks count for today, week and month.
- App: `filtersNow`, `foundNow`, `FilterSheet`; sidebar rows under Today, the search box, phone overview. Hidden with a server that has no `/task-filters`.

### Selecting several tasks
- List or board menu ▸ Select Tasks: `selectingIn`, `picked`; one list of rows (`select-list`) instead of the page. Complete, Change… (`ChangeTasksSheet`: due date, section, list, tags), Archive, Delete.
- `POST /api/tasks/bulk {ids (max 200), utcOffset, change}` → `{changed, failed: [{id, error}]}`. `change` is one of `isDone`, `sectionId`, `listId`, `dueAt` (keeps the time of day, moves start and reminder along; a first due date before the start pulls the start to it), `addTags`, `archived: true`, `deleted: true`. Each task goes through the same `change()` as PATCH, so repeats, access and linked issues hold; one refusal leaves the others done.

### Archive (`/archive`)
- `tasks.archived_at`, `task_lists.archived_at` (migration 43). Written only by the calls below: older apps' saves and syncs leave it alone.
- `POST /api/tasks/:id/archive {archived}` (writers of the list) · `POST /api/task-lists/:id/archive {archived}` (owner) · `POST /api/task-lists/:id/archive-done` → `{archived: n}` · `GET /api/tasks/archived` → `{lists, tasks}`.
- Archived tasks and lists are hidden from lists, boards, shared lists, search, due, calendar, reminders. `repos.tasks.list` returns them unless `hideArchived`: a repo's sync has to find its cards.
- Linked boards: archiving a card leaves its issue alone; the board keeps syncing without notices; a finished card whose issue is opened again comes back.

### Task Features

- Subtasks (parent-child relationships)
- Sections within lists
- Priorities (low, medium, high)
- Due dates (date-only or with time) with reminders, repeat, flag, URL
- Repeat (recurrence), see Recurrence Rule
- Tags for organization
- Location support
- Custom sort order
- Soft delete
- **Views:** List (vertical) and Board (Kanban/horizontal)
- **Mobile:**
  - Swipe-to-delete in List view (implemented with `framer-motion`, `touch-action: pan-y`, and `overflow-x-hidden` containers)
  - Tap-to-delete in Board view (tap completed task to reveal delete button)

### Task Attachments

**Create Attachment**

```
POST /api/task-attachments
Body: { taskId, type, name?, url?, filePath?, locationLat?, locationLng?, locationName? }
Response: { attachment }
```

**Attachment Types**

- `image` - Image files
- `file` - Documents, PDFs
- `location` - GPS coordinates

### Task Notifications

**Create Notification**

```
POST /api/task-notifications
Body: { taskId, type, scheduledAt, payload? }
Response: { notification }
```

**Notification Types**

- `reminder` - Custom reminder
- `due_date` - Due date alert
- `assigned` - Task assignment
- `completed` - Task completed
- `overdue` - Past due date

### Sharing

**Share Task List**

```
POST /api/task-list-shares
Body: { listId, sharedWithUserId, permission }
Response: { share }
```

**Share Individual Task**

```
POST /api/task-shares
Body: { taskId, sharedWithUserId, permission }
Response: { share }
```

**Shareable Link**

```
POST /api/shareable-links
Body: { resourceType: 'task_list', resourceId, expiresAt? }
Response: { link, slug }
```

### Task Folders

**Create Folder**

```
POST /api/tasklist-folders
Body: { name, color?, icon?, sortOrder? }
Response: { folder }
```

**Folder Model**

```typescript
interface TasklistFolder {
  id: string;
  userId: string;
  name: string;
  color: string;
  icon: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  version: number;
}
```

### Client Storage

**IndexedDB:** `notient-tasks` store

- Stores all tasks locally
- Enables offline access
- Syncs with server on connection

### UI Components

**TaskList:** Display list of tasks
**TaskCard:** Individual task item
**TaskEditor:** Edit task details
**SectionHeader:** Task section
**AttachmentPreview:** File/image preview
**DatePicker:** Due date selection
**ReminderPicker:** Set reminders

### Sync Integration

- Auto-sync on changes
- Conflict resolution via version
- Real-time updates from server
- Offline support with queued changes

### Task Detail Screen (app.contract `TaskEditor`)
- Existing task: autosave. Each text field PATCHes on blur (`blur=autoSave`), switches and menus on change; one PATCH with every field. A single check `task-done` only dismisses. Fields follow the task (board edits, live updates) until edited in the editor (`touched`), so saving never writes stale values. New task: Cancel `new-task-cancel` + Add `new-task-add`.
- Title `task-title`, URL `task-url` (type=url). New task: plain notes `task-notes` (+ Markdown toolbar), becomes the first note.
- Notes (existing task): a thread. `GET/POST /tasks/:id/notes` ({ body }), `DELETE /tasks/:id/notes/:noteId` (author or list owner). Text is Markdown: `app/data/taskText.ts` (`textBlocks`) cuts it into blocks for `TaskText` (HTML comments out, `<details>` folds, `pulls/12` and `#12` made whole with `repoUrl`; only http(s) and mailto links survive, `guarded`; test: `node app/scripts/test-task-text.mjs`); a box is ticked with `PATCH /tasks/:id/notes/:noteId/checkbox {index, line, checked}`. Each note shows avatar, author, time (`task-note-<id>`), composer `task-note-draft` + `task-note-add`.
- Date switch `task-date-toggle` → date `task-due` (type=date, YYYY-MM-DD); Time switch `task-time-toggle` → time `task-time` (type=time, HH:MM; off = all-day, dueHasTime false).
- Repeat `task-repeat` (Never/Every Day/Every Weekday/Every Week/Every Month/Every Year); Reminder `task-reminder` (none, due, 1h before, 1d before, Custom=keep). Repeat and Reminder show only with a date.
- Flag switch `task-flag`; priority `task-priority` (0-3); tags `task-tags` (comma separated). On a repo’s board tags are picked instead: `panel-tags-open` → `panel-tags-pop` in the drawer, `task-tags-open` opens the list in the form; `GET /forgejo/links/:listId/tags` (`loadRepoTags`), search `…-tag-search`, one row a label, "Add" for a new one. A pick is saved at once; picking one of an exclusive scope takes its rival off (`withTag`).
- List `task-list` and Section `task-section` (Uncategorized = ""). Save with another list moves the task and returns to the list (it leaves this screen).
- Subtasks: list + `subtask-draft`/`add-subtask`; checkboxes `subtask-<id>`. Images: `task-image` upload + thumbnails. Move Up/Down (`task-up`/`task-down`). Delete `task-delete` (bottom row).
- App mapping (app.ts): `taskRecord()` adds dueDay (YYYY-MM-DD) and dueTime (HH:MM) in device zone; `updateTask()` composes dueAt with Date.parse (device zone, as events do), remindAt from reminder choice (omitted when Custom).

### List Rows and Board Cards (`TaskLabel`)
- Under the title: priority bangs (`!`/`!!`/`!!!` orange, before title), flag `⚑` orange, first notes line (1 line clamp), meta line: due (red if overdue: past day, or today and timed and past), repeat icon, "n subtasks", #tag chips.
- Subtasks never appear as rows: `GET /tasks?listId` returns parent_id IS NULL only.
- List rows fixed 76px (virtualized; rowsHeight = n × 76).

## Related

- [../components.md](../components.md) - UI components
- [../../backend/database.md](../../backend/database.md) - Tasks tables
- [../../backend/services/sync.md](../../backend/services/sync.md) - Sync protocol
- [../../backend/services/notifications.md](../../backend/services/notifications.md) - Notifications
