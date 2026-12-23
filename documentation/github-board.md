# GitHub issues as a Notient board

**Status:** ✅ Built on branch `feat/github-boards`, how it works: `backend/services/forgejo.md` there. The research below stands. First built on `backend/services/forgejo.md` (branch `main`)

## Overview
Feasible with the design used for Forgejo: act as the person, write to GitHub first, poll every minute, webhook optional.

## Same as Forgejo
Issues, labels, assignees, comments (including repo-wide `comments?since=`), `issues?since=`, close/reopen; pull requests come mixed in and carry `pull_request`.

## Different
| Topic | GitHub |
|---|---|
| Columns | Built-in **issue status** (public preview since 2026-11-23): `Draft, Backlog, Todo, In progress, In review, Done, Not planned, Duplicate`. Read as `issue.status.name`, written with `PATCH {status}`. Seen on a personal repo's issue. The set is fixed, so labels must stay possible: a column is a status **or** a label |
| Status automations | Assigning a person sets Todo; linking a PR sets In progress / In review |
| Exclusive labels | None. `labelsAfter` already removes the other column labels |
| Priority, due date | Issue fields: Priority (Urgent/High/Medium/Low), Target date. Written with `issue_field_values`; ids from `/orgs/{org}/issue-fields` or `/user/issue-fields`. Personal-repo support to be confirmed |
| Bots | `user.type` is `Bot` for apps; a machine account is `User`, so the checkbox stays |
| Permissions | Without push access, labels, assignees and fields are **silently dropped**: compare after the read-back and report |
| Limits | 5,000 requests/h per person; `304` answers to `If-None-Match` are free (checked). Writes: at most 80/min, 500/h, about 1 s apart |
| Webhook | `X-Hub-Signature-256: sha256=<hex>` |
| Token | Fine-grained, Issues read/write (metadata read comes with it). Only for own repos and organizations one belongs to; otherwise a classic token |
| Images | No API to upload issue images |

## Work
1. Take the shared parts of `forgejoSync.js` out from behind a provider (client, columns, people, priority/due), Forgejo tests unchanged
2. GitHub client with ETag cache, write spacing, retry-after
3. Columns as `{kind: status|label}`; setup sheet offers statuses first
4. Stand-in API tests, then a private scratch repo on github.com

## Tested on github.com
Editing a comment does not change the issue's `updated_at`, deleting one does; status changes show in `since`; reopening sets Backlog; statuses work on a personal repo, which has no issue fields until they are turned on.

## Sources
[Issue statuses](https://github.blog/changelog/2026-11-23-issue-statuses-and-repository-boards-are-in-public-preview/), [issues API](https://docs.github.com/en/rest/issues/issues), [rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [issue fields](https://github.blog/changelog/2026-07-02-issue-fields-are-now-generally-available), [token limits](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
