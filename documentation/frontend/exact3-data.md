# Exact 3 Data Layer

**Status:** ⏳ In Progress | Notes read path proven in a separate macOS test app (branch `chore/exact3`); `app/app.ts` is still the Exact 2 module

## Overview
Exact 3's `app.ts` has no `fetch`, `Intl`, timers, sockets or module state between calls. Requests go through an app-owned module, `local/notient`; `app.ts` functions await it.

## Key Details
- **Why not declared `source` requests:** their origin is fixed at build (Notient's server is the person's choice), and `{secret:…}` headers are filled from OAuth sign-in or iOS only.
- **`app/modules/notient/module.contract`** (Swift: `apple/Notient.swift`, macOS and iOS):
  - `request(server, method, path, body) -> HttpReply {status, body}`; `status` 0 = unreachable
  - `signedIn(server, token)`, `signedOut()`, `keep(key, value)`, `kept(key)` (Keychain, service `<bundle id>.store`)
  - `saveCache(name, text)`, `loadCache(name)` (Application Support)
- **Token:** never returned to `app.ts`; sent only to the server that issued it (`token-server`); redirects to another scheme, host or port are not followed.
- **`app/data/api.ts`:** `call(method, path, body?) -> Answered`, `serverAddress()`, `failure(message)`. A 401 clears the login (Exact 2 mistook `invalid_token` for a wrong password and stayed signed in).
- **`app/data/notes.ts`:** `readNotes() -> Notes`: same rules as Exact 2's `loadNotes`, offline copy included.
- **Build notes:** operations without arguments take `args:` in Swift but none in TypeScript; import `ExactModules.ModuleCallError`.

## Checked (test app, local server, 2026-12-22)
Sign-in, wrong password, relaunch, unreachable server (offline copy), another server (no token sent), expired login.

## To Do
- One named export per source, replacing `answer` / `overlay`: 36 resources, 71 mutations. Optimistic updates (`overlay`) move to Contract `derive`s
- Live updates (WebSocket) as a module `stream`; date formatting without `Intl`; uploads; file picker, save and drop (`EXACT3-STUB`)
- Providers for web, Android, Linux

## Related: [notes](pages/notes/rich-text.md), [exact-migration](../exact-migration.md)
