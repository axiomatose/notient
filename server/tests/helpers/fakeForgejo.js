/** The part of Forgejo's API Notient uses, in memory. The same tests run against a real one: see forgejo.test.js. */
import { createServer } from "node:http";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export async function startFakeForgejo() {
  const users = ["mike", "helper-bot", "dana"].map((login, i) => ({ id: i + 1, login, full_name: login === "dana" ? "Dana Doe" : "" }));
  const repos = new Map();
  let base = "";
  let ids = 100;
  let clock = Date.now() - 3_600_000;
  const now = () => new Date((clock += 1000)).toISOString();
  const shownUser = (u) => ({ ...u, avatar_url: `${base}/avatars/${u.login}` });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const answer = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    if (url.pathname.startsWith("/avatars/")) {
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(PNG);
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const me = users.find((u) => req.headers.authorization === `token ${u.login}-token-0123456789`);
    if (!me) return answer(401, { message: "invalid token" });
    const path = url.pathname.replace("/api/v1", "");
    const page = (rows) => {
      const limit = Number(url.searchParams.get("limit") ?? 30);
      const at = (Number(url.searchParams.get("page") ?? 1) - 1) * limit;
      return answer(200, rows.slice(at, at + limit));
    };
    if (path === "/user") return answer(200, shownUser(me));
    if (path === "/user/repos" && req.method === "GET") return page([...repos.values()].map((r) => ({ ...r.info, open_issues_count: r.issues.filter((i) => i.state === "open").length })));
    if (path === "/user/repos") {
      const info = { name: body.name, full_name: `${me.login}/${body.name}`, owner: shownUser(me), has_issues: true, archived: false, permissions: { push: true } };
      repos.set(info.full_name, { info, labels: [], people: [me], issues: [], comments: [], pulls: [] });
      return answer(201, info);
    }
    const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    const repo = m && repos.get(m[1]);
    if (!repo) return answer(404, { message: "not found" });
    const rest = m[2] ?? "";
    const labelsOf = (list) => repo.labels.filter((l) => list.includes(l.id));
    const shown = (i) => ({
      ...i,
      labels: labelsOf(i.labels),
      user: shownUser(i.user),
      assignees: i.assignees.length ? i.assignees.map((l) => shownUser(users.find((u) => u.login === l))) : null,
      comments: repo.comments.filter((c) => c.issue === i.number).length,
      html_url: `${base}/${m[1]}/issues/${i.number}`,
      pull_request: null,
    });
    if (rest === "") return answer(200, repo.info);
    if (rest === "/labels" && req.method === "GET") return page(repo.labels);
    if (rest === "/labels") {
      const label = { id: ++ids, name: body.name, color: body.color.replace("#", ""), exclusive: body.exclusive === true, is_archived: false };
      repo.labels.push(label);
      return answer(201, label);
    }
    if (rest.startsWith("/labels/")) {
      const label = repo.labels.find((l) => l.id === Number(rest.split("/")[2]));
      if (!label) return answer(404, { message: "not found" });
      return answer(200, Object.assign(label, body));
    }
    if (rest === "/hooks" || rest.startsWith("/hooks/")) return answer(req.method === "DELETE" ? 204 : 201, req.method === "DELETE" ? undefined : { id: 900 });
    if (rest === "/assignees") return answer(200, repo.people.map(shownUser));
    if (rest.startsWith("/collaborators/")) {
      repo.people.push(users.find((u) => u.login === rest.split("/")[2]));
      return answer(204);
    }
    // An exclusive label takes the place of the others in its scope.
    const exclusive = (list) => list.filter((id, i) => {
      const l = repo.labels.find((x) => x.id === id);
      return !l.exclusive || !list.slice(i + 1).some((o) => { const x = repo.labels.find((y) => y.id === o); return x.exclusive && x.name.split("/")[0] === l.name.split("/")[0]; });
    });
    const due = (b) => (b.due_date ? `${b.due_date.slice(0, 10)}T23:59:59Z` : null);
    if (rest === "/issues" && req.method === "GET") {
      const state = url.searchParams.get("state") ?? "open";
      const since = Date.parse(url.searchParams.get("since") ?? 0) || 0;
      return page(repo.issues.filter((i) => (state === "all" || i.state === state) && Date.parse(i.updated_at) >= since).map(shown));
    }
    if (rest === "/issues") {
      const at = now();
      const issue = { id: ++ids, number: repo.issues.length + 1, title: body.title, body: body.body ?? "", state: "open", labels: exclusive(body.labels ?? []), assignees: body.assignees ?? [], user: me, due_date: due(body), created_at: at, updated_at: at, closed_at: null };
      repo.issues.push(issue);
      return answer(201, shown(issue));
    }
    if (rest === "/issues/comments") {
      const since = Date.parse(url.searchParams.get("since"));
      return page(repo.comments.filter((c) => Date.parse(c.updated_at) >= since).map((c) => ({ ...c, issue_url: `${base}/${m[1]}/issues/${c.issue}` })));
    }
    if (rest.startsWith("/issues/comments/")) {
      const c = repo.comments.find((x) => x.id === Number(rest.split("/")[3]));
      if (!c) return answer(404, { message: "gone" });
      if (req.method === "DELETE") repo.comments.splice(repo.comments.indexOf(c), 1);
      else Object.assign(c, { body: body.body, updated_at: now() });
      return answer(req.method === "DELETE" ? 204 : 200, req.method === "DELETE" ? undefined : c);
    }
    // Enough of pull requests to read: what they close, their checks and reviews.
    if (rest.startsWith("/contents/")) return answer(201, {});
    if (rest === "/pulls" && req.method === "GET") return page(repo.pulls.filter((p) => p.state === url.searchParams.get("state")));
    if (rest === "/pulls") {
      const number = 50 + repo.pulls.length;
      const pull = { number, title: body.title, body: body.body, state: "open", draft: /^WIP:/.test(body.title), merged: false, html_url: `${base}/${m[1]}/pulls/${number}`, head: { sha: `sha${number}` }, checks: "", reviews: [] };
      repo.pulls.push(pull);
      return answer(201, pull);
    }
    const pm = /^\/(?:pulls\/(\d+)|commits\/sha(\d+)|statuses\/sha(\d+))(\/reviews|\/status|\/merge)?$/.exec(rest);
    if (pm) {
      const pull = repo.pulls.find((p) => p.number === Number(pm[1] ?? pm[2] ?? pm[3]));
      if (pm[3]) return (pull.checks = body.state), answer(201, {});
      if (pm[4] === "/status") return answer(200, { state: pull.checks });
      if (pm[4] === "/merge") return Object.assign(pull, { state: "closed", merged: true }), answer(200);
      if (pm[4] === "/reviews" && req.method === "GET") return answer(200, pull.reviews);
      if (pm[4] === "/reviews") return pull.reviews.push({ user: me, state: body.event === "APPROVED" ? "APPROVED" : "REQUEST_CHANGES" }), answer(200, {});
    }
    const dm = /^\/issues\/(\d+)\/dependencies$/.exec(rest);
    if (dm) {
      const of = repo.issues.find((i) => i.number === Number(dm[1]));
      of.waits ??= [];
      if (req.method === "GET") return answer(200, of.waits.map((n) => ({ ...shown(repo.issues.find((i) => i.number === n)), repository: { full_name: m[1] } })));
      if (repo.issues.find((i) => i.number === body.index).waits?.includes(of.number)) return answer(500, { message: "circular dependencies exist" });
      of.waits = req.method === "POST" ? [...of.waits, body.index] : of.waits.filter((n) => n !== body.index);
      of.updated_at = now();
      return answer(201, shown(of));
    }
    const tm = /^\/issues\/(\d+)\/timeline$/.exec(rest);
    if (tm) return page((repo.events ??= []).filter((e) => e.issue === Number(tm[1])).map((e) => ({ ...e, user: shownUser(e.user) })));
    const tell = (n, type, more = {}) => (repo.events ??= []).push({ id: ++ids, issue: n, type, user: me, created_at: now(), ...more });
    const im = /^\/issues\/(\d+)(\/labels|\/comments)?$/.exec(rest);
    const issue = im && repo.issues.find((i) => i.number === Number(im[1]));
    if (!issue) return answer(404, { message: "not found" });
    if (req.method !== "GET") issue.updated_at = now();
    if (im[2] === "/labels") {
      const had = issue.labels;
      issue.labels = exclusive(req.method === "PUT" ? body.labels : [...issue.labels, ...body.labels]);
      for (const l of labelsOf(had.filter((id) => !issue.labels.includes(id)))) tell(issue.number, "label", { label: l, body: "" });
      for (const l of labelsOf(issue.labels.filter((id) => !had.includes(id)))) tell(issue.number, "label", { label: l, body: "1" });
      return answer(200, labelsOf(issue.labels));
    }
    if (im[2] === "/comments" && req.method === "GET") return answer(200, repo.comments.filter((c) => c.issue === issue.number).map((c) => ({ ...c, user: shownUser(c.user) })));
    if (im[2] === "/comments") {
      const c = { id: ++ids, issue: issue.number, body: body.body, user: me, created_at: issue.updated_at, updated_at: issue.updated_at };
      repo.comments.push(c);
      tell(issue.number, "comment", { body: body.body, created_at: issue.updated_at });
      return answer(201, { ...c, user: shownUser(me) });
    }
    if (req.method === "DELETE") {
      repo.issues.splice(repo.issues.indexOf(issue), 1);
      return answer(204);
    }
    if (req.method === "PATCH") {
      if (body.title && body.title !== issue.title) tell(issue.number, "change_title", { new_title: body.title });
      if (body.state && body.state !== issue.state) tell(issue.number, body.state === "closed" ? "close" : "reopen");
      for (const key of ["title", "body", "assignees"]) if (body[key] !== undefined) issue[key] = body[key];
      if (body.state === "closed" && issue.waits?.some((n) => repo.issues.find((i) => i.number === n).state === "open")) {
        return answer(412, { message: "cannot close this issue because it still has open dependencies" });
      }
      if (body.state) Object.assign(issue, { state: body.state, closed_at: body.state === "closed" ? now() : null });
      if (body.due_date) issue.due_date = due(body);
      if (body.unset_due_date) issue.due_date = null;
      return answer(201, shown(issue));
    }
    return answer(200, shown(issue));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${server.address().port}`;
  return { url: base, token: (login) => `${login}-token-0123456789`, admin: "mike-token-0123456789", stop: () => new Promise((done) => server.close(done)) };
}
