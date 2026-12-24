/**
 * Component: Forgejo API client
 * Documentation: documentation/backend/services/forgejo.md
 */
import { HttpError } from "../errors.js";
import { normalizeUrl } from "./calendarSync.js";
import { safeFetch } from "./safeFetch.js";

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 200;

/** What Forgejo answered. `status` 0: it could not be reached. The app shows `message` as it is. */
export class ForgejoError extends HttpError {
  constructor(remoteStatus, message) {
    super(remoteStatus === 0 || remoteStatus >= 500 ? 502 : 409, message, "forgejo_error");
    this.remoteStatus = remoteStatus;
  }
}

/** "https://forge.example.com/x/" as "https://forge.example.com/x": the address everything about a server is kept under. */
export function normalizeBase(raw) {
  let text = String(raw ?? "").trim();
  if (text !== "" && !/^https?:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(normalizeUrl(text)); // refuses loopback and cloud metadata addresses
  } catch (error) {
    throw new HttpError(400, error.message, "invalid_forgejo_url");
  }
  if (url.username || url.password) throw new HttpError(400, "Leave the sign-in out of the address.", "invalid_forgejo_url");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The issues of this repo that a pull request's text says it closes ("Closes #12, fixes #13"). */
export function closes(text) {
  const found = String(text ?? "").matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+((?:#\d+(?:\s*(?:,|and|&)\s*)?)+)/gi);
  return [...new Set([...found].flatMap((m) => [...m[1].matchAll(/#(\d+)/g)].map((n) => Number(n[1]))))];
}

function refusal(status, body, path) {
  const said = typeof body?.message === "string" ? body.message : "";
  if (/open dependencies/i.test(said)) return "That issue is blocked by another one that is still open. Finish that one first, or remove the block.";
  if (/circular/i.test(said)) return "Those two issues would block each other.";
  if (status === 401) return "Forgejo no longer accepts your token. Connect your account again.";
  if (status === 403) {
    return /scope/i.test(said)
      ? "Your Forgejo token is missing a permission. It needs read:user, read:repository and write:issue."
      : "Your Forgejo account isn’t allowed to do that.";
  }
  if (status === 404) return path.includes("/issues/") ? "That issue is no longer in the repo." : "Forgejo can’t find that, or your account can’t see it.";
  if (status === 423) return "That issue is locked in Forgejo.";
  return said ? `Forgejo refused: ${said.slice(0, 200)}` : `Forgejo answered ${status}.`;
}

export function createForgejoClient(baseUrl, token) {
  async function request(method, path, body) {
    let res;
    let text;
    try {
      res = await safeFetch(`${baseUrl}/api/v1${path}`, {
        method,
        headers: {
          "User-Agent": "Notient",
          Accept: "application/json",
          Authorization: `token ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual", // a redirect could carry the token to another server
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch {
      throw new ForgejoError(0, "Can’t reach Forgejo right now.");
    }
    if (res.status >= 300 && res.status < 400) throw new ForgejoError(res.status, "That address redirects somewhere else. Use Forgejo’s own address.");
    if (text.length > MAX_BYTES) throw new ForgejoError(res.status, "Forgejo’s answer is too large.");
    let parsed = null;
    try {
      parsed = text === "" ? null : JSON.parse(text);
    } catch {
      if (res.ok) throw new ForgejoError(res.status, "There is no Forgejo at that address.");
    }
    if (!res.ok) throw new ForgejoError(/circular/i.test(parsed?.message) ? 409 : res.status, refusal(res.status, parsed, path));
    return parsed;
  }

  /** Every page of a list. The server may cap `limit`, so the end is the first empty page. */
  async function all(path, limit = 50) {
    const rows = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const got = await request("GET", `${path}${path.includes("?") ? "&" : "?"}limit=${limit}&page=${page}`);
      if (!Array.isArray(got) || got.length === 0) break;
      rows.push(...got);
    }
    return rows;
  }

  const repo = (owner, name) => {
    const at = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    return {
      get: () => request("GET", at),
      labels: () => all(`${at}/labels`),
      createLabel: (name, { color = "#8e8e93", exclusive = false } = {}) => request("POST", `${at}/labels`, { name, color, exclusive }),
      renameLabel: (label, name) => request("PATCH", `${at}/labels/${label.id}`, { name }),
      assignees: () => request("GET", `${at}/assignees`),
      issues: (query) => all(`${at}/issues?type=issues&${new URLSearchParams(query)}`),
      issue: (n) => request("GET", `${at}/issues/${n}`),
      createIssue: (body) => request("POST", `${at}/issues`, body),
      editIssue: (n, body) => request("PATCH", `${at}/issues/${n}`, body),
      setLabels: (n, labels) => request("PUT", `${at}/issues/${n}/labels`, { labels }),
      comments: (n) => request("GET", `${at}/issues/${n}/comments`),
      commentsSince: (since) => all(`${at}/issues/comments?since=${encodeURIComponent(since)}`),
      comment: (n, body) => request("POST", `${at}/issues/${n}/comments`, { body }),
      timeline: (n, since) => all(`${at}/issues/${n}/timeline${since ? `?since=${encodeURIComponent(since)}` : ""}`),
      editComment: (id, body) => request("PATCH", `${at}/issues/comments/${id}`, { body }),
      deleteComment: (id) => request("DELETE", `${at}/issues/comments/${id}`),
      async addHook(url, secret) {
        const events = ["issues", "issue_assign", "issue_label", "issue_comment", "pull_request", "pull_request_sync", "pull_request_review"];
        const { id } = await request("POST", `${at}/hooks`, { type: "forgejo", active: true, events, config: { url, secret, content_type: "json" } });
        await request("POST", `${at}/hooks/${id}/tests`).catch(() => {}); // unlike GitHub it says nothing by itself
        return id;
      },
      removeHook: (id) => request("DELETE", `${at}/hooks/${id}`),

      /** What the issues `numbers` wait for. */
      async blockers(numbers) {
        const found = new Map();
        for (const n of numbers) {
          const rows = await request("GET", `${at}/issues/${n}/dependencies`).catch((e) => {
            if (e.remoteStatus !== 404) throw e; // turned off in this repo
          });
          found.set(n, (rows ?? []).map((i) => ({ repo: i.repository?.full_name ?? `${owner}/${name}`, number: i.number, title: i.title, url: i.html_url, open: i.state === "open" })));
        }
        return found;
      },
      addBlocker: (n, by) => request("POST", `${at}/issues/${n}/dependencies`, { owner, repo: name, index: by }),
      removeBlocker(n, repoName, by) {
        const [o, r] = repoName.split("/");
        return request("DELETE", `${at}/issues/${n}/dependencies`, { owner: o, repo: r, index: by });
      },

      /** Pull requests that close issues: all that are open, and the last that were closed. */
      async pulls() {
        const [open, closed] = await Promise.all([all(`${at}/pulls?state=open`), request("GET", `${at}/pulls?state=closed&sort=recentupdate&limit=50`)]);
        const rows = [];
        for (const p of [...open, ...(closed ?? [])]) {
          const issues = closes(`${p.title}\n${p.body ?? ""}`);
          const pull = { number: p.number, title: p.title, url: p.html_url, state: p.merged ? "merged" : p.state === "closed" ? "closed" : p.draft ? "draft" : "open", checks: "", review: "", issues };
          rows.push(pull);
          if (p.state !== "open" || issues.length === 0) continue;
          const [status, reviews] = await Promise.all([
            request("GET", `${at}/commits/${p.head.sha}/status`).catch(() => null),
            request("GET", `${at}/pulls/${p.number}/reviews`).catch(() => null),
          ]);
          pull.checks = { success: "passed", warning: "passed", failure: "failed", error: "failed", pending: "running" }[status?.state] ?? "";
          const last = new Map(); // each reviewer's newest word
          for (const r of reviews ?? []) if (!r.dismissed && ["APPROVED", "REQUEST_CHANGES"].includes(r.state)) last.set(r.user?.id, r.state);
          pull.review = [...last.values()].includes("REQUEST_CHANGES") ? "changes" : last.size > 0 ? "approved" : "";
        }
        return rows;
      },
    };
  };

  return { me: () => request("GET", "/user"), repos: () => all("/user/repos"), repo };
}

/**
 * A person's picture, or null. Only the Forgejo server itself is asked: its own address may differ from the one Notient
 * reaches it at (a VPN address), so the path is kept and the host is ours.
 */
export async function fetchAvatar(baseUrl, avatarUrl) {
  let path;
  try {
    const url = new URL(avatarUrl, baseUrl);
    if (url.origin === "https://avatars.githubusercontent.com") return await picture(`${url.origin}${url.pathname}?s=128&v=4`);
    const at = url.pathname.indexOf("/avatars/");
    if (at < 0) return null;
    path = url.pathname.slice(at);
  } catch {
    return null;
  }
  return picture(`${baseUrl}${path}`);
}

async function picture(address) {
  try {
    const res = await safeFetch(address, { headers: { "User-Agent": "Notient" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok || Number(res.headers.get("content-length") ?? 0) > 2 * 1024 * 1024) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length > 0 && bytes.length <= 2 * 1024 * 1024 ? bytes : null;
  } catch {
    return null;
  }
}
