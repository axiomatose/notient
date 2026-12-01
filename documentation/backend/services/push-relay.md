# Native Push Relay (APNs/FCM)

**Status:** ❌ Not Started | Plan only (2026-11-30)

## Overview
Store builds of the app need push for multi-device reminders and collaboration. A self-hosted server cannot push to a store app itself: APNs tokens are bound to our bundle id and team key (`.p8`); FCM tokens to our Firebase project. A small relay we run holds those keys and forwards. Web Push (VAPID, per server) is unchanged.

## Exact constraints (checked against Exact @ 5d9628883)
- `@exact/push` (`subscribePush`, `pushSubscription`, event `push`) gives the device token on iOS and Android (FCM needs Firebase config). Sender must use `apns-push-type: alert`; payload `{aps:{alert,sound}, navigate:"/route"}`.
- No silent/background push: on Apple `content-available` does nothing, `remote-notification` background mode is refused, no Contract code runs on arrival. So "wake the app and resync" is NOT possible today.
- Rewriting an alert: optional Swift `UNNotificationServiceExtension` in `modules/apple/notification-service/` (needs `mutable-content: 1`, bundle id `<app id>.notifications`, App Group + Keychain group). Not yet run on a phone by Exact.
- `showNotification(showTrigger=…)` schedules local notifications (ios, macos, web, android). iOS keeps max 64 pending.

## Design: server-sent visible alerts at due time
- The server already runs reminder checks (`server/src/scheduler.js`). It sends the reminder itself at due time as a visible push, so no cross-device resync is needed. Local notifications are an offline fallback only (de-duplicate by `tag`).
- Flow:
  1. App calls `subscribePush`, gets token + platform (apns/fcm).
  2. App `POST relay /register {token, platform, appId}` → `{relayId, secret}`.
  3. App `POST <own server> /push/native {relayUrl, relayId, secret}` (stored per user/device, like web subscriptions).
  4. Server scheduler/collab event → `POST relay /send {relayId, secret, title, body, navigate, tag}`.
  5. Relay signs APNs JWT / FCM request with our keys and forwards.
- Relay: tiny service (Node or Bun), stores only `relayId → token, platform, secretHash`. Deletes on APNs 410 / FCM `UNREGISTERED`. Rate limit per `relayId`. Free to send.
- Payload privacy, pick one:
  - v1: relay sees title/body in transit (not stored). State this in the privacy policy.
  - later: generic alert + `mutable-content` + Swift extension that fetches text from the user's server (needs Keychain-shared credentials; Android needs the equivalent data message handler).
- Self-hosters on Android may skip the relay with UnifiedPush/ntfy (optional, later).
- `relayUrl` defaults to our relay; a self-hoster may run their own relay with their own keys and custom-build the app.

## Work items
- Relay service + deploy (own repo or `relay/`), keys in env, health + abuse limits.
- Server: `push_devices` table, `POST/DELETE /push/native`, send path beside `notificationService.js`, quiet hours and preferences reuse.
- App: permission prompt, `subscribePush` on sign-in, register with relay + server, unregister on sign-out, `navigate` routes.
- Apple: Push capability + App ID, APNs key; Firebase project + `google-services` for Android.
- Tests: server (mock relay), relay (mock APNs/FCM). Device test per `exact/packages/push/test/checklist.md`.

## Open decisions
- Payload privacy v1 vs extension from the start.
- Relay hosting (the Forgejo host or a small VPS) and its public URL.
- Whether the demo account gets push.

## Related: [notifications.md](notifications.md), [scheduler.md](scheduler.md), [../collaboration.md](../collaboration.md)
