# Exact 3 Data Layer

**Status:** ⏳ In Progress | Whole app runs on macOS and the web (branch `chore/exact3`); iOS, Android, Linux, Windows not started

## Overview
Exact 3's `app.ts` has no `fetch`, `Intl`, timers, sockets, module state between calls or dynamic `obj[key]`. The Exact 2 functions are kept and run on a small stand-in layer over an app-owned Swift module.

## Key Details
- **`app/app.ts`:** one named export per source the contract calls; each runs its function in `data/sources.ts` through `run` (opens the kept settings, saves changes after, also on failure). `grants` = `clock`.
- **`app/data/sources.ts`:** the Exact 2 functions, `(args, store)`. **`data/types.ts`:** each source's arguments and answer; must match `app.contract`.
- **`app/data/platform.ts`:** `openStore` (settings snapshot, `get`/`set` at once, `finish()` saves), `send`, `label` (English date words, 12-hour clock, device zone).
- **`app/modules/notient/`** (Swift, macOS; iOS untested):
  - `request(server, method, path, body) -> HttpReply {status, body}`; `status` 0 = unreachable; same-address reads share one request; reads retry twice
  - `settings()`, `saveSettings(changes)` (JSON), `signedIn(server, token)`, `signedOut()`: Keychain, service `<bundle id>.store`, items `login` and `settings`
  - `saveCache(name, text)`, `loadCache(name)`: Application Support
  - `prepareLive(server, ticket)` then stream `liveEvents: LiveEvent {status, ticks, text}` (WebSocket `/live`)
  - Files (below): `pickImages(many)`, `upload(server, path, field, noteId, file)`, `findNotes(files)`, `readText(file)`, `saveExport(server, path, name)`, stream `fileDrops: FileDrop {status, ticks, images, notes}`
  - `titlebar: Titlebar {left}` (stream): hides the window title, centres the window buttons on the page bar by moving them (`WindowButtons`), reports the room they take (0 in full screen), and takes down the toolbar Exact puts up with its Back button. Never a toolbar of our own: it takes every click in the top 52pt. Needs a visible window
- **Token:** never returned to `app.ts` (reads as `"kept"`); sent only to the server that issued it; redirects to another scheme, host or port are not followed.
- **Why not declared `source` requests:** their server is fixed at build; Notient's is the person's choice.

## Files
- A file is `id<TAB>name`, lines joined by `\n`; the path stays in Swift. `files = ""` in `uploadNoteImages` / `uploadTaskImages` opens the picker; `uploadAvatar()` always does.
- `upload`: png, jpeg, webp, gif go as they are, anything else (HEIC) becomes JPEG; an avatar over 2 MB is shrunk to 1024 px. Local answers: 415 unreadable image, 413 over 10 MB.
- `findNotes`: `.md .markdown .mdown .txt`, max 2 MB each and 3000; hidden files, `node_modules` and links skipped; folders become note folders.
- `saveExport`: downloads, then the save panel. `ExportReply` not `ok` with an empty `error` = cancelled.
- Drop: `FileDropArea`, a click-through view over the window that takes `.fileURL` only, so the page's own drags are untouched. `takeDrop` (contract) sends images to the open note or task, the rest to `importNotes`.

## Instant updates (`app.contract`, App)
- `changes: Change[]` holds writes the server has not confirmed. Resources are named `…Now` (`tasksNow`, `sectionsNow`, `listsNow`, `viewNow`, `recentEventsNow`, `calendarsNow`, `libNow`, …); the plain names (`tasks`, `sections`, `lists`, `view`, …) are those with `changes` applied (`tasksAfter`, `sectionsAfter`, `listsAfter`, `cellsAfter`, …).
- A write's action sends, then adds its `change(...)`. Kinds that carry a whole row (`edit`, `section`, `list`, `event`, `calendar`, and `…-add`) put it in the matching one-item list. Rows are built in the contract (`taskFrom`, `eventFrom`, `dayMs`).
- Added rows have the id `new:<n>` until the server answers: guard actions with `isNew(id)`.
- `changesLanded` empties the list 120ms after every write and re-read is done, so a refused write undoes itself. Each mutation's `then` calls `refused(error)`, shown as the notice at the foot of the page (`template-notice`).
- The task and event forms close as they send. `sent` (oldest first) matches answers to forms; a refused one moves to `again`, which refills the form when it is next opened (`taskAgain`, `eventAgain`, `detailShown`, `unsaved`).
- A new write: `queue`, add its mutation to `writing`, `refreshes` the `…Now` resources, and end in a `then` that calls `refused`.

