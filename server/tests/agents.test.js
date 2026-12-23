import { readFileSync } from "node:fs";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";
import { startFakeForgejo } from "./helpers/fakeForgejo.js";

process.env.NOTIENT_ALLOW_LOCAL_FEEDS = "1";

describe("AI agents", () => {
  let context, agent, me, other, board;

  async function signUp(tag) {
    const res = await agent.post("/auth/register").send({ email: `${tag}-${nanoid(6)}@example.com`.toLowerCase(), password: "Passw0rd!23", name: tag });
    return { id: res.body.user.id, auth: { Authorization: `Bearer ${res.body.token}` } };
  }
  const send = (who, method, path, body) => agent[method](path).set(who.auth).send(body);
  const make = async (listIds = [board], name = "Robo") => (await send(me, "post", "/agents", { name, app: "zcode", listIds })).body;
  const rpc = (key, method, params, id = 1) => agent.post("/mcp").set({ Authorization: `Bearer ${key}`, Accept: "application/json, text/event-stream" }).send({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params });
  async function call(key, name, args = {}) {
    const { result } = (await rpc(key, "tools/call", { name, arguments: args })).body;
    const text = result.content[0].text;
    let data = null;
    try {
      data = JSON.parse(text);
    } catch { /* words */ }
    return { text, data, isError: result.isError === true };
  }

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
    [me, other] = [await signUp("Me"), await signUp("Other")];
    board = (await send(me, "post", "/task-lists", { name: "Work" })).body.list.id;
    for (const name of ["In Progress", "Review", "Done"]) await send(me, "post", "/task-sections", { listId: board, name });
  });
  afterEach(() => context.cleanup());

  it("is made with a key that is shown once, and is a member of the boards that were ticked", async () => {
    const made = await make();
    expect(made.key).toMatch(/^ntag_.{40,}$/);
    expect(made.url).toMatch(/\/mcp$/);
    expect(made.agent).toMatchObject({ name: "Robo", app: "zcode", listIds: [board], hasKey: true, seenAt: null });
    const listed = await send(me, "get", "/agents");
    expect(listed.body.agents).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(made.key);
    expect(JSON.stringify(context.db.prepare("SELECT * FROM agents").all())).not.toContain(made.key);
    const { members } = (await agent.get("/tasks/board").query({ listId: board }).set(me.auth)).body;
    expect(members.find((m) => m.id === made.agent.id)).toMatchObject({ displayName: "Robo", role: "bot" });
    expect((await send(me, "get", `/task-list-shares/list/${board}`)).body.shares).toEqual([]);
  });

  it("comes with what to paste into the app it is for", async () => {
    const setups = {};
    for (const app of ["claude", "claude-code", "codex", "zcode", "other"]) {
      const { setup, key, url } = (await send(me, "post", "/agents", { name: app, app, listIds: [] })).body;
      expect(setup.steps.length).toBeGreaterThan(1);
      expect(setup.block).toContain(`Bearer ${key}`);
      expect(setup.block).toContain(url);
      setups[app] = setup.block;
    }
    expect(JSON.parse(setups.claude).mcpServers.notient.args).toContain("--allow-http"); // the tests' address is plain http
    expect(JSON.parse(setups.zcode).mcpServers.notient).toMatchObject({ type: "http" });
    expect(setups.codex).toMatch(/^\[mcp_servers\.notient\]\nurl = "/);
    const { agent: robo, key } = await make();
    const again = (await send(me, "post", `/agents/${robo.id}/key`)).body;
    expect(again.setup.block).toContain(again.key);
    expect(again.setup.block).not.toContain(key);
  });

  it("does its work over MCP under its own name", async () => {
    const { agent: robo, key } = await make();
    const task = (await send(me, "post", "/tasks", { listId: board, title: "Fix the gate", notes: "It squeaks", assigneeIds: [robo.id] })).body.task;
    const hello = (await rpc(key, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ZCode", version: "4" } })).body.result;
    expect(hello.protocolVersion).toBe("2025-06-18");
    expect(hello.instructions).toContain("Robo");
    expect((await rpc(key, "notifications/initialized", undefined, null)).status).toBe(202);
    expect((await rpc(key, "tools/list")).body.result.tools.map((t) => t.name)).toContain("my_work");
    const work = await call(key, "my_work");
    expect(work.data.map((t) => [t.title, t.list])).toEqual([["Fix the gate", "Work"]]);
    const seen = await call(key, "get_task", { listId: board, id: task.id });
    expect(seen.data.comments.map((c) => c.text)).toEqual(["It squeaks"]);
    expect((await call(key, "move_task", { listId: board, id: task.id, column: "in progress" })).data.column).toBe("In Progress");
    await call(key, "add_task_comment", { id: task.id, body: "Oiled it" });
    await call(key, "move_task", { listId: board, id: task.id, column: "Done" });
    expect((await call(key, "my_work")).text).toBe("Nothing is assigned to you.");
    const { notes } = (await send(me, "get", `/tasks/${task.id}/notes`)).body;
    expect(notes.at(-1)).toMatchObject({ body: "Oiled it", author: { name: "Robo" } });
    const [row] = (await send(me, "get", "/agents")).body.agents;
    expect(row.seenAs).toBe("ZCode");
    expect(row.seenAt).toBeGreaterThan(0);
  });

  it("sees and changes nothing but its boards, and deletes nothing", async () => {
    const { key } = await make();
    const secret = (await send(me, "post", "/task-lists", { name: "Secret" })).body.list.id;
    const hidden = (await send(me, "post", "/tasks", { listId: secret, title: "Hidden" })).body.task.id;
    const shown = (await send(me, "post", "/tasks", { listId: board, title: "Shown" })).body.task.id;
    expect((await call(key, "list_task_lists")).data.map((l) => l.name)).toEqual(["Work"]);
    for (const [name, args] of [["get_board", { listId: secret }], ["get_task", { listId: secret, id: hidden }], ["add_task_comment", { id: hidden, body: "x" }], ["update_task", { id: hidden, fields: { title: "x" } }], ["update_task", { id: shown, fields: { deletedAt: 1 } }], ["get_board", { listId: "../agents" }], ["get_board", {}]]) {
      expect((await call(key, name, args)).isError, name).toBe(true);
    }
    expect((await rpc(key, "tools/call", { name: "nope" })).body.error.code).toBe(-32602);
    // The key opens this door only.
    expect((await agent.get("/tasks").set({ Authorization: `Bearer ${key}` })).status).toBe(401);
  });

  it("refuses other keys, web pages and other people", async () => {
    const { agent: robo, key } = await make();
    expect((await rpc("ntag_wrong", "ping")).status).toBe(401);
    expect((await rpc(me.auth.Authorization.slice(7), "ping")).status).toBe(401);
    expect((await rpc(key, "ping").set("Origin", "http://localhost")).status).toBe(403);
    expect((await agent.get("/mcp").set({ Authorization: `Bearer ${key}` })).status).toBe(405);
    for (const [method, path, body] of [["patch", `/agents/${robo.id}`, { name: "x" }], ["post", `/agents/${robo.id}/key`], ["delete", `/agents/${robo.id}`]]) expect((await send(other, method, path, body)).status).toBe(404);
    expect((await send(other, "post", "/agents", { name: "Spy", app: "other", listIds: [board] })).status).toBe(404);
    expect((await send(other, "get", "/agents")).body.agents).toEqual([]);
    expect((await agent.post("/auth/login").send({ email: `${robo.id}@agent.invalid`.toLowerCase(), password: "Passw0rd!23" })).status).toBe(401);
  });

  it("gets a new key, other boards, and goes", async () => {
    const { agent: robo, key } = await make();
    const second = (await send(me, "post", "/task-lists", { name: "Second" })).body.list.id;
    const task = (await send(me, "post", "/tasks", { listId: board, title: "T", assigneeIds: [me.id, robo.id] })).body.task;
    const again = (await send(me, "post", `/agents/${robo.id}/key`)).body.key;
    expect((await rpc(key, "ping")).status).toBe(401);
    expect((await rpc(again, "ping")).status).toBe(200);
    const people = async () => (await agent.get("/tasks/board").query({ listId: board }).set(me.auth)).body.tasks.find((t) => t.id === task.id).assigneeIds;
    expect((await send(me, "patch", `/agents/${robo.id}`, { name: "Robo 2", listIds: [second] })).body.agent).toMatchObject({ name: "Robo 2", listIds: [second] });
    expect(await people()).toEqual([me.id]);
    await send(me, "delete", `/agents/${robo.id}`);
    expect((await rpc(again, "ping")).status).toBe(401);
    expect((await send(me, "get", "/agents")).body.agents).toEqual([]);
  });

  it("works on a repo's board without the repo knowing it", async () => {
    const forge = await startFakeForgejo();
    try {
      const api = async (method, path, body) => (await fetch(`${forge.url}/api/v1${path}`, { method, headers: { authorization: `token ${forge.admin}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })).json();
      await api("POST", "/user/repos", { name: "gate" });
      const labels = {};
      for (const name of ["status/planned", "status/in-progress"]) labels[name] = (await api("POST", "/repos/mike/gate/labels", { name, color: "#0e8a16", exclusive: true })).id;
      await api("POST", "/repos/mike/gate/issues", { title: "One", labels: [labels["status/planned"]] });
      const account = (await send(me, "post", "/forgejo/accounts", { baseUrl: forge.url, token: forge.token("mike") })).body.account;
      expect((await send(me, "post", "/forgejo/links", { listId: board, accountId: account.id, owner: "mike", repo: "gate", labelIds: Object.values(labels), people: [] })).status).toBe(201);
      const sync = () => send(me, "post", `/forgejo/links/${board}/sync`);
      await sync();
      const { agent: robo, key } = await make();
      const card = async () => (await agent.get("/tasks/board").query({ listId: board }).set(me.auth)).body.tasks.find((t) => t.title === "One");
      expect((await send(me, "patch", `/tasks/${(await card()).id}`, { assigneeIds: [robo.id] })).status).toBe(200);
      expect((await api("GET", "/repos/mike/gate/issues/1")).assignees ?? []).toEqual([]);
      await api("PATCH", "/repos/mike/gate/issues/1", { body: "More" });
      await sync();
      expect((await card()).assigneeIds).toEqual([robo.id]);
      const [work] = (await call(key, "my_work")).data;
      expect(work.issue.number).toBe(1);
      const moved = await call(key, "move_task", { listId: board, id: work.id, column: "In Progress" });
      expect(moved.isError).toBe(false);
      expect((await api("GET", "/repos/mike/gate/issues/1")).labels.map((l) => l.name)).toEqual(["status/in-progress"]);
      expect((await call(key, "add_task_comment", { id: work.id, body: "Started" })).isError).toBe(false);
      expect((await api("GET", "/repos/mike/gate/issues/1/comments")).length).toBe(0);
      await sync();
      expect((await send(me, "get", `/tasks/${work.id}/notes`)).body.notes.at(-1).body).toBe("Started");
    } finally {
      forge.stop();
    }
  });

  it("has the same tools in both servers", () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../../mcp/taskTools.js")).toBe(read("../src/agents/taskTools.js"));
  });
});
