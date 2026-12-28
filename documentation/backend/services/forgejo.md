# Repo Boards (Forgejo, GitHub)

**Status:** ✅ Server implemented | a task list linked to one Forgejo or GitHub repo, both ways | app UI: Mac, web, iOS

## Overview
A linked list shows a repo's issues as cards. Forgejo is the source of truth. Everything a person does goes to Forgejo as that person, with their own token; there is no service account.

## Key Details
- **Files:** `server/src/lib/forgejo.js` (API client, avatar fetch), `lib/forgejoSync.js` (mapping, sync, writes), `db/forgejo.js`, `routes/forgejo.js`; hooks in `routes/tasks.js`, `lib/listAccess.js` (members), `scheduler.js`, `routes/sync.js` (skips issue cards)
- **Other services:** `lib/integrations.js` lists them (`available: false` = shown as coming later: Gitea, GitLab, Linear); accounts and links carry `provider`
- **Token scopes:** `read:user`, `read:repository`, `write:issue`. Encrypted (`utils/encryption.js`), never returned. No account on the board's server → 409 `forgejo_account_needed`
- **Writes:** Forgejo first, then the local row; a refusal (409, or 502 unreachable) changes nothing. No outbox. The issue is read back after each write
- **Reads:** every 60 s per link (`since` = newest `updated_at` seen, Forgejo's clock), 2 min after a failure; full pass daily (finds deleted issues); reads use the list owner's account
- **Webhook:** `POST /forgejo/webhook/:linkId`, HMAC-SHA256 over the raw body (`X-Forgejo-Signature` or `X-Hub-Signature-256`); the issue it names is read first and the app told, then a normal sync
- **Addresses:** http(s), no loopback or cloud metadata, checked again on the resolved IP at connect time (`server/src/lib/safeFetch.js`; LAN/VPN allowed; `NOTIENT_ALLOW_LOCAL_FEEDS=1` turns it off), redirects not followed

## GitHub (`lib/github.js`)
- Same routes, tables and sync; the client answers in Forgejo's shapes. `provider: "github"`, base `https://github.com` (an Enterprise Server's own address works too, untested)
- **Token:** fine-grained with Issues read/write, plus Webhooks read/write for instant updates; or classic `repo`
- **Columns:** GitHub's issue statuses (public preview) appear as labels with ids -1..-8, beside real labels. `Todo`, `In progress`, `In review` are suggested; `Backlog` = Uncategorized; `Done`, `Not planned`, `Duplicate` = closed. GitHub moves statuses itself (a linked pull request, an assignment)
- **Priority, due date:** the repo's `Priority` and `Target date` issue fields when it has them (ids -101..-104 stand for the options), else `priority/*` labels, else local
- Without write access GitHub drops labels and assignees silently: every write is compared with the answer, 409 if it differs
- `GET`s carry `If-None-Match`; a 304 costs nothing of the 5,000 requests an hour
- Tests: `tests/github.test.js` on a stand-in

## Instant updates
Repo → server: webhook. Server → app: the existing `/live` WebSocket. (Neither service offers a WebSocket for repo events.) Notient adds the webhook when a board is linked, or with `POST /forgejo/links/:listId/webhook`; removes it on unlink. `live` is true once one has arrived with a right signature. Token needs: GitHub Webhooks write, Forgejo `write:repository`. Measured on github.com: 2 to 5 s from the change to the board

## Mapping
| Issue | Card |
|---|---|
| column label | section (leftmost match; none = Uncategorized; a section without a label keeps its cards) |
| closed / open | done, in the section named Done / open. Closing leaves the column label |
| `priority/1..3` or `high/medium/low` | priority 3..1 (1 is most urgent in the repo); a repo without them leaves priority local |
| other labels | tags (an unknown tag creates a label) |
| assignees | `assigneeIds` (`assigneeId` = the first; an older app that sends only that changes the first) |
| due date (day, UTC) | all-day due; a time of day set here stays local |
| body, comments | notes (`task_notes.external_id` = `body` or comment id) |
| a box ticked in the text or a comment | that line only: the text is read fresh, the line found by what it says (`lib/checkbox.js`), 409 when it is gone |
| deleted card | issue closed; reopening it there brings the card back |

| dependencies | `blockedBy [{repo, number, title, url, open, taskId}]` and `blocks` on the card |
| pull requests that close it | `pulls [{number, title, url, state open/draft/merged/closed, checks passed/failed/running, review approved/changes}]` |

Local only: reminders, flag, repeat, url, images, subtasks, order. A linked card cannot change list, nor another card move onto a linked board.

