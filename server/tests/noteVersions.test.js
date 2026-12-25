import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";

const MINUTE = 60e3;

describe("earlier versions, daily notes, links and tasks from notes", () => {
  let context, agent, me, dana, now;

  async function signUp(tag) {
    const email = `${tag}-${nanoid(6)}@example.com`.toLowerCase();
    const res = await agent.post("/auth/register").send({ email, password: "Passw0rd!23" });
    context.db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(tag, res.body.user.id);
    return { id: res.body.user.id, email, device: res.body.device?.id ?? res.body.deviceId, auth: { Authorization: `Bearer ${res.body.token}` } };
  }
  const call = (who, method, path, body) => agent[method](path).set(who.auth).send(body);
  const note = async (who, title, bodyMarkdown, more = {}) => (await call(who, "post", "/notes", { title, bodyMarkdown, ...more })).body.note;
  const write = (who, id, bodyMarkdown) => call(who, "patch", `/notes/${id}`, { bodyMarkdown });
  const text = async (who, id) => (await call(who, "get", `/notes/${id}`)).body.note.bodyMarkdown;
  const versions = async (who, id) => (await call(who, "get", `/notes/${id}/versions`)).body.versions;
  const share = (id, permission) => call(me, "post", "/note-shares", { noteId: id, sharedWithUserEmail: dana.email, permission });
  const later = (ms) => (now += ms);

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
    me = await signUp("Me");
    dana = await signUp("Dana");
    now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return context.cleanup();
  });

  it("keeps one version for a stretch of writing, and brings one back in a way that can be undone", async () => {
    const { id } = await note(me, "Plan", "first");
    for (const t of ["first draft", "first draft of", "first draft of it"]) {
      later(3000);
      await write(me, id, t);
    }
    const [only, ...none] = await versions(me, id);
    expect(none).toEqual([]);
    expect(only).toMatchObject({ title: "Plan", byName: "Me", words: 1 });
    expect(only.body).toBeUndefined();
    // Nothing new: the same text again, a pin, a title.
    later(20 * MINUTE);
    await write(me, id, "first draft of it");
    await call(me, "patch", `/notes/${id}`, { isPinned: true, title: "The plan" });
    expect(await versions(me, id)).toHaveLength(1);
    await write(me, id, "something else");
    expect((await versions(me, id)).map((v) => v.words)).toEqual([4, 1]);

    expect((await call(me, "get", `/notes/${id}/versions/${only.id}`)).body.version.body).toBe("first");
    const back = await call(me, "post", `/notes/${id}/versions/${only.id}/restore`);
    expect(back.body.note).toMatchObject({ bodyMarkdown: "first", title: "Plan" });
    const [undo] = await versions(me, id);
    await call(me, "post", `/notes/${id}/versions/${undo.id}/restore`);
    expect(await text(me, id)).toBe("something else");
  });

  it("keeps what somebody else wrote, for those who may change the note", async () => {
    const { id } = await note(me, "Shared", "mine");
    expect((await call(dana, "get", `/notes/${id}/versions`)).status).toBe(404);
    await share(id, "view");
    expect((await call(dana, "get", `/notes/${id}/versions`)).status).toBe(404);
    const other = await note(me, "Both", "mine");
    await share(other.id, "edit");
    await write(dana, other.id, "hers");
    await write(me, other.id, "mine again");
    expect((await versions(dana, other.id)).map((v) => v.byName)).toEqual(["Dana", "Me"]);
    const [v] = await versions(me, other.id);
    // A version belongs to its note.
    expect((await call(me, "get", `/notes/${id}/versions/${v.id}`)).status).toBe(404);
    expect((await call(dana, "delete", `/notes/${other.id}/versions`)).status).toBe(403);
    expect((await call(me, "delete", `/notes/${other.id}/versions`)).body).toEqual({ deleted: 2 });
    expect(await versions(me, other.id)).toEqual([]);
    await write(dana, other.id, "x");
    await call(me, "delete", `/notes/${other.id}`);
    expect(context.db.prepare("SELECT COUNT(*) AS n FROM note_versions").get().n).toBe(0);
  });

  it("keeps the newest hundred", async () => {
    const { id } = await note(me, "Long", "0");
    for (let i = 1; i <= 103; i++) {
      context.db.prepare("UPDATE note_versions SET made_at = made_at - ?").run(11 * MINUTE);
      await write(me, id, `${i}`);
    }
    const all = await versions(me, id);
    expect(all).toHaveLength(100);
    expect((await call(me, "get", `/notes/${id}/versions/${all.at(-1).id}`)).body.version.body).toBe("3");
  });

  it("opens one note a day", async () => {
    const day = (who, d, more = {}) => call(who, "post", "/notes/daily", { day: d, title: "Friday", bodyMarkdown: "## Plan", folder: "Daily", ...more });
    const first = await day(me, "2026-12-25");
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ made: true, note: { title: "Friday", folder: "Daily", bodyMarkdown: "## Plan" } });
    const { id } = first.body.note;
    await call(me, "patch", `/notes/${id}`, { title: "Christmas", bodyMarkdown: "presents", folder: null });
    const again = await day(me, "2026-12-25");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ made: false, note: { id, title: "Christmas", bodyMarkdown: "presents" } });
    // From the trash it comes back; gone for good, there is a new one.
    await call(me, "patch", `/notes/${id}`, { deletedAt: 1 });
    expect((await day(me, "2026-12-25")).body.note).toMatchObject({ id, deletedAt: null });
    await call(me, "delete", `/notes/${id}`);
    expect((await day(me, "2026-12-25")).body.made).toBe(true);
    expect((await day(dana, "2026-12-25")).body.made).toBe(true);
    for (const bad of ["2026-02-30", "today", "2026-1-1"]) expect((await day(me, bad)).status).toBe(400);
  });

  it("moves links along with a new title", async () => {
    await note(me, "New name", "");
    const a = await note(me, "A", "See [[Old name]] and [[old name|that one]], not [[Old names]] or `[[Old name]]`.\n```\n[[Old name]]\n```\n\\[\\[Old name\\]\\]");
    const b = await note(dana, "B", "[[Old name]]");
    const rename = (from, to) => call(me, "post", "/notes/rename-links", { from, to });
    expect((await rename("Old name", "New $& name")).body).toEqual({ changed: 1, notes: [{ id: a.id, bodyMarkdown: await text(me, a.id) }] });
    expect(await text(me, a.id)).toBe("See [[New $& name]] and [[New $& name|that one]], not [[Old names]] or `[[Old name]]`.\n```\n[[Old name]]\n```\n\\[\\[New $& name\\]\\]");
    expect(await text(dana, b.id)).toBe("[[Old name]]");
    // Another note has that title: the links are its.
    await note(me, "Old names", "");
    expect((await rename("Old names", "X")).body).toEqual({ changed: 0, notes: [] });
    expect((await rename("A", "[x]")).status).toBe(400);
  });

  it("remembers the note a task came from, also after a sync that does not know it", async () => {
    const { id: noteId } = await note(me, "Plan", "- paint");
    const listId = (await call(me, "post", "/task-lists", { name: "Home" })).body.list.id;
    const { task } = (await call(me, "post", "/tasks", { listId, title: "paint", noteId })).body;
    expect(task.noteId).toBe(noteId);
    expect((await call(me, "get", `/tasks/${task.id}`)).body.task).toMatchObject({ id: task.id, listId });
    expect((await call(dana, "get", `/tasks/${task.id}`)).status).toBe(404);
    later(MINUTE);
    await call(me, "post", "/sync/push", { deviceId: me.device, tasks: [{ id: task.id, listId, title: "Paint", createdAt: now, updatedAt: now, version: 9 }] });
    expect((await call(me, "get", `/tasks/board?listId=${listId}`)).body.tasks[0]).toMatchObject({ title: "Paint", noteId });
    expect((await call(me, "patch", `/tasks/${task.id}`, { noteId: null })).body.task.noteId).toBeNull();
  });
});
