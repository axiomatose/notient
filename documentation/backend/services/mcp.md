# Notient MCP Server

**Status:** ✅ Implemented (stdio) | `mcp/` | signs in as the Claude account

## Overview
MCP server over the REST API. Acts as the Claude account (`NOTIENT_URL`, `NOTIENT_EMAIL`, `NOTIENT_PASSWORD` from env or `~/.config/notient-claude/credentials.env`; override path with `NOTIENT_CREDENTIALS`). Sees only what that account owns or has been shared (edit shares for full edit).

## Key Details
- **Run:** `node mcp/index.js` (stdio). Client config: `{"command":"node","args":["/abs/path/mcp/index.js"]}`
- **Login:** `POST /auth/login` with device `Claude MCP`; re-login on 401
- **Notes tools:** list_notes, get_note, create_note, update_note, append_to_note, trash_note, restore_note, search
- **Task tools:** list_task_lists, get_board, list_tasks, create_task, update_task, get_task_comments, add_task_comment
- **api:** raw REST for `/task-lists /task-sections /tasks /task-notifications /task-shares /task-list-shares /task-attachments /tasklist-folders /calendars /notifications /note-folders /profile`. Notes, sync, export, shares and links are blocked (vault text would bypass the gate)
- **Vault gate:** note tagged `vault`. Body hidden (`bodyHidden`) until the person approves via MCP elicitation: `this note` / `all vault notes this session` / `deny`. Read and edit are asked separately (edit includes read). Removing the tag or trashing counts as edit. Grants live in memory for the session. A client without elicitation support gets a refusal.
- **Tests:** `cd mcp && npm test` (unit); end-to-end needs a scratch server

## Related: [auth.md](auth.md), [../../frontend/pages/notes/rich-text.md](../../frontend/pages/notes/rich-text.md)
