/** Boards linked to a GitHub repo, on a stand-in for its API. What is shared with Forgejo is tested in forgejo.test.js. */
import { createHmac } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { createTestContext } from "./helpers/testUtils.js";
import { startFakeGithub } from "./helpers/fakeGithub.js";

process.env.NOTIENT_ALLOW_LOCAL_FEEDS = "1";

describe("github boards", () => {
  let hub, context, agent, me, listId, account;
  const api = async (method, path, body) => {
    const res = await fetch(`${hub.url}/api/v3/repos/mona/app${path}`, { method, headers: { authorization: "Bearer mona-token-0123456789" }, body: body && JSON.stringify(body) });
    return res.status === 204 ? null : res.json();
  };
  const issue = (n) => hub.repo.issues.find((i) => i.number === n);
  const board = async () => (await agent.get("/tasks/board").query({ listId }).set(me)).body;
  const card = async (title) => (await board()).tasks.find((t) => t.title === title);
  const section = async (name) => (await board()).sections.find((s) => s.name === name)?.id;
  const sync = async () => expect((await agent.post(`/forgejo/links/${listId}/sync`).set(me)).body.message ?? "").toBe("");
  const patch = async (title, data) => agent.patch(`/tasks/${(await card(title)).id}`).set(me).send(data);
  const connect = (login) => agent.post("/forgejo/accounts").set(me).send({ provider: "github", baseUrl: hub.url, token: `${login}-token-0123456789` });

  beforeEach(async () => {
    hub = await startFakeGithub();
    context = await createTestContext();
    agent = request(context.app);
    me = { Authorization: `Bearer ${(await agent.post("/auth/register").send({ email: "mona@example.com", password: "Passw0rd!23", name: "Mona" })).body.token}` };
    await api("POST", "/issues", { title: "One", body: "Text", status: "In progress", labels: ["bug"], issue_field_values: [{ field_id: 501, value: "Urgent" }, { field_id: 502, value: "2027-03-04" }] });
    await api("POST", "/issues", { title: "Two" });
    await api("POST", "/issues", { title: "Three", state: "closed" });
    await api("POST", "/issues", { title: "A pull request", pull: true });
    account = (await connect("mona")).body.account;
    const seen = (await agent.get(`/forgejo/accounts/${account.id}/repos/mona/app`).set(me)).body;
    expect(seen.labels.filter((l) => l.column).map((l) => l.name)).toEqual(["Todo", "In progress", "In review"]);
    expect(seen.labels.map((l) => l.name)).not.toContain("Done");
    expect(seen.people.map((p) => [p.login, p.isBot])).toEqual([["mona", false], ["robo", true]]);
    const labelIds = [...seen.labels.filter((l) => l.column), seen.labels.find((l) => l.name === "later")].map((l) => l.id);
    const made = await agent.post("/forgejo/links").set(me).send({ accountId: account.id, owner: "mona", repo: "app", labelIds, people: [{ login: "robo", isBot: true }] });
    expect(made.status).toBe(201);
    listId = made.body.link.listId;
    await sync();
  });
  afterEach(async () => {
    context.cleanup();
    await hub.stop();
  });

  it("shows statuses and labels as columns, and leaves pull requests out", async () => {
    const b = await board();
    expect(b.sections.map((s) => s.name)).toEqual(["Todo", "In Progress", "In Review", "Later", "Done"]);
    expect(b.tasks.map((t) => t.title).sort()).toEqual(["One", "Three", "Two"]);
    expect(await card("One")).toMatchObject({ sectionId: await section("In Progress"), tags: ["bug"], priority: 3 });
    expect(new Date((await card("One")).dueAt).toISOString().slice(0, 10)).toBe("2027-03-04");
    expect(await card("Two")).toMatchObject({ sectionId: null, tags: [] }); // Backlog
    expect(await card("Three")).toMatchObject({ isDone: true, sectionId: await section("Done") });
    const { repos } = (await agent.get(`/forgejo/accounts/${account.id}/repos`).set(me)).body;
    expect(repos).toEqual([{ owner: "mona", name: "app", fullName: "mona/app", openIssues: 2, canWrite: true }]);
  });

  it("makes and renames labels for columns, and leaves GitHub's own statuses alone", async () => {
    const add = await agent.post("/task-sections").set(me).send({ listId, name: "Up Next", sortOrder: 90 });
    expect(add.body.labelError).toBeUndefined();
    expect(hub.repo.labels.map((l) => l.name)).toContain("status/up-next");
    await patch("Two", { sectionId: add.body.section.id });
    expect(issue(2)).toMatchObject({ status: "Backlog", labels: ["status/up-next"] });
    const rename = async (id, name) => (await agent.patch(`/task-sections/${id}`).set(me).send({ name })).status;
    expect(await rename(add.body.section.id, "Soon")).toBe(200);
    expect(issue(2).labels).toEqual(["status/soon"]);
    expect(await rename(await section("Later"), "Some Day")).toBe(200); // it had no scope, and gets none
    expect(hub.repo.labels.map((l) => l.name)).toContain("some-day");
    const before = hub.repo.labels.length;
    expect(await rename(await section("Todo"), "To Start")).toBe(200);
    expect(hub.repo.labels).toHaveLength(before);
    await sync();
    await sync();
    expect((await card("Two")).sectionId).toBe(await section("Soon"));
    expect(await card("One")).toMatchObject({ sectionId: await section("In Progress") });
  });

  it("lists labels as tags, without statuses and priorities", async () => {
    const { tags } = (await agent.get(`/forgejo/links/${listId}/tags`).set(me)).body;
    expect(tags).toEqual([{ name: "bug", color: "#d73a4a", exclusive: false }]);
  });

  it("moves between statuses and labels", async () => {
    expect((await patch("Two", { sectionId: await section("In Review") })).status).toBe(200);
    expect(issue(2).status).toBe("In review");
    await patch("Two", { sectionId: await section("Later") });
    expect(issue(2)).toMatchObject({ status: "Backlog", labels: ["later"] });
    await patch("Two", { sectionId: null });
    expect(issue(2)).toMatchObject({ status: "Backlog", labels: [] });
    await patch("Two", { sectionId: await section("Done"), isDone: true });
    expect(issue(2)).toMatchObject({ state: "closed", status: "Done" });
    await patch("Two", { sectionId: await section("Todo"), isDone: false });
    expect(issue(2)).toMatchObject({ state: "open", status: "Todo" });
    expect(await card("Two")).toMatchObject({ isDone: false, sectionId: await section("Todo") });
    await patch("Two", { sectionId: await section("Done"), isDone: true });
    await patch("Two", { sectionId: null, isDone: false });
    expect(issue(2)).toMatchObject({ state: "open", status: "Backlog" });
  });

  it("writes priority and due date to the repo's fields", async () => {
    await patch("Two", { priority: 3, dueAt: Date.parse("2027-05-06T13:00:00Z"), dueHasTime: false, tags: ["bug"] });
    expect(issue(2)).toMatchObject({ values: { 501: "High", 502: "2027-05-06" }, labels: ["bug"], status: "Backlog" });
    await patch("Two", { priority: null, dueAt: null });
    expect(issue(2).values).toEqual({});
    await patch("One", { title: "One!" });
    expect(issue(1).values[501]).toBe("Urgent");
    await sync();
    expect(await card("Two")).toMatchObject({ priority: null, dueAt: null });
  });

  it("keeps priority and due date here when the repo has no fields", async () => {
    hub.repo.fields = [];
    await sync();
    const dueAt = Date.parse("2027-05-06T13:00:00Z");
    expect((await patch("Two", { priority: 2, dueAt, dueHasTime: true })).status).toBe(200);
    await api("PATCH", "/issues/2", { title: "Two again" });
    await sync();
    expect(await card("Two again")).toMatchObject({ priority: 2, dueAt });
    const made = await agent.post("/tasks").set(me).send({ listId, title: "Four", dueAt, dueHasTime: true, priority: 1, sectionId: await section("Todo") });
    expect(made.body.task).toMatchObject({ dueAt, priority: 1 });
    expect(issue(5)).toMatchObject({ title: "Four", status: "Todo", values: {} });
  });

  it("says so when GitHub quietly drops a change", async () => {
    await connect("guest");
    const res = await patch("Two", { sectionId: await section("In Review") });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain("didn’t keep that change");
    expect((await card("Two")).sectionId).toBe(null);
  });

  it("puts its webhook in the repo, and reads the issue it names", async () => {
    const [hook] = hub.repo.hooks;
    expect(hook.events).toEqual(expect.arrayContaining(["issues", "issue_comment", "issue_dependencies", "pull_request", "check_suite"]));
    const path = new URL(hook.config.url).pathname;
    const send = (payload) => {
      const text = JSON.stringify(payload);
      return agent.post(path).set("content-type", "application/json").set("x-hub-signature-256", `sha256=${createHmac("sha256", hook.config.secret).update(text).digest("hex")}`).send(text);
    };
    const link = async () => (await agent.get(`/forgejo/links/${listId}`).set(me)).body.link;
    expect(await link()).toMatchObject({ provider: "github", live: false });
    expect((await send({ zen: "ping" })).status).toBe(202);
    expect((await link()).live).toBe(true);
    await api("POST", "/issues", { title: "New one" });
    await send({ action: "opened", issue: { number: 5 } });
    await expect.poll(() => card("New one"), { timeout: 3000 }).toBeTruthy();
    hub.repo.issues.pop();
    await send({ action: "deleted", issue: { number: 5 } });
    await expect.poll(() => card("New one"), { timeout: 3000 }).toBeUndefined();
    await agent.delete(`/forgejo/links/${listId}`).set(me);
    expect(hub.repo.hooks).toEqual([]);
  });

  it("shows the pull requests that close an issue, their checks and review", async () => {
    const pull = { number: 9, title: "Fix one", url: "https://github.test/mona/app/pull/9", state: "OPEN", isDraft: false, reviewDecision: "CHANGES_REQUESTED", statusCheckRollup: { state: "PENDING" }, closes: [1] };
    hub.repo.pulls.push(pull, { ...pull, number: 10, closes: [] });
    await sync();
    expect((await card("One")).pulls).toEqual([{ number: 9, title: "Fix one", url: pull.url, state: "open", checks: "running", review: "changes" }]);
    expect((await card("Two")).pulls).toEqual([]);
    Object.assign(pull, { state: "MERGED", statusCheckRollup: { state: "SUCCESS" }, reviewDecision: "APPROVED" });
    await sync();
    expect((await card("One")).pulls).toMatchObject([{ state: "merged", checks: "passed", review: "approved" }]);
    hub.repo.noPulls = true; // a token that may not read them
    await sync();
    expect((await card("One")).pulls.length).toBe(1);
  });

  it("keeps who blocks what in step, though GitHub does not call it a change", async () => {
    issue(1).waits = [2];
    await sync();
    const two = await card("Two");
    expect((await card("One")).blockedBy).toEqual([{ repo: "mona/app", number: 2, title: "Two", url: two.url, open: true, taskId: two.id }]);
    expect(two.blocks).toMatchObject([{ number: 1, title: "One", open: true }]);
    const at = `/tasks/${(await card("One")).id}/blockers`;
    expect((await agent.delete(at).query({ repo: "mona/app", number: 2 }).set(me)).status).toBe(200);
    expect(issue(1).waits).toEqual([]);
    expect((await agent.post(at).set(me).send({ taskId: two.id })).status).toBe(200);
    expect(issue(1).waits).toEqual([2]);
    await sync();
    expect((await card("One")).blockedBy.length).toBe(1);
  });

  it("tells someone the board is shared with nothing of other repos", async () => {
    issue(1).waits = [2];
    const secret = (number, state) => ({ number, title: `Secret plan ${number}`, url: `https://github.test/mona/secret/issues/${number}`, state, repository: { nameWithOwner: "mona/secret" } });
    hub.repo.elsewhere = [secret(7, "CLOSED"), secret(8, "OPEN")];
    await sync();
    const seen = async (who) => (await agent.get("/tasks/board").query({ listId }).set(who)).body.tasks.find((t) => t.title === "One").blockedBy;
    expect((await seen(me)).map((b) => b.title)).toEqual(["Two", "Secret plan 7", "Secret plan 8"]);
    const ann = { Authorization: `Bearer ${(await agent.post("/auth/register").send({ email: "ann@example.com", password: "Passw0rd!23", name: "Ann" })).body.token}` };
    expect((await agent.post("/task-list-shares").set(me).send({ listId, sharedWithUserEmail: "ann@example.com", permission: "view" })).status).toBeLessThan(300);
    const hers = await seen(ann);
    expect(hers).toMatchObject([{ title: "Two" }, { title: "An issue in another repo", open: true }]); // one line for both
    expect(JSON.stringify(hers)).not.toContain("ecret");
  });

  it("says which service a list is from", async () => {
    const { lists } = (await agent.get("/task-lists").set(me)).body;
    expect(lists.map((l) => [l.name, l.provider])).toContainEqual(["app", "github"]);
    expect(lists.filter((l) => l.id !== listId).every((l) => l.provider === null)).toBe(true);
  });

  it("asks for nothing twice when nothing changed", async () => {
    await sync();
    hub.calls.length = 0;
    await sync();
    const gets = hub.calls.filter((c) => c.includes(" GET "));
    expect(gets.length).toBeGreaterThan(2);
    expect(gets.filter((c) => !c.startsWith("304"))).toEqual([]);
  });
});
