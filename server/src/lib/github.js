/**
 * Component: GitHub API client, in the shape of lib/forgejo.js
 * Documentation: documentation/backend/services/forgejo.md
 *
 * forgejoSync.js works on issues, labels and people as Forgejo gives them. GitHub's are made to look the same here. Its
 * issue status and its Priority field are shown as labels with ids below zero (`status`/`field` true), so a column or a
 * priority can be either.
 */
import { createHash } from "node:crypto";
import { ForgejoError } from "./forgejo.js";
import { safeFetch } from "./safeFetch.js";

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 100;

// The set is GitHub's own and fixed. `closes`: having it closes the issue.
const STATUSES = [
  { id: -1, name: "Draft", color: "8e8e93" },
  { id: -2, name: "Backlog", color: "8e8e93" },
  { id: -3, name: "Todo", color: "007aff" },
  { id: -4, name: "In progress", color: "ff9500" },
  { id: -5, name: "In review", color: "af52de" },
  { id: -6, name: "Done", color: "34c759", closes: true },
  { id: -7, name: "Not planned", color: "8e8e93", closes: true },
  { id: -8, name: "Duplicate", color: "8e8e93", closes: true },
].map((s) => ({ ...s, status: true }));
const statusOf = (name) => STATUSES.find((s) => s.name.toLowerCase() === String(name ?? "").toLowerCase()) ?? null;

const PRIORITIES = ["Urgent", "High", "Medium", "Low"].map((value, i) => ({ id: -101 - i, name: `priority/${value.toLowerCase()}`, value, color: "ff3b30", field: true }));

// Answers by token and address: asking again with the tag GitHub gave costs nothing of the hourly 5,000 when nothing changed.
const kept = new Map();
const KEEP = 400;
const KEEP_BYTES = 300_000;

const person = (u) => ({ id: u?.id ?? 0, login: u?.login ?? "ghost", full_name: u?.name ?? "", avatar_url: u?.avatar_url ?? "", is_bot: u?.type === "Bot" });

function issueOf(raw, fields) {
  const status = statusOf(raw.status?.name);
  const values = raw.issue_field_values ?? [];
  const priority = values.find((v) => v.issue_field_id === fields.priority?.id)?.single_select_option?.name;
  const due = values.find((v) => v.issue_field_id === fields.due?.id)?.value;
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    state: raw.state,
    html_url: raw.html_url,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    closed_at: raw.closed_at,
    comments: raw.comments ?? 0,
    user: person(raw.user),
    assignees: (raw.assignees ?? []).map(person),
    labels: [...(raw.labels ?? []).map((l) => ({ id: l.id, name: l.name, color: l.color })), ...(status ? [status] : []), ...PRIORITIES.filter((p) => p.value === priority)],
    due_date: due ? `${String(due).slice(0, 10)}T12:00:00Z` : null,
    due_known: Boolean(fields.due),
    pull_request: raw.pull_request ?? null,
  };
}

function refusal(status, body, headers, path) {
  const said = typeof body?.message === "string" ? body.message : "";
  if (/create a cycle/i.test(said)) return "Those two issues would block each other.";
  if (status === 401) return "GitHub no longer accepts your token. Connect your account again.";
  if (status === 429 || (status === 403 && (headers.get("retry-after") || headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(said)))) {
    return "GitHub asks Notient to slow down. Try again in a few minutes.";
  }
  if (status === 403) return "Your GitHub token isn’t allowed to do that. It needs read and write for Issues in this repo.";
  if (status === 404) return path.includes("/issues/") ? "That issue is no longer in the repo." : "GitHub can’t find that, or your token can’t see it.";
  if (status === 410) return path.includes("/issues/") ? "That issue was deleted." : "Issues are turned off in that repo.";
  return said ? `GitHub refused: ${said.slice(0, 200)}` : `GitHub answered ${status}.`;
}