## Columns and their labels (`labelColumn`, `addColumns`, `renameColumn` in `forgejoSync.js`)
- **New column** on a linked board (`POST /task-sections`): label `status/<name>` (the scope most of the board's columns have; exclusive on Forgejo). One the repo has by that name is used; never two columns on one label. No account or a refusal: the column is made here only, `labelError` says why
- **A column without a label:** `POST /forgejo/links/:listId/columns {sectionIds}`. Its cards' issues get the label BEFORE the column is tied to it, else `sectionFor` sends them to Uncategorized; then a full sync
- **None yet:** `starters` (Planned, In Progress, Review, Waiting) comes with a repo without status labels and with a link without labelled columns (there the board’s own column names, if it has any); `newColumns` on linking or `{names}` on `…/columns` make them, before Done
- **Rename** (`PATCH /task-sections/:id {name}`): the label first, same id and scope. 409 and nothing changes when the name is taken. GitHub's statuses, a person without an account, a label deleted there: only the name here
- **Done** never has a label: it would stop closing issues (`doneIsFree`)
- Deleting a section leaves its label in the repo (the app has no way to delete one)

## Pull requests and blocks (`applyExtras`, `decorate` in `forgejoSync.js`)
- Shown on `GET /tasks/board` and `GET /tasks?listId`; read with every sync; a token that may not read them still gets its board
- **Pull requests:** `forgejo_pulls`, all open and the last 50 closed. GitHub: `closingIssuesReferences` (one GraphQL query with checks and review). Forgejo has no such list: its title and text are read for "closes #1, #2" (`closes()`), checks and reviews asked for those only
- **Blocks:** `forgejo_issues.blocked_by`. GitHub does not count one as a change to the issue, so every open issue is asked each time (GraphQL, 100 a request, 1000 at most); Forgejo does, so only changed issues are
- Forgejo refuses to close a blocked issue (409 here, with the reason); GitHub allows it. Both refuse a circle
- **Writes:** `POST /tasks/:id/blockers {taskId}` (a card of the same board), `DELETE /tasks/:id/blockers?repo=o/r&number=n`
- **Webhook events** grew with these: `HOOK_EVENTS`; a webhook from before is replaced once at the next sync
- **GitHub token:** Pull requests and Commit statuses, read (fine-grained)

## History and notices
- `GET /tasks/:id/history` (`lib/issueHistory.js`): `[{id, kind, at, actor, added[], removed[], who, self, text, number, url}]`, read live from the service's timeline, nothing stored. One person's label or assignment changes within a minute are one row. Kinds: labels, assigned, unassigned, closed, reopened, renamed, commit, mentioned, pull, blocked, unblocked, due, undue, milestone, unmilestone, project, unproject. Forgejo's API does not name the project; GitHub's timeline does not tell of its issue statuses
- **Notices** (`lib/issueNotices.js`, `tell` in `forgejoSync.js`): after each sync, comments, labels (a column label reads "moved this to X"), assignments and open/closed by others become `task_notifications` of type `issue` for the owner and the people the list is shared with, never for who did it; one per issue and person. Web push goes out too
- How far it has told: `forgejo_links.notified {at, ids, seen}`, on the service's clock. The first sync only sets it
- A GitHub status change has no author in its history: the webhook's `sender` when there is one, else "Someone"

## People
- Each Forgejo user met is a `users` row with `kind='forgejo'` (a stand-in: no sign-in, no sharing, no notifications) with their Forgejo avatar, mapped in `forgejo_users`
- `forgejo_people`: who can be assigned on a board; `members` gives role `collaborator` or `bot`
- `is_bot` is the owner's choice (Forgejo's API does not say); guessed from the login at first
- When a person connects their own account, their stand-in's cards and notes become theirs and it is deleted

## API (all need auth except the webhook)
| Route | |
|---|---|
| `GET /forgejo/integrations` | `{providers[{id, name, available}], accounts[]}`: what Settings ▸ Integrations shows |
| `GET /forgejo/accounts`, `POST {provider, baseUrl?, token}`, `DELETE /:id` | own accounts, one per server |
| `GET /forgejo/accounts/:id/repos`, `GET …/repos/:owner/:repo` | choices; labels (column order suggested) and people |
| `GET /forgejo/links/:listId` | `{link}` or `{link: null}`; `webhook {url, secret}` for the owner |
| `POST /forgejo/links {listId?, accountId, owner, repo, labelIds[], newColumns[]?, people[{login, isBot}]}` | owner; makes sections, board view, Done; without `listId` a new list named after the repo |
| `DELETE /forgejo/links/:listId` | cards stay; linking again adopts them by issue url |
| `POST /forgejo/links/:listId/columns {names[]?, sectionIds[]?}` | labels for columns; anyone who may write, as themselves |
| `GET /forgejo/links/:listId/tags` | `{tags[{name, color, exclusive}]}`: the repo’s labels that are no column, status or priority; read as the person, else the owner; `tags: null` when neither has an account |
| `POST /forgejo/links/:listId/sync` | now |
| `GET/PUT /forgejo/links/:listId/people` | owner |

## Critical Issues
- Forgejo does not bump an issue when a comment is edited (read from `/issues/comments?since`) or deleted (webhook, the issue's next change, or the daily pass)
- Its times are whole seconds: comments of an issue changed under 2 s ago are read again next time

## Tests
`server/tests/forgejo.test.js` runs on a stand-in API; on a real server with `FORGEJO_TEST_URL`, `FORGEJO_TEST_MIKE`, `FORGEJO_TEST_DANA`, `FORGEJO_TEST_ADMIN`.

## Related: [../collaboration.md](../collaboration.md), [calendar-sync.md](calendar-sync.md)
