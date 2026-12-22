# Forgejo Boards

**Status:** ✅ Server implemented | a task list linked to one Forgejo repo, both ways | app UI: Exact 3 Mac (`chore/exact3`)

## Overview
A linked list shows a repo's issues as cards. Forgejo is the source of truth. Everything a person does goes to Forgejo as that person, with their own token; there is no service account.

## Key Details
- **Files:** `server/src/lib/forgejo.js` (API client, avatar fetch), `lib/forgejoSync.js` (mapping, sync, writes), `db/forgejo.js`, `routes/forgejo.js`; hooks in `routes/tasks.js`, `lib/listAccess.js` (members), `scheduler.js`, `routes/sync.js` (skips issue cards)
- **Other services:** `lib/integrations.js` lists them (`available: false` = shown as coming later: Gitea, GitHub, GitLab, Linear); accounts and links carry `provider`
- **Token scopes:** `read:user`, `read:repository`, `write:issue`. Encrypted (`utils/encryption.js`), never returned. No account on the board's server → 409 `forgejo_account_needed`
- **Writes:** Forgejo first, then the local row; a refusal (409, or 502 unreachable) changes nothing. No outbox. The issue is read back after each write
- **Reads:** every 60 s per link (`since` = newest `updated_at` seen, Forgejo's clock), 2 min after a failure; full pass daily (finds deleted issues); reads use the list owner's account
- **Webhook (optional):** `POST /forgejo/webhook/:linkId`, HMAC-SHA256 `X-Forgejo-Signature` over the raw body; triggers a sync, only `issue.number` is used
- **Addresses:** http(s), no loopback or cloud metadata (`NOTIENT_ALLOW_LOCAL_FEEDS=1` allows loopback), redirects not followed

## Mapping
| Issue | Card |
|---|---|
| column label | section (leftmost match; none = Uncategorized; a section without a label keeps its cards) |
| closed / open | done, in the section named Done / open. Closing leaves the column label |
| `priority/1..3` or `high/medium/low` | priority 3..1 (1 is most urgent in the repo); a repo without them leaves priority local |
| other labels | tags (an unknown tag creates a label) |
| first assignee | assignee (others on the issue are kept) |
| due date (day, UTC) | all-day due; a time of day set here stays local |
| body, comments | notes (`task_notes.external_id` = `body` or comment id) |
| deleted card | issue closed; reopening it there brings the card back |

Local only: reminders, flag, repeat, url, images, subtasks, order. A linked card cannot change list, nor another card move onto a linked board.

## People
- Each Forgejo user met is a `users` row with `kind='forgejo'` (a stand-in: no sign-in, no sharing, no notifications) with their Forgejo avatar, mapped in `forgejo_users`
- `forgejo_people`: who can be assigned on a board; `members` gives role `collaborator` or `bot`
- `is_bot` is the owner's choice (Forgejo's API does not say); guessed from the login at first
- When a person connects their own account, their stand-in's cards and notes become theirs and it is deleted

## API (all need auth except the webhook)
| Route | |
|---|---|
| `GET /forgejo/integrations` | `{providers[{id, name, available}], accounts[]}`: what Settings ▸ Integrations shows |
| `GET /forgejo/accounts`, `POST {baseUrl, token}`, `DELETE /:id` | own accounts, one per server |
| `GET /forgejo/accounts/:id/repos`, `GET …/repos/:owner/:repo` | choices; labels (column order suggested) and people |
| `GET /forgejo/links/:listId` | `{link}` or `{link: null}`; `webhook {url, secret}` for the owner |
| `POST /forgejo/links {listId?, accountId, owner, repo, labelIds[], people[{login, isBot}]}` | owner; makes sections, board view, Done; without `listId` a new list named after the repo |
| `DELETE /forgejo/links/:listId` | cards stay; linking again adopts them by issue url |
| `POST /forgejo/links/:listId/sync` | now |
| `GET/PUT /forgejo/links/:listId/people` | owner |

## Critical Issues
- Forgejo does not bump an issue when a comment is edited (read from `/issues/comments?since`) or deleted (webhook, the issue's next change, or the daily pass)
- Its times are whole seconds: comments of an issue changed under 2 s ago are read again next time

## Tests
`server/tests/forgejo.test.js` runs on a stand-in API; on a real server with `FORGEJO_TEST_URL`, `FORGEJO_TEST_MIKE`, `FORGEJO_TEST_DANA`, `FORGEJO_TEST_ADMIN`.

## Related: [../collaboration.md](../collaboration.md), [calendar-sync.md](calendar-sync.md)
