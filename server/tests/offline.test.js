import { describe, it, expect } from "vitest";
import request from "supertest";
import { createTestContext } from "./helpers/testUtils.js";

// What an app sends again after a lost connection (documentation/frontend/offline.md).
async function withPerson(run) {
  const context = await createTestContext();
  try {
    const agent = request(context.app);
    const join = async (email) => {
      const { token } = (await agent.post("/auth/register").send({ email, password: "Passw0rd!23" })).body;
      return (method, path, body) => agent[method](path).set({ Authorization: `Bearer ${token}` }).send(body);
    };
    await run(await join("one@example.com"), await join("two@example.com"));
  } finally {
    await context.cleanup();
  }
}

describe("changes sent again", () => {
  it("make a note once, and leave what it says by now", () =>
    withPerson(async (me, other) => {
      const made = { id: "note-made-offline-1", title: "Shed", bodyMarkdown: "Old" };
      expect((await me("post", "/notes", made)).status).toBe(201);
      await me("patch", `/notes/${made.id}`, { bodyMarkdown: "New" });
      const again = await me("post", "/notes", made);
      expect(again.status).toBe(200);
      expect(again.body.note.bodyMarkdown).toBe("New");
      expect((await me("get", "/notes")).body.notes.filter((n) => n.id === made.id)).toHaveLength(1);
      expect((await other("post", "/notes", { ...made, bodyMarkdown: "Theirs" })).status).toBe(409);
      expect((await me("get", "/notes")).body.notes.find((n) => n.id === made.id).bodyMarkdown).toBe("New");
    }));

  it("make a task once, and not under somebody else's id", () =>
    withPerson(async (me, other) => {
      const { id: listId } = (await me("post", "/task-lists", { name: "Roof" })).body.list;
      const task = { id: "task-made-offline-1", listId, title: "Nails", notes: "Long ones" };
      expect((await me("post", "/tasks", task)).status).toBe(201);
      const again = await me("post", "/tasks", task);
      expect(again.status).toBe(200);
      expect(again.body.task.id).toBe(task.id);
      expect((await me("get", `/tasks?listId=${listId}`)).body.tasks).toHaveLength(1);
      expect((await me("get", `/tasks/${task.id}/notes`)).body.notes).toHaveLength(1);
      const theirs = (await other("post", "/task-lists", { name: "Theirs" })).body.list.id;
      expect((await other("post", "/tasks", { ...task, listId: theirs })).status).toBe(409);
    }));

  it("make no task in a list that is gone, or is somebody else's", () =>
    withPerson(async (me, other) => {
      const theirs = (await other("post", "/task-lists", { name: "Theirs" })).body.list.id;
      expect((await me("post", "/tasks", { listId: "no-such-list", title: "Nails" })).status).toBe(404);
      expect((await me("post", "/tasks", { listId: theirs, title: "Nails" })).status).toBe(404);
      expect((await other("get", `/tasks?listId=${theirs}`)).body.tasks).toHaveLength(0);
    }));

  it("do not write over a note that says something else by now", () =>
    withPerson(async (me) => {
      const { id } = (await me("post", "/notes", { title: "Shed", bodyMarkdown: "Base" })).body.note;
      const text = async () => (await me("get", "/notes")).body.notes.find((n) => n.id === id).bodyMarkdown;
      // A pin is no other text.
      await me("patch", `/notes/${id}`, { isPinned: true });
      expect((await me("patch", `/notes/${id}`, { bodyMarkdown: "Mine", baseMarkdown: ["Base"] })).status).toBe(200);
      // The same again: its answer was lost.
      expect((await me("patch", `/notes/${id}`, { bodyMarkdown: "Mine", baseMarkdown: ["Base"] })).status).toBe(200);
      const refused = await me("patch", `/notes/${id}`, { bodyMarkdown: "Late", baseMarkdown: ["Base"] });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe("note_changed");
      expect(await text()).toBe("Mine");
      // Typed on after a save whose answer never came: any text it may have left there can be replaced.
      expect((await me("patch", `/notes/${id}`, { bodyMarkdown: "Mine too", baseMarkdown: ["Base", "Mine"] })).status).toBe(200);
      expect((await me("patch", `/notes/${id}`, { baseMarkdown: ["Mine"] })).status).toBe(400);
    }));

  it("move a repeating task on once", () =>
    withPerson(async (me) => {
      const { id: listId } = (await me("post", "/task-lists", { name: "Roof" })).body.list;
      const dueAt = Date.UTC(2099, 0, 10, 9);
      const { id } = (await me("post", "/tasks", { listId, title: "Gutters", dueAt, recurrence: "weekly" })).body.task;
      const tick = { isDone: true, utcOffset: 0, doneFor: dueAt };
      const week = 7 * 86400000;
      expect((await me("patch", `/tasks/${id}`, tick)).body.task.dueAt).toBe(dueAt + week);
      const again = (await me("patch", `/tasks/${id}`, { ...tick, title: "Clear gutters" })).body.task;
      expect(again).toMatchObject({ dueAt: dueAt + week, isDone: false, title: "Clear gutters" });
      expect((await me("patch", `/tasks/${id}`, tick)).status).toBe(200);
      expect((await me("patch", `/tasks/${id}`, { ...tick, doneFor: dueAt + week })).body.task.dueAt).toBe(dueAt + 2 * week);
    }));
});
