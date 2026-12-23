import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";

describe("archive and due", () => {
  let context, agent, me, dana;
  const HOUR = 3600e3;

  async function signUp(tag) {
    const email = `${tag}-${nanoid(6)}@example.com`.toLowerCase();
    const res = await agent.post("/auth/register").send({ email, password: "Passw0rd!23", name: tag });
    return { id: res.body.user.id, email, auth: { Authorization: `Bearer ${res.body.token}` } };
  }
  const get = async (who, path, query = {}) => (await agent.get(path).query(query).set(who.auth)).body;
  const post = (who, path, body = {}) => agent.post(path).set(who.auth).send(body);
  const list = async (who, name) => (await post(who, "/task-lists", { name })).body.list.id;
  const task = async (who, listId, title, more = {}) => (await post(who, "/tasks", { listId, title, ...more })).body.task.id;
  const share = (listId, permission) => post(me, "/task-list-shares", { listId, sharedWithUserEmail: dana.email, permission });
  const titles = (rows) => rows.map((t) => t.title ?? t.name).sort();
  const due = async (who, before = Date.now() + 24 * HOUR) => (await get(who, "/tasks/due", { before })).tasks;

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
    me = await signUp("Me");
    dana = await signUp("Dana");
  });
  afterEach(() => context.cleanup());

  it("puts a task away from every list and brings it back", async () => {
    const chores = await list(me, "Chores");
    const id = await task(me, chores, "Sweep zebra", { dueAt: Date.now() + HOUR });
    await task(me, chores, "Stay");
    expect((await post(me, `/tasks/${id}/archive`, { archived: true })).status).toBe(200);
    expect(titles((await get(me, "/tasks/board", { listId: chores })).tasks)).toEqual(["Stay"]);
    expect(titles((await get(me, "/tasks", { listId: chores })).tasks)).toEqual(["Stay"]);
    expect(titles((await get(me, "/search", { q: "zebra" })).tasks)).toEqual([]);
    expect(await due(me)).toEqual([]);
    const away = await get(me, "/tasks/archived");
    expect(away.tasks.map((t) => [t.title, t.listName])).toEqual([["Sweep zebra", "Chores"]]);
    await post(me, `/tasks/${id}/archive`, { archived: false });
    expect(titles((await get(me, "/tasks/board", { listId: chores })).tasks)).toEqual(["Stay", "Sweep zebra"]);
    expect((await get(me, "/tasks/archived")).tasks).toEqual([]);
  });

  it("puts every finished task away at once, and one opened again comes back", async () => {
    const chores = await list(me, "Chores");
    const a = await task(me, chores, "A", { isDone: true });
    await task(me, chores, "B", { isDone: true });
    await task(me, chores, "C");
    expect((await post(me, `/task-lists/${chores}/archive-done`)).body.archived).toBe(2);
    expect((await post(me, `/task-lists/${chores}/archive-done`)).body.archived).toBe(0);
    expect(titles((await get(me, "/tasks/board", { listId: chores })).tasks)).toEqual(["C"]);
    await agent.patch(`/tasks/${a}`).set(me.auth).send({ isDone: false });
    expect(titles((await get(me, "/tasks/board", { listId: chores })).tasks)).toEqual(["A", "C"]);
  });

  it("puts a list away for everyone on it, by its owner only", async () => {
    const trip = await list(me, "Trip zebra");
    await task(me, trip, "Pack", { dueAt: Date.now() + HOUR });
    await share(trip, "edit");
    expect((await post(dana, `/task-lists/${trip}/archive`, { archived: true })).status).toBe(404);
    expect((await get(dana, "/task-list-shares/shared-with-me")).lists).toHaveLength(1);
    await post(me, `/task-lists/${trip}/archive`, { archived: true });
    expect(titles((await get(me, "/task-lists")).lists)).not.toContain("Trip zebra");
    expect((await get(dana, "/task-list-shares/shared-with-me")).lists).toHaveLength(0);
    expect(titles((await get(me, "/tasks")).tasks)).not.toContain("Pack");
    expect((await get(me, "/search", { q: "zebra" })).lists).toEqual([]);
    expect([...(await due(me)), ...(await due(dana))]).toEqual([]);
    expect(titles((await get(me, "/tasks/archived")).lists)).toEqual(["Trip zebra"]);
    await post(me, `/task-lists/${trip}/archive`, { archived: false });
    expect(titles((await get(me, "/task-lists")).lists)).toContain("Trip zebra");
  });

  it("lets only people who may write put tasks away", async () => {
    const trip = await list(me, "Trip");
    const id = await task(me, trip, "Pack", { isDone: true });
    expect((await post(dana, `/tasks/${id}/archive`, { archived: true })).status).toBe(404);
    expect((await post(dana, `/task-lists/${trip}/archive-done`)).status).toBe(404);
    await share(trip, "view");
    expect((await post(dana, `/tasks/${id}/archive`, { archived: true })).status).toBe(403);
    expect((await post(dana, `/task-lists/${trip}/archive-done`)).status).toBe(403);
    expect((await get(dana, "/tasks/archived")).tasks).toEqual([]);
  });

  it("lists what is due across own and shared lists, with subtasks, soonest first", async () => {
    const now = Date.now();
    const mine = await list(me, "Mine");
    const danas = await list(dana, "Danas");
    await post(dana, "/task-list-shares", { listId: danas, sharedWithUserEmail: me.email, permission: "view" });
    const secret = await list(dana, "Secret");
    await task(dana, secret, "Not shared", { dueAt: now + HOUR });
    await task(dana, danas, "Shared", { dueAt: now + 3 * HOUR });
    await task(dana, danas, "Hers", { dueAt: now + HOUR, assigneeIds: [dana.id] });
    await task(dana, danas, "Given to me", { dueAt: now + 2 * HOUR, assigneeIds: [dana.id, me.id] });
    await task(me, mine, "Late", { dueAt: now - 48 * HOUR });
    await task(me, mine, "Next month", { dueAt: now + 700 * HOUR });
    await task(me, mine, "Finished", { dueAt: now + HOUR, isDone: true });
    const parent = await task(me, mine, "Parent");
    await task(me, mine, "Child", { parentId: parent, dueAt: now + HOUR });
    const rows = await due(me);
    expect(rows.map((t) => t.title)).toEqual(["Late", "Child", "Given to me", "Shared"]);
    expect(rows[1]).toMatchObject({ parentTitle: "Parent", listName: "Mine" });
    await post(me, `/tasks/${parent}/archive`, { archived: true });
    expect((await due(me)).map((t) => t.title)).not.toContain("Child");
    expect((await agent.get("/tasks/due").set(me.auth)).status).toBe(400);
  });

  it("lists what is assigned to someone in any board they can see, the most urgent first", async () => {
    const trip = await list(me, "Trip zebra");
    await share(trip, "edit");
    const hidden = await list(me, "Hidden");
    await task(me, trip, "Nobody's");
    await task(me, trip, "Low", { assigneeIds: [dana.id], priority: 1 });
    const high = await task(me, trip, "High", { assigneeIds: [me.id, dana.id], priority: 3 });
    await task(me, trip, "Over", { assigneeIds: [dana.id], isDone: true });
    expect((await post(me, "/tasks", { listId: hidden, title: "x", assigneeIds: [dana.id] })).status).toBe(400);
    const { tasks } = await get(dana, "/tasks/mine");
    expect(tasks.map((t) => [t.title, t.listName])).toEqual([["High", "Trip zebra"], ["Low", "Trip zebra"]]);
    expect(titles((await get(dana, "/search", { q: "zebra" })).lists)).toEqual(["Trip zebra"]);
    expect(titles((await get(dana, "/search", { q: "high" })).tasks)).toEqual(["High"]);
    await post(me, `/tasks/${high}/archive`, { archived: true });
    expect(titles((await get(dana, "/tasks/mine")).tasks)).toEqual(["Low"]);
  });
});
