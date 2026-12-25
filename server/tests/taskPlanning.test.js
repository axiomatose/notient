import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";

const HOUR = 3600e3;
const DAY = 24 * HOUR;

describe("start dates, repeats, bulk changes and filters", () => {
  let context, agent, me, dana;

  async function signUp(tag) {
    const email = `${tag}-${nanoid(6)}@example.com`.toLowerCase();
    const res = await agent.post("/auth/register").send({ email, password: "Passw0rd!23", name: tag });
    return { id: res.body.user.id, email, device: res.body.device?.id ?? res.body.deviceId, auth: { Authorization: `Bearer ${res.body.token}` } };
  }
  const call = (who, method, path, body) => agent[method](path).set(who.auth).send(body);
  const get = async (who, path, query = {}) => (await agent.get(path).query(query).set(who.auth)).body;
  const list = async (who, name) => (await call(who, "post", "/task-lists", { name })).body.list.id;
  const section = async (listId, name) => (await call(me, "post", "/task-sections", { listId, name })).body.section.id;
  const task = async (who, listId, title, more = {}) => (await call(who, "post", "/tasks", { listId, title, ...more })).body.task;
  const read = async (listId, id) => (await get(me, "/tasks/board", { listId })).tasks.find((t) => t.id === id);
  const bulk = (who, ids, change, more = {}) => call(who, "post", "/tasks/bulk", { ids, change, ...more });
  const titles = (rows) => rows.map((t) => t.title);
  const share = (listId, permission) => call(me, "post", "/task-list-shares", { listId, sharedWithUserEmail: dana.email, permission });

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
    me = await signUp("Me");
    dana = await signUp("Dana");
  });
  afterEach(() => context.cleanup());

  it("keeps a start date, moves it with a repeat, and leaves it alone when a sync does not know it", async () => {
    const home = await list(me, "Home");
    const dueAt = Date.now() + DAY;
    const made = await task(me, home, "Filters", { startAt: dueAt - 2 * DAY, dueAt, dueHasTime: true, remindAt: dueAt - HOUR, recurrence: "FREQ=WEEKLY;INTERVAL=2" });
    expect(made).toMatchObject({ startAt: dueAt - 2 * DAY, recurrence: "FREQ=WEEKLY;INTERVAL=2" });
    const after = (await call(me, "patch", `/tasks/${made.id}`, { isDone: true })).body.task;
    expect(after).toMatchObject({ isDone: false, dueAt: dueAt + 14 * DAY, startAt: dueAt + 12 * DAY, remindAt: dueAt + 14 * DAY - HOUR });
    const now = Date.now() + 1000;
    const pushed = await call(me, "post", "/sync/push", { deviceId: me.device, tasks: [{ id: made.id, listId: home, title: "Renamed", dueAt, createdAt: now, updatedAt: now, version: 9 }] });
    expect(pushed.status).toBe(200);
    expect(await read(home, made.id)).toMatchObject({ title: "Renamed", startAt: dueAt + 12 * DAY });
    expect((await call(me, "patch", `/tasks/${made.id}`, { startAt: null })).body.task.startAt).toBe(null);
    expect((await call(me, "patch", `/tasks/${made.id}`, { utcOffset: 60 })).status).toBe(400);
  });

  it("leaves a repeating task in its column when it is checked off", async () => {
    const home = await list(me, "Home");
    const [todo, done] = [await section(home, "Todo"), await section(home, "Done")];
    const { id } = await task(me, home, "Bins", { sectionId: todo, dueAt: Date.now(), recurrence: "weekly" });
    await call(me, "patch", `/tasks/${id}`, { isDone: true, sectionId: done });
    expect(await read(home, id)).toMatchObject({ isDone: false, sectionId: todo });
  });

  it("lists what starts soon only when asked", async () => {
    const home = await list(me, "Home");
    const before = Date.now() + 2 * DAY;
    await task(me, home, "Due", { dueAt: before - HOUR });
    await task(me, home, "Starts", { startAt: before - DAY });
    await task(me, home, "Later", { startAt: before + DAY });
    expect(titles((await get(me, "/tasks/due", { before })).tasks)).toEqual(["Due"]);
    expect(titles((await get(me, "/tasks/due", { before, starts: 1 })).tasks).sort()).toEqual(["Due", "Starts"]);
  });

  it("finds open tasks by what they are, in lists the person can see", async () => {
    const [home, work, hers] = [await list(me, "Home"), await list(me, "Work"), await list(dana, "Hers")];
    const now = Date.now();
    await task(me, home, "Fix 100% of it", { priority: 3, dueAt: now + DAY, tags: ["House"], flagged: true });
    await task(me, home, "Paint", { priority: 1, assigneeIds: [me.id] });
    await task(me, work, "Report", { priority: 3, dueAt: now + 20 * DAY });
    await task(me, work, "Old", { priority: 3, isDone: true });
    await task(dana, hers, "Secret", { priority: 3 });
    const find = async (query, who = me) => titles((await get(who, "/tasks/find", query)).tasks);
    expect(await find({ priority: 3 })).toEqual(["Fix 100% of it", "Report"]);
    expect(await find({ priority: 2, before: now + 7 * DAY })).toEqual(["Fix 100% of it"]);
    expect(await find({ assigned: "me" })).toEqual(["Paint"]);
    expect((await find({ assigned: "none" })).sort()).toEqual(["Fix 100% of it", "Report"]);
    expect(await find({ undated: 1 })).toEqual(["Paint"]);
    expect(await find({ tag: "house" })).toEqual(["Fix 100% of it"]);
    expect(await find({ text: "0%" })).toEqual(["Fix 100% of it"]);
    expect(await find({ flagged: 1, listId: work })).toEqual([]);
    expect(await find({ listId: home }, dana)).toEqual([]);
    await share(home, "view");
    expect((await find({ listId: home }, dana)).sort()).toEqual(["Fix 100% of it", "Paint"]);
    expect((await agent.get("/tasks/find?priority=9").set(me.auth)).status).toBe(400);
  });

  it("keeps a person's filters to themselves", async () => {
    const made = await call(me, "post", "/task-filters", { name: "Mine this week", query: { assigned: "me", due: "week", priority: 3 } });
    expect(made.status).toBe(201);
    const { id, query } = made.body.filter;
    expect(query).toEqual({ text: "", tag: "", listId: "", priority: 3, flagged: false, assigned: "me", due: "week" });
    expect((await get(dana, "/task-filters")).filters).toEqual([]);
    expect((await call(dana, "put", `/task-filters/${id}`, { name: "x", query: {} })).status).toBe(404);
    expect((await call(dana, "delete", `/task-filters/${id}`)).status).toBe(404);
    expect((await call(me, "put", `/task-filters/${id}`, { name: "All mine", query: { assigned: "me" } })).body.filter).toMatchObject({ name: "All mine", query: { due: "any" } });
    expect((await call(me, "post", "/task-filters", { name: " ", query: {} })).status).toBe(400);
    expect((await call(me, "delete", `/task-filters/${id}`)).status).toBe(200);
    expect((await get(me, "/task-filters")).filters).toEqual([]);
  });

  it("changes many tasks at once", async () => {
    const [home, work] = [await list(me, "Home"), await list(me, "Work")];
    const [todo, done] = [await section(home, "Todo"), await section(home, "Done")];
    const nine = Date.UTC(2027, 2, 1, 9);
    const a = await task(me, home, "A", { tags: ["x"], dueAt: nine + 6 * HOUR, dueHasTime: true, remindAt: nine + 5 * HOUR, startAt: nine - DAY });
    const b = await task(me, home, "B", { sectionId: todo });
    const sub = await task(me, home, "B1", { parentId: b.id });
    const ids = [a.id, b.id];
    const now = () => Promise.all(ids.map((id) => read(home, id)));

    expect((await bulk(me, ids, { addTags: ["x", "y"] })).body).toEqual({ changed: 2, failed: [] });
    expect((await now()).map((t) => t.tags)).toEqual([["x", "y"], ["x", "y"]]);
    await bulk(me, ids, { sectionId: todo });
    expect((await now()).map((t) => t.sectionId)).toEqual([todo, todo]);
    // Another day: a time of day, the reminder and the start keep their places.
    await bulk(me, ids, { dueAt: nine + 3 * DAY });
    const [a2, b2] = await now();
    expect(a2).toMatchObject({ dueAt: nine + 3 * DAY + 6 * HOUR, dueHasTime: true, remindAt: nine + 3 * DAY + 5 * HOUR, startAt: nine + 2 * DAY });
    expect(b2).toMatchObject({ dueAt: nine + 3 * DAY, dueHasTime: false });
    await bulk(me, ids, { dueAt: null });
    expect((await now()).map((t) => [t.dueAt, t.remindAt])).toEqual([[null, null], [null, null]]);
    // A first due date before the start brings the start with it.
    await bulk(me, ids, { dueAt: nine });
    expect((await now()).map((t) => [t.dueAt, t.startAt])).toEqual([[nine, nine], [nine, null]]);
    await bulk(me, ids, { isDone: true });
    expect((await now()).map((t) => [t.isDone, t.sectionId])).toEqual([[true, done], [true, done]]);
    await bulk(me, ids, { isDone: false });
    expect((await now()).map((t) => [t.isDone, t.sectionId])).toEqual([[false, null], [false, null]]);
    await bulk(me, [a.id], { listId: work });
    expect(titles((await get(me, "/tasks/board", { listId: work })).tasks)).toEqual(["A"]);
    await bulk(me, [a.id], { archived: true });
    expect((await get(me, "/tasks/archived")).tasks.map((t) => t.id)).toEqual([a.id]);
    expect((await bulk(me, [b.id, "nope"], { deleted: true })).body).toEqual({ changed: 1, failed: [{ id: "nope", error: "Task not found" }] });
    expect(context.db.prepare("SELECT deleted_at FROM tasks WHERE id = ?").get(sub.id).deleted_at).toBeTruthy();
    expect((await bulk(me, [a.id], { title: "no" })).status).toBe(400);
    expect((await bulk(me, [a.id], { archived: true, deleted: true })).status).toBe(400);
  });

  it("changes only what the person may", async () => {
    const [home, hers] = [await list(me, "Home"), await list(dana, "Hers")];
    const mine = await task(me, home, "Mine");
    expect((await bulk(dana, [mine.id], { deleted: true })).body.failed).toHaveLength(1);
    await share(home, "view");
    expect((await bulk(dana, [mine.id], { isDone: true })).body.failed).toHaveLength(1);
    // Not into a list of somebody else, one at a time either.
    expect((await bulk(me, [mine.id], { listId: hers })).body.failed).toHaveLength(1);
    expect((await call(me, "patch", `/tasks/${mine.id}`, { listId: hers })).status).toBe(400);
    expect(await read(home, mine.id)).toMatchObject({ isDone: false });
  });
});
