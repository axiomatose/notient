# Notient MCP Server

**Status:** ✅ Implemented (stdio + HTTP/OAuth) | `mcp/` | signs in as the Claude account

## Overview
MCP server over the REST API. Acts as the Claude account (`NOTIENT_URL`, `NOTIENT_EMAIL`, `NOTIENT_PASSWORD` from env or `~/.config/notient-claude/credentials.env`; override path with `NOTIENT_CREDENTIALS`). Sees only what that account owns or has been shared (edit shares for full edit).

## Key Details
- **Run:** `node mcp/index.js` (stdio). Client config: `{"command":"node","args":["/abs/path/mcp/index.js"]}`
- **Login:** `POST /auth/login` with device `Claude MCP`; re-login on 401
- **Notes tools:** list_notes, get_note, create_note, update_note, append_to_note, trash_note, restore_note, search
- **Task tools:** my_work (`GET /tasks/mine`: open tasks assigned to the account, any visible board), get_task (task, comments, columns, people, issue history), move_task (column by name; Done also finishes), due_tasks, archive_task, list_task_lists (own and shared), get_board, list_tasks (`listId`), create_task, update_task, get_task_comments, add_task_comment
- **Use it:** share a board with the account (edit), assign it a task, then ask it to do its Notient tasks
- **api:** raw REST for `/task-lists /task-sections /tasks /task-notifications /task-shares /task-list-shares /task-attachments /tasklist-folders /calendars /notifications /note-folders /profile`. Notes, sync, export, shares and links are blocked (vault text would bypass the gate)
- **Vault gate:** note tagged `vault`. Body hidden (`bodyHidden`) until the person approves via MCP elicitation: `this note` / `all vault notes this session` / `deny`. Read and edit are asked separately (edit includes read). Removing the tag or trashing counts as edit. Grants live in memory for the session. A client without elicitation support gets a refusal.
- **HTTP (`mcp/http.js`, Docker: `mcp/Dockerfile`):** Streamable HTTP at `POST /mcp`, stateless, port 8799. OAuth 2.1 (authorization code + PKCE, dynamic client registration, refresh rotation) via the SDK router; metadata at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp`.
- **Approval page:** `/authorize` shows a page; issuing a code needs `MCP_APPROVAL_PASSPHRASE` (>= 16 chars, 5 wrong tries per 15 min lock it). Tokens stored hashed in `$MCP_DATA_DIR/oauth.json` (access 1h, refresh 30d, codes 10 min, single use).
- **HTTP env:** `MCP_PUBLIC_URL` (https), `MCP_APPROVAL_PASSPHRASE`, `MCP_DATA_DIR`, `PORT`, `MCP_TRUST_PROXY` (default 1), `MCP_ALLOWED_ORIGINS` (browser Origins allowed; default none), `NOTIENT_URL/EMAIL/PASSWORD`
- **Vaults over HTTP:** no prompts possible. Vault notes stay hidden unless pre-approved: `NOTIENT_VAULT_ALLOW="noteId:read,noteId:edit"` (also honored by stdio)
- **Image:** `.github/workflows/docker.yml` job `mcp-image` publishes `ghcr.io/axiomatose/notient-mcp` (run the "Docker image" workflow); compose uses it. CI job `mcp` runs `npm test`
- **Tests:** `npm test`; HTTP flow covered in `http.test.js`. stdio end-to-end needs a scratch server
- **Task tools** live in `mcp/taskTools.js`, a copy of `server/src/agents/taskTools.js`

## Related: [agents.md](agents.md) (agents with their own key, no container), [auth.md](auth.md), [../../frontend/pages/notes/rich-text.md](../../frontend/pages/notes/rich-text.md)
