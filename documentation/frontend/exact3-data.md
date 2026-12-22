# Exact 3 Data Layer

**Status:** ⏳ In Progress | Whole app builds and runs on macOS (branch `chore/exact3`); file actions stubbed; other platforms not started

## Overview
Exact 3's `app.ts` has no `fetch`, `Intl`, timers, sockets, module state between calls or dynamic `obj[key]`. The Exact 2 functions are kept and run on a small stand-in layer over an app-owned Swift module.

## Key Details
- **`app/app.ts`:** one named export per source the contract calls; each runs its function in `data/sources.ts` through `run` (opens the kept settings, saves changes after, also on failure). `grants` = `clock`.
- **`app/data/sources.ts`:** the Exact 2 functions, `(args, store)`. **`data/types.ts`:** each source's arguments and answer; must match `app.contract`.
- **`app/data/platform.ts`:** `Store` (settings snapshot, `get`/`set` at once, `finish()` saves), `send`, `label` (English date words, 12-hour clock, device zone).
- **`app/modules/notient/`** (Swift, macOS; iOS untested):
  - `request(server, method, path, body) -> HttpReply {status, body}`; `status` 0 = unreachable; same-address reads share one request; reads retry twice
  - `settings()`, `saveSettings(changes)` (JSON), `signedIn(server, token)`, `signedOut()`: Keychain, service `<bundle id>.store`, items `login` and `settings`
  - `saveCache(name, text)`, `loadCache(name)`: Application Support
  - `prepareLive(server, ticket)` then stream `liveEvents: LiveEvent {status, ticks, text}` (WebSocket `/live`)
  - `titlebar: Titlebar {left}` (stream): room for the window buttons, 0 in full screen; also hides the window title and adds an empty unified toolbar so the buttons centre on the 44px page bar (Exact 3 reports no `env(titlebar-area-x)` on macOS). Needs a visible window: background runs report nothing
- **Token:** never returned to `app.ts` (reads as `"kept"`); sent only to the server that issued it; redirects to another scheme, host or port are not followed.
- **Why not declared `source` requests:** their server is fixed at build; Notient's is the person's choice.

## Build and test (macOS)
- `exact check macos app.contract`; `exact build macos --out <dir>`
- Background run: `<app>/Contents/MacOS/<bin> --exact-background --exact-probe r.json --exact-snapshot-png s.png --exact-exit-after-probe --exact-script 'wait:2500;press:<testId>;type:<testId>:<text>'`
- `exact build` signs ad hoc, so every rebuild is a new app to the Keychain and hangs at launch on its prompt. Re-sign with a certificate: `codesign --force --deep --sign <Apple Development id> --preserve-metadata=entitlements,flags <app>`.

## Critical Issues (macOS rules `exact check` does not catch or explain)
- **`failure(x).code` = `error`, message `layout.fragmentation`:** a button's text sits in a clipped or positioned box; the answer that showed it is rejected whole. No `overflow="hidden"` or `position="absolute"` around text in a button.
- **`style-binding.computed` without a line:** a grouped-list button with a changing `disabled` needs its own `color`.
- A closed `popover` in a flex row still takes room: keep menus in a `position="absolute"` 0x0 box.
- A closed `dialog` with its own `display` takes room: put the flex box inside.
- A route without `navigationBar="none"` loses its `header` from the page.

- `reorderGroup` (dragging between lists) does nothing on macOS. Cards, task rows and sidebar notes are instead `link draggable=true dataTransfer=DataTransfer(type="x-exact/notient-…", data=<id>)`, dropped on elements with `dropAccept` + `drop`. `dropAt` marks where it lands. Section order still uses `reorderdrop` (one list).
- Exact installs its own toolbar (Back button) when a page opens; `titlebar` in `Notient.swift` puts the empty one back.

## To Do
- Optimistic updates (Exact 2 `overlay`): writes now show after the server answers
- Files: picker, upload, import, export, drop (`EXACT3-STUB`), as module operations
- `hatch="ai"` and `hatch="formatbar"` (iOS) as module views; providers for web, Android, Linux; CI and `.github/exact-ref`

## Related: [notes](pages/notes/rich-text.md), [exact-migration](../exact-migration.md)
