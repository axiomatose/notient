/**
 * Component: What happened to an issue, for the task's thread
 * Documentation: documentation/backend/services/forgejo.md
 *
 * Forgejo and GitHub tell it in their own words; both come out as
 * { id, kind, at, actor, added[], removed[], who, text, number, url }. What a reader would not miss is left out.
 */
const TOGETHER = 60_000; // changes one person makes at once read as one line

const time = (t) => Date.parse(t ?? "") || 0;
const label = (l) => ({ name: l.name, color: `#${String(l.color ?? "8e8e93").replace(/^#/, "")}` });
const issue = (i) => ({ number: i?.number ?? 0, text: i?.title ?? "", url: i?.html_url ?? "" });
const unescape = (t) => t.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();
const day = (t) => String(t ?? "").slice(0, 10);

function fromForgejo(e, repoUrl) {
  switch (e.type) {
    case "comment":
      return { kind: "comment", text: e.body ?? "" };
    case "label":
      return e.label && { kind: "labels", [e.body === "1" ? "added" : "removed"]: [label(e.label)] };
    case "assignees":
      return e.assignee && { kind: e.removed_assignee ? "unassigned" : "assigned", person: e.assignee };
    case "close":
      return { kind: "closed" };
    case "reopen":
      return { kind: "reopened" };
    case "change_title":
      return { kind: "renamed", text: e.new_title };
    case "commit_ref": {
      const sha = e.ref_commit_sha ?? "";
      // The commit may be another repo's: the link in the text says whose.
      const path = /href="(\/[^"]*\/commit\/[0-9a-f]{7,64})"/i.exec(e.body ?? "")?.[1];
      return { kind: "commit", text: unescape(e.body ?? "") || sha.slice(0, 10), url: path ? `${new URL(repoUrl).origin}${path}` : "" };
    }
    case "issue_ref":
    case "comment_ref":
      return e.ref_issue && { kind: "mentioned", ...issue(e.ref_issue) };
    case "pull_ref":
      return e.ref_issue && { kind: e.ref_action === "closes" ? "pull" : "mentioned", ...issue(e.ref_issue) };
    case "add_dependency":
      return { kind: "blocked", ...issue(e.dependent_issue) };
    case "remove_dependency":
      return { kind: "unblocked", ...issue(e.dependent_issue) };
    case "added_deadline":
    case "modified_deadline":
      return { kind: "due", text: day(e.body) };
    case "removed_deadline":
      return { kind: "undue" };
    case "milestone":
      return e.milestone ? { kind: "milestone", text: e.milestone.title } : { kind: "unmilestone", text: e.old_milestone?.title ?? "" };
    case "project":
      return { kind: e.project_id ? "project" : "unproject" };
    default:
      return null;
  }
}

/** The commit's page, in the repo it is in: "https://api…/repos/o/r/commits/abc". */
function commitPage(e, repoUrl) {
  const of = /\/repos\/([^/]+\/[^/]+)\/commits\//.exec(e.commit_url ?? "")?.[1];
  return of ? `${repoUrl.split("/").slice(0, -2).join("/")}/${of}/commit/${e.commit_id}` : "";
}

/** Only what is about the repo at `repoUrl`: for someone who reads it through another person's account. */
export function withinRepo(rows, repoUrl) {
  const about = ["mentioned", "pull", "blocked", "unblocked", "commit"];
  return rows.filter((e) => !about.includes(e.kind) || e.url.toLowerCase().startsWith(`${repoUrl.toLowerCase()}/`));
}

function fromGithub(e, repoUrl) {
  switch (e.event) {
    case "commented":
      return { kind: "comment", text: e.body ?? "" };
    case "labeled":
      return { kind: "labels", added: [label(e.label)] };
    case "unlabeled":
      return { kind: "labels", removed: [label(e.label)] };
    case "assigned":
    case "unassigned":
      return e.assignee && { kind: e.event, person: e.assignee };
    case "closed":
    case "reopened":
      return { kind: e.event };
    case "renamed":
      return { kind: "renamed", text: e.rename?.to };
    case "referenced":
      return e.commit_id && { kind: "commit", text: e.message || e.commit_id.slice(0, 7), url: commitPage(e, repoUrl) };
    case "cross-referenced":
      return e.source?.issue && { kind: e.source.issue.pull_request ? "pull" : "mentioned", ...issue(e.source.issue) };
    case "blocked_by_added":
      return { kind: "blocked", ...issue(e.blocked_by) };
    case "blocked_by_removed":
      return { kind: "unblocked", ...issue(e.blocked_by) };
    case "milestoned":
      return { kind: "milestone", text: e.milestone?.title };
    case "demilestoned":
      return { kind: "unmilestone", text: e.milestone?.title };
    default:
      return null;
  }
}

/** `person(remote)` gives who that is here: { id, name, avatarUrl… }. Comments are notes already, so only `comments` has them too. */
export async function issueHistory(events, { provider, repoUrl, person, comments = false }) {
  const read = provider === "github" ? fromGithub : fromForgejo;
  const rows = [];
  for (const [i, e] of events.entries()) {
    const what = read(e, repoUrl);
    const by = e.actor ?? e.user;
    if (!what || !by || (what.kind === "comment" && !comments)) continue;
    const actor = await person(by);
    const row = { id: String(e.id ?? `${e.event}-${e.created_at}-${i}`), at: time(e.created_at), actor, added: [], removed: [], who: "", text: "", number: 0, url: "", ...what };
    if (row.person) row.who = row.person.id === by.id ? "" : (await person(row.person)).name;
    row.self = row.person?.id === by.id;
    delete row.person;
    if (!/^https?:\/\//i.test(row.url)) row.url = "";
    const last = rows.at(-1);
    if (row.kind === "labels" && last?.kind === "labels" && last.actor.id === actor.id && row.at - last.at < TOGETHER) {
      // Put on and taken off in one go is nothing.
      for (const [mine, other] of [["added", "removed"], ["removed", "added"]]) {
        for (const l of row[mine]) {
          const at = last[other].findIndex((x) => x.name === l.name);
          if (at >= 0) last[other].splice(at, 1);
          else last[mine].push(l);
        }
      }
      if (last.added.length + last.removed.length === 0) rows.pop();
      continue;
    }
    if (["assigned", "unassigned"].includes(row.kind) && !row.self && last?.kind === row.kind && !last.self && last.actor.id === actor.id && row.at - last.at < TOGETHER) {
      last.who += `, ${row.who}`;
      continue;
    }
    rows.push(row);
  }
  return rows;
}
