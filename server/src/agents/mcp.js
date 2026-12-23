/**
 * Component: MCP address for AI agents (POST /mcp)
 * Documentation: documentation/backend/services/agents.md
 *
 * Streamable HTTP without sessions, one JSON answer per request, signed in with an agent's key. Each tool is a call to this
 * server's own API as the agent, so what it may see and do is decided where it is for everyone else.
 */
import { randomBytes } from "node:crypto";
import { signAuthToken } from "../utils/jwt.js";
import { KEY_PREFIX } from "../db/agents.js";
import { taskTools } from "./taskTools.js";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const INSTRUCTIONS =
  "Notient holds the tasks of the person you work for. When asked to do your Notient tasks, or to check Notient: call my_work, read the first task with get_task, move it to an In Progress column if there is one, do it, then say what you did with add_task_comment and move it to Review, or to Done if there is no Review. If something is unclear, ask in a comment and leave the task where it is.";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KINDS = {
  id: { schema: { type: "string", pattern: ID.source }, ok: (v) => typeof v === "string" && ID.test(v) },
  text: { schema: { type: "string", minLength: 1 }, ok: (v) => typeof v === "string" && v.trim() !== "" && v.length <= 100_000 },
  time: { schema: { type: "string", format: "date-time" }, ok: (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) },
  bool: { schema: { type: "boolean" }, ok: (v) => typeof v === "boolean" },
  fields: { schema: { type: "object" }, ok: (v) => typeof v === "object" && v !== null && !Array.isArray(v) },
};
const parts = (kind) => [KINDS[kind.replace("?", "")], kind.endsWith("?")];
const listed = taskTools.map((t) => ({
  name: t.name,
  description: t.description,
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(Object.entries(t.input).map(([k, kind]) => [k, parts(kind)[0].schema])),
    required: Object.keys(t.input).filter((k) => !parts(t.input[k])[1]),
    additionalProperties: false,
  },
}));

export function createAgentMcp({ repos, config, liveHub = null }) {
  // Requests from here to here count as the agent's, not as this machine's: see `skip` of the API's rate limit.
  const inner = randomBytes(24).toString("hex");

  function apiAs(agent, port) {
    const token = signAuthToken({ userId: agent.id, deviceId: agent.deviceId }, config);
    return async (method, path, { query, body } = {}) => {
      const url = new URL(`http://127.0.0.1:${port}${path}`);
      for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
      const res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, "x-notient-inner": inner, ...(body ? { "content-type": "application/json" } : {}) },
        body: body && JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message ?? data.error ?? `The server answered ${res.status}.`);
      return data;
    };
  }

  async function callTool(agent, port, params) {
    const tool = taskTools.find((t) => t.name === params?.name);
    if (!tool) return null;
    const given = params.arguments ?? {};
    const say = (text, isError = false) => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });
    for (const [key, kind] of Object.entries(tool.input)) {
      const [rule, optional] = parts(kind);
      if (given[key] === undefined ? !optional : !rule.ok(given[key])) return say(`${key} is ${given[key] === undefined ? "missing" : "not valid"}.`, true);
    }
    try {
      const result = await tool.run(apiAs(agent, port), Object.fromEntries(Object.keys(tool.input).filter((k) => given[k] !== undefined).map((k) => [k, given[k]])));
      return say(typeof result === "string" ? result : JSON.stringify(result, null, 1));
    } catch (error) {
      return say(error.message, true);
    }
  }

  async function handle(req, res) {
    res.set("Cache-Control", "no-store");
    // Agents send no Origin; a web page would, and has no business here.
    if (req.headers.origin) return res.status(403).json({ error: "origin_not_allowed" });
    const key = /^bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const agent = key.startsWith(KEY_PREFIX) ? repos.agents.byKey(key) : null;
    if (!agent) return res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "invalid_key", message: "That is not the key of an agent. Make a new one in Notient: Settings, Integrations, AI agents." });
    const message = req.body;
    const bad = (code, text, id = null) => res.status(code === -32601 || code === -32602 ? 200 : 400).json({ jsonrpc: "2.0", id, error: { code, message: text } });
    if (typeof message !== "object" || message === null || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return bad(-32600, "Not a JSON-RPC request");
    const { id, method, params } = message;
    const client = method === "initialize" && typeof params?.clientInfo?.name === "string" ? params.clientInfo.name.slice(0, 60) : null;
    repos.agents.seen(agent.id, client);
    // Its owner may be looking at "Waiting for it to connect".
    if (!agent.seenAt) liveHub?.send([agent.ownerId], { type: "changed", kind: "agents", by: agent.id });
    if (id === undefined) return res.status(202).end(); // a notification
    const answer = (result) => res.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") {
      return answer({
        protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "notient", title: "Notient", version: "1" },
        instructions: `You are "${agent.name}" in Notient. ${INSTRUCTIONS}`,
      });
    }
    if (method === "ping") return answer({});
    if (method === "tools/list") return answer({ tools: listed });
    if (method === "tools/call") {
      const result = await callTool(agent, req.socket.localPort, params);
      return result ? answer(result) : bad(-32602, "No such tool", id);
    }
    return bad(-32601, "Method not found", id);
  }

  return { handle: (req, res, next) => handle(req, res).catch(next), isInner: (req) => req.headers["x-notient-inner"] === inner };
}
