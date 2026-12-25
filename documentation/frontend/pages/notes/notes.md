# Notes System

**Status:** ✅ Implemented | Rich notes with sync

## Overview

Create, edit, organize notes with Markdown support. Real-time sync across devices.

## Key Details

### Note Model

```typescript
interface Note {
  id: string;
  userId: string;
  title: string;
  body: string;          // HTML (legacy web client)
  bodyMarkdown: string;  // raw Markdown file (app source of truth)
  isPinned: boolean;
  tags: string[];
  folder: string | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  version: number;
  sharedWith: string[];
}
```

### CRUD Operations

**Create Note**

```
POST /api/notes
Body: { title, body?, bodyMarkdown?, tags?, folder?, sortOrder? }  // bodyMarkdown wins over body
Response: { note }
```

**Update Note**

```
PATCH /api/notes/:id
Body: { title?, body?, bodyMarkdown?, isPinned?, tags?, folder?, sortOrder? }  // bodyMarkdown wins over body
Response: { note }
```

**Delete Note**

```
DELETE /api/notes/:id
Response: { success }
```

**Get Notes**

```
GET /api/notes?folder=x&sort=updated
Response: { notes: [] }
```

**Today's note**

```
POST /api/notes/daily {day: "yyyy-mm-dd", title, bodyMarkdown?, folder?} → {note, made}   // 201 made, 200 there already
```
- `notes.day`, unique per person. The day comes from the request (the person's own). One in the trash comes back; renamed or moved, it is still that day's.
- App: `openDaily` (title = the day, folder `Daily`), text from the newest saved template named "Daily note", else the built-in journal. "Use for Daily Notes" in a note's menu saves that template.

**Links between notes**

- `[[Title]]` or `[[Title|words]]` in the Markdown, by title (case ignored); titles with `[ ] |` cannot be linked to.
- `loadNotes` gives each note `links` (titles it links to, lower case); "Linked from" is worked out in the app.
- `POST /api/notes/rename-links {id, from, to}` → `{changed, notes: [{id, bodyMarkdown}]}`: rewrites links in the person's other notes, code left alone; nothing when another note still has the old title. The app sends it when a renamed note is saved or left (`relink`), not on autosave (half-typed titles).

**Earlier versions** (whoever may change the note; the owner alone deletes them)

```
GET    /api/notes/:id/versions                      → {versions: [{id, title, savedAt, userId, byName, words}]}  newest first
GET    /api/notes/:id/versions/:versionId           → {version: {…, body}}
POST   /api/notes/:id/versions/:versionId/restore   → {note}   // the text of now becomes a version first
DELETE /api/notes/:id/versions                      → {deleted}
```
- `server/src/db/noteVersions.js`: kept in `writeMarkdown` before the file is overwritten. One person's changes within 10 minutes of the last version count as one; somebody else's text is always kept; newest 100 a note. Not in lists or sync.
- A secret taken out of a note stays in its versions until those are deleted, and anyone given edit access can read them, also from before the note was shared.

**A task from a line**

- `tasks.note_id` (`noteId` in the API). The line becomes `[title](task:<id>)`; the task shows its note. No syncing of done or titles between them. `GET /api/tasks/:id` finds the task's list.

### Note Features

- Rich text with Markdown
- Tags for organization
- Folder support
- Pin important notes
- Custom sort order
- Soft delete (deletedAt)
- Version tracking (sync), earlier versions (above)
- **Lists:** Bulleted, ordered, and task lists with nesting support (Indent/Outdent)
- **Slash Menu:** Type `/` to access formatting commands
- **Toolbar Toggle:** Show/hide toolbar in Settings

### Sync Integration

- Auto-sync on changes
- Conflict resolution via version
- Real-time updates from server
- Offline support with queued changes

### Sharing

**User Sharing**

```
POST /api/note-shares
Body: { noteId, sharedWithUserId, permission }
Response: { share }
```

**Shareable Link**

```
POST /api/shareable-links
Body: { resourceType: 'note', resourceId, expiresAt? }
Response: { link, url }
```
- `url` = server `PUBLIC_URL` + `/public/<slug>` (the app's public-note viewer, served as the web shell by `server/index.js`). Was `APP_URL || http://localhost:5173` + `/share/note/<slug>` (stale Vite address, wrong path). A `task_list` link's `url` is its data endpoint `/public/task-lists/<slug>` (no viewer route).

### Import/Export

**Export Notes** (all need auth; own notes only, trashed excluded)

```
GET /notes/:id/export           → one .md ("# Title" + body)
GET /notes/export?folder=A/B    → zip of that folder and its subfolders, laid out as folders
GET /notes/export               → zip of the whole library
```
Entry names are the note titles (`Title (2).md` on repeats). App: `exportNotes` source → native `saveExport` (download, then save panel; [exact3-data.md](../../exact3-data.md#files)); UI: `note-export` (editor), `export-notes` (toolbar: folder with a folder filter, else library; also File ▸ Export on the Mac), persona menu "Export all notes".

**Import Notes**

```
POST /notes/import
Body: FormData with .zip or .md file
Response: { success: boolean, count: number }
```
A zip keeps its directories as note folders; a single `.md` is folderless. First `# Heading` becomes the title; text is stored as written.

**On disk:** `notes/<userId>/<folder>/<subfolder>/<noteId>.md`, one whole Markdown file per note (file name stays the note id; folder names sanitised, `..` dropped). Folder changes move the file; startup runs `notes.migrateLayout()` for the old flat layout (`notes/<userId>/<noteId>.md`), reads fall back to it.

### Client Storage

**IndexedDB:** `notient-notes` store

- Stores all notes locally
- Enables offline access
- Syncs with server on connection

### UI Components

**NoteList:** Display notes with search/filter
**NoteEditor:** Rich text editor with preview
**NoteCard:** Individual note preview
**TagPicker:** Add/remove tags
**FolderSelector:** Select/organize folders

### Search & Filter

- Full-text search (title + body)
- Filter by folder
- Filter by tags
- Sort by date, title, pinned

## Related

- [../components.md](../components.md) - UI components
- [../../backend/database.md](../../backend/database.md) - Notes table
- [../../backend/services/sync.md](../../backend/services/sync.md) - Sync protocol

## Nested folders (app)
- A folder is a path `A/B/C`. `lib.folders` (`withAncestors` in `app.ts`) carries every level, parents before children, so `A` exists when only `A/B` has notes.
- The notes home draws one section per folder with a header button (`folder-toggle-<path>`): indent `folderDepth(f) * 16`, the leaf name (`lastSegment`), a chevron. A header shows when a note sits in it or below it (`underFolder`); tapping folds it and everything under it (`shutFolders`, paths joined by `|`; `folderShut`, `insideShut`). Unfiled has no fold.
- The folder filter on a path includes its subfolders. Side-bar tree and the move-to-folder menu still list full paths.
- **New folder:** `new-note-folder` (toolbar, beside Sort) and `side-new-note-folder` (sidebar) open the `new-folder` dialog: name (`new-folder-name`) and an optional parent (`new-folder-parent`, defaults to the active folder filter). `makeNoteFolder` → `POST /note-folders {name, parent}`; `loadNotes` also reads `GET /note-folders` and merges it into `folders` (an older server without the route is ignored).

