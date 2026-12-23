# AI Agents

**Status:** ✅ Server and app | an AI agent is a member of the boards its owner ticks, connected over MCP with its own key

## Overview
A person makes an agent in Settings ▸ Integrations ▸ AI agents, pastes one block into the agent's app, and assigns it tasks. The agent asks Notient for its tasks; Notient never starts an agent.

## Key Details
- **Files:** `server/src/agents/mcp.js` (`POST /mcp`), `agents/taskTools.js` (the tools), `agents/setup.js` (what to paste per app), `db/agents.js`, `routes/agents.js`; app: `AgentsCard` in `app/app.contract`, `loadAgents` … in `app/data/sources.ts`
- **Agent:** a `users` row of kind `agent` (no sign-in possible) + `agents` row (`owner_id, app, key_hash, seen_at, seen_as, removed_at`; migration 44). Member of a board through `task_list_shares` (edit); role `bot` in `members`; left out of the board's share list
- **Key:** `ntag_…`, stored as SHA-256 only, in the answer once. New key = old one stops at once
- **Reach:** its boards and nothing else: tools are calls to the server's own API as the agent (JWT for it, header `x-notient-inner` skips the rate limit). No tool deletes
- **Taken off a board / removed:** leaves its tasks; its comments keep its name
- **Repo boards:** the agent stays on the card, never on the issue. Its moves go to the repo as the board's owner; its comments stay in Notient (`lib/forgejoSync.js`)
- **Apps:** claude, claude-code, codex, zcode, other. Claude's desktop app gets `npx mcp-remote` (its file starts programs only; `--allow-http` on a plain http address)
- **Address:** `PUBLIC_URL` + `/mcp`

## API/Interfaces
| Call | Body | Answer |
|---|---|---|
| `GET /agents` | | `{url, agents: [{id, name, app, color, listIds, hasKey, seenAt, seenAs}]}` |
| `POST /agents` | `{name, app, listIds}` (own boards) | `{url, agent, key, setup: {steps[], block, ask, again}}` |
| `PATCH /agents/:id` | `{name?, listIds?}` | `{agent}` |
| `POST /agents/:id/key` | | as `POST /agents` |
| `DELETE /agents/:id` | | `{ok}` |
| `POST /mcp` | JSON-RPC, `Authorization: Bearer ntag_…` | Streamable HTTP without sessions; 401 bad key, 403 with an `Origin`, 405 other methods |

- **Tools:** my_work, get_task, move_task, add_task_comment, … Same file in the MCP container: `mcp/taskTools.js` must equal `server/src/agents/taskTools.js` (a test compares them)
- **Live:** the agent's first call sends the owner `{type: "changed", kind: "agents"}`: "Waiting…" turns to "connected"
- **"Hand to an AI agent…"** (assign menus, own boards): opens the card for that task; it is assigned once the agent is on the board

## Related: [mcp.md](mcp.md) (the older way: a whole Notient account for Claude), [forgejo.md](forgejo.md)
