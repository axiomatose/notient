/**
 * Component: Repo boards (a Forgejo or GitHub repo's issues as a task list, both ways)
 * Documentation: documentation/backend/services/forgejo.md
 *
 * Written for Forgejo; another service's client gives the same shapes (lib/github.js). The service is the source of truth. A change made here goes to Forgejo first, as the person who made it, and is kept only
 * when Forgejo took it; what changes there is read once a minute, or at once when a webhook says so.
 */
import { randomBytes } from "node:crypto";
import { nanoid } from "nanoid";
import { HttpError } from "../errors.js";
import { assigneesAfter } from "../db/tasks.js";
import { createListAccess } from "./listAccess.js";
import { readNotices } from "./issueNotices.js";
import { issueHistory, withinRepo } from "./issueHistory.js";
import { setCheckbox } from "./checkbox.js";
import { ForgejoError, fetchAvatar } from "./forgejo.js";
import { providerOf } from "./integrations.js";

const DAY = 86_400_000;
const CLOSED_DAYS = 30; // how far back finished issues are brought in when a board is linked
const FULL_EVERY = DAY; // a full pass finds issues that were deleted or moved to another repo
const RETRY_AFTER = 2 * 60_000;
const HOOK_EVENTS = 2; // raise it when a client's addHook asks for more events: older webhooks are then replaced
const BOT_NAME = /(^|[-_.])bot$|\[bot\]$|^(renovate|dependabot)/i;

export const guessBot = (login) => BOT_NAME.test(login);
const time = (text) => (text ? Date.parse(text) : 0);
const isDoneName = (section) => section.name.trim().toLowerCase() === "done";
// Forgejo keeps a due date as the last second of that day in UTC. Noon UTC is the same day nearly everywhere.
const dueDay = (issue) => (issue.due_date ? new Date(issue.due_date).toISOString().slice(0, 10) : null);
const dueAtOf = (day) => (day ? Date.parse(`${day}T12:00:00Z`) : null);
const two = (n) => String(n).padStart(2, "0");
// An all-day task is kept as 09:00 where the person is, which is that day in UTC too; a timed one is read in the server's zone.
const dayOfDue = (dueAt, hasTime) => {
  const d = new Date(dueAt);
  return hasTime ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : d.toISOString().slice(0, 10);
};
// priority/1 is the most urgent in a repo; Notient's 3 is.
export const priorityOf = (name) => {
  const m = /^priority\/(1|2|3|urgent|high|medium|low)$/i.exec(name);
  return m ? { 1: 3, 2: 2, 3: 1, urgent: 3, high: 3, medium: 2, low: 1 }[m[1].toLowerCase()] : null;
};
/** "status/in-progress" as "In Progress". */
export const columnName = (label) =>
  label
    .split("/")
    .at(-1)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ") || label;

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const slugOf = (name) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
const scopeOf = (label) => label.slice(0, label.lastIndexOf("/") + 1);
/** "In Progress" as "status/in-progress", in the scope most of the board's other columns have. */
export function labelFor(name, columns = []) {
  const slug = slugOf(name);
  if (!slug) throw new HttpError(400, "A label needs a name with letters or numbers in it.", "invalid_label");
  const scopes = columns.map((c) => scopeOf(c.labelName)).filter(Boolean);
  const count = (s) => scopes.filter((x) => x === s).length;
  return `${scopes.reduce((best, s) => (count(s) > count(best) ? s : best), scopes[0] ?? "status/")}${slug}`;
}
/** Columns for a repo that has none, and their colours. */
export const STARTERS = ["Planned", "In Progress", "Review", "Waiting"];
const STARTER_COLORS = { planned: "#007AFF", "in-progress": "#FF9500", review: "#AF52DE", waiting: "#8E8E93" };
const colorFor = (name, color) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color : (STARTER_COLORS[slugOf(name)] ?? "#8E8E93"));

const nameOf = (x) => providerOf(x.provider)?.name ?? "the repo’s server";

