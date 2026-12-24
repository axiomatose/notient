/** The part of GitHub's API Notient uses, in memory, at the paths a GitHub Enterprise Server has. */
import { createServer } from "node:http";

const CLOSING = ["Done", "Not planned", "Duplicate"];

export async function startFakeGithub() {
  const users = [{ id: 1, login: "mona", type: "User" }, { id: 2, login: "robo", type: "Bot" }, { id: 3, login: "guest", type: "User" }];
  const priority = { fullDatabaseId: "501", name: "Priority", options: ["Urgent", "High", "Medium", "Low"].map((name) => ({ name })) };
  const repo = { labels: [{ id: 11, name: "bug", color: "d73a4a" }, { id: 12, name: "later", color: "cccccc" }], issues: [], comments: [], hooks: [], pulls: [], fields: [priority, { fullDatabaseId: "502", name: "Target date" }] };
  let ids = 1000;
  let clock = Date.now() - 3_600_000;
  const now = () => new Date((clock += 1000)).toISOString().replace(/\.\d+Z/, "Z");
  const calls = [];
  const label = (name) => repo.labels.find((l) => l.name === name) ?? (repo.labels.push({ id: ++ids, name, color: "ededed" }), repo.labels.at(-1));
  const user = (login) => ({ ...users.find((u) => u.login === login), avatar_url: "https://example.invalid/a.png" });
  const shown = ({ waits: _, ...i }) => ({
    ...i,
    id: i.number * 10,
    labels: i.labels.map(label),
    status: { name: i.status },
    user: user(i.user),
    assignees: i.assignees.map(user),
    comments: repo.comments.filter((c) => c.issue === i.number).length,
    html_url: `https://github.test/mona/app/issues/${i.number}`,
    issue_field_values: Object.entries(i.values).map(([id, v]) => (id === "501" ? { issue_field_id: 501, value: v, single_select_option: { name: v } } : { issue_field_id: Number(id), value: v })),
  });

  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, "http://x");
    const answer = (status, data) => {
      const text = data === undefined ? "" : JSON.stringify(data);
      const etag = `"${Buffer.from(text).toString("base64url").slice(-40)}${text.length}"`;
      const same = req.method === "GET" && req.headers["if-none-match"] === etag;
      calls.push(`${same ? 304 : status} ${req.method} ${url.pathname}`);
      res.writeHead(same ? 304 : status, { "content-type": "application/json", etag });
      res.end(same ? "" : text);
    };
    const me = users.find((u) => req.headers.authorization === `Bearer ${u.login}-token-0123456789`);
    if (!me) return answer(401, { message: "Bad credentials" });
    const push = me.login !== "guest";
    if (url.pathname === "/api/graphql") {
      if (body.query.includes("viewer")) {
        const node = { name: "app", nameWithOwner: "mona/app", isArchived: false, hasIssuesEnabled: true, viewerPermission: push ? "ADMIN" : "READ", owner: { login: "mona" }, issues: { totalCount: repo.issues.filter((i) => i.state === "open" && !i.pull_request).length } };
        return answer(200, { data: { viewer: { repositories: { pageInfo: { hasNextPage: false }, nodes: [node] } } } });
      }
      const node = (n) => repo.issues.find((i) => i.number === n);
      const inRepo = { nameWithOwner: "mona/app" };
      if (body.query.includes("blockedBy")) {
        const nodes = repo.issues.filter((i) => i.state === "open" && !i.pull_request).map((i) => ({
          number: i.number,
          blockedBy: { nodes: (i.waits ?? []).map((n) => ({ number: n, title: node(n).title, url: shown(node(n)).html_url, state: node(n).state.toUpperCase(), repository: inRepo })).concat(repo.elsewhere && i.number === 1 ? repo.elsewhere : []) },
        }));
        return answer(200, { data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes } } } });
      }
      if (body.query.includes("pullRequests")) {
        if (repo.noPulls) return answer(200, { data: { repository: null }, errors: [{ message: "Resource not accessible by personal access token" }] });
        const of = (open) => ({ nodes: repo.pulls.filter((p) => (p.state === "OPEN") === open).map((p) => ({ ...p, closingIssuesReferences: { nodes: p.closes.map((number) => ({ number, repository: inRepo })) } })) });
        return answer(200, { data: { repository: { open: of(true), closed: of(false) } } });
      }
      return answer(200, { data: { repository: { issueFields: { nodes: repo.fields } } } });
    }
    const path = url.pathname.replace("/api/v3", "");
    if (path === "/user") return answer(200, user(me.login));
    if (!path.startsWith("/repos/mona/app")) return answer(404, { message: "Not Found" });
    const rest = path.slice("/repos/mona/app".length);
    const page = (rows) => {
      const size = Number(url.searchParams.get("per_page") ?? 30);
      const at = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
      return answer(200, rows.slice(at, at + size));
    };
    const since = Date.parse(url.searchParams.get("since") ?? "") || 0;
    const apply = (i) => {
      if (body.title !== undefined) i.title = body.title;
      if (body.body !== undefined) i.body = body.body;
      if (push && body.labels) i.labels = body.labels;
      if (push && body.assignees) i.assignees = body.assignees;
      if (push) for (const v of body.issue_field_values ?? []) i.values[v.field_id] = v.value;
      if (body.status && push) Object.assign(i, { status: body.status, state: CLOSING.includes(body.status) ? "closed" : "open" });
      if (body.state && body.state !== i.state) Object.assign(i, { state: body.state, status: body.state === "closed" ? "Done" : "Backlog" });
      i.closed_at = i.state === "closed" ? (i.closed_at ?? now()) : null;
      i.updated_at = now();
    };
    if (rest === "") return answer(200, { name: "app", owner: { login: "mona" }, has_issues: true });
    if (rest === "/labels") return req.method === "GET" ? page(repo.labels) : answer(201, Object.assign(label(body.name), body.color ? { color: body.color } : {}));
    if (rest.startsWith("/labels/")) {
      const l = repo.labels.find((x) => x.name === decodeURIComponent(rest.slice(8)));
      if (!l) return answer(404, { message: "Not Found" });
      for (const i of repo.issues) i.labels = i.labels.map((n) => (n === l.name ? body.new_name : n));
      return answer(200, Object.assign(l, { name: body.new_name }));
    }
    if (rest === "/assignees") return page(["mona", "robo"].map(user));
    if (rest === "/hooks") return repo.hooks.push(body) && answer(201, { id: 77 });
    if (rest === "/hooks/77") return (repo.hooks.length = 0), answer(204);
    if (rest === "/issues" && req.method === "GET") {
      const state = url.searchParams.get("state") ?? "open";
      return page(repo.issues.filter((i) => (state === "all" || i.state === state) && Date.parse(i.updated_at) >= since).map(shown));
    }
    if (rest === "/issues") {
      const at = now();
      const i = { number: repo.issues.length + 1, title: "", body: null, state: "open", status: "Backlog", labels: [], assignees: [], values: {}, user: me.login, created_at: at, updated_at: at, closed_at: null, ...(body.pull ? { pull_request: {} } : {}) };
      repo.issues.push(i);
      apply(i);
      return answer(201, shown(i));
    }
    const comment = (c) => ({ ...c, user: user(c.user), issue_url: `http://x/repos/mona/app/issues/${c.issue}` });
    let m = /^\/issues\/(\d+)\/dependencies\/blocked_by(?:\/(\d+))?$/.exec(rest);
    if (m) {
      const of = repo.issues.find((i) => i.number === Number(m[1])); // its updated_at stays: GitHub does the same
      if (req.method === "GET") return page((of.waits ?? []).map((n) => ({ id: n * 10, number: n, repository_url: "http://x/repos/mona/app" })));
      if (!push) return answer(403, { message: "Must have push access" });
      of.waits = req.method === "POST" ? [...(of.waits ?? []), body.issue_id / 10] : of.waits.filter((n) => n !== Number(m[2]) / 10);
      return answer(201, shown(of));
    }
    if (rest === "/issues/comments") return page(repo.comments.filter((c) => Date.parse(c.updated_at) >= since).map(comment));
    m = /^\/issues\/comments\/(\d+)$/.exec(rest);
    if (m) return (repo.comments = repo.comments.filter((c) => c.id !== Number(m[1]))), answer(204);
    m = /^\/issues\/(\d+)(\/comments|\/issue-field-values\/(\d+))?$/.exec(rest);
    const i = m && repo.issues.find((x) => x.number === Number(m[1]));
    if (!i) return answer(404, { message: "Not Found" });
    if (m[3]) return delete i.values[m[3]], answer(204);
    if (m[2] && req.method === "GET") return page(repo.comments.filter((c) => c.issue === i.number).map(comment));
    if (m[2]) {
      const c = { id: ++ids, issue: i.number, body: body.body, user: me.login, created_at: (i.updated_at = now()), updated_at: i.updated_at };
      repo.comments.push(c);
      return answer(201, comment(c));
    }
    if (req.method === "PATCH") apply(i);
    return answer(200, shown(i));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, repo, calls, stop: () => new Promise((done) => server.close(done)) };
}
