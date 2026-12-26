# Offline Editing

**Status:** ✅ Implemented | Notes and tasks can be read and changed without a connection; changes are sent when the server answers again

## Overview
`app/data/offline.ts` stands between the data functions and `request`: `ask(store, method, path, body)`. Kept answers serve reads, a queue on the device holds writes, and queued changes are laid over every answer until they are sent.

## Key Details
- **Kept reads:** notes, note folders, lists, shared lists and notes, list folders, `/tasks`, opened boards, subtasks, `/tasks/due`, profile. A list never opened on this device is not there offline
- **Away** = status 0, 2xx that is an HTML page (Wi-Fi login), 502–504 without Notient's own `error`
- **Can wait:** note create, text, title, pin, tags, folder, trash, restore; task and subtask create, edit, tick, flag, priority, section, people, delete
- **Needs the server (error as before):** boards of a repo, dragging and sorting, moving to another list, bulk changes, lists, sections, comments, sharing, calendars, uploads, deleting a note for good, today's note. Links do not follow a title changed offline
- **Storage:** `swapCache(name, before, text)` in the native module (compare and write in one step), Application Support / `noBackupFilesDir` / IndexedDB. One queue per server + account; it stays after sign-out and is sent at the next sign-in there
- **Vault notes** wait like others: their text is in the kept notes already

## Queue `{who, busy, waiting[], refused[], copies[]}`
- Changes to one note or task join its last entry (`rev` grows); a delete, and a tick beside other fields, stay apart
- Only fields that differ from the kept row are sent, so a change made elsewhere is not put back
- `bases`: texts the note may have on the server (what it was changed from, and any text sent without an answer); sent as `baseMarkdown`
- `busy`: one sender at a time; a send that was cut off holds the next up for 30 s at most

## Sending (`sendWaiting`)
- When: the live channel opens, every 5 s while something waits, Settings ▸ Server ▸ Send Now. Never inside a read: Exact cancels a resource's call when it is refreshed
- While something waits, every new write joins the queue; a write that cannot wait sends the queue first

| Answer | Result |
|---|---|
| 2xx with the right `id` | done; text typed meanwhile goes next |
| away, 401, 429 | stops, all kept |
| 5xx | stops; refused after 5 tries |
| note text: 403, 404, 409 | becomes a new note "… (edited offline)"; an open editor goes on in it |
| delete: 404 | done |
| other 4xx | `refused`: Try Again or Discard in Settings ▸ Server |

## In the app
- `justSaved`: a text just saved, until the list of notes has caught up; `showNote` opens a note with it
- The note page is keyed by the note's id only: a save must not rebuild it (open menus and the caret would be lost)

## Server
- `POST /notes`, `POST /tasks` with an `id` that exists: 200 with the row as it is now, nothing written, no second issue; somebody else's id: 409 `id_taken`
- `PATCH /notes/:id` `baseMarkdown: string[]`: 409 `note_changed` when the text is none of them and not the new text
- `PATCH /tasks/:id` `doneFor: number|null`: a repeating task moves on only if it is still due then
- An older server ignores both fields: the last write wins

## Tests
- `server/tests/offline.test.js`; `node app/scripts/test-offline.mjs <web build>` (no server, 503, Wi-Fi page, lost answers, 401, two places)

## Related: [exact3-data](exact3-data.md), [rich-text](pages/notes/rich-text.md), [sync](../backend/services/sync.md)
