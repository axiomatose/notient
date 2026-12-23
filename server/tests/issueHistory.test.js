import { describe, it, expect } from "vitest";
import { issueHistory, withinRepo } from "../src/lib/issueHistory.js";
import { readNotices } from "../src/lib/issueNotices.js";

const [ann, bot] = [{ id: 1, login: "ann" }, { id: 2, login: "bot" }];
const read = (events, provider) => issueHistory(events, { provider, repoUrl: "https://x.test/o/r", person: async (p) => ({ id: p.id, name: p.login }) });
const at = (s) => `2026-12-23T10:00:${String(s).padStart(2, "0")}Z`;
const brief = (rows) => rows.map((e) => [e.actor.name, e.kind, e.added.map((l) => l.name), e.removed.map((l) => l.name), e.who, e.text, e.url]);

describe("issue history", () => {
  it("reads Forgejo's, and what one person does at once as one line", async () => {
    const label = (id, user, name, on, s) => ({ id, type: "label", user, label: { name, color: "0e8a16" }, body: on ? "1" : "", created_at: at(s) });
    const rows = await read(
      [
        label(1, ann, "status/suggested", false, 1), label(2, ann, "status/planned", true, 1), label(3, ann, "oops", true, 2), label(4, ann, "oops", false, 3),
        { id: 5, type: "assignees", user: ann, assignee: bot, created_at: at(4) },
        label(6, bot, "status/in-progress", true, 5),
        { id: 7, type: "assignees", user: bot, assignee: bot, removed_assignee: true, created_at: at(6) },
        { id: 8, type: "commit_ref", user: ann, body: '<a href="/o/r/commit/abcdef1">fix: a &lt;b&gt; &amp; c</a>', ref_commit_sha: "abcdef1", created_at: at(7) },
        { id: 9, type: "comment_ref", user: ann, ref_issue: { number: 3, title: "Bad", html_url: "javascript:alert(1)" }, created_at: at(8) },
        { id: 10, type: "something_new", user: ann, created_at: at(9) },
      ],
      "forgejo",
    );
    expect(brief(rows)).toEqual([
      ["ann", "labels", ["status/planned"], ["status/suggested"], "", "", ""],
      ["ann", "assigned", [], [], "bot", "", ""],
      ["bot", "labels", ["status/in-progress"], [], "", "", ""],
      ["bot", "unassigned", [], [], "", "", ""],
      ["ann", "commit", [], [], "", "fix: a <b> & c", "https://x.test/o/r/commit/abcdef1"],
      ["ann", "mentioned", [], [], "", "Bad", ""],
    ]);
    expect(rows[3].self).toBe(true);
  });

  it("leaves other repos out for someone who reads through the owner's account", async () => {
    const said = (id, repo) => ({ id, type: "issue_ref", user: ann, ref_issue: { number: id, title: `In ${repo}`, html_url: `https://x.test/${repo}/issues/${id}` }, created_at: at(id) });
    const commit = (id, repo) => ({ id, type: "commit_ref", user: ann, body: `<a href="/${repo}/commit/abcdef1">work</a>`, ref_commit_sha: "abcdef1", created_at: at(id) });
    const rows = await read([said(1, "o/r"), said(2, "o/secret"), commit(3, "o/r"), commit(4, "o/r-secret"), { id: 5, type: "close", user: ann, created_at: at(5) }], "forgejo");
    expect(rows.map((e) => e.url)).toEqual(["https://x.test/o/r/issues/1", "https://x.test/o/secret/issues/2", "https://x.test/o/r/commit/abcdef1", "https://x.test/o/r-secret/commit/abcdef1", ""]);
    expect(withinRepo(rows, "https://x.test/o/r").map((e) => e.id)).toEqual(["1", "3", "5"]);
  });

  it("reads GitHub's", async () => {
    const rows = await read(
      [
        { id: 1, event: "labeled", actor: ann, label: { name: "bug", color: "d73a4a" }, created_at: at(1) },
        { event: "cross-referenced", actor: ann, source: { issue: { number: 6, title: "Fix", html_url: "https://x.test/o/r/pull/6", pull_request: {} } }, created_at: at(2) },
        { event: "cross-referenced", actor: ann, source: { issue: { number: 7, title: "Fix", html_url: "https://x.test/o/r/pull/7", pull_request: {} } }, created_at: at(2) },
        { id: 2, event: "blocked_by_added", actor: ann, blocked_by: { number: 2, title: "Two", html_url: "https://x.test/o/r/issues/2" }, created_at: at(3) },
        { id: 3, event: "subscribed", actor: ann, created_at: at(4) },
        { id: 4, event: "closed", actor: null, created_at: at(5) },
      ],
      "github",
    );
    expect(rows.map((e) => [e.kind, e.number])).toEqual([["labels", 0], ["pull", 6], ["pull", 7], ["blocked", 2]]);
    expect(new Set(rows.map((e) => e.id)).size).toBe(4); // two without an id, in the same second
  });
});

describe("notices", () => {
  const at = Date.parse("2026-12-23T10:00:00Z");
  const run = (events, more = {}) =>
    readNotices({
      repo: { timeline: async () => events }, issues: [{ number: 4, updated_at: "2026-12-23T10:00:05Z" }], notified: { at, ids: ["1"], seen: at }, provider: "github", repoUrl: "https://x.test/o/r",
      person: async (p) => ({ id: p.id, name: p.login }), columnOf: (n) => ({ later: "Later" })[n] ?? null, ...more,
    });

  it("tells each thing once, by who did it", async () => {
    const events = [
      { id: 1, event: "closed", actor: ann, created_at: "2026-12-23T10:00:00Z" },
      { id: 2, event: "labeled", actor: bot, label: { name: "later", color: "cccccc" }, created_at: "2026-12-23T10:00:05Z" },
      { id: 3, event: "commented", user: ann, actor: ann, body: "Look", created_at: "2026-12-23T10:00:05Z" },
    ];
    const first = await run(events);
    expect(first.notices.map((n) => [n.actor.name, n.text])).toEqual([["bot", "moved this to Later"], ["ann", "commented: Look"]]);
    expect(first.notified).toMatchObject({ at: at + 5000, ids: ["2", "3"] });
    expect((await run(events, { notified: first.notified })).notices).toEqual([]);
  });

  it("tells of a move GitHub's history leaves out", async () => {
    const moves = new Map([[4, { to: "In review", by: { id: 2, name: "bot" } }]]);
    expect((await run([], { moves })).notices).toMatchObject([{ actor: { name: "bot" }, text: "moved this to In review" }]);
  });
});
