# Exact 3 Data Layer

**Status:** ⏳ In Progress | Whole app runs on macOS and the web; iOS on iPhone and iPad; Android runs on a tablet (test builds); Linux, Windows not started

## Overview
Exact 3's `app.ts` has no `fetch`, `Intl`, timers, sockets, module state between calls or dynamic `obj[key]`. The Exact 2 functions are kept and run on a small stand-in layer over an app-owned Swift module.

## Key Details
- **`app/app.ts`:** one named export per source the contract calls; each runs its function in `data/sources.ts` through `run` (opens the kept settings, saves changes after, also on failure). `grants` = `clock`.
- **`app/data/sources.ts`:** the Exact 2 functions, `(args, store)`. **`data/types.ts`:** each source's arguments and answer; must match `app.contract`.
- **`app/data/platform.ts`:** `openStore` (settings snapshot, `get`/`set` at once, `finish()` saves), `send`, `label` (English date words, 12-hour clock, device zone).
- **`app/modules/notient/`** (Swift, one file for macOS and iOS):
  - `request(server, method, path, body) -> HttpReply {status, body}`; `status` 0 = unreachable; same-address reads share one request; reads retry twice
  - `settings()`, `saveSettings(changes)` (JSON), `signedIn(server, token)`, `signedOut()`: Keychain, service `<bundle id>.store`, items `login` and `settings`
  - `saveCache(name, text)`, `loadCache(name)`, `swapCache(name, before, text)`: Application Support; `newId()` ([offline.md](offline.md))
  - `prepareLive(server, ticket)` then stream `liveEvents: LiveEvent {status, ticks, text}` (WebSocket `/live`)
  - Files (below): `pickImages(many)`, `upload(server, path, field, noteId, file)`, `findNotes(files)`, `readText(file)`, `saveExport(server, path, name)`, stream `fileDrops: DroppedFiles {status, ticks, images, notes}`
  - `titlebar: Titlebar {left}` (stream): hides the window title, centres the window buttons on the page bar by moving them (`WindowButtons`), reports the room they take (0 in full screen), and takes down the toolbar Exact puts up with its Back button. Never a toolbar of our own: it takes every click in the top 52pt. Needs a visible window
- **Token:** never returned to `app.ts` (reads as `"kept"`); sent only to the server that issued it; redirects to another scheme, host or port are not followed.
- **Why not declared `source` requests:** their server is fixed at build; Notient's is the person's choice.

## Files
- A file is `id<TAB>name`, lines joined by `\n`; the path stays in Swift. `files = ""` in `uploadNoteImages` / `uploadTaskImages` opens the picker; `uploadAvatar()` always does.
- `upload`: png, jpeg, webp, gif go as they are, anything else (HEIC) becomes JPEG; an avatar over 2 MB is shrunk to 1024 px. Local answers: 415 unreadable image, 413 over 10 MB.
- `findNotes`: `.md .markdown .mdown .txt`, max 2 MB each and 3000; hidden files, `node_modules` and links skipped; folders become note folders.
- iOS: `pickImages` = `PHPickerViewController` (no permission), files copied out to the temp folder; `saveExport` = share sheet; `fileDrops` never sends; `context.displayView` exists on macOS only.
- `saveExport`: downloads, then the save panel. `ExportReply` not `ok` with an empty `error` = cancelled.
- Drop: `FileDropArea`, a click-through view over the window that takes `.fileURL` only, so the page's own drags are untouched. `takeDrop` (contract) sends images to the open note or task, the rest to `importNotes`.

## Instant updates (`app.contract`, App)
- `changes: Change[]` holds writes the server has not confirmed. Resources are named `…Now` (`tasksNow`, `sectionsNow`, `listsNow`, `viewNow`, `recentEventsNow`, `calendarsNow`, `libNow`, …); the plain names (`tasks`, `sections`, `lists`, `view`, …) are those with `changes` applied (`tasksAfter`, `sectionsAfter`, `listsAfter`, `cellsAfter`, …).
- A write's action sends, then adds its `change(...)`. Kinds that carry a whole row (`edit`, `section`, `list`, `event`, `calendar`, and `…-add`) put it in the matching one-item list. Rows are built in the contract (`taskFrom`, `eventFrom`, `dayMs`).
- Added rows have the id `new:<n>` until the server answers: guard actions with `isNew(id)`.
- `changesLanded` empties the list 120ms after every write and re-read is done, so a refused write undoes itself. Each mutation's `then` calls `refused(error)`, shown as the notice at the foot of the page (`template-notice`).
- The task and event forms close as they send. `sent` (oldest first) matches answers to forms; a refused one moves to `again`, which refills the form when it is next opened (`taskAgain`, `eventAgain`, `detailShown`, `unsaved`).
- A new write: `queue`, add its mutation to `writing`, `refreshes` the `…Now` resources, and end in a `then` that calls `refused`.