export function createForgejoSync({ repos, storage, liveHub, logger, publicUrl }) {
  const store = repos.forgejo;
  const access = createListAccess(repos);
  const senders = new Map(); // "link id:issue" -> the service's user a webhook says did it
  let push_ = null; // set once the push service is there
  const running = new Map(); // link id -> the sync on its way

  async function clientFor(account) {
    return providerOf(account.provider).client(account.baseUrl, await store.token(account));
  }
  const ownerOf = (link) => repos.taskLists.findByIdOnly(link.listId)?.userId ?? null;

  /** The repo as `userId`: everything they do there is under their own name. */
  const isAgent = (userId) => repos.agents.isAgent(userId);

  /** The repo as the person. An agent without an account there works for the board's owner, so it acts as them. */
  async function repoAs(link, userId) {
    const account = store.accountFor(userId, link.baseUrl) ?? (isAgent(userId) ? store.accountFor(ownerOf(link), link.baseUrl) : null);
    if (!account) {
      throw new HttpError(409, `This board is ${link.owner}/${link.repo} in ${nameOf(link)}. To change it, connect your own ${nameOf(link)} account in Settings.`, "forgejo_account_needed");
    }
    return (await clientFor(account)).repo(link.owner, link.repo);
  }

  // --- people

  /** The Notient user for a Forgejo one: their own when they have connected, else a stand-in made here. */
  async function personFor(baseUrl, remote) {
    const name = remote.full_name?.trim() || remote.login;
    let person = store.person(baseUrl, remote.id);
    if (!person) person = store.addPerson({ baseUrl, remoteId: remote.id, login: remote.login, name, isBot: remote.is_bot === true || guessBot(remote.login) });
    else if (store.isStandIn(person.userId) && (person.login !== remote.login || repos.users.findById(person.userId)?.display_name !== name)) {
      store.renamePerson(person, { login: remote.login, name });
    }
    if (remote.avatar_url && person.avatarSource !== remote.avatar_url && store.isStandIn(person.userId)) {
      store.setAvatarSource(person, remote.avatar_url); // first, so a picture that cannot be had is not asked for every minute
      const bytes = await fetchAvatar(baseUrl, remote.avatar_url);
      if (bytes) {
        const url = await storage.uploadProfileImage(person.userId, bytes, "image/png");
        repos.users.updateProfile({ id: person.userId, avatar: { url, mimeType: "image/png" } });
      }
    }
    return person;
  }

  /** A person connects their own Forgejo account. A stand-in that was them until now hands over what it had. */
  async function connect({ userId, provider, baseUrl, token }) {
    const { client, name } = providerOf(provider);
    const me = await client(baseUrl, token)
      .me()
      .catch((error) => {
        throw error.remoteStatus === 401 ? new ForgejoError(401, `${name} didn’t accept that token. Check that it was copied whole.`) : error;
      });
    if (!me?.login) throw new ForgejoError(0, `There is no ${name} at that address.`);
    const known = store.person(baseUrl, me.id);
    if (known && known.userId !== userId && !store.isStandIn(known.userId)) {
      throw new HttpError(409, `${me.login} is already connected to another Notient account.`, "forgejo_account_taken");
    }
    const account = await store.saveAccount({ userId, provider, baseUrl, remoteId: me.id, login: me.login, token, avatarUrl: me.avatar_url ?? "" });
    if (!known) store.addPerson({ baseUrl, remoteId: me.id, login: me.login, isBot: false, userId });
    else if (known.userId !== userId) store.claimPerson(known, userId);
    return account;
  }

  // --- Forgejo → Notient

  /** The board as it is now: columns with their labels, the column finished tasks go to. */
  function boardOf(link) {
    const userId = ownerOf(link);
    const sections = repos.taskSections.list({ userId, listId: link.listId });
    const columns = link.columns.filter((c) => sections.some((s) => s.id === c.sectionId));
    const order = new Map(sections.map((s, i) => [s.id, i]));
    columns.sort((a, b) => order.get(a.sectionId) - order.get(b.sectionId));
    const done = sections.find(isDoneName) ?? null;
    return { userId, sections, columns, done, doneIsFree: done !== null && !columns.some((c) => c.sectionId === done.id) };
  }

  function sectionFor(board, issue, task) {
    if (issue.state === "closed" && board.done) return board.done.id;
    const names = new Set((issue.labels ?? []).map((l) => l.id));
    const column = board.columns.find((c) => names.has(c.labelId)); // the leftmost that matches
    if (column) return column.sectionId;
    // A column without a label is Notient's own: a card put there stays.
    const own = task?.sectionId && board.sections.some((s) => s.id === task.sectionId) && !board.columns.some((c) => c.sectionId === task.sectionId);
    return own && !(board.doneIsFree && task.sectionId === board.done.id) ? task.sectionId : null;
  }

  /** Everyone on the issue; those the card has already keep their order. */
  async function assigneesFor(link, issue, task) {
    const ids = [];
    for (const a of issue.assignees ?? []) {
      const person = await personFor(link.baseUrl, a);
      store.addToBoard(link.id, person.userId);
      ids.push(person.userId);
    }
    // An agent is on the card only: the repo does not know it.
    const kept = (task?.assigneeIds ?? []).filter((id) => ids.includes(id) || isAgent(id));
    return [...kept, ...ids.filter((id) => !kept.includes(id))];
  }

  /** Makes the task what the issue says. True when that changed anything. */
  async function applyIssue(link, issue, { force = false } = {}) {
    if (issue.pull_request) return false;
    const known = store.issue(link.id, issue.number);
    const updatedAt = time(issue.updated_at);
    if (known && !force && updatedAt < known.updatedAt) return false; // read before a change that is already here
    const assigneeIds = await assigneesFor(link, issue, known ? repos.tasks.findAnyById(known.taskId) : null);
    const author = await personFor(link.baseUrl, issue.user);

    const changed = store.transaction(() => {
      const board = boardOf(link);
      let row = store.issue(link.id, issue.number); // again: a card made here may have been put down meanwhile
      if (!row) {
        // The board was linked to this repo before: its cards stayed, and are these issues again.
        const old = store.cardOf(link.listId, issue.html_url);
        if (old) {
          store.addIssue({ linkId: link.id, taskId: old, number: issue.number, url: issue.html_url, updatedAt, due: null });
          row = store.issue(link.id, issue.number);
        }
      }
      const task = row ? repos.tasks.findAnyById(row.taskId) : null;
      const labels = issue.labels ?? [];
      const columnIds = new Set(link.columns.map((c) => c.labelId));
      const priorities = labels.map((l) => priorityOf(l.name)).filter((p) => p !== null);
      // A repo that has no due dates leaves them to Notient.
      const day = issue.due_known === false ? (row?.due ?? null) : dueDay(issue);
      const want = {
        title: issue.title,
        isDone: issue.state === "closed",
        sectionId: sectionFor(board, issue, task),
        assigneeIds,
        tags: labels.filter((l) => !l.status && !columnIds.has(l.id) && priorityOf(l.name) === null).map((l) => l.name),
        priority: priorities.length > 0 ? Math.max(...priorities) : null,
      };
      if (!task) {
        if (row) store.removeIssue(link.id, issue.number);
        const id = nanoid();
        repos.tasks.create({
          userId: board.userId,
          data: {
            ...want,
            id,
            listId: link.listId,
            url: issue.html_url,
            dueAt: dueAtOf(day),
            dueHasTime: false,
            sortOrder: -issue.number, // newest first, until someone drags it
            createdAt: time(issue.created_at),
            completedAt: time(issue.closed_at) || undefined,
          },
        });
        store.addIssue({ linkId: link.id, taskId: id, number: issue.number, url: issue.html_url, updatedAt, due: day });
        if (issue.body?.trim()) {
          repos.taskNotes.create({ taskId: id, userId: author.userId, body: issue.body, createdAt: time(issue.created_at), externalId: "body" });
        }
        return true;
      }
      // A repo without priority labels leaves the priority to Notient.
      if (priorities.length === 0 && !link.hasPriorities) delete want.priority;
      if (day !== row.due) Object.assign(want, { dueAt: dueAtOf(day), dueHasTime: false });
      if (task.deletedAt && !want.isDone) want.deletedAt = null; // deleted here (closed there), then opened again there
      const data = Object.fromEntries(Object.entries(want).filter(([k, v]) => JSON.stringify(task[k] ?? null) !== JSON.stringify(v ?? null)));
      const differs = Object.keys(data).length > 0;
      if (differs) repos.tasks.update({ userId: task.userId, id: task.id, data });
      store.updateIssue({ linkId: link.id, number: issue.number, updatedAt, due: day });

      const body = repos.taskNotes.list(task.id).find((n) => n.externalId === "body");
      const text = issue.body?.trim() ? issue.body : null;
      if (body && text === null) repos.taskNotes.remove(body.id);
      else if (body && body.body !== text) repos.taskNotes.edit(body.id, text);
      else if (!body && text !== null) repos.taskNotes.create({ taskId: task.id, userId: author.userId, body: text, createdAt: time(issue.created_at), externalId: "body" });
      return differs || (body?.body ?? null) !== text;
    });
    return changed;
  }

  async function applyComments(link, repo, issue, { force = false } = {}) {
    const row = store.issue(link.id, issue.number);
    if (!row) return false;
    // Its times are whole seconds: one that changed just now may change again within the same one, so it is read again.
    const readAt = Date.now() - time(issue.updated_at) > 2000 ? time(issue.updated_at) : 0;
    const have = () => repos.taskNotes.list(row.taskId).filter((n) => n.externalId && n.externalId !== "body");
    if (!force && row.commentsAt === time(issue.updated_at) && have().length === (issue.comments ?? 0)) return false;
    if (!issue.comments && have().length === 0) {
      store.commentsRead(link.id, issue.number, readAt);
      return false;
    }
    const comments = (await repo.comments(issue.number)) ?? [];
    const authors = new Map();
    for (const c of comments) if (!authors.has(c.user.id)) authors.set(c.user.id, await personFor(link.baseUrl, c.user));
    return store.transaction(() => {
      let changed = false;
      const old = new Map(have().map((n) => [n.externalId, n]));
      for (const c of comments) {
        const id = String(c.id);
        const note = old.get(id);
        old.delete(id);
        if (!note) repos.taskNotes.create({ taskId: row.taskId, userId: authors.get(c.user.id).userId, body: c.body, createdAt: time(c.created_at), externalId: id });
        else if (note.body !== c.body) repos.taskNotes.edit(note.id, c.body);
        else continue;
        changed = true;
      }
      for (const gone of old.values()) {
        repos.taskNotes.remove(gone.id);
        changed = true;
      }
      store.commentsRead(link.id, issue.number, readAt);
      return changed;
    });
  }

  /** The issue was deleted or moved to another repo. */
  function dropIssue(link, number) {
    const row = store.issue(link.id, number);
    const task = row && repos.tasks.findAnyById(row.taskId);
    if (!row) return false;
    if (task) repos.tasks.update({ userId: task.userId, id: task.id, data: { deletedAt: Date.now() } });
    store.removeIssue(link.id, number);
    return true;
  }

  /** Editing a comment does not count as a change to its issue in Forgejo, so those are asked for by themselves. */
  function applyEdits(link, comments) {
    let changed = false;
    for (const c of comments) {
      const row = store.issue(link.id, Number(/\/issues\/(\d+)$/.exec(c.issue_url ?? "")?.[1] ?? 0));
      const note = row && repos.taskNotes.list(row.taskId).find((n) => n.externalId === String(c.id));
      if (!note || note.body === c.body) continue;
      repos.taskNotes.edit(note.id, c.body);
      changed = true;
    }
    return changed;
  }

  /** What the cards wait for. `rows` is Map(issue number → blockers); an issue that is not in it is left alone. */
  function applyBlockers(link, rows) {
    return store.transaction(() => [...rows].reduce((changed, [n, blockers]) => store.setBlockedBy(link.id, n, blockers) || changed, false));
  }

  function applyPulls(link, pulls) {
    return store.transaction(() => {
      let changed = false;
      const old = new Map(store.pulls(link.id).map((p) => [p.number, p]));
      const seen = new Set();
      for (const p of pulls.filter((x) => x.issues.length > 0)) {
        seen.add(p.number);
        if (same(old.get(p.number), p)) continue;
        store.savePull(link.id, p);
        changed = true;
      }
      // One that was open is always in the answer; a long finished one may have dropped out of it.
      const asked = new Set(pulls.map((p) => p.number));
      for (const p of old.values()) {
        if (seen.has(p.number) || (!asked.has(p.number) && ["merged", "closed"].includes(p.state))) continue;
        store.removePull(link.id, p.number);
        changed = true;
      }
      return changed;
    });
  }

  /** Pull requests and blocks are extras: a token that may not read them, or an older server, still gets its board. */
  async function applyExtras(link, repo, numbers) {
    let changed = false;
    for (const read of [async () => applyBlockers(link, await repo.blockers(numbers)), async () => applyPulls(link, await repo.pulls())]) {
      try {
        changed = (await read()) || changed;
      } catch (error) {
        if (!(error instanceof ForgejoError) || error.remoteStatus === 0) throw error;
        logger?.warn?.({ err: error }, "Pull requests or blocks not read");
      }
    }
    return changed;
  }

  /**
   * Puts each card's issue, pull requests and blocks on it, for the app. They were read as the board's owner: anyone else is
   * told that something in another repo is in the way, not what.
   */
  function decorate(listId, tasks, userId) {
    const link = store.linkFor(listId);
    if (!link) return tasks;
    const here = `${link.owner}/${link.repo}`.toLowerCase();
    const owner = ownerOf(link) === userId;
    const rows = new Map(store.issues(link.id).map((r) => [r.taskId, r]));
    const cards = new Map(tasks.filter((t) => rows.has(t.id)).map((t) => [rows.get(t.id).number, t]));
    const pulls = store.pulls(link.id);
    const shown = tasks.map((t) => {
      const row = rows.get(t.id);
      if (!row) return t;
      // A blocker on this board is as its card is now.
      const [near, far] = [row.blockedBy.filter((b) => owner || b.repo.toLowerCase() === here), row.blockedBy.filter((b) => !owner && b.repo.toLowerCase() !== here)];
      const blockedBy = near.map((b) => {
        const card = b.repo.toLowerCase() === here ? cards.get(b.number) : null;
        return card ? { ...b, title: card.title, open: !card.isDone, taskId: card.id } : { ...b, taskId: null };
      });
      // All of them as one: how many there are is not theirs to know either.
      if (far.length > 0) blockedBy.push({ repo: "", number: 0, title: "An issue in another repo", url: "", open: far.some((b) => b.open), taskId: null });
      return { ...t, issueNumber: row.number, blockedBy, blocks: [], pulls: pulls.filter((p) => p.issues.includes(row.number)).map(({ issues: _, ...p }) => p) };
    });
    const byId = new Map(shown.map((t) => [t.id, t]));
    for (const t of shown) for (const b of t.blockedBy ?? []) if (b.taskId) byId.get(b.taskId)?.blocks.push({ taskId: t.id, number: t.issueNumber, title: t.title, open: !t.isDone });
    return shown;
  }

  /** Tells the board's people (its owner, and who it is shared with) what others did to its issues since the last time. */
  async function tell(link, repo, issues, moves) {
    if (!link.notified || !link.cursor) {
      // From now on, not what was there already; by the service's clock, which may not be ours.
      const seen = Math.max(0, time(link.cursor), ...issues.map((i) => time(i.updated_at)));
      store.setNotified(link.id, { at: seen + 1000, ids: [], seen });
      return;
    }
    const columns = new Map(boardOf(link).columns.map((c) => [c.labelName, boardOf(link).sections.find((s) => s.id === c.sectionId)?.name]));
    const { notified, notices } = await readNotices({
      repo, issues, moves, notified: link.notified, provider: link.provider, repoUrl: `${link.baseUrl}/${link.owner}/${link.repo}`,
      person: async (remote) => {
        const { userId } = await personFor(link.baseUrl, remote);
        return { id: userId, name: repos.users.getProfile(userId)?.display_name || remote.login, here: !store.isStandIn(userId) };
      },
      columnOf: (name) => columns.get(name) ?? null,
    });
    store.setNotified(link.id, notified);
    const people = access.members(link.listId).filter((m) => !["collaborator", "bot"].includes(m.role));
    const list = repos.taskLists.findByIdOnly(link.listId);
    for (const { number, actor, text } of notices) {
      const task = repos.tasks.findAnyById(store.issue(link.id, number)?.taskId);
      if (!task || task.deletedAt || task.archivedAt || list?.archivedAt) continue; // put away: read, but not told
      for (const { id } of people.filter((p) => p.id !== actor.id)) {
        const [title, message] = [`#${number} ${task.title}`, `${actor.name} ${text}`];
        const now = Date.now();
        repos.taskNotifications.create({ taskId: task.id, userId: id, type: "issue", scheduledAt: now, sentAt: now, payload: { title, message, listId: link.listId, listName: list?.name ?? "" } });
        liveHub?.send([id], { type: "notify", kind: "notifications" });
        push_?.sendPushNotification(id, title, { body: message, data: { url: `/task/${task.id}` } }).catch(() => {});
      }
    }
  }

  async function run(linkId, { full, numbers }) {
    let link = store.link(linkId);
    if (!link) return;
    const ownerId = ownerOf(link);
    const account = store.accountFor(ownerId, link.baseUrl);
    if (!account) throw new HttpError(409, `The board’s owner has no ${nameOf(link)} account connected.`, "forgejo_account_needed");
    const repo = (await clientFor(account)).repo(link.owner, link.repo);
    const whole = full || !link.cursor || Date.now() - (link.fullAt ?? 0) > FULL_EVERY;

    if (link.hookId && link.hookVersion < HOOK_EVENTS) {
      store.setHookVersion(link.id, HOOK_EVENTS); // tried once: a token may not be allowed to
      await watch(link, account).catch((error) => logger?.warn?.({ err: error }, "Webhook not renewed"));
    }

    link = { ...link, hasPriorities: (await repo.labels()).some((l) => priorityOf(l.name) !== null) };
    // Asked for by number (a webhook): first, and told at once. A list can be a few seconds behind the webhook, too.
    let changed = false;
    const read = new Map(); // issue number -> as it was read last
    const moves = new Map();
    /** `applyIssue`, and a note of the column it went to where the service's history leaves that out (GitHub's statuses). */
    const apply = async (issue) => {
      read.set(issue.number, issue);
      const card = () => repos.tasks.findAnyById(store.issue(link.id, issue.number)?.taskId);
      const was = link.provider === "github" ? card() : null;
      const did = await applyIssue(link, issue);
      const is = did && was ? card() : null;
      if (is && is.sectionId !== was.sectionId && is.isDone === was.isDone) {
        const by = senders.get(`${link.id}:${issue.number}`);
        const who = by && (await personFor(link.baseUrl, by));
        moves.set(issue.number, { to: boardOf(link).sections.find((s) => s.id === is.sectionId)?.name ?? "Uncategorized", by: who ? { id: who.userId, name: repos.users.getProfile(who.userId)?.display_name || by.login } : null });
      }
      senders.delete(`${link.id}:${issue.number}`);
      return did;
    };
    for (const n of numbers) {
      try {
        const issue = await repo.issue(n);
        changed = (await apply(issue)) || changed;
        if (!issue.pull_request) changed = (await applyComments(link, repo, issue, { force: true })) || changed;
      } catch (error) {
        if (error.remoteStatus !== 404) throw error;
        changed = dropIssue(link, n) || changed;
      }
    }
    if (changed) liveHub?.listChanged(link.listId, null);
    changed = false;

    const issues = whole
      ? [
          ...(await repo.issues({ state: "open" })),
          ...(await repo.issues({ state: "closed", since: link.cursor ?? new Date(Date.now() - CLOSED_DAYS * DAY).toISOString() })),
        ]
      : await repo.issues({ state: "all", since: link.cursor });

    for (const issue of issues) {
      if (!store.link(linkId)) return; // unlinked meanwhile
      changed = (await apply(issue)) || changed;
      if (!issue.pull_request) changed = (await applyComments(link, repo, issue)) || changed;
    }
    if (whole) {
      const seen = new Set(issues.map((i) => i.number));
      for (const row of store.issues(linkId)) {
        const task = repos.tasks.findAnyById(row.taskId);
        if (seen.has(row.number) || !task || task.deletedAt || task.isDone) continue;
        try {
          changed = (await applyIssue(link, await repo.issue(row.number))) || changed;
        } catch (error) {
          if (error.remoteStatus !== 404) throw error;
          changed = dropIssue(link, row.number) || changed;
        }
      }
    }
    changed = (await applyExtras(link, repo, [...new Set([...numbers, ...issues.filter((i) => !i.pull_request && i.state === "open").map((i) => i.number)])])) || changed;
    await tell(link, repo, [...read.values()], moves).catch((error) => logger?.warn?.({ err: error }, "Notices not read"));
    // Forgejo's own clock, and what is of that very second again next time.
    const newest = (rows, last) => rows.reduce((at, x) => (time(x.updated_at) > time(at) ? x.updated_at : at), last ?? new Date(Date.now() - DAY).toISOString());
    const edits = link.commentsCursor ? await repo.commentsSince(link.commentsCursor) : [];
    changed = applyEdits(link, edits) || changed;
    store.synced(linkId, { cursor: newest(issues, link.cursor), commentsCursor: newest(edits, link.commentsCursor), full: whole });
    if (changed) liveHub?.listChanged(link.listId, null);
  }

  /**
   * Reads what changed, and all comments of the issues `numbers`. One at a time for a board; asked again while one runs, it
   * runs once more after.
   */
  function sync(linkId, { full = false, numbers = [], sender = null } = {}) {
    if (sender) for (const n of numbers) senders.set(`${linkId}:${n}`, sender);
    const now = running.get(linkId);
    if (now) {
      now.next.full ||= full;
      for (const n of numbers) now.next.numbers.push(n);
      now.again ??= now.promise.catch(() => {}).then(() => sync(linkId, now.next));
      return now.again;
    }
    const entry = { next: { full: false, numbers: [] }, again: null, promise: null };
    entry.promise = run(linkId, { full, numbers: new Set(numbers) })
      .catch((error) => {
        if (!(error instanceof HttpError)) logger?.error?.({ err: error }, "Forgejo sync failed");
        store.failed(linkId, error instanceof HttpError ? error.message : "Something went wrong while reading the repo.");
        throw error;
      })
      .finally(() => running.delete(linkId));
    running.set(linkId, entry);
    return entry.promise;
  }

  async function syncAll() {
    await Promise.allSettled(
      store
        .links()
        .filter((l) => !running.has(l.id) && Date.now() - (l.failedAt ?? 0) > RETRY_AFTER)
        .map((l) => sync(l.id)),
    );
  }

  // --- Notient → Forgejo

  const linkOfTask = (taskId) => {
    const row = store.issueOfTask(taskId);
    return row ? { row, link: store.link(row.linkId) } : null;
  };

  function loginOf(link, userId) {
    const person = store.personOfUser(link.baseUrl, userId);
    if (!person) {
      const u = repos.users.getProfile(userId);
      throw new HttpError(409, `${u?.display_name || u?.email || "That person"} hasn’t connected a ${nameOf(link)} account, so the issue can’t be assigned to them.`, "forgejo_account_needed");
    }
    return person.login;
  }

  /** The issue's label ids once the card is in `data.sectionId` with `data.priority` and `data.tags`. */
  async function labelsAfter(link, repo, board, current, data, before) {
    const labels = await repo.labels();
    const byId = new Map([...current, ...labels].map((l) => [l.id, l]));
    let ids = current.map((l) => l.id);
    if (data.sectionId !== undefined && !(board.doneIsFree && data.sectionId === board.done.id)) {
      const columnIds = new Set(link.columns.map((c) => c.labelId));
      const column = board.columns.find((c) => c.sectionId === data.sectionId);
      if (column && !labels.some((l) => l.id === column.labelId)) {
        throw new HttpError(409, `The label ${column.labelName} is no longer in the repo.`, "forgejo_label_missing");
      }
      ids = ids.filter((id) => !columnIds.has(id));
      if (column) ids.push(column.labelId);
    }
    if (data.priority !== undefined && labels.some((l) => priorityOf(l.name) !== null)) {
      ids = ids.filter((id) => priorityOf(byId.get(id).name) === null);
      const fits = data.priority ? labels.filter((l) => priorityOf(l.name) === data.priority) : [];
      const wanted = fits.find((l) => !/urgent/i.test(l.name)) ?? fits[0];
      if (wanted) ids.push(wanted.id);
    }
    if (data.tags !== undefined) {
      const same = (a, b) => a.toLowerCase() === b.toLowerCase();
      const removed = before.filter((t) => !data.tags.some((x) => same(x, t)));
      ids = ids.filter((id) => !removed.some((t) => same(t, byId.get(id).name)));
      for (const tag of data.tags.filter((t) => t && !before.some((x) => same(x, t)))) {
        ids.push((labels.find((l) => same(l.name, tag)) ?? (await repo.createLabel(tag))).id);
      }
    }
    return [...new Set(ids)];
  }

  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  /** The repo's label for a new column: one it has by that name (or GitHub's status of that name), else made now. */
  async function labelNamed(repo, labels, title, { columns = [], color } = {}) {
    if (isDoneName({ name: title })) throw new HttpError(409, "Done is for closed issues, so it has no label.", "invalid_label");
    const name = labelFor(title, columns);
    const label = labels.find((l) => l.status && !l.closes && sameName(l.name, title.trim())) ?? labels.find((l) => sameName(l.name, name));
    return label ?? repo.createLabel(name, { color: colorFor(title, color), exclusive: true });
  }

  /**
   * Ties a column to a label. The cards in it get the label first: once the column has one, a card whose issue lacks it
   * would go back to Uncategorized. A refusal on the way leaves the column as it was; asking again goes on from there.
   */
  async function labelColumn(link, sectionId, userId) {
    const section = boardOf(link).sections.find((s) => s.id === sectionId);
    if (!section) throw new HttpError(404, "Task section not found", "task_section_not_found");
    if (link.columns.some((c) => c.sectionId === sectionId)) return;
    const repo = await repoAs(link, userId);
    const label = await labelNamed(repo, await repo.labels(), section.name, { columns: link.columns, color: section.color });
    const taken = () => {
      if (store.link(link.id)?.columns.some((c) => c.labelId === label.id)) throw new HttpError(409, `Another column has the label ${label.name}.`, "invalid_label");
    };
    taken();
    const others = new Set(link.columns.map((c) => c.labelId));
    for (const row of store.issues(link.id)) {
      const task = repos.tasks.findAnyById(row.taskId);
      if (!task || task.deletedAt || task.isDone || task.sectionId !== sectionId) continue;
      const had = (await repo.issue(row.number)).labels ?? [];
      if (!had.some((l) => l.id === label.id)) await repo.setLabels(row.number, [...had.map((l) => l.id).filter((id) => !others.has(id)), label.id], had);
    }
    taken();
    const now = store.link(link.id); // again: another column may have been added meanwhile
    if (!now || now.columns.some((c) => c.sectionId === sectionId)) return;
    store.setColumns(link.id, [...now.columns, { sectionId, labelId: label.id, labelName: label.name }]);
    sync(link.id, { full: true }).catch(() => {}); // cards the label was on already
  }

  /** Columns with labels for a linked board: `names` are new ones, `sectionIds` are there already. */
  async function addColumns(link, { names = [], sectionIds = [] }, userId) {
    await repoAs(link, userId); // before anything is made
    names.filter((name) => !isDoneName({ name })).forEach((name) => labelFor(name)); // all of them, before one is made
    const board = boardOf(link);
    const ids = [...sectionIds];
    // New ones go before Done, when that is the last.
    const last = board.sections.at(-1);
    const [low, high] = last && last === board.done ? [board.sections.at(-2)?.sortOrder ?? (last.sortOrder ?? 0) - 1, last.sortOrder ?? 0] : [null, null];
    for (const [i, name] of names.entries()) {
      if (isDoneName({ name })) continue;
      const old = board.sections.find((s) => sameName(s.name.trim(), name));
      if (!old) board.sections.push(newSection(board.userId, link.listId, board.sections, name, colorFor(name), high === null ? undefined : low + ((high - low) * (i + 1)) / (names.length + 1)));
      ids.push((old ?? board.sections.at(-1)).id);
    }
    try {
      for (const id of new Set(ids)) await labelColumn(store.link(link.id), id, userId);
    } finally {
      liveHub?.listChanged(link.listId, null);
    }
  }

  /** Renames a column's label with it, there first. The label keeps its scope, and its issues. */
  async function renameColumn(section, name, userId) {
    const link = store.linkFor(section.listId);
    const column = link?.columns.find((c) => c.sectionId === section.id);
    if (!column) return;
    if (isDoneName({ name }) && !isDoneName(section)) throw new HttpError(409, "Done is for closed issues. This column has a label, so give it another name.", "invalid_label");
    // GitHub's own statuses have fixed names, and someone without an account only changes what Notient calls it.
    if (column.labelId < 0 || slugOf(name) === slugOf(section.name) || !(store.accountFor(userId, link.baseUrl) || isAgent(userId))) return;
    const wanted = `${scopeOf(column.labelName)}${labelFor(name).slice("status/".length)}`;
    const repo = await repoAs(link, userId);
    const labels = await repo.labels();
    const label = labels.find((l) => l.id === column.labelId);
    if (!label) return; // deleted there
    if (label.name !== wanted) {
      if (labels.some((l) => l.id !== label.id && sameName(l.name, wanted))) throw new HttpError(409, `The repo already has a label ${wanted}.`, "invalid_label");
      await repo.renameLabel(label, wanted);
    }
    store.setColumns(link.id, store.link(link.id).columns.map((c) => (c.labelId === label.id ? { ...c, labelName: wanted } : c)));
  }

  function newSection(userId, listId, sections, name, color, sortOrder = Math.max(0, ...sections.map((s) => s.sortOrder ?? 0)) + 1) {
    const now = Date.now();
    return repos.taskSections.create({ userId, data: { id: nanoid(), listId, name, color, sortOrder, createdAt: now, updatedAt: now } });
  }

  /**
   * Sends a task's changes to its issue. Returns what to call once they are kept here too, or null when the task is no
   * issue or nothing Forgejo knows of changed. Throws (and nothing is kept) when Forgejo refuses.
   */
  async function repoHasDue(link, userId) {
    if (link.provider === "forgejo") return true;
    return (await repoAs(link, userId)).hasDue();
  }

  async function push(task, data, userId) {
    const found = linkOfTask(task.id);
    if (!found) {
      if (data.listId && data.listId !== task.listId && !task.parentId && store.linkFor(data.listId)) {
        throw new HttpError(409, "That board is a repo. Add a new card there instead.", "forgejo_linked");
      }
      return null;
    }
    const { row, link } = found;
    if (data.listId && data.listId !== task.listId) {
      throw new HttpError(409, `This card is issue #${row.number} in ${link.owner}/${link.repo}, so it can’t move to another list.`, "forgejo_linked");
    }
    const board = boardOf(link);
    const edit = {};
    const gone = typeof data.deletedAt === "number" && data.deletedAt > 0;
    if (data.title !== undefined && data.title !== task.title) edit.title = data.title;
    if (gone) edit.state = "closed"; // an issue is closed, never deleted
    else if (data.isDone !== undefined && data.isDone !== task.isDone) edit.state = data.isDone ? "closed" : "open";
    let due = row.due;
    if (data.dueAt !== undefined) {
      due = data.dueAt === null ? null : dayOfDue(data.dueAt, data.dueHasTime ?? task.dueHasTime);
      if (due !== row.due && (await repoHasDue(link, userId))) Object.assign(edit, due === null ? { unset_due_date: true } : { due_date: `${due}T12:00:00Z` });
    }
    const moved = {};
    for (const key of ["sectionId", "priority", "tags"]) if (!gone && data[key] !== undefined && !same(data[key], task[key])) moved[key] = data[key];
    const [people, had] = [assigneesAfter(task.assigneeIds, data), task.assigneeIds].map((ids) => ids.filter((id) => !isAgent(id)));
    const assigned = !gone && !same([...people].sort(), [...had].sort());
    if (Object.keys(edit).length === 0 && Object.keys(moved).length === 0 && !assigned) return null;

    const repo = await repoAs(link, userId);
    const joining = assigned ? people.filter((id) => !had.includes(id)).map((id) => loginOf(link, id)) : [];
    const now = Object.keys(moved).length > 0 || assigned ? await repo.issue(row.number) : null;
    if (assigned) {
      // Only what changed here: someone added there a moment ago stays.
      const leaving = had.filter((id) => !people.includes(id)).map((id) => store.personOfUser(link.baseUrl, id)?.login);
      edit.assignees = [...new Set([...(now.assignees ?? []).map((a) => a.login).filter((l) => !leaving.includes(l)), ...joining])];
    }
    const labels = now && Object.keys(moved).length > 0 ? await labelsAfter(link, repo, board, now.labels ?? [], moved, task.tags) : null;
    try {
      if (labels && !same([...labels].sort(), (now.labels ?? []).map((l) => l.id).sort())) await repo.setLabels(row.number, labels, now.labels ?? []);
      if (Object.keys(edit).length > 0) await repo.editIssue(row.number, edit);
    } catch (error) {
      sync(link.id).catch(() => {}); // half of it may have been taken
      throw error;
    }
    return async () => {
      store.updateIssue({ linkId: link.id, number: row.number, updatedAt: row.updatedAt, due });
      try {
        const issue = await repo.issue(row.number);
        await applyIssue(link, issue, { force: true });
      } catch (error) {
        logger?.warn?.({ err: error }, "Forgejo issue not read back"); // the next sync does
      }
    };
  }

  /** A new card on a linked board is a new issue. Returns the task made for it, or null when the list is no repo. */
  async function create({ listId, data, notes, userId }) {
    const link = store.linkFor(listId);
    if (!link || data.parentId) return null;
    const board = boardOf(link);
    const repo = await repoAs(link, userId);
    const labels = await labelsAfter(link, repo, board, [], { sectionId: data.sectionId ?? null, priority: data.priority ?? null, tags: data.tags ?? [] }, []);
    const due = data.dueAt ? dayOfDue(data.dueAt, data.dueHasTime !== false) : null;
    const people = assigneesAfter([], data).filter((id) => !isAgent(id));
    let issue = await repo.createIssue({
      title: data.title,
      body: notes?.trim() ?? "",
      labels,
      ...(people.length > 0 ? { assignees: people.map((id) => loginOf(link, id)) } : {}),
      ...(due ? { due_date: `${due}T12:00:00Z` } : {}),
    });
    if (data.isDone) issue = await repo.editIssue(issue.number, { state: "closed" });
    await applyIssue(link, issue);
    const { taskId } = store.issue(link.id, issue.number);
    // What Forgejo has no place for: the time of day, a reminder, a flag, where the card sits.
    const own = {};
    for (const key of ["noteId", "startAt", "dueAt", "dueHasTime", "remindAt", "flagged", "recurrence", "sortOrder", "sectionId", "priority"]) if (data[key] !== undefined) own[key] = data[key];
    if (data.url) own.url = data.url;
    const agents = assigneesAfter([], data).filter(isAgent);
    if (agents.length > 0) own.assigneeIds = [...repos.tasks.findAnyById(taskId).assigneeIds, ...agents];
    return repos.tasks.update({ userId: board.userId, id: taskId, data: own });
  }

  /** The comment's id in Forgejo, or null when the task is no issue. */
  async function comment(taskId, body, userId) {
    const found = linkOfTask(taskId);
    if (!found) return null;
    // What an agent says is not the owner's to say: without an account of its own it stays on the card.
    if (isAgent(userId) && !store.accountFor(userId, found.link.baseUrl)) return null;
    const made = await (await repoAs(found.link, userId)).comment(found.row.number, body);
    return String(made.id);
  }

  /**
   * Ticks a box in the issue's text or a comment. The text is read there first: a bot may have rewritten it since the card
   * was opened. Returns the new text, or null when the task is no issue.
   */
  async function check(taskId, note, box, userId) {
    const found = linkOfTask(taskId);
    if (!found || !note.externalId) return null;
    const repo = await repoAs(found.link, userId);
    const isBody = note.externalId === "body";
    const now = isBody ? (await repo.issue(found.row.number)).body : ((await repo.comments(found.row.number)) ?? []).find((c) => String(c.id) === note.externalId)?.body;
    const text = setCheckbox(now, box);
    if (text === null) {
      sync(found.link.id, { numbers: [found.row.number] }).catch(() => {}); // shows what it says now
      throw new HttpError(409, "That text has changed. Look at it again.", "note_changed");
    }
    if (text !== now) await (isBody ? repo.editIssue(found.row.number, { body: text }) : repo.editComment(note.externalId, text));
    return text;
  }

  /** What happened to the task's issue, oldest first. Read as the person, or as the board's owner for one without an account. */
  async function history(taskId, userId) {
    const found = linkOfTask(taskId);
    if (!found) return [];
    const { row, link } = found;
    const own = store.accountFor(userId, link.baseUrl);
    const account = own ?? store.accountFor(ownerOf(link), link.baseUrl);
    if (!account) return [];
    const events = (await (await clientFor(account)).repo(link.owner, link.repo).timeline(row.number)) ?? [];
    const known = new Map();
    const person = async (remote) => {
      if (!known.has(remote.id)) {
        const { userId: id } = await personFor(link.baseUrl, remote);
        const u = repos.users.getProfile(id);
        known.set(remote.id, { id, name: u?.display_name || remote.login, avatarColor: u?.avatar_color ?? null, avatarUrl: u?.avatar_url ?? null, avatarUpdatedAt: u?.avatar_updated_at ?? null });
      }
      return known.get(remote.id);
    };
    const rows = await issueHistory(events, { provider: link.provider, repoUrl: repoUrl(taskId), person });
    return own ? rows : withinRepo(rows, repoUrl(taskId)); // the owner may see repos this person may not
  }

  /** Where the task's repo is, for links in its text that leave the address out ("pulls/12", "#12"). */
  function repoUrl(taskId) {
    const link = linkOfTask(taskId)?.link;
    return link ? `${link.baseUrl}/${link.owner}/${link.repo}` : "";
  }

  async function removeComment(taskId, note, userId) {
    const found = linkOfTask(taskId);
    if (!found || !note.externalId) return;
    if (note.externalId === "body") throw new HttpError(409, "That is the issue’s own description. Edit it there.", "forgejo_linked");
    try {
      await (await repoAs(found.link, userId)).deleteComment(note.externalId);
    } catch (error) {
      if (error.remoteStatus !== 404) throw error; // gone there already
    }
  }

  /** `blocker` ({ taskId } to add, { repo, number } to remove) holds the card `taskId` up, or no longer does. */
  async function setBlocker(taskId, blocker, on, userId) {
    const found = linkOfTask(taskId);
    if (!found) throw new HttpError(409, "Only cards of a board linked to a repo can block each other.", "forgejo_not_linked");
    const { row, link } = found;
    const repo = await repoAs(link, userId);
    const here = `${link.owner}/${link.repo}`;
    let left = row.blockedBy;
    if (on) {
      const other = store.issueOfTask(blocker.taskId);
      if (!other || other.linkId !== link.id || other.number === row.number) throw new HttpError(400, "Choose another card of this board.", "invalid_blocker");
      const card = repos.tasks.findAnyById(other.taskId);
      if (left.some((b) => b.number === other.number && b.repo.toLowerCase() === here.toLowerCase())) return;
      await repo.addBlocker(row.number, other.number);
      left = [...left, { repo: here, number: other.number, title: card.title, url: other.url, open: !card.isDone }];
    } else {
      const is = (b) => b.number === blocker.number && b.repo.toLowerCase() === blocker.repo.toLowerCase();
      if (!left.some(is)) return;
      await repo.removeBlocker(row.number, blocker.repo, blocker.number);
      left = left.filter((b) => !is(b));
    }
    store.setBlockedBy(link.id, row.number, left);
    liveHub?.listChanged(link.listId, null);
  }

  // --- setup

  async function repos_(account) {
    return (await clientFor(account)).repos();
  }

  /** What a repo offers a board: its labels and the people issues can be assigned to. */
  async function look(account, owner, name) {
    const repo = (await clientFor(account)).repo(owner, name);
    const [info, labels, people] = await Promise.all([repo.get(), repo.labels(), repo.assignees()]);
    if (info.has_issues === false) throw new HttpError(409, "Issues are turned off in that repo.", "forgejo_no_issues");
    return { info, labels, people: people ?? [] };
  }

  /** The repo's labels a card can have as tags: not columns, statuses or priorities. Read as the person, else the board's owner; null when neither has an account. */
  async function tags(link, userId) {
    const account = store.accountFor(userId, link.baseUrl) ?? store.accountFor(ownerOf(link), link.baseUrl);
    if (!account) return null;
    const columnIds = new Set(link.columns.map((c) => c.labelId));
    return (await (await clientFor(account)).repo(link.owner, link.repo).labels())
      .filter((l) => !l.status && !l.field && !l.is_archived && !l.archived && !columnIds.has(l.id) && priorityOf(l.name) === null)
      .map((l) => ({ name: l.name, color: `#${l.color.replace(/^#/, "")}`, exclusive: l.exclusive === true }))
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  }

  /** Links a list to a repo: a column for each label given, in that order, then `newColumns` by name, and Done for finished issues. */
  async function link({ list, account, owner, name, labelIds, newColumns = [], people }) {
    const seen = await look(account, owner, name);
    const chosen = labelIds.map((id) => {
      const label = seen.labels.find((l) => l.id === id);
      if (!label) throw new HttpError(400, "One of those labels is not in the repo.", "invalid_label");
      return { label, title: columnName(label.name) };
    });
    const columnNames = newColumns.filter((title) => !isDoneName({ name: title }));
    columnNames.forEach((title) => labelFor(title)); // all of them, before one is made
    const repo = (await clientFor(account)).repo(seen.info.owner.login, seen.info.name);
    for (const title of columnNames) {
      const label = await labelNamed(repo, seen.labels, title);
      if (!seen.labels.includes(label)) seen.labels.push(label);
      if (!chosen.some((c) => c.label.id === label.id)) chosen.push({ label, title });
    }
    const sections = repos.taskSections.list({ userId: list.userId, listId: list.id });
    const sectionNamed = (title, color) => {
      const old = sections.find((s) => s.name.trim().toLowerCase() === title.toLowerCase());
      if (old) return old;
      const made = newSection(list.userId, list.id, sections, title, color);
      sections.push(made);
      return made;
    };
    const columns = chosen.map(({ label: l, title }) => ({ sectionId: sectionNamed(title, `#${l.color.replace(/^#/, "")}`).id, labelId: l.id, labelName: l.name }));
    if (new Set(columns.map((c) => c.sectionId)).size < columns.length) {
      throw new HttpError(400, "Two of those labels would have the same column.", "invalid_label");
    }
    sectionNamed("Done", "#34C759");
    const made = await store.createLink({
      listId: list.id,
      provider: account.provider,
      baseUrl: account.baseUrl,
      owner: seen.info.owner.login,
      repo: seen.info.name,
      columns,
      secret: randomBytes(24).toString("hex"),
      ownerId: list.userId,
    });
    repos.taskLists.update({ userId: list.userId, id: list.id, data: { viewMode: "board" } });
    await setPeople(made, seen.people, people);
    await watch(made, account).catch(() => {}); // the minute's check does without
    sync(made.id, { full: true }).catch(() => {});
    return store.link(made.id);
  }

  /** Puts Notient's webhook in the repo, so a change there shows at once. The token needs to be allowed to. */
  async function watch(link, account) {
    if (link.hookId) await unwatch(link, account);
    const url = `${publicUrl.replace(/\/$/, "")}/forgejo/webhook/${link.id}`;
    const repo = (await clientFor(account)).repo(link.owner, link.repo);
    try {
      const id = await repo.addHook(url, await store.secret(link, account.userId));
      // Not over one that has arrived meanwhile: the service's greeting can be here before this answer.
      const seen = store.link(link.id)?.hookSeenAt;
      store.setHook(link.id, id, HOOK_EVENTS);
      if (seen) store.hookSeen(link.id);
    } catch (error) {
      if (error.remoteStatus === 422) throw new HttpError(409, `${nameOf(link)} won’t send to this server’s address (${new URL(url).host}). It has to be a public one.`, "forgejo_hook_refused");
      if (![403, 404].includes(error.remoteStatus)) throw error;
      const needs = link.provider === "github" ? "read and write for Webhooks" : "write for repository";
      throw new HttpError(409, `Your ${nameOf(link)} token isn’t allowed to add a webhook. Connect with one that has ${needs}, or add it by hand.`, "forgejo_hook_refused");
    }
  }

  async function unwatch(link, account) {
    if (!link.hookId) return;
    await (await clientFor(account)).repo(link.owner, link.repo).removeHook(link.hookId).catch(() => {}); // removed there already, or not ours to
    store.setHook(link.id, null);
  }

  /** Who can be assigned on the board: `chosen` is [{ login, isBot }]. */
  async function setPeople(link, assignable, chosen) {
    const keep = new Set();
    for (const c of chosen) {
      const remote = assignable.find((a) => a.login === c.login);
      if (!remote) continue;
      const person = await personFor(link.baseUrl, remote);
      if (store.isStandIn(person.userId)) store.setBot(person, c.isBot);
      store.addToBoard(link.id, person.userId);
      keep.add(person.userId);
    }
    for (const p of store.people(link.id)) if (!keep.has(p.userId)) store.removeFromBoard(link.id, p.userId);
  }

  return { notifyWith: (service) => (push_ = service), connect, watch, unwatch, repos: repos_, look, link, addColumns, renameColumn, tags, setPeople, sync, syncAll, push, create, comment, removeComment, check, history, repoUrl, setBlocker, decorate, isLinked: (listId) => Boolean(store.linkFor(listId)) };
}
