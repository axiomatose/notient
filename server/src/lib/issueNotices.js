/**
 * Component: Telling people what others did to a board's issues
 * Documentation: documentation/backend/services/forgejo.md
 *
 * One notice for each issue and person who did something: "helper-bot moved this to In Progress and commented: …".
 */
import { issueHistory } from "./issueHistory.js";

const TOLD = new Set(["comment", "labels", "assigned", "unassigned", "closed", "reopened"]);
const SETTLED = 90_000; // an issue that has not changed for this long has nothing more in the second it was read
const MOST = 30; // in one go: a script that relabels a whole repo is not worth more

const time = (t) => Date.parse(t ?? "") || 0;
const list = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** A comment's first words, without Markdown's marks. */
export function firstWords(body, most = 140) {
  const text = String(body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+(?:\[[ xX]\]\s*)?/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
}

/** What one person did, as the end of a sentence. `columnOf(label name)` is the board's column for it, or null. */
export function phrase(events, columnOf) {
  const said = [];
  for (const e of events) {
    if (e.kind === "labels") {
      const to = e.added.map((l) => columnOf(l.name)).find(Boolean);
      const [added, removed] = [e.added, e.removed].map((ls) => ls.map((l) => l.name).filter((n) => !columnOf(n)));
      const from = !to && e.removed.map((l) => columnOf(l.name)).find(Boolean);
      if (to) said.push(`moved this to ${to}`);
      else if (from) said.push(`took this out of ${from}`);
      if (added.length > 0) said.push(`added ${list(added)}`);
      if (removed.length > 0) said.push(`removed ${list(removed)}`);
    } else if (e.kind === "assigned") said.push(e.self ? "took this on" : `assigned ${e.who}`);
    else if (e.kind === "unassigned") said.push(e.self ? "left this" : `took ${e.who} off`);
    else if (e.kind === "closed") said.push("closed this");
    else if (e.kind === "reopened") said.push("reopened this");
    else if (e.kind === "moved") said.push(`moved this to ${e.text}`);
  }
  const words = events.filter((e) => e.kind === "comment").map((e) => firstWords(e.text)).filter(Boolean);
  if (words.length > 0) said.push(`commented: ${words.at(-1)}`);
  else if (events.some((e) => e.kind === "comment")) said.push("commented");
  return list([...new Set(said)]);
}

/**
 * Reads what is new on `issues` since `notified` ({ at, ids, seen }) and returns { notified, notices }: each notice is
 * { number, actor, text }. `moves` are column changes the service does not tell the author of (GitHub's statuses).
 */
export async function readNotices({ repo, issues, notified, provider, repoUrl, person, columnOf, moves = new Map(), now = Date.now() }) {
  const fresh = [];
  const newest = Math.max(notified.seen ?? 0, ...issues.map((i) => time(i.updated_at)));
  let { at, ids } = notified;
  for (const issue of issues) {
    const changed = time(issue.updated_at);
    const move = moves.get(issue.number);
    if (issue.pull_request || (!move && changed <= (notified.seen ?? 0) && now - changed > SETTLED)) continue;
    const events = ((await repo.timeline(issue.number, new Date(notified.at).toISOString())) ?? []).filter((e) => time(e.created_at) >= notified.at && !notified.ids.includes(String(e.id)));
    for (const e of events) {
      const t = time(e.created_at);
      if (t > at) [at, ids] = [t, []];
      if (t === at) ids = [...ids, String(e.id)];
    }
    const rows = (await issueHistory(events, { provider, repoUrl, person, comments: true })).filter((e) => TOLD.has(e.kind) && !(e.kind === "assigned" && e.actor.here)); // someone here: they were told as it was done
    if (move && !rows.some((e) => ["closed", "reopened"].includes(e.kind) || (e.kind === "labels" && e.added.some((l) => columnOf(l.name))))) rows.push({ kind: "moved", text: move.to, actor: move.by ?? { id: null, name: "Someone" } });
    const byActor = Map.groupBy ? Map.groupBy(rows, (e) => e.actor.id) : rows.reduce((m, e) => m.set(e.actor.id, [...(m.get(e.actor.id) ?? []), e]), new Map());
    for (const did of byActor.values()) {
      const text = phrase(did, columnOf);
      if (text) fresh.push({ number: issue.number, actor: did[0].actor, text });
    }
  }
  return { notified: { at, ids: at === notified.at ? [...new Set([...notified.ids, ...ids])] : ids, seen: newest }, notices: fresh.slice(0, MOST) };
}
