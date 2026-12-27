# Sharing to Notient

**Status:** ✅ Implemented | iPhone, iPad, Android: a page, text, pictures or files from another app become a note, a task, or the end of a note

## Overview
The other app opens a sheet of Notient's own. What is saved goes into an inbox on the device, the sheet tries to send it (25 s at most), and the app sends what is left. Not in the Mac's Share menu and not in the web app.

## Key Details
| Part | iPhone, iPad | Android |
|---|---|---|
| Sheet | `app/scripts/ios-share/ShareSheet.swift`, a program of its own (`PlugIns/Share.appex`) | `modules/notient/android/ShareActivity.kt`, in the app's process |
| Inbox, sending | `modules/notient/apple/Inbox.swift`, compiled into both | `modules/notient/android/Inbox.kt` |
| Inbox folder | app group `group.<app id>.share`, `inbox/` | `noBackupFilesDir/inbox/` |
| Login | copy in the app group's Keychain group | the app's own |
| Added by | `build-ios.mjs` (`--no-share` leaves it out) | `build-android.mjs`, in the manifest it links after Exact's check |

- **Choices** (`places.json`): own notes that are not tagged `vault` (titles, newest 1000) and lists that may be written to and are no repo's board. Written by `tellPlaces` (`offline.ts`) after notes or lists are read; removed at sign-out
- **Share** = folder `<id>/` with `item.json` and its files, made as `new-<id>/` and renamed. Fields: `id, server, email, made, kind (note|task|add), target, title, text, link, files[{id,name,image,url}], out, tries, error`
- **Another account's shares** stay until it signs in again
- **Pictures** the server does not show (HEIC) become JPEG, 4096 px at most on iOS. Files up to 25 MB, 20 at a time
- **A page:** note text `[title](address)`; a task has it in `url`
- **Into a note that is open in the editor:** `updateNote` sends the text it was made from (`baseMarkdown`); text that only came to the end meanwhile is kept and put into the editor (`added`). Not while another save is on its way
- **In the app:** `loadWaiting` counts them in (`came`), `sendWaiting` sends them after the app's own changes, refused ones are in Settings ▸ Server (`shared:<id>`)

## Sending (same in Swift and Kotlin; every step can be repeated)
1. Each file: `PUT /uploads/files/:id?name=`, its address kept in `item.json`
2. `note`, `task`: `POST` with the share's id. `add`: `GET` the note, `PATCH` with `baseMarkdown`; 409 = read again; `out` and the text already there = done; note gone or read-only = a new note

| Answer | Result |
|---|---|
| none, 401, 429, 502–504 without `error`, 2xx without JSON | waits |
| other 5xx | waits, refused after 5 tries |
| other 4xx | refused, kept for Try Again or Discard |

## Server
- `PUT /uploads/files/:id?name=<file name>` (raw body, id 20–64 letters, digits, hyphens; 25 MB) → `{success, file: {url, image, size}}`. Same person and id = same address, `files/shared/<hash of user and id>/<name>`
- `GET /files/*`: anything but png, jpg, webp, gif is sent as an attachment, with `nosniff` and `sandbox`
- `POST /tasks` for a list that is gone or not shared: 404 `list_not_found`
- Shared files stay on the server when their note or task is deleted, as note pictures do
- An older server has no such upload: the share is refused with "Update your Notient server"

## Critical Issues
- **App group:** can only be made on developer.apple.com, not by API key. A changed capability makes profiles invalid. AppDrop's signing has no app group: build with `--no-share`
- **Simulator** reads rights from inside the program, not the signature: `allowGroup` in `build-ios.mjs`
- **No file locks** in the app group: iOS ends an app that sleeps with one
- **Exact's shrinker** does not know the Android manifest's page: `tellShare` holds a reference to it

## Tests
`server/tests/sharedFiles.test.js`, `server/tests/offline.test.js`, `app/scripts/test-web.mjs` (into an open note). The sheets are tried by hand (Safari, Photos, Files; with and without a server)

## Related: [offline](offline.md), [exact3-data](exact3-data.md), [storage](../backend/storage.md)