## Search box and commands (`app.contract`, App)
- One box: `hits` = `commands()` that `answers()` what is typed, list and folder names (both matched in the app), then the server's notes, tasks and events once `found.q` is what is typed. Empty and focused: every command.
- `hitAt` is the marked line: `keydown` (arrows, Escape), `submit` (Return) → `openHit` → `runCommand(id)`. Nothing that deletes is a command.
- Shortcut: button `search-shortcut` with `aria-keyshortcuts="Meta+K Control+K"`; the web also needs `web_shortcuts.in_editors` in `app.json`. New command: a line in `commands()` and an arm in `runCommand`.

## Settings ▸ Integrations (`ServiceCard`, `LinkStage`, `ServiceHelp`)
- Services come from `GET /forgejo/integrations`; marks are `servicePath` (simple-icons, CC0; Forgejo's logo is CC BY-SA 4.0, by the Forgejo contributors)
- `tokenPage(id, address)` opens the service's token form filled in: GitHub `issues=write&repository_hooks=write`, Forgejo 17+ `scope=write:issue&scope=write:repository&scope=read:user&resource=all` ("Specific repositories" there blocks `read:user`)
- Phases idle, busy, done. macOS keyframes take opacity, translate and rotate only; `scale` moves by `transition`; no SVG stroke animation, no `border-color` transition with a bound colour

## Build and test (macOS)
- `exact check macos app.contract`; `exact build macos --out <dir>`
- A script `press` on a checkbox ends the app (`turn CommitRefused`), also on ones that work: press it through accessibility (`AXPress`) in a run without `--exact-background`
- Background run: `<app>/Contents/MacOS/<bin> --exact-background --exact-probe r.json --exact-snapshot-png s.png --exact-exit-after-probe --exact-script 'wait:2500;press:<testId>;type:<testId>:<text>'`
- `exact build` adds no icon and signs ad hoc, so every rebuild is a new app to the Keychain and hangs at launch on its prompt: run `app/scripts/package-mac.sh <app>` after it.

## iOS
- **Build:** `EXACT_ROOT=<exact> node app/scripts/build-ios.mjs <out> [--device] [--id <bundle id>] [--name <name>] [--build <number>] [--server <address>] [--no-share] [--check]`. Simulator tests: always `--server http://127.0.0.1:<port>`. First, once per Exact version (20+ min each), in the Exact checkout: `cargo run --locked -p exact-apple-tool -- prebuild simulator` / `prebuild device`; Rust targets `aarch64-apple-ios-sim`, `aarch64-apple-ios`. `--device` = unsigned `.ipa` (AppDrop or another signer). `exact build ios` (stamped host) and `exact dev ios` refuse an app with `app.ts` or its own Swift
- **TestFlight:** `build-ios.mjs <out> --device --id com.notient.app --name Notient --build <n>` (`n` higher than the last upload), then `node app/scripts/sign-ios.mjs <out>/Notient.app <profile.mobileprovision>... <out.ipa> [--validate | --upload]`. Adds the SDK's Info.plist keys, `scripts/ios-privacy.xcprivacy` (file dates, uptime) and the "no own encryption" answer; signs with the profile's certificate on this Mac. Env for Apple: `ASC_KEY_ID`, `ASC_ISSUER_ID`; key file `~/.appstoreconnect/private_keys/AuthKey_<id>.p8`. One profile for the app and one for the [share sheet](sharing.md). They are of type App Store (`IOS_APP_STORE`). Mac and Android keep `app.json`'s id
- **`scripts/ios-source.mjs`:** rewrites a copy of `app.contract`: `wide` = false, `onPhone()` = true, dead branches cut; `input type="checkbox"` becomes a circle button (`aria-label` starting "Check off") or a `switch`; `outline`, `resize=` and `input hatch=` removed; `LucideIcon` strokes `currentColor`. `exact check ios app.contract` on the source itself still fails by design: use `--check`
- **`fn onPhone()`** (`app.contract`): false in the source. `if onPhone():` = UIKit's screens, cut from the web build by `web-source.mjs` (`settled`); the Mac build compiles them unused. iPad gets the same screens
- **Phone screens:** Notes, Tasks, one list, Calendar, `NoteEditor` (toolbar at the foot, over the keyboard), `NoteInfo` (folder, tags). Routes only used there: `noteInfo`, `sectionStyle`, `repo` (`ForgejoSheet`; `sheet = "forgejo"` still drives its loading). Settings holds Export and Sign Out
- **UIKit's menu rules** (`exact/apple/popovers.rs`, refused as "unambiguous popover target"):
  - Bar menu: `column popover="auto" role="menu"` as a direct child of the route; its button in the route's `header`, no `press`; each row a `button` with one `text`, `press`, `popovertarget=<menu>`, `popovertargetaction="hide"`. Submenu: a row `role="menuitem" popovertarget=<second menu>`, whose rows hide the first
  - The header holds no components, no `if`, no computed `display`
  - Hold menu: only on a `link href=…`, one per route, and it must hold exactly one submenu nested inside it (rows may lead with an `image`)
  - Panels (no `role="menu"`): constant id, outside every `if` and `for`. Use a sheet route or a `dialog`
- **Grouped lists:** a section `header` is one `text`, first, never under `if`; `footer` last; no `virtualized`
- **A `select` with long choices** (issue titles) goes alone in its row: UIKit makes it as wide as the longest one, and a name beside it wraps
- **SVG `fill`** takes no computed colour: `fill="currentColor"` and the colour on `color` (`ServiceMark`)
- **Under the bar:** the page's `scroll`/`list` comes right after its `header`. Anything between them is drawn under the status bar; put it in the header, a menu or inside the scroller
- **Name and `select` in a row:** neither may have a `flex` or width (UIKit then squeezes the name to one letter a line); `ios-source.mjs` takes them out
- **Icon:** Exact makes it from the 1024 px PNG in `app.json` (Android's) and ignores `host.ios.icon`; `build-ios.mjs` puts in `assets/ios-mac.icon`
- **No scroller under the bar** (note editor, board): the page's column takes `padding-top="var(--exact-safe-area-inset-top)"` and `…-bottom`; inside a `scroll` both read 0
- **At most 4 bar buttons on the right:** more fold into a second menu, and a title needs room between the groups once the page scrolls
- **Markdown field:** iOS has no live look; `MarkdownLook` in `Notient.swift` styles the `UITextView` of `note-body`, `task-notes`, `event-notes` (by `testId`), attributes only. Its first character keeps Exact's font and colour, which Exact compares with
- **Caret:** `selectionchange` is missed after the first tap and after typing; `MarkdownLook.tellCaret` asks for it again, `followCaret` covers the gap
- **Settings** (wide windows): a window over a blurred app; pages are listed in `settingsPages`, each a card in `Settings` under `if tab == "<id>"`; `general` is Profile there and everything in the narrow sheet. The Mac blur is `backgroundMaterial="ultra-thin"` turned down by `softenBlur` (module; AppKit has one strength), the web one is in `web/look.css`
- **Clipped boxes** (`overflow="hidden"`) hide their own border on macOS: `GlassEdge` lies over them
- **Markdown text:** links are drawn as plain words on macOS and iOS, tables raw on iOS. Where `linksDrawn()` is false (all but the web) links are listed under the block; task notes draw their own tables
- **simslim** stops the photo picker: `simslim on <udid> --except photos,store`
- **Drag:** the hold menu and the lift are on the same `link`; "Move to" in the menu does the same without a drag
- `navigationScroll` must name a `scroll` or `list` (a `textarea` refuses the page when it opens, `exact check` says nothing)
- **Look at the phone screens without a simulator:** run `ios-source.mjs` on a copy, set `host.macos.window` to 402x874 and another id, `exact build macos`, then the background run above

## Android
- **Build:** `EXACT_ROOT=<exact> ANDROID_HOME=<sdk> KOTLIN_HOME=<Android Studio>/Contents/plugins/Kotlin/kotlinc node app/scripts/build-android.mjs <out.apk> [--id <application id>] [--name <name>] [--build <number>] [--server <address>] [--quick] [--check]`. Needs JDK 17, NDK 27.1.12297006, `rustup target add --toolchain <Exact's> aarch64-linux-android`, and `exact-ts-build` (Exact's docs/site/pages/start.md, TypeScript tools). Signed with a local test key.
- **Version:** `--build <n>` = `EXACT_BUILD_NUMBER` n and `EXACT_VERSION` 3.0.n.
- **Icon:** Exact makes one flat picture from `icons` in `app.json`; ours has layers and a theme-colour version, so `build-android.mjs` takes `icons` out of the copy and adds ours after Exact's check (`dress`: a second `aapt2 link`, zipalign, signed with `target/android/debug.keystore`). Art: `app/scripts/android-icon/`, from `app/assets/android-*-notient-logo.svg`.
- **Keep `<exact>/target/android/debug.keystore`:** an app signed with another key cannot replace the installed one.
- **`--quick`** = `host-dev`; else `release`. The builder's own default (`--profile web`) crashed at launch in the JavaScript engine (Exact `3f8939b6cc`; not tried since).
- **Tests:** always `--id` and `--server http://127.0.0.1:<port>` with `adb reverse`; plain http is allowed in such a build only.
- **`scripts/android-source.mjs`** rewrites a copy of `app.contract` and `module.contract`. Upright = the phone's screens; from 900 wide = the desktop's (`onPhone()` becomes `!wide`, `wide` stays live; width from the module's `screenSize`).
- **`modules/notient/android/`:** `Notient.kt` (as `Notient.swift`; login encrypted with a Keystore key), `LiveSocket.kt` (WebSocket: Android has none), `LucideView.kt` (icons: Exact takes only fixed SVG paths), `Controls.kt` (list, date, time).

| Exact on Android | What the build does |
|---|---|
| `select`, `date` and `time` pass the check, but a `select` is drawn as an empty box (Exact `0ba6919be2`) | `native-pick` |
| No `setRangeText`, `setSelectionRange`, `selectionchange` | `editField` and the `caretAt` stream work on the `EditText` itself; `selStart`, `selEnd` are derived |
| A system colour on a drawn icon refuses the whole update (stale screen, lost letters) | `light-dark()` colours in the format bar |
| A symbol with `object-fit="none"` and `font-size` is not drawn | `width` and `height` |
| No page background: old frames stay | `background-color` on `main` |
| `present` runs only for what a press calls directly | pickers go through a fragment (`choose`) |
| No drag from a `draggable` link | nothing: change a card's Section |
| No `showPopover`/`hidePopover`, `resize` | taken out |

- Look for refused updates: `adb logcat -s Exact:W`. `exact check android` does not catch them: try the format bar, and turn a phone on its side for the desktop's layout (tested on `0ba6919be2`: the format bar's colours are still needed).

## Web
- **Build:** `EXACT_ROOT=<exact> node app/scripts/build-web.mjs <out> [--check]`: copies the app, rewrites the copy's `app.contract` (`web-source.mjs`), `exact build web`, then moves the program (15 MB, the same in all 26 pages) to one `assets/program.<hash>.js`, adds `web/look.css` and `web/page.js` to each page, writes `.br`/`.gz`. 37 MB, about 1 MB sent once.
- **Serve:** `server/src/lib/webPages.js`: page per route from `routes.json`, compressed files as they are, hashed names kept for good.
- **Test:** `node app/scripts/test-web.mjs <out> [server]` (CI job "App tests (Exact, web)"), and `test-offline.mjs` beside it.
- **`modules/notient/web/index.mjs`:** the Swift module's operations in the browser. Login and settings in localStorage `notient3.*`; the page's own address is the server (`home`).
- **Colours:** a web style takes values from a fixed set only: `web/paints.mjs` has 24, any other colour shows as the nearest.
- **Drags** (cards, notes): done by `innerDrags` in the web module, sent through `fileDrops` as `status` `card` (`images` = task, `notes` = `section<TAB>before`) or `note` (`notes` = folder). `web-source.mjs` strips the native ones.
- **`web/look.css`:** the look of buttons, fields, switches and menus that say nothing about it (a Mac draws those itself). **`web/page.js`:** menus open at their button.
- **Never** `import.meta` in `app.ts` or `data/`: refused since Exact `0ba6919be2`; `web-source.mjs` takes the build setting out.
- **Never** the type `Date` in `app.ts` or `data/` (`: Date`): the web build refuses it as the global, although `new Date()` is fine.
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
- iOS ignores the `padding` of a `text` with `user-select="text"` (Exact `3021a8dd86`): put it on a box around it. A menu there trims the spaces before a row's words, and its button may not stand in an `if` (disable it instead).
- Android does not draw `image (a ? "symbol:…" : "symbol:…")` in a sheet's header: use an `if` with two images.
- `image` with `width` and `height` stretches a symbol to them: use `object-fit="none"` and `font-size` (`Chevron`, `SideIcon`).

## To Do
- Instant updates for task comments, task folders, sharing and subscriptions (they show after the server answers)
- iOS: run on a simulator and a phone (hold menu with drag, keyboard, iPad, light and dark); `hatch="ai"` (sort groceries by aisle) and `hatch="formatbar"` (glass format bar) as module views; providers for Android, Linux; `linux.yml`, `mac.yml` and `windows.yml` still build with Exact 2's commands

## Related: [notes](pages/notes/rich-text.md), [exact-migration](../exact-migration.md)