## Settings ▸ Integrations (`ServiceCard`, `LinkStage`, `ServiceHelp`)
- Services come from `GET /forgejo/integrations`; marks are `servicePath` (simple-icons, CC0; Forgejo's logo is CC BY-SA 4.0, by the Forgejo contributors)
- `tokenPage(id, address)` opens the service's token form filled in: GitHub `issues=write&repository_hooks=write`, Forgejo 17+ `scope=write:issue&scope=write:repository&scope=read:user&resource=all` ("Specific repositories" there blocks `read:user`)
- Phases idle, busy, done. macOS keyframes take opacity, translate and rotate only; `scale` moves by `transition`; no SVG stroke animation, no `border-color` transition with a bound colour

## Build and test (macOS)
- `exact check macos app.contract`; `exact build macos --out <dir>`
- Background run: `<app>/Contents/MacOS/<bin> --exact-background --exact-probe r.json --exact-snapshot-png s.png --exact-exit-after-probe --exact-script 'wait:2500;press:<testId>;type:<testId>:<text>'`
- `exact build` adds no icon and signs ad hoc, so every rebuild is a new app to the Keychain and hangs at launch on its prompt: run `app/scripts/package-mac.sh <app>` after it.

## Web
- **Build:** `EXACT_ROOT=<exact> node app/scripts/build-web.mjs <out> [--check]`: copies the app, rewrites the copy's `app.contract` (`web-source.mjs`), `exact build web`, then moves the program (15 MB, the same in all 26 pages) to one `assets/program.<hash>.js`, adds `web/look.css` and `web/page.js` to each page, writes `.br`/`.gz`. 37 MB, about 1 MB sent once.
- **Serve:** `server/src/lib/webPages.js`: page per route from `routes.json`, compressed files as they are, hashed names kept for good.
- **Test:** `node app/scripts/test-web.mjs <out> [server]` (CI job "App tests (Exact, web)").
- **`modules/notient/web/index.mjs`:** the Swift module's operations in the browser. Login and settings in localStorage `notient3.*`; the page's own address is the server (`home`).
- **Colours:** a web style takes values from a fixed set only: `web/paints.mjs` has 24, any other colour shows as the nearest.
- **Drags** (cards, notes): done by `innerDrags` in the web module, sent through `fileDrops` as `status` `card` (`images` = task, `notes` = `section<TAB>before`) or `note` (`notes` = folder). `web-source.mjs` strips the native ones.
- **`web/look.css`:** the look of buttons, fields, switches and menus that say nothing about it (a Mac draws those itself). **`web/page.js`:** menus open at their button.
- **Never** a `resource x = f(i) for i in …`: with one in the app the web build starts no module stream (live channel, drops, drags), silently. Load the list in one resource (`lucideIcons`, `loadAccountRepos`).
- **Never** `symbol:sf/…`: an unknown picture stops the whole page from drawing. Use a role or an `icon.*` token of `app.forma`; `web-source.mjs` refuses it.
- A tab in the background gets no animation frames, so nothing starts there until it is shown.

## Critical Issues (macOS rules `exact check` does not catch or explain)
- **`failure(x).code` = `error`, message `layout.fragmentation`:** a button's text sits in a clipped or positioned box; the answer that showed it is rejected whole. No `overflow="hidden"` or `position="absolute"` around text in a button.
- **`style-binding.computed` without a line:** a grouped-list button with a changing `disabled` needs its own `color`.
- An invalid colour (`"-exact-system-blue" + "1f"`) refuses the whole page (`CommitRefused`): add an alpha suffix to hex only (`tintOf`).
- A closed `popover` in a flex row still takes room: keep menus in a `position="absolute"` 0x0 box.
- A closed `dialog` with its own `display` takes room: put the flex box inside.
- A route without `navigationBar="none"` loses its `header` from the page.

- `reorderGroup` (dragging between lists) does nothing on macOS. Cards, task rows and sidebar notes are instead `link draggable=true dataTransfer=DataTransfer(type="x-exact/notient-…", data=<id>)`, dropped on elements with `dropAccept` + `drop`. `dropAt` marks where it lands. Section order still uses `reorderdrop` (one list).
- `image` with `width` and `height` stretches a symbol to them: use `object-fit="none"` and `font-size` (`Chevron`, `SideIcon`).

## To Do
- Instant updates for task comments, task folders, sharing and subscriptions (they show after the server answers)
- `hatch="ai"` and `hatch="formatbar"` (iOS) as module views; providers for Android, Linux; `linux.yml`, `mac.yml` and `windows.yml` still build with Exact 2's commands

## Related: [notes](pages/notes/rich-text.md), [exact-migration](../exact-migration.md)