export function createGithubClient(baseUrl, token) {
  // github.com, or a GitHub Enterprise Server at its own address. The tests' stand-in answers at /api/v3 as those do.
  const api = baseUrl === "https://github.com" ? "https://api.github.com" : `${baseUrl}/api/v3`;
  const who = createHash("sha256").update(token).digest("base64url").slice(0, 16);

  async function request(method, path, body) {
    const key = `${who} ${api}${path}`;
    const old = method === "GET" ? kept.get(key) : null;
    let res;
    let text;
    try {
      res = await safeFetch(`${api}${path}`, {
        method,
        headers: {
          "User-Agent": "Notient",
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          Authorization: `Bearer ${token}`,
          ...(old ? { "If-None-Match": old.tag } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 304 && old) {
        kept.delete(key);
        kept.set(key, old); // the most lately used stay
        return JSON.parse(old.text);
      }
      text = await res.text();
    } catch {
      throw new ForgejoError(0, "Can’t reach GitHub right now.");
    }
    if (res.status >= 300 && res.status < 400) throw new ForgejoError(res.status, "That repo has moved. Link the board to its new name.");
    if (text.length > MAX_BYTES) throw new ForgejoError(res.status, "GitHub’s answer is too large.");
    let parsed = null;
    try {
      parsed = text === "" ? null : JSON.parse(text);
    } catch {
      if (res.ok) throw new ForgejoError(res.status, "There is no GitHub at that address.");
    }
    if (!res.ok) throw new ForgejoError(res.status === 410 ? 404 : res.status, refusal(res.status, parsed, res.headers, path));
    const tag = method === "GET" && text.length < KEEP_BYTES ? res.headers.get("etag") : null;
    if (tag) {
      kept.delete(key);
      kept.set(key, { tag, text });
      if (kept.size > KEEP) kept.delete(kept.keys().next().value);
    }
    return parsed;
  }

  async function all(path) {
    const rows = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const got = await request("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!Array.isArray(got)) break;
      rows.push(...got);
      if (got.length < 100) break;
    }
    return rows;
  }

  async function graphql(query, variables) {
    // One path with many questions: never kept.
    const got = await request("POST", api.endsWith("/v3") ? "/../graphql" : "/graphql", { query, variables });
    if (!got?.data) throw new ForgejoError(409, `GitHub refused: ${String(got?.errors?.[0]?.message ?? "").slice(0, 200)}`);
    return got.data;
  }

  /** Counted here because REST's open_issues_count has pull requests in it. */
  async function repos() {
    const rows = [];
    let after = null;
    do {
      const { viewer } = await graphql(
        `query($after: String) { viewer { repositories(first: 100, after: $after, affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]) {
          pageInfo { hasNextPage endCursor }
          nodes { name nameWithOwner isArchived hasIssuesEnabled viewerPermission owner { login } issues(states: OPEN) { totalCount } } } } }`,
        { after },
      );
      rows.push(...viewer.repositories.nodes.filter(Boolean));
      after = viewer.repositories.pageInfo.hasNextPage ? viewer.repositories.pageInfo.endCursor : null;
    } while (after && rows.length < 2000);
    return rows.map((r) => ({
      name: r.name,
      full_name: r.nameWithOwner,
      owner: { login: r.owner.login },
      archived: r.isArchived,
      has_issues: r.hasIssuesEnabled,
      open_issues_count: r.issues.totalCount,
      permissions: { push: ["ADMIN", "MAINTAIN", "WRITE"].includes(r.viewerPermission) },
    }));
  }

  function repo(owner, name) {
    const at = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    let known = null;

    /** The Priority and Target date fields, where the repo has them. */
    function fields() {
      known ??= graphql(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issueFields(first: 50) { nodes {
          ... on IssueFieldSingleSelect { fullDatabaseId name options { name } } ... on IssueFieldDate { fullDatabaseId name } } } } }`,
        { owner, name },
      ).then(
        (d) => {
          const nodes = (d.repository?.issueFields?.nodes ?? []).filter((f) => f?.name);
          const named = (n) => nodes.find((f) => f.name.toLowerCase() === n);
          const [priority, due] = [named("priority"), named("target date")];
          return {
            priority: priority?.options ? { id: Number(priority.fullDatabaseId), values: priority.options.map((o) => o.name) } : null,
            due: due && !due.options ? { id: Number(due.fullDatabaseId) } : null,
          };
        },
        () => ({ priority: null, due: null }), // an older server, or a token without them: labels do
      );
      return known;
    }
    const shown = async (raw) => issueOf(raw, await fields());

    /** Without write access GitHub drops labels and assignees and says nothing. */
    function checkKept(raw, { labels, assignees, status }) {
      const has = (list, wanted, key) => wanted.every((w) => list.some((x) => x[key].toLowerCase() === w.toLowerCase()));
      if ((labels && !has(raw.labels, labels, "name")) || (assignees && !has(raw.assignees, assignees, "login")) || (status && raw.status && raw.status.name !== status)) {
        throw new ForgejoError(403, "GitHub didn’t keep that change. Your account needs write access to the repo, and people need to be on it to be assigned.");
      }
    }

    /** Label ids as GitHub takes them: names, a status, a priority. */
    async function split(ids, current = []) {
      const names = new Map([...(await all(`${at}/labels`)), ...current].map((l) => [l.id, l.name]));
      const states = ids.map((id) => STATUSES.find((s) => s.id === id)).filter(Boolean);
      return {
        labels: ids.filter((id) => id > 0 && names.has(id)).map((id) => names.get(id)),
        status: states.filter((s) => !s.closes).at(-1)?.name ?? (states.length === 0 ? "Backlog" : null), // in no column: back to the start
        priority: PRIORITIES.find((p) => ids.includes(p.id))?.value ?? null,
      };
    }
    const dueValue = (f, body) => (f.due && body.due_date ? [{ field_id: f.due.id, value: body.due_date.slice(0, 10) }] : []);
    const plain = ({ title, body, state, assignees }) => JSON.parse(JSON.stringify({ title, body, state, assignees }));

    return {
      hasDue: async () => Boolean((await fields()).due),
      get: () => request("GET", at),
      async labels() {
        const [labels, f, some] = await Promise.all([all(`${at}/labels`), fields(), request("GET", `${at}/issues?state=all&per_page=20`)]);
        const issues = some.filter((i) => !i.pull_request);
        // Statuses are a preview, not in every repo: an issue shows whether this one has them.
        const statuses = issues.length === 0 ? baseUrl === "https://github.com" : issues.some((i) => i.status);
        return [
          ...(statuses ? STATUSES : []),
          ...labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
          ...PRIORITIES.filter((p) => f.priority?.values.includes(p.value)),
        ];
      },
      async createLabel(label, { color = "#8e8e93" } = {}) {
        const l = await request("POST", `${at}/labels`, { name: label, color: color.replace(/^#/, "") });
        return { id: l.id, name: l.name, color: l.color };
      },
      renameLabel: (label, name) => request("PATCH", `${at}/labels/${encodeURIComponent(label.name)}`, { new_name: name }),
      assignees: async () => (await all(`${at}/assignees`)).map(person),
      async issues(query) {
        const f = await fields();
        return (await all(`${at}/issues?${new URLSearchParams(query)}`)).map((i) => issueOf(i, f));
      },
      issue: async (n) => shown(await request("GET", `${at}/issues/${n}`)),
      async createIssue(body) {
        const f = await fields();
        const s = await split(body.labels ?? []);
        const values = [...(f.priority && s.priority ? [{ field_id: f.priority.id, value: s.priority }] : []), ...dueValue(f, body)];
        const raw = await request("POST", `${at}/issues`, { ...plain(body), labels: s.labels, ...(s.status ? { status: s.status } : {}), ...(values.length ? { issue_field_values: values } : {}) });
        checkKept(raw, { labels: s.labels, assignees: body.assignees, status: s.status });
        return issueOf(raw, f);
      },
      async editIssue(n, body) {
        const f = await fields();
        const values = dueValue(f, body);
        if (body.unset_due_date && f.due) await request("DELETE", `${at}/issues/${n}/issue-field-values/${f.due.id}`).catch((e) => { if (e.remoteStatus !== 404) throw e; });
        const change = { ...plain(body), ...(values.length ? { issue_field_values: values } : {}) };
        const raw = Object.keys(change).length > 0 ? await request("PATCH", `${at}/issues/${n}`, change) : await request("GET", `${at}/issues/${n}`);
        checkKept(raw, { assignees: body.assignees });
        return issueOf(raw, f);
      },
      async setLabels(n, ids, current) {
        const f = await fields();
        const s = await split(ids, current);
        const had = (await split(current.map((l) => l.id), current));
        const change = { labels: s.labels };
        if (s.status && s.status !== had.status) change.status = s.status;
        if (f.priority && s.priority && s.priority !== had.priority) change.issue_field_values = [{ field_id: f.priority.id, value: s.priority }];
        const raw = await request("PATCH", `${at}/issues/${n}`, change);
        if (f.priority && had.priority && !s.priority) await request("DELETE", `${at}/issues/${n}/issue-field-values/${f.priority.id}`);
        checkKept(raw, { labels: s.labels, status: change.status });
      },
      comments: async (n) => (await all(`${at}/issues/${n}/comments`)).map((c) => ({ ...c, user: person(c.user) })),
      commentsSince: async (since) => (await all(`${at}/issues/comments?since=${encodeURIComponent(since)}`)).map((c) => ({ ...c, user: person(c.user) })),
      comment: (n, body) => request("POST", `${at}/issues/${n}/comments`, { body }),
      /** With the first line of each commit that names the issue, for the last ten: the timeline has only its id. */
      async timeline(n) {
        const events = await all(`${at}/issues/${n}/timeline`);
        const commits = events.filter((e) => e.event === "referenced" && e.commit_id && String(e.commit_url ?? "").startsWith(`${api}${at}/commits/`)).slice(-10);
        await Promise.all(
          commits.map(async (e) => {
            const c = await request("GET", `${at}/commits/${e.commit_id}`).catch(() => null);
            if (c?.commit?.message) e.message = c.commit.message.split("\n")[0];
          }),
        );
        return events.map((e) => ({ ...e, ...(e.actor ? { actor: person(e.actor) } : {}), ...(e.assignee ? { assignee: person(e.assignee) } : {}) }));
      },
      editComment: (id, body) => request("PATCH", `${at}/issues/comments/${id}`, { body }),
      deleteComment: (id) => request("DELETE", `${at}/issues/comments/${id}`),
      addHook: async (url, secret) =>
        (await request("POST", `${at}/hooks`, { name: "web", active: true, events: ["issues", "issue_comment", "issue_dependencies", "pull_request", "pull_request_review", "check_suite", "status"], config: { url, secret, content_type: "json", insecure_ssl: "0" } })).id,
      removeHook: (id) => request("DELETE", `${at}/hooks/${id}`),

      /** What every open issue waits for: GitHub does not count a new block as a change to the issue, so all are asked. */
      async blockers() {
        const found = new Map();
        let after = null;
        for (let page = 0; page < 10; page++) {
          const d = await graphql(
            `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) { issues(first: 100, after: $after, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) {
              pageInfo { hasNextPage endCursor }
              nodes { number blockedBy(first: 20) { nodes { number title url state repository { nameWithOwner } } } } } } }`,
            { owner, name, after },
          );
          const issues = d.repository?.issues;
          for (const i of issues?.nodes ?? []) {
            if (i) found.set(i.number, (i.blockedBy?.nodes ?? []).filter(Boolean).map((b) => ({ repo: b.repository.nameWithOwner, number: b.number, title: b.title, url: b.url, open: b.state === "OPEN" })));
          }
          if (!issues?.pageInfo.hasNextPage) break;
          after = issues.pageInfo.endCursor;
        }
        return found;
      },
      async addBlocker(n, by) {
        const { id } = await request("GET", `${at}/issues/${by}`);
        return request("POST", `${at}/issues/${n}/dependencies/blocked_by`, { issue_id: id });
      },
      async removeBlocker(n, _repo, by) {
        const rows = await all(`${at}/issues/${n}/dependencies/blocked_by`);
        const row = rows.find((i) => i.number === by && String(i.repository_url ?? "").toLowerCase().endsWith(`/${_repo.toLowerCase()}`));
        if (row) await request("DELETE", `${at}/issues/${n}/dependencies/blocked_by/${row.id}`);
      },

      /** Pull requests that close issues: all that are open, and the last that were closed. */
      async pulls() {
        const fields = `nodes { number title url state isDraft reviewDecision statusCheckRollup { state }
          closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } } }`;
        const d = await graphql(
          `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
            open: pullRequests(first: 100, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { ${fields} }
            closed: pullRequests(first: 50, states: [MERGED, CLOSED], orderBy: { field: UPDATED_AT, direction: DESC }) { ${fields} } } }`,
          { owner, name },
        );
        const here = `${owner}/${name}`.toLowerCase();
        return [...(d.repository?.open?.nodes ?? []), ...(d.repository?.closed?.nodes ?? [])].filter(Boolean).map((p) => ({
          number: p.number,
          title: p.title,
          url: p.url,
          state: p.state === "MERGED" ? "merged" : p.state === "CLOSED" ? "closed" : p.isDraft ? "draft" : "open",
          checks: { SUCCESS: "passed", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "running" }[p.statusCheckRollup?.state] ?? "",
          review: { APPROVED: "approved", CHANGES_REQUESTED: "changes" }[p.reviewDecision] ?? "",
          issues: (p.closingIssuesReferences?.nodes ?? []).filter((i) => i?.repository.nameWithOwner.toLowerCase() === here).map((i) => i.number),
        }));
      },
    };
  }

  return { me: async () => person(await request("GET", "/user")), repos, repo };
}
