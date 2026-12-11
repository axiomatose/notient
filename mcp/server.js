/**
 * Component: Notient MCP tools (shared by the stdio and HTTP servers)
 * Documentation: documentation/backend/services/mcp.md
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { VaultGate, isVault, rawPathAllowed, RAW_PREFIXES } from "./lib.js";


/** interactive: the client can answer elicitation prompts. Otherwise vault notes need a server-side pre-approval in `gate`. */
export function buildServer(client, gate, { interactive = true } = {}) {
  const server = new McpServer({ name: "notient", version: "0.1.0" });
  const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "invalid id");
  const out = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
  const fail = (message) => ({ isError: true, content: [{ type: "text", text: message }] });
  const tool = (name, description, shape, handler) =>
    server.registerTool(name, { description, inputSchema: shape }, async (args) => {
      try {
        return await handler(args);
      } catch (e) {
        return fail(e.message);
      }
    });

  /** Asks the person (MCP elicitation) before a vault note is read or edited. Returns true when allowed. */
  async function approveVault(note, mode) {
    if (gate.allows(note.id, mode)) return true;
    if (!interactive) return false; // cannot ask: only notes pre-approved in NOTIENT_VAULT_ALLOW are reachable
    let result;
    try {
      result = await server.server.elicitInput({
        message: `Claude wants to ${mode === "edit" ? "READ AND EDIT" : "READ"} the vault note "${note.title}". Vault notes hold secrets.`,
        requestedSchema: {
          type: "object",
          properties: {
            decision: {
              type: "string",
              title: "Allow?",
              enum: ["this note", "all vault notes this session", "deny"],
              default: "deny",
            },
          },
          required: ["decision"],
        },
      });
    } catch {
      throw new Error(`"${note.title}" is a vault note and this client cannot ask you to approve it, so access was refused.`);
    }
    if (result.action !== "accept" || !result.content || result.content.decision === "deny") return false;
    gate.grant(note.id, mode, result.content.decision.startsWith("all"));
    return true;
  }

  const slim = (n) => ({ id: n.id, title: n.title, folder: n.folder ?? null, tags: n.tags ?? [], isPinned: !!n.isPinned, updatedAt: n.updatedAt, vault: isVault(n) || undefined });

  // ---- notes ----
  tool("list_notes", "List notes (titles, folders, tags; no bodies). Includes notes shared with the Claude account.", { folder: z.string().optional(), tag: z.string().optional() }, async ({ folder, tag }) => {
    const { notes } = await client.request("GET", "/notes");
    const norm = (f) => String(f ?? "");
    return out(notes.filter((n) => (!folder || norm(n.folder) === folder || norm(n.folder).startsWith(`${folder}/`)) && (!tag || n.tags?.includes(tag))).map(slim));
  });

  tool("get_note", "Read one note (Markdown body). A vault note prompts the person for read access first.", { id }, async ({ id }) => {
    const { note } = await client.request("GET", `/notes/${encodeURIComponent(id)}`);
    if (isVault(note) && !(await approveVault(note, "read"))) return out(gate.redact(note));
    return out(note);
  });

  tool("create_note", "Create a note. Tagging it `vault` makes it a vault note (code blocks hidden in the app).", { title: z.string().min(1), bodyMarkdown: z.string().optional(), folder: z.string().nullable().optional(), tags: z.array(z.string()).optional(), isPinned: z.boolean().optional() }, async (a) => out(await client.request("POST", "/notes", { body: a })));

  tool("update_note", "Edit a note: title, bodyMarkdown, folder, tags, isPinned. A vault note (or removing the `vault` tag) prompts the person for edit access first.", { id, title: z.string().optional(), bodyMarkdown: z.string().optional(), folder: z.string().nullable().optional(), tags: z.array(z.string()).optional(), isPinned: z.boolean().optional() }, async ({ id, ...patch }) => {
    const { note } = await client.request("GET", `/notes/${encodeURIComponent(id)}`);
    if (isVault(note) && !(await approveVault(note, "edit"))) return fail("Edit access to this vault note was not granted.");
    return out(gate.redact((await client.request("PATCH", `/notes/${encodeURIComponent(id)}`, { body: patch })).note));
  });

  tool("append_to_note", "Append Markdown to the end of a note. Vault notes prompt for edit access.", { id, markdown: z.string().min(1) }, async ({ id, markdown }) => {
    const { note } = await client.request("GET", `/notes/${encodeURIComponent(id)}`);
    if (isVault(note) && !(await approveVault(note, "edit"))) return fail("Edit access to this vault note was not granted.");
    const bodyMarkdown = `${note.bodyMarkdown ?? ""}${note.bodyMarkdown?.endsWith("\n") ? "" : "\n"}${markdown}`;
    return out(gate.redact((await client.request("PATCH", `/notes/${encodeURIComponent(id)}`, { body: { bodyMarkdown } })).note));
  });

  tool("trash_note", "Move a note to the trash (reversible with restore_note). Vault notes prompt for edit access.", { id }, async ({ id }) => {
    const { note } = await client.request("GET", `/notes/${encodeURIComponent(id)}`);
    if (isVault(note) && !(await approveVault(note, "edit"))) return fail("Edit access to this vault note was not granted.");
    return out(gate.redact((await client.request("PATCH", `/notes/${encodeURIComponent(id)}`, { body: { deletedAt: Date.now() } })).note));
  });

  tool("restore_note", "Restore a trashed note.", { id }, async ({ id }) => {
    const { notes } = await client.request("GET", "/notes", { query: { includeDeleted: "true" } });
    const note = notes.find((n) => n.id === id);
    if (!note) return fail("Note not found.");
    if (isVault(note) && !(await approveVault(note, "edit"))) return fail("Edit access to this vault note was not granted.");
    return out(gate.redact((await client.request("PATCH", `/notes/${encodeURIComponent(id)}`, { body: { deletedAt: null } })).note));
  });

  tool("search", "Search notes, tasks and events. Vault notes match on title and tags only.", { q: z.string().min(1).max(100), limit: z.number().int().min(1).max(25).optional() }, async ({ q, limit }) => out(await client.request("GET", "/search", { query: { q, limit } })));

  // ---- tasks ----
  tool("list_task_lists", "List task lists and their folders.", {}, async () => out({ lists: await client.request("GET", "/task-lists"), folders: await client.request("GET", "/tasklist-folders") }));
  tool("get_board", "Read a task list as a board (sections and tasks).", { listId: id }, async ({ listId }) => out(await client.request("GET", "/tasks/board", { query: { listId } })));
  tool("list_tasks", "List tasks. Optional query filters are passed to GET /tasks (e.g. listId).", { query: z.record(z.string()).optional() }, async ({ query }) => out(await client.request("GET", "/tasks", { query })));
  tool("create_task", "Create a task. `fields` is the POST /tasks body (title, listId, sectionId, dueAt, notes, ...).", { fields: z.record(z.any()) }, async ({ fields }) => out(await client.request("POST", "/tasks", { body: fields })));
  tool("update_task", "Update a task. `fields` is the PATCH /tasks/:id body (title, isDone, sectionId, dueAt, ...).", { id, fields: z.record(z.any()) }, async ({ id, fields }) => out(await client.request("PATCH", `/tasks/${encodeURIComponent(id)}`, { body: fields })));
  tool("get_task_comments", "Read a task's comment thread.", { id }, async ({ id }) => out(await client.request("GET", `/tasks/${encodeURIComponent(id)}/notes`)));
  tool("add_task_comment", "Post a comment in a task's thread.", { id, body: z.string().min(1) }, async ({ id, body }) => out(await client.request("POST", `/tasks/${encodeURIComponent(id)}/notes`, { body: { body } })));

  // ---- everything else ----
  tool("api", `Call any other Notient REST endpoint as the Claude account. Allowed path prefixes: ${RAW_PREFIXES.join(", ")}. Notes, sync, export and sharing links are not reachable here; use the note tools.`, { method: z.enum(["GET", "POST", "PATCH", "PUT", "DELETE"]), path: z.string(), query: z.record(z.string()).optional(), body: z.any().optional() }, async ({ method, path, query, body }) => {
    if (!rawPathAllowed(path)) return fail(`Path not allowed. Use one of: ${RAW_PREFIXES.join(", ")}`);
    return out(await client.request(method, path, { query, body }));
  });
  return server;
}
