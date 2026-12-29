# Tasks widget

**Status:** ✅ Implemented | iPhone, iPad (home and lock screen), Android: what is due today, or one list's open tasks, ticked off without opening the app

## Overview
One widget, "Tasks"; each placed one shows Today (default) or a chosen list. It asks the server by itself with the app's login and falls back on the last answer. Not on the Mac or the web.

## Key Details
| Part | iPhone, iPad | Android |
|---|---|---|
| Drawing | `app/scripts/ios-widgets/Widgets.swift`, a program of its own (`PlugIns/Widgets.appex`, id `<app id>.widgets`) | `app/scripts/android-widget/` (layouts, colours), drawn by `modules/notient/android/Today.kt` |
| Tasks, ticking | `modules/notient/apple/Today.swift`, compiled into both | `modules/notient/android/Today.kt`, in the app's process |
| Last answer | app group, `inbox/today.json`, `inbox/list-<id>.json` | the same names in `noBackupFilesDir` |
| Choosing | `ShowTasks` (`WidgetConfigurationIntent`), `Shown` (`AppEntity`; id `today` or a list's) | `TodayChoice` (activity in `Today.kt`), kept in the preferences `widgets`; from Android 12 only on "change", before that also when it is added |
| Added by | `build-ios.mjs` (`--no-share` leaves it out) | `build-android.mjs`: receiver and resources, after Exact's check |
| Sizes | small, medium, large, iPad extra large; lock screen: inline, circle, rectangle | 2×1 cells and up, as many rows as fit |

- **Which tasks:** as the app's Today (`loadDue`): overdue, then due or starting today. `GET /tasks/due?before=<midnight after tomorrow>&starts=1`, so tomorrow's are there at midnight without a connection
- **One list:** `GET /tasks/find?listId=<id>`, top-level tasks only, dated first; its choices are `GET /task-lists`, or the share sheet's last ones without a connection. A list that is gone turns the widget back to Today
- **Tick:** `PATCH /tasks/:id {isDone, utcOffset, doneFor: dueAt, sectionId: doneSectionId}` (`sectionId` for top-level tasks only); `doneFor` moves a repeating task on once per date. No answer = the task stays; it is not queued
- **Taps:** task → `/task-in/:list/:id` (a subtask: its parent; the list is named because the app may have another one open), header → `/due` or `/tasks/:list`, + → `/new-task` or `/new-task-in/:list`. iOS: the app's own scheme (`NotientScheme` in the widget's Info.plist). Android: `ACTION_VIEW` to the app's activity; only the path counts
- **Whose:** each kept answer carries a hash of server and token; another login never sees it. Removed at sign-in and sign-out. 401 = "Open Notient to sign in"
- **Looks again:** every 30 min (the system may stretch it); iOS also at midnight and when a task's time passes; when the app changes tasks or lists or reads `/tasks/due` (`Today.heard`, called by the module's `request`)
- **Lock screen:** task names are `privacySensitive`; iOS hides them if the person chose so

## Critical Issues
- **iOS kind** stays `today`: widgets placed before there was a choice keep working
- **Buttons and choices on iOS** need `Metadata.appintents` in the widget's bundle; swiftc alone does not make it (`widgets()` in `build-ios.mjs`)
- **App group and store builds:** as for [sharing](sharing.md); `<app id>.widgets` needs its own id with the app group, and a profile
- **Simulator slimmed with simslim:** `--keep com.apple.chronod,com.apple.linkd`, or there are no widgets, or their buttons do nothing
- **Android, no `R` class:** Exact's build does not know the resources; they are found by name (`getIdentifier`)
- **Exact's shrinker** removes what only the manifest names: `tellShare` holds a reference, `build-android.mjs` checks the finished app

## Related: [sharing](sharing.md), [offline](offline.md), [exact3-data](exact3-data.md)
