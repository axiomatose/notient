/**
 * Boards linked to a Forgejo repo. Runs against a stand-in for its API, or a real server:
 * FORGEJO_TEST_URL, with tokens FORGEJO_TEST_MIKE, FORGEJO_TEST_DANA (all scopes) and FORGEJO_TEST_ADMIN (mike's, all scopes),
 * and users mike, dana and helper-bot.
 */
import { createHmac } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { nanoid } from "nanoid";
import { createTestContext } from "./helpers/testUtils.js";
import { startFakeForgejo } from "./helpers/fakeForgejo.js";

process.env.NOTIENT_ALLOW_LOCAL_FEEDS = "1";
const real = process.env.FORGEJO_TEST_URL;

describe(`forgejo boards (${real ? "real server" : "stand-in"})`, () => {
  let forge, context, agent, me, listId, repo, labels, account;

  beforeAll(async () => {
    forge = real
      ? { url: real, token: (l) => process.env[`FORGEJO_TEST_${l.toUpperCase()}`], admin: process.env.FORGEJO_TEST_ADMIN, stop() {} }
      : await startFakeForgejo();
  });
  afterAll(() => forge.stop());

  const api = async (method, path, body, token = forge.admin) => {
    const res = await fetch(`${forge.url}/api/v1${path}`, {
      method,
      headers: { authorization: `token ${token}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  const issue = (n) => api("GET", `${repo}/issues/${n}`);
  const names = (i) => (i.labels ?? []).map((l) => l.name).sort();
  const board = async (who = me) => (await agent.get("/tasks/board").query({ listId }).set(who.auth)).body;
  const card = async (title) => (await board()).tasks.find((t) => t.title === title);
  const section = async (name) => (await board()).sections.find((s) => s.name === name)?.id;
  const sync = async () => {
    const res = await agent.post(`/forgejo/links/${listId}/sync`).set(me.auth);
    expect(res.body.message ?? "").toBe("");
    expect(res.status).toBe(200);
  };
  const patch = (id, data, who = me) => agent.patch(`/tasks/${id}`).set(who.auth).send(data);
  async function signUp(tag) {
    const res = await agent.post("/auth/register").send({ email: `${tag}-${nanoid(6)}@example.com`.toLowerCase(), password: "Passw0rd!23", name: tag });
    return { email: res.body.user.email, id: res.body.user.id, auth: { Authorization: `Bearer ${res.body.token}` } };
  }

  beforeEach(async () => {
    context = await createTestContext();
    agent = request(context.app);
    me = await signUp("Mike");
    const name = `r${nanoid(8).replace(/[^a-z0-9]/gi, "x")}`;
    await api("POST", "/user/repos", { name });
    repo = `/repos/mike/${name}`;
    for (const c of ["dana", "helper-bot"]) await api("PUT", `${repo}/collaborators/${c}`, { permission: "write" });
    labels = {};
    for (const l of ["status/planned", "status/in-progress", "priority/1", "priority/3", "bug"]) {
      labels[l] = (await api("POST", `${repo}/labels`, { name: l, color: "#0e8a16", exclusive: l.includes("/") })).id;
    }
    await api("POST", `${repo}/issues`, { title: "One", body: "What it is", labels: [labels["status/planned"], labels.bug, labels["priority/1"]], assignees: ["dana"], due_date: "2027-03-04T12:00:00Z" });
    await api("POST", `${repo}/issues`, { title: "Two" });
    await api("POST", `${repo}/issues`, { title: "Three", labels: [labels["status/planned"]] });
    await api("PATCH", `${repo}/issues/3`, { state: "closed" });
    await api("POST", `${repo}/issues/1/comments`, { body: "From dana" }, forge.token("dana"));

    listId = (await agent.post("/task-lists").set(me.auth).send({ name: "Fleet" })).body.list.id;
    const connected = await agent.post("/forgejo/accounts").set(me.auth).send({ baseUrl: `${forge.url}/`, token: forge.token("mike") });
    expect(connected.status).toBe(201);
    account = connected.body.account;
    expect(JSON.stringify(connected.body)).not.toContain(forge.token("mike"));
    const linked = await agent.post("/forgejo/links").set(me.auth).send({
      listId,
      accountId: account.id,
      owner: "mike",
      repo: name,
      labelIds: [labels["status/planned"], labels["status/in-progress"]],
      people: [{ login: "dana", isBot: false }, { login: "helper-bot", isBot: true }],
    });
    expect(linked.body.message ?? "").toBe("");
    expect(linked.status).toBe(201);
    await sync();
  });
  afterEach(() => context.cleanup());

  it("brings issues in as cards", async () => {
    const b = await board();
    expect(b.sections.map((s) => s.name)).toEqual(["Planned", "In Progress", "Done"]);
    const one = await card("One");
    expect(one).toMatchObject({ isDone: false, sectionId: await section("Planned"), tags: ["bug"], priority: 3, dueHasTime: false });
    expect(new Date(one.dueAt).toISOString().slice(0, 10)).toBe("2027-03-04");
    expect(one.url).toContain("/issues/1");
    expect((await card("Two")).sectionId).toBe(null);
    expect(await card("Three")).toMatchObject({ isDone: true, sectionId: await section("Done") });
    const thread = (await agent.get(`/tasks/${one.id}/notes`).set(me.auth)).body.notes;
    expect(thread.map((n) => [n.author.id === me.id, n.body])).toEqual([[true, "What it is"], [false, "From dana"]]);
    const dana = b.members.find((m) => m.login === "dana");
    expect(dana).toMatchObject({ role: "collaborator" });
    expect(dana.avatarUrl).toContain("/files/profiles/");
    expect(one.assigneeId).toBe(dana.id);
    expect(b.members.find((m) => m.login === "helper-bot").role).toBe("bot");
  });

  it("sends what is changed here to the issue", async () => {
    const one = await card("One");
    const b = await board();
    const bot = b.members.find((m) => m.login === "helper-bot");
    expect((await patch(one.id, { sectionId: await section("In Progress"), title: "One!" })).status).toBe(200);
    expect(await issue(1)).toMatchObject({ title: "One!", state: "open" });
    expect(names(await issue(1))).toEqual(["bug", "priority/1", "status/in-progress"]);

    expect((await patch(one.id, { priority: 1, tags: ["new tag"], assigneeId: bot.id, dueAt: Date.parse("2027-05-06T13:00:00Z"), dueHasTime: false })).status).toBe(200);
    let i = await issue(1);
    expect(names(i)).toEqual(["new tag", "priority/3", "status/in-progress"]);
    expect(i.assignees.map((a) => a.login)).toEqual(["helper-bot"]);
    expect(new Date(i.due_date).toISOString().slice(0, 10)).toBe("2027-05-06");

    expect((await patch(one.id, { sectionId: await section("Done"), isDone: true })).status).toBe(200);
    i = await issue(1);
    expect(i.state).toBe("closed");
    expect(names(i)).toContain("status/in-progress"); // closing is enough; the label says where it was
    expect((await patch(one.id, { isDone: false, sectionId: null, assigneeId: null, dueAt: null })).status).toBe(200);
    i = await issue(1);
    expect(i.state).toBe("open");
    expect(names(i)).toEqual(["new tag", "priority/3"]);
    expect(i.assignees ?? []).toEqual([]);
    expect(i.due_date).toBe(null);
    await sync();
    expect(await card("One!")).toMatchObject({ isDone: false, sectionId: null, assigneeId: null, dueAt: null, priority: 1, tags: ["new tag"] });
  });

  it("makes an issue for a new card, once", async () => {
    const made = await agent.post("/tasks").set(me.auth).send({ listId, title: "Four", notes: "Body", sectionId: await section("Planned"), priority: 3, flagged: true, dueAt: Date.parse("2027-01-02T20:15:00Z"), dueHasTime: true });
    expect(made.status).toBe(201);
    expect(made.body.task).toMatchObject({ title: "Four", flagged: true, dueAt: Date.parse("2027-01-02T20:15:00Z") });
    const i = await issue(4);
    expect(i).toMatchObject({ title: "Four", body: "Body" });
    expect(i.user.login).toBe("mike");
    expect(names(i)).toEqual(["priority/1", "status/planned"]);
    await sync();
    const four = (await board()).tasks.filter((t) => t.title === "Four");
    expect(four).toHaveLength(1);
    expect(four[0].dueAt).toBe(Date.parse("2027-01-02T20:15:00Z")); // the time of day is Notient's own
    expect(four[0].flagged).toBe(true);
    await agent.post("/tasks").set(me.auth).send({ listId, title: "Plain", priority: null });
    expect(names(await issue(5))).toEqual([]);
    expect((await patch((await card("One")).id, { priority: null })).status).toBe(200);
    expect(names(await issue(1))).toEqual(["bug", "status/planned"]);
  });

  it("changes many cards at once, each through its issue, and says which it could not", async () => {
    const [one, two] = [await card("One"), await card("Two")];
    const other = (await agent.post("/task-lists").set(me.auth).send({ name: "Elsewhere" })).body.list.id;
    const bulk = async (change) => (await agent.post("/tasks/bulk").set(me.auth).send({ ids: [one.id, two.id], change })).body;
    expect(await bulk({ sectionId: await section("In Progress") })).toEqual({ changed: 2, failed: [] });
    expect(names(await issue(1))).toContain("status/in-progress");
    expect(names(await issue(2))).toContain("status/in-progress");
    const moved = await bulk({ listId: other });
    expect(moved.changed).toBe(0);
    expect(moved.failed.map((f) => f.id)).toEqual([one.id, two.id]);
    expect(moved.failed[0].error).toContain("can’t move to another list");
    expect(await bulk({ isDone: true })).toEqual({ changed: 2, failed: [] });
    expect((await issue(2)).state).toBe("closed");
    expect(await card("Two")).toMatchObject({ isDone: true, sectionId: await section("Done") });
  });

  it("keeps a new card's start date, which a repo has no place for", async () => {
    const startAt = Date.UTC(2027, 1, 1, 9);
    const made = await agent.post("/tasks").set(me.auth).send({ listId, title: "Later", startAt, dueAt: startAt + 5 * 86400000 });
    expect(made.body.task.startAt).toBe(startAt);
    await sync();
    expect((await card("Later")).startAt).toBe(startAt);
  });

  it("follows what changes in the repo", async () => {
    await api("PUT", `${repo}/issues/2/labels`, { labels: [labels["status/in-progress"]] });
    await api("PATCH", `${repo}/issues/1`, { state: "closed" });
    await api("PATCH", `${repo}/issues/3`, { state: "open" });
    await api("POST", `${repo}/issues`, { title: "Five" }, forge.token("dana"));
    const said = await api("POST", `${repo}/issues/2/comments`, { body: "Hm" });
    await sync();
    expect((await card("Two")).sectionId).toBe(await section("In Progress"));
    expect(await card("One")).toMatchObject({ isDone: true, sectionId: await section("Done") });
    expect(await card("Three")).toMatchObject({ isDone: false, sectionId: await section("Planned") });
    expect(await card("Five")).toBeTruthy();
    const two = await card("Two");
    const notes = async () => (await agent.get(`/tasks/${two.id}/notes`).set(me.auth)).body.notes.map((n) => n.body);
    expect(await notes()).toEqual(["Hm"]);
    await api("PATCH", `${repo}/issues/comments/${said.id}`, { body: "Hm!" });
    await sync();
    expect(await notes()).toEqual(["Hm!"]);
    await api("DELETE", `${repo}/issues/comments/${said.id}`);
    await api("POST", `${repo}/issues/2/comments`, { body: "Later" });
    await sync();
    expect(await notes()).toEqual(["Later"]);
  });

  it("carries comments both ways", async () => {
    const two = await card("Two");
    const note = await agent.post(`/tasks/${two.id}/notes`).set(me.auth).send({ body: "Looks right" });
    expect(note.status).toBe(201);
    const [c] = await api("GET", `${repo}/issues/2/comments`);
    expect([c.body, c.user.login]).toEqual(["Looks right", "mike"]);
    await sync();
    expect((await agent.get(`/tasks/${two.id}/notes`).set(me.auth)).body.notes).toHaveLength(1);
    expect((await agent.delete(`/tasks/${two.id}/notes/${note.body.note.id}`).set(me.auth)).status).toBe(200);
    expect(await api("GET", `${repo}/issues/2/comments`)).toEqual([]);
    const one = await card("One");
    const [body] = (await agent.get(`/tasks/${one.id}/notes`).set(me.auth)).body.notes;
    expect((await agent.delete(`/tasks/${one.id}/notes/${body.id}`).set(me.auth)).status).toBe(409);
  });

  it("closes the issue of a deleted card, and brings it back when reopened there", async () => {
    const two = await card("Two");
    expect((await patch(two.id, { deletedAt: Date.now() })).status).toBe(200);
    expect((await issue(2)).state).toBe("closed");
    await sync();
    expect(await card("Two")).toBeUndefined();
    await api("PATCH", `${repo}/issues/2`, { state: "open" });
    await sync();
    expect((await card("Two")).id).toBe(two.id);
  });

  it("puts a card away without touching its issue, and brings it back when the issue is opened again", async () => {
    const one = await card("One");
    const before = await issue(1);
    await agent.post(`/tasks/${one.id}/archive`).set(me.auth).send({ archived: true });
    expect(await card("One")).toBeUndefined();
    await api("PATCH", `${repo}/issues/1`, { title: "One, renamed" });
    await sync();
    const away = async () => (await agent.get("/tasks/archived").set(me.auth)).body.tasks.map((t) => t.title);
    expect(await away()).toEqual(["One, renamed"]);
    expect((await board()).tasks.filter((t) => t.title.startsWith("One"))).toEqual([]);
    expect((await issue(1)).state).toBe(before.state);
    expect(names(await issue(1))).toEqual(names(before));
    await api("PATCH", `${repo}/issues/1`, { state: "closed" });
    await sync();
    expect(await away()).toEqual(["One, renamed"]);
    await api("PATCH", `${repo}/issues/1`, { state: "open" });
    await sync();
    expect((await card("One, renamed"))?.id).toBe(one.id);
  });

  it("acts as the person who made the change, and only as them", async () => {
    const dana = await signUp("Dana");
    await agent.post("/task-list-shares").set(me.auth).send({ listId, sharedWithUserEmail: dana.email, permission: "edit" });
    const two = await card("Two");
    const refused = await patch(two.id, { title: "Mine" }, dana);
    expect([refused.status, refused.body.error]).toEqual([409, "forgejo_account_needed"]);
    expect((await card("Two")).id).toBe(two.id);
    expect((await issue(2)).title).toBe("Two");

    // Connecting makes the stand-in her: its comments and cards are hers, and she is on the board once.
    expect((await agent.post("/forgejo/accounts").set(dana.auth).send({ baseUrl: forge.url, token: forge.token("dana") })).status).toBe(201);
    expect((await card("One")).assigneeId).toBe(dana.id);
    expect((await board()).members.filter((m) => m.id === dana.id)).toHaveLength(1);
    expect((await board()).members).toHaveLength(3);
    expect((await agent.post(`/tasks/${two.id}/notes`).set(dana.auth).send({ body: "Me" })).status).toBe(201);
    expect((await api("GET", `${repo}/issues/2/comments`))[0].user.login).toBe("dana");
    // Someone else cannot take the same Forgejo account.
    expect((await agent.post("/forgejo/accounts").set(me.auth).send({ baseUrl: forge.url, token: forge.token("dana") })).status).toBe(409);
  });

  it("never lets a stand-in sign in or be shared with", async () => {
    const { email } = context.db.prepare("SELECT email FROM users WHERE kind = 'forgejo' LIMIT 1").get();
    expect((await agent.post("/auth/login").send({ email, password: "!!!!!!!!" })).status).toBe(401);
    expect((await agent.post("/task-list-shares").set(me.auth).send({ listId, sharedWithUserEmail: email, permission: "edit" })).status).toBe(404);
  });

  it("changes nothing here when Forgejo refuses", async () => {
    const one = await card("One");
    const other = (await agent.post("/task-lists").set(me.auth).send({ name: "Other" })).body.list.id;
    expect((await patch(one.id, { listId: other })).status).toBe(409);
    context.db.prepare("UPDATE forgejo_links SET repo = 'gone'").run();
    const res = await patch(one.id, { title: "Nope" });
    expect(res.status).toBe(409);
    expect(await card("One")).toBeTruthy();
  });

  it("lists services and accounts, and makes a board from a repo", async () => {
    const { providers, accounts } = (await agent.get("/forgejo/integrations").set(me.auth)).body;
    expect(providers.filter((p) => p.available).map((p) => p.id)).toEqual(["forgejo", "github"]);
    expect(accounts).toEqual([{ id: account.id, provider: "forgejo", baseUrl: forge.url, login: "mike", avatarUrl: expect.stringContaining("/avatars/"), boards: 1 }]);
    const name = repo.split("/").at(-1);
    const seen = (await agent.get(`/forgejo/accounts/${account.id}/repos`).set(me.auth)).body.repos.find((r) => r.name === name);
    expect(seen.openIssues).toBe(2);
    const made = await agent.post("/forgejo/links").set(me.auth).send({ accountId: account.id, owner: "mike", repo: name, labelIds: [] });
    expect(made.status).toBe(201);
    const lists = (await agent.get("/task-lists").set(me.auth)).body.lists;
    expect(lists.find((l) => l.id === made.body.link.listId)).toMatchObject({ name, viewMode: "board" });
    expect((await agent.post("/forgejo/links").set(me.auth).send({ accountId: account.id, owner: "mike", repo: "nope", labelIds: [] })).status).toBe(409);
    expect((await agent.get("/task-lists").set(me.auth)).body.lists).toHaveLength(lists.length);
  });

  const labelNames = async () => (await api("GET", `${repo}/labels`)).map((l) => l.name);
  const column = async (name) => (await agent.get(`/forgejo/links/${listId}`).set(me.auth)).body.link.columns.find((c) => c.labelName === name);
  const addSection = (name, who = me) => agent.post("/task-sections").set(who.auth).send({ listId, name, sortOrder: 50 });
  const settle = async () => { await sync(); await sync(); }; // the one a new label starts, then one more

  it("makes a label for a new column, and moves issues with it", async () => {
    const made = await addSection("QA Ready");
    expect(made.status).toBe(201);
    expect(made.body.labelError).toBeUndefined();
    expect(await column("status/qa-ready")).toMatchObject({ sectionId: made.body.section.id });
    const label = (await api("GET", `${repo}/labels`)).find((l) => l.name === "status/qa-ready");
    expect(label.exclusive).toBe(true);
    await patch((await card("One")).id, { sectionId: made.body.section.id });
    expect(names(await issue(1))).toEqual(["bug", "priority/1", "status/qa-ready"]);
    await settle();
    expect(await card("One")).toMatchObject({ sectionId: made.body.section.id, tags: ["bug"] });
    // A tag is an ordinary label.
    await patch((await card("One")).id, { tags: ["bug", "area/x"] });
    expect((await api("GET", `${repo}/labels`)).find((l) => l.name === "area/x").exclusive).toBe(false);
  });

  it("uses a label the repo has, and gives Done none", async () => {
    const { id } = await api("POST", `${repo}/labels`, { name: "status/review", color: "#0e8a16", exclusive: true });
    await addSection("Review");
    expect(await column("status/review")).toMatchObject({ labelId: id });
    await api("PUT", `${repo}/issues/2/labels`, { labels: [id] });
    await settle();
    expect((await card("Two")).sectionId).toBe(await section("Review"));
    const again = await addSection("Review");
    expect(again.status).toBe(201);
    expect(again.body.labelError).toMatch(/Another column/);
    const before = await labelNames();
    expect((await addSection("done")).body.labelError).toBeUndefined();
    expect(await labelNames()).toEqual(before);
    await patch((await card("Two")).id, { sectionId: await section("Done"), isDone: true });
    expect((await issue(2)).state).toBe("closed");
  });

  it("labels a column that has cards already, and they stay in it", async () => {
    await agent.delete(`/forgejo/accounts/${account.id}`).set(me.auth); // so that it gets none
    const later = (await addSection("Later")).body.section;
    await agent.post("/forgejo/accounts").set(me.auth).send({ baseUrl: forge.url, token: forge.token("mike") });
    await patch((await card("One")).id, { sectionId: later.id });
    expect(names(await issue(1))).toEqual(["bug", "priority/1"]);
    const other = (await agent.post("/task-lists").set(me.auth).send({ name: "Mine" })).body.list.id;
    await agent.post("/task-sections").set(me.auth).send({ listId: other, name: "Ideas" });
    const name = repo.split("/").at(-1);
    const again = (await agent.get("/forgejo/accounts").set(me.auth)).body.accounts[0].id;
    const linked = await agent.post("/forgejo/links").set(me.auth).send({ listId: other, accountId: again, owner: "mike", repo: name, labelIds: [] });
    expect(linked.body.link.starters).toEqual(["Ideas"]); // its own columns, not four more
    const res = await agent.post(`/forgejo/links/${listId}/columns`).set(me.auth).send({ sectionIds: [later.id] });
    expect(res.status).toBe(200);
    expect(names(await issue(1))).toEqual(["bug", "priority/1", "status/later"]);
    await settle();
    expect(await card("One")).toMatchObject({ sectionId: later.id, tags: ["bug"] });
    expect((await card("Two")).sectionId).toBe(null);
    expect((await agent.post(`/forgejo/links/${listId}/columns`).set((await signUp("Eve")).auth).send({ sectionIds: [later.id] })).status).toBe(404);
  });

  it("renames a column's label with it", async () => {
    const id = await section("Planned");
    const rename = (name) => agent.patch(`/task-sections/${id}`).set(me.auth).send({ name });
    expect((await rename("PLANNED")).status).toBe(200);
    expect(await labelNames()).toContain("status/planned");
    expect((await rename("Up Next")).status).toBe(200);
    expect(await labelNames()).toContain("status/up-next");
    expect(await labelNames()).not.toContain("status/planned");
    expect(await column("status/up-next")).toMatchObject({ sectionId: id, labelId: labels["status/planned"] });
    await settle();
    expect((await card("One")).sectionId).toBe(id);
    // Refused: nothing changes, here or there.
    for (const [name, says] of [["In progress", /already has a label/], ["Done", /closed issues/], ["🙂", /letters/]]) {
      const res = await rename(name);
      expect(res.body.message).toMatch(says);
      expect(await section("Up Next")).toBe(id);
    }
    expect((await agent.patch(`/task-sections/${id}`).set(me.auth).send({ color: "#112233" })).status).toBe(200);
    expect(await labelNames()).toContain("status/up-next");
  });

  it("lists what a card can be tagged with", async () => {
    await api("POST", `${repo}/labels`, { name: "area/map", color: "#0000ff", exclusive: true });
    const tagsFor = (who) => agent.get(`/forgejo/links/${listId}/tags`).set(who.auth);
    const { body } = await tagsFor(me);
    expect(body.tags).toEqual([{ name: "area/map", color: "#0000ff", exclusive: true }, { name: "bug", color: "#0e8a16", exclusive: false }]); // no columns, no priorities
    const dana = await signUp("Dana");
    expect((await tagsFor(dana)).status).toBe(404);
    await agent.post("/task-list-shares").set(me.auth).send({ listId, sharedWithUserEmail: dana.email, permission: "view" });
    expect((await tagsFor(dana)).body).toEqual(body); // read with the owner's account
    await agent.delete(`/forgejo/accounts/${account.id}`).set(me.auth);
    expect((await tagsFor(me)).body).toEqual({ tags: null });
  });

  it("starts a repo without labels off with columns", async () => {
    const name = `e${nanoid(8).replace(/[^a-z0-9]/gi, "x")}`;
    await api("POST", "/user/repos", { name });
    const at = `/forgejo/accounts/${account.id}/repos/mike/${name}`;
    const { starters, labels: none } = (await agent.get(at).set(me.auth)).body;
    expect([starters, none]).toEqual([["Planned", "In Progress", "Review", "Waiting"], []]);
    expect((await agent.get(at.replace(name, repo.split("/").at(-1))).set(me.auth)).body.starters).toEqual([]);
    const link = (body) => agent.post("/forgejo/links").set(me.auth).send({ accountId: account.id, owner: "mike", repo: name, labelIds: [], ...body });
    const sectionsOf = async (id) => (await agent.get("/tasks/board").query({ listId: id }).set(me.auth)).body.sections.map((s) => s.name);
    const made = (await link({ newColumns: ["Planned", "QA Ready"] })).body.link;
    expect(made.columns.map((c) => c.labelName)).toEqual(["status/planned", "status/qa-ready"]);
    expect(await sectionsOf(made.listId)).toEqual(["Planned", "QA Ready", "Done"]);
    // A board linked before, with nothing but Done.
    const bare = (await link({})).body.link;
    expect(bare.starters).toHaveLength(4);
    const add = (names) => agent.post(`/forgejo/links/${bare.listId}/columns`).set(me.auth).send({ names });
    expect((await add(["Planned", "🙂"])).status).toBe(400);
    expect(await sectionsOf(bare.listId)).toEqual(["Done"]); // all or none
    const res = await agent.post(`/forgejo/links/${bare.listId}/columns`).set(me.auth).send({ names: bare.starters });
    expect(res.body.link.starters).toEqual([]);
    expect(await sectionsOf(bare.listId)).toEqual(["Planned", "In Progress", "Review", "Waiting", "Done"]);
    expect((await api("GET", `/repos/mike/${name}/labels`)).map((l) => l.name).sort()).toEqual(["status/in-progress", "status/planned", "status/qa-ready", "status/review", "status/waiting"]);
  });

  it("keeps a column here only when the person has no account there", async () => {
    await agent.delete(`/forgejo/accounts/${account.id}`).set(me.auth);
    const before = await labelNames();
    const made = await addSection("Someday");
    expect(made.status).toBe(201);
    expect(made.body.labelError).toMatch(/connect your own/);
    expect(await labelNames()).toEqual(before);
    expect((await agent.patch(`/task-sections/${await section("Planned")}`).set(me.auth).send({ name: "Soon" })).status).toBe(200);
    expect(await labelNames()).toEqual(before);
  });

  it("answers a webhook only with the right signature", async () => {
    const { webhook } = (await agent.get(`/forgejo/links/${listId}`).set(me.auth)).body.link;
    const path = new URL(webhook.url).pathname;
    const text = JSON.stringify({ action: "opened" });
    const signed = (secret) => createHmac("sha256", secret).update(text).digest("hex");
    // Linking put the webhook in the repo already.
    expect(context.db.prepare("SELECT hook_id FROM forgejo_links").get().hook_id).toBe(real ? null : 900);
    const send = (signature) => agent.post(path).set("content-type", "application/json").set("x-forgejo-signature", signature).send(text);
    expect((await send(signed("wrong"))).status).toBe(404);
    expect((await agent.post(path).send({})).status).toBe(404);
    expect((await agent.post("/forgejo/webhook/nope").send({})).status).toBe(404);
    await api("PATCH", `${repo}/issues/2`, { title: "Renamed" });
    expect((await send(signed(webhook.secret))).status).toBe(202);
    await expect.poll(() => card("Renamed"), { timeout: 4000 }).toBeTruthy();
    expect((await agent.get(`/forgejo/links/${listId}`).set(me.auth)).body.link.live).toBe(true);

    // A deleted comment leaves no trace on the issue: the webhook's number is what finds it.
    const one = await card("One");
    const [said] = await api("GET", `${repo}/issues/1/comments`);
    await api("DELETE", `${repo}/issues/comments/${said.id}`);
    const deleted = JSON.stringify({ action: "deleted", issue: { number: 1 } });
    const signature = createHmac("sha256", webhook.secret).update(deleted).digest("hex");
    await agent.post(path).set("content-type", "application/json").set("x-forgejo-signature", signature).send(deleted);
    await expect.poll(async () => (await agent.get(`/tasks/${one.id}/notes`).set(me.auth)).body.notes.length, { timeout: 4000 }).toBe(1);
  });

  it("keeps the people list and the link to the owner", async () => {
    const people = (await agent.get(`/forgejo/links/${listId}/people`).set(me.auth)).body.people;
    expect(people.find((p) => p.login === "helper-bot")).toMatchObject({ isBot: true, onBoard: true });
    const put = await agent.put(`/forgejo/links/${listId}/people`).set(me.auth).send({ people: [{ login: "helper-bot", isBot: false }] });
    expect(put.body.members.map((m) => [m.login ?? "me", m.role])).toEqual([["me", "owner"], ["helper-bot", "collaborator"]]);
    const other = await signUp("Other");
    for (const res of [
      await agent.get(`/forgejo/links/${listId}`).set(other.auth),
      await agent.delete(`/forgejo/links/${listId}`).set(other.auth),
      await agent.get(`/forgejo/accounts/${account.id}/repos`).set(other.auth),
      await agent.delete(`/forgejo/accounts/${account.id}`).set(other.auth),
    ]) expect(res.status).toBe(404);
    expect((await agent.delete(`/forgejo/links/${listId}`).set(me.auth)).status).toBe(200);
    expect((await patch((await card("One")).id, { title: "Local now" })).status).toBe(200);
    expect((await issue(1)).title).toBe("One");

    const again = await agent.post("/forgejo/links").set(me.auth).send({ listId, accountId: account.id, owner: "mike", repo: repo.split("/").at(-1), labelIds: [labels["status/planned"]] });
    expect(again.status).toBe(201);
    await sync();
    const { tasks, sections } = await board();
    expect(tasks.map((t) => t.title).sort()).toEqual(["One", "Three", "Two"]); // the same cards, as the repo has them
    expect(sections).toHaveLength(3);
    expect((await agent.get(`/tasks/${(await card("One")).id}/notes`).set(me.auth)).body.notes).toHaveLength(2);
  });

  it("keeps everyone an issue is assigned to", async () => {
    const one = await card("One");
    const { members } = await board();
    const [dana, bot] = ["dana", "helper-bot"].map((l) => members.find((m) => m.login === l).id);
    const people = async (n) => ((await issue(n)).assignees ?? []).map((a) => a.login).sort();
    expect((await patch(one.id, { assigneeIds: [dana, bot] })).body.task).toMatchObject({ assigneeId: dana, assigneeIds: [dana, bot] });
    expect(await people(1)).toEqual(["dana", "helper-bot"]);
    // Someone added there meanwhile stays when another is taken off here.
    await api("PATCH", `${repo}/issues/1`, { assignees: ["dana", "helper-bot", "mike"] });
    expect((await patch(one.id, { assigneeIds: [bot] })).status).toBe(200);
    expect(await people(1)).toEqual(["helper-bot", "mike"]);
    expect((await card("One")).assigneeIds).toEqual([bot, me.id]);
    await api("PATCH", `${repo}/issues/1`, { assignees: [] });
    await sync();
    expect(await card("One")).toMatchObject({ assigneeId: null, assigneeIds: [] });
    const made = (await agent.post("/tasks").set(me.auth).send({ listId, title: "Both", assigneeIds: [dana, bot] })).body.task;
    expect(made.assigneeIds).toEqual([dana, bot]);
    expect(await people((await card("Both")).issueNumber)).toEqual(["dana", "helper-bot"]);
  });

  it("carries what blocks an issue both ways", async () => {
    const [one, two] = [await card("One"), await card("Two")];
    const add = (id, taskId) => agent.post(`/tasks/${id}/blockers`).set(me.auth).send({ taskId });
    expect((await add(one.id, two.id)).status).toBe(200);
    expect((await api("GET", `${repo}/issues/1/dependencies`)).map((i) => i.number)).toEqual([2]);
    expect((await card("One")).blockedBy).toMatchObject([{ number: 2, title: "Two", open: true, taskId: two.id }]);
    expect((await card("Two")).blocks).toMatchObject([{ number: 1, title: "One" }]);
    const back = await add(two.id, one.id);
    expect([back.status, back.body.message]).toEqual([409, "Those two issues would block each other."]);
    const early = await patch(one.id, { isDone: true });
    expect(early.status).toBe(409);
    expect(early.body.message).toContain("blocked by another one");
    expect((await card("One")).isDone).toBe(false);
    expect((await patch(two.id, { isDone: true })).status).toBe(200);
    expect((await card("One")).blockedBy[0].open).toBe(false);
    expect((await patch(one.id, { isDone: true })).status).toBe(200);
    await patch(one.id, { isDone: false });
    const name = repo.slice("/repos/".length);
    await api("DELETE", `${repo}/issues/1/dependencies`, { owner: "mike", repo: name.split("/")[1], index: 2 });
    await sync();
    expect((await card("One")).blockedBy).toEqual([]);
  });

  it("shows the pull requests that close an issue", async () => {
    await api("POST", `${repo}/contents/a.txt`, { message: "a", content: "YQ==", branch: "main" });
    await api("POST", `${repo}/contents/b.txt`, { message: "b", content: "YQ==", branch: "main", new_branch: "fix" });
    const pull = await api("POST", `${repo}/pulls`, { title: "Fix them", head: "fix", base: "main", body: "Closes #1, #2. See #3" });
    await sync();
    expect((await card("One")).pulls).toEqual([{ number: pull.number, title: "Fix them", url: pull.html_url, state: "open", checks: "", review: "" }]);
    expect((await card("Two")).pulls.length).toBe(1);
    expect((await card("Three")).pulls).toEqual([]);
    await api("POST", `${repo}/statuses/${pull.head.sha}`, { state: "failure", context: "ci" });
    await api("POST", `${repo}/pulls/${pull.number}/reviews`, { event: "APPROVED", body: "ok" }, forge.token("dana"));
    await sync();
    expect((await card("One")).pulls).toMatchObject([{ checks: "failed", review: "approved" }]);
    await api("POST", `${repo}/pulls/${pull.number}/merge`, { Do: "merge" });
    await sync();
    expect((await card("Two")).pulls).toMatchObject([{ state: "merged" }]);
  }, 20_000);

  it("ticks a checkbox in the issue's text or a comment, and only that", async () => {
    const text = "Pick:\n\n - [ ] <!-- approve=a -->[A](pulls/1)\n - [ ] <!-- approve=b -->B\n - [ ] <!-- approve=b -->B";
    await api("PATCH", `${repo}/issues/1`, { body: text });
    const said = await api("POST", `${repo}/issues/1/comments`, { body: "* [x] done" }, forge.token("dana"));
    await sync();
    const one = await card("One");
    const thread = async () => (await agent.get(`/tasks/${one.id}/notes`).set(me.auth)).body;
    const { notes, repoUrl } = await thread();
    expect(repoUrl).toBe(`${forge.url}${repo.slice("/repos".length)}`);
    const tick = (note, index, line, checked) => agent.patch(`/tasks/${one.id}/notes/${note.id}/checkbox`).set(me.auth).send({ index, line, checked });
    // Someone put a line above it meanwhile: the line itself is found, and what else changed stays.
    await api("PATCH", `${repo}/issues/1`, { body: `New\n${text}` });
    const res = await tick(notes[0], 4, " - [ ] <!-- approve=b -->B", true);
    expect(res.status).toBe(200);
    const lines = `New\n${text}`.split("\n");
    lines[4] = " - [x] <!-- approve=b -->B";
    expect((await issue(1)).body).toBe(lines.join("\n"));
    expect((await thread()).notes[0].body).toBe(lines.join("\n"));
    expect((await tick(notes[0], 0, "- [ ] not there", true)).status).toBe(409);
    expect((await tick(notes.at(-1), 0, "* [x] done", false)).status).toBe(200);
    expect((await api("GET", `${repo}/issues/1/comments`)).find((c) => c.id === said.id).body).toBe("* [ ] done");
  });

  it("tells what happened to an issue", async () => {
    const one = await card("One");
    const history = async () => (await agent.get(`/tasks/${one.id}/history`).set(me.auth)).body.history;
    const before = (await history()).length;
    await patch(one.id, { sectionId: await section("In Progress") });
    await patch(one.id, { title: "One, again", isDone: true });
    const now = (await history()).slice(before ? before - 1 : 0);
    const labels = now.findLast((e) => e.kind === "labels");
    expect(labels.added.map((l) => l.name)).toContain("status/in-progress");
    expect(labels.added[0].color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(labels.actor.name).toBeTruthy();
    expect(now.find((e) => e.kind === "renamed").text).toBe("One, again");
    expect(now.at(-1).kind).toBe("closed");
    const plain = (await agent.post("/tasks").set(me.auth).send({ listId: (await agent.post("/task-lists").set(me.auth).send({ name: "Own" })).body.list.id, title: "Own" })).body.task;
    expect((await agent.get(`/tasks/${plain.id}/history`).set(me.auth)).body.history).toEqual([]);
  });

  it("tells the owner what others did, once, and nothing they did themselves", async () => {
    const mine = async () => (await agent.get("/notifications").set(me.auth)).body.notifications.filter((n) => n.type === "task_issue");
    expect(await mine()).toEqual([]); // what was there when the board was linked is no news
    await new Promise((r) => setTimeout(r, real ? 1100 : 0));
    await api("POST", `${repo}/issues/2/comments`, { body: "**Done** with [this](http://x)\n\n<!-- mark -->" }, forge.token("dana"));
    await api("PUT", `${repo}/issues/2/labels`, { labels: [labels["status/in-progress"], labels.bug] }, forge.token("dana"));
    await api("POST", `${repo}/issues/1/comments`, { body: "Mine" }, forge.token("mike"));
    await sync();
    await sync();
    const got = await mine();
    const two = await card("Two");
    expect(got.map((n) => [n.title, n.resourceId, n.listId, n.isRead])).toEqual([["#2 Two", two.id, listId, false]]);
    expect(got[0].message).toMatch(/ moved this to In Progress, added bug and commented: Done with this$/);
    await patch(two.id, { title: "Two!" });
    await sync();
    expect((await mine()).length).toBe(1);
  });
});
