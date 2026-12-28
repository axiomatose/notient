/**
 * Component: Forgejo boards API
 * Documentation: documentation/backend/services/forgejo.md
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import { nanoid } from "nanoid";
import { z } from "zod";
import { HttpError } from "../errors.js";
import { createListAccess } from "../lib/listAccess.js";
import { PROVIDERS, providerOf } from "../lib/integrations.js";
import { normalizeBase } from "../lib/forgejo.js";
import { STARTERS, guessBot, priorityOf } from "../lib/forgejoSync.js";

const accountSchema = z.object({ provider: z.string().max(30).default("forgejo"), baseUrl: z.string().trim().max(500).default(""), token: z.string().trim().min(10).max(500) });
const person = z.object({ login: z.string().trim().min(1).max(100), isBot: z.boolean() });
const columnNames = z.array(z.string().trim().min(1).max(50)).max(12).default([]);
const linkSchema = z.object({
  listId: z.string().trim().min(1).optional(), // none: a new list named after the repo
  accountId: z.string().trim().min(1),
  owner: z.string().trim().min(1).max(100),
  repo: z.string().trim().min(1).max(100),
  labelIds: z.array(z.number().int()).max(30),
  newColumns: columnNames, // labels are made for these
  people: z.array(person).max(200).default([]),
});

// Labels come by name; columns read better in the order work goes through them. The person can still drag them about.
const FLOW = [/suggest|idea|triage/i, /later|backlog|icebox/i, /plan|to-?do|ready|next/i, /wait|block|hold/i, /progress|doing|active/i, /review|test|qa/i];
const STARTS = ["Todo", "In progress", "In review"]; // GitHub’s own statuses that begin as columns; Backlog is Uncategorized
const inOrder = (labels) => {
  const rank = (l) => (FLOW.findIndex((r) => r.test(l.name)) + 1 || FLOW.length + 1) + (l.status || /^status\//i.test(l.name) ? 0 : 100);
  return labels.map((l, i) => [rank(l), i, l]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
};

/** Before express.json: the signature is over the bytes as they came. */
export function createForgejoWebhookRouter({ repos, forgejo, liveHub }) {
  const store = repos.forgejo;
  const router = Router();
  router.post("/:linkId", express.raw({ type: () => true, limit: "5mb" }), (req, res, next) => {
    (async () => {
      const link = repos.forgejo.link(req.params.linkId);
      const ownerId = link && repos.taskLists.findByIdOnly(link.listId)?.userId;
      const given = Buffer.from(String(req.get("x-hub-signature-256") ?? req.get("x-forgejo-signature") ?? req.get("x-gitea-signature") ?? "").replace(/^sha256=/, ""), "hex");
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const right = ownerId ? createHmac("sha256", await repos.forgejo.secret(link, ownerId)).update(body).digest() : null;
      if (!right || given.length !== right.length || !timingSafeEqual(given, right)) {
        throw new HttpError(404, "Not found", "not_found"); // the same for a wrong board and a wrong signature
      }
      // Deliveries can come twice or out of order, so the board reads what changed itself. Only the issue's number is used:
      // a deleted comment shows nowhere else.
      let number;
      let sender = null;
      try {
        const told = JSON.parse(body.toString("utf8"));
        number = told?.issue?.number;
        if (Number.isInteger(told?.sender?.id)) sender = told.sender;
      } catch { /* not JSON: a plain nudge */ }
      const first = !link.hookSeenAt;
      store.hookSeen(link.id);
      if (first) liveHub?.listChanged(link.listId, null); // the board’s sheet says so
      forgejo.sync(link.id, { numbers: Number.isInteger(number) ? [number] : [], sender }).catch(() => {});
      res.status(202).json({ ok: true });
    })().catch(next);
  });
  return router;
}

export function createForgejoRouter({ repos, requireAuth, forgejo, config }) {
  const router = Router();
  const access = createListAccess(repos);
  const store = repos.forgejo;
  router.use(requireAuth);

  const handle = (fn) => (req, res, next) => {
    fn(req, res).catch((error) => next(error instanceof z.ZodError ? new HttpError(400, "Invalid request body", "invalid_body") : error));
  };
  const shown = (a) => ({ id: a.id, provider: a.provider, baseUrl: a.baseUrl, login: a.login, avatarUrl: a.avatarUrl, boards: store.boardsOf(a) });
  function ownAccount(id, userId) {
    const account = store.account(id);
    if (!account || account.userId !== userId) throw new HttpError(404, "Forgejo account not found", "forgejo_account_not_found");
    return account;
  }
  function ownList(listId, userId) {
    const list = repos.taskLists.findByIdOnly(listId);
    if (!list || list.deletedAt || !access.forList(listId, userId)) throw new HttpError(404, "Task list not found", "task_list_not_found");
    if (list.userId !== userId) throw new HttpError(403, "Only the board’s owner can change its Forgejo link", "access_denied");
    return list;
  }
  function ownLink(listId, userId) {
    ownList(listId, userId);
    const link = store.linkFor(listId);
    if (!link) throw new HttpError(404, "This list is not linked to a repo", "forgejo_not_linked");
    return link;
  }
  const personShown = (link, assignable) => {
    const onBoard = new Map(store.people(link?.id ?? "").map((p) => [p.login, p]));
    return assignable.map((a) => {
      const known = store.person(a.baseUrl, a.id);
      return { login: a.login, name: a.full_name || a.login, avatarUrl: a.avatar_url ?? "", isBot: known?.isBot ?? (a.is_bot === true || guessBot(a.login)), onBoard: onBoard.has(a.login) };
    });
  };
  /** Names for labels to begin with: the columns the board has already, else the usual ones. None once a column is a label. */
  function startersFor(link) {
    if (link.columns.length > 0) return [];
    const own = repos.taskSections.list({ userId: repos.taskLists.findByIdOnly(link.listId)?.userId, listId: link.listId }).map((s) => s.name.trim());
    const names = own.filter((name) => name !== "" && name.toLowerCase() !== "done");
    return names.length > 0 ? names : STARTERS;
  }
  async function linkShown(link, userId) {
    const mine = repos.taskLists.findByIdOnly(link.listId)?.userId === userId;
    return {
      listId: link.listId,
      provider: link.provider,
      live: Boolean(link.hookSeenAt),
      baseUrl: link.baseUrl,
      owner: link.owner,
      repo: link.repo,
      url: `${link.baseUrl}/${link.owner}/${link.repo}`,
      columns: link.columns,
      starters: startersFor(link),
      syncedAt: link.syncedAt,
      error: link.lastError,
      canEdit: Boolean(store.accountFor(userId, link.baseUrl)),
      isOwner: mine,
      ...(mine ? { webhook: { url: `${config.publicUrl.replace(/\/$/, "")}/forgejo/webhook/${link.id}`, secret: await store.secret(link, userId) } } : {}),
    };
  }

  /** What Settings shows: every service, and the accounts this person has connected. */
  router.get("/integrations", handle(async (req, res) => {
    res.json({ providers: PROVIDERS.map(({ id, name, available, home = "" }) => ({ id, name, available, home })), accounts: store.accounts(req.auth.userId).map(shown) });
  }));

  router.get("/accounts", handle(async (req, res) => {
    res.json({ accounts: store.accounts(req.auth.userId).map(shown) });
  }));

  router.post("/accounts", handle(async (req, res) => {
    const { provider, baseUrl, token } = accountSchema.parse(req.body ?? {});
    const service = providerOf(provider);
    if (!service) throw new HttpError(400, "Notient can’t connect to that yet.", "unknown_provider");
    if (!baseUrl && !service.home) throw new HttpError(400, `Enter the address of your ${service.name}.`, "invalid_forgejo_url");
    const account = await forgejo.connect({ userId: req.auth.userId, provider, baseUrl: normalizeBase(baseUrl || service.home), token });
    res.status(201).json({ account: shown(account) });
  }));

  router.delete("/accounts/:id", handle(async (req, res) => {
    store.removeAccount(ownAccount(req.params.id, req.auth.userId).id);
    res.json({ ok: true });
  }));

  router.get("/accounts/:id/repos", handle(async (req, res) => {
    const list = await forgejo.repos(ownAccount(req.params.id, req.auth.userId));
    res.json({
      repos: list
        .filter((r) => r.has_issues !== false && !r.archived)
        .map((r) => ({ owner: r.owner.login, name: r.name, fullName: r.full_name, openIssues: r.open_issues_count ?? 0, canWrite: r.permissions?.push === true })),
    });
  }));

  // A repo's labels and people, to set a board up with.
  router.get("/accounts/:id/repos/:owner/:repo", handle(async (req, res) => {
    const account = ownAccount(req.params.id, req.auth.userId);
    const seen = await forgejo.look(account, req.params.owner, req.params.repo);
    const hasStatuses = seen.labels.some((l) => l.status);
    const isColumn = (l) => (hasStatuses ? STARTS.includes(l.name) : /^status\//i.test(l.name));
    res.json({
      starters: seen.labels.some(isColumn) ? [] : STARTERS,
      labels: inOrder(seen.labels.filter((l) => !l.is_archived && !l.closes && priorityOf(l.name) === null)).map((l) => ({ id: l.id, name: l.name, color: `#${l.color.replace(/^#/, "")}`, column: isColumn(l) })),
      people: personShown(null, seen.people.map((p) => ({ ...p, baseUrl: account.baseUrl }))),
    });
  }));

  router.get("/links/:listId", handle(async (req, res) => {
    const { listId } = req.params;
    if (!access.forList(listId, req.auth.userId)) throw new HttpError(404, "Task list not found", "task_list_not_found");
    const link = store.linkFor(listId);
    res.json({ link: link ? await linkShown(link, req.auth.userId) : null });
  }));

  router.post("/links", handle(async (req, res) => {
    const input = linkSchema.parse(req.body ?? {});
    const account = ownAccount(input.accountId, req.auth.userId);
    let list = input.listId ? ownList(input.listId, req.auth.userId) : null;
    if (list && store.linkFor(list.id)) throw new HttpError(409, "This board is already linked to a repo", "forgejo_linked");
    const fresh = !list;
    if (fresh) {
      const now = Date.now();
      list = repos.taskLists.create({ userId: req.auth.userId, deviceId: req.auth.deviceId, data: { id: nanoid(), name: input.repo, viewMode: "board", createdAt: now, updatedAt: now } });
    }
    let link;
    try {
      link = await forgejo.link({ list, account, owner: input.owner, name: input.repo, labelIds: input.labelIds, newColumns: input.newColumns, people: input.people });
    } catch (error) {
      if (fresh) repos.taskLists.update({ userId: list.userId, id: list.id, data: { deletedAt: Date.now() } });
      throw error;
    }
    res.status(201).json({ link: await linkShown(link, req.auth.userId) });
  }));

  // The tasks stay, as ordinary ones.
  router.delete("/links/:listId", handle(async (req, res) => {
    const link = ownLink(req.params.listId, req.auth.userId);
    const account = store.accountFor(req.auth.userId, link.baseUrl);
    if (account) await forgejo.unwatch(link, account);
    store.removeLink(link.id);
    res.json({ ok: true });
  }));

  // Changes at once: Notient adds its webhook to the repo itself.
  router.post("/links/:listId/webhook", handle(async (req, res) => {
    const link = ownLink(req.params.listId, req.auth.userId);
    const account = store.accountFor(req.auth.userId, link.baseUrl);
    if (!account) throw new HttpError(409, "Connect your account again first.", "forgejo_account_needed");
    await forgejo.watch(link, account);
    res.json({ link: await linkShown(store.link(link.id), req.auth.userId) });
  }));

  // Labels for columns: new ones by name, or ones the board has already.
  router.post("/links/:listId/columns", handle(async (req, res) => {
    const input = z.object({ names: columnNames, sectionIds: z.array(z.string().trim().min(1)).max(30).default([]) }).parse(req.body ?? {});
    const { listId } = req.params;
    const may = access.forList(listId, req.auth.userId);
    if (!may) throw new HttpError(404, "Task list not found", "task_list_not_found");
    access.writeAs(may, req.auth.userId);
    const link = store.linkFor(listId);
    if (!link) throw new HttpError(404, "This list is not linked to a repo", "forgejo_not_linked");
    await forgejo.addColumns(link, input, req.auth.userId);
    res.json({ link: await linkShown(store.link(link.id), req.auth.userId) });
  }));

  // What a card can be tagged with.
  router.get("/links/:listId/tags", handle(async (req, res) => {
    const link = access.forList(req.params.listId, req.auth.userId) && store.linkFor(req.params.listId);
    if (!link) throw new HttpError(404, "This list is not linked to a repo", "forgejo_not_linked");
    res.json({ tags: await forgejo.tags(link, req.auth.userId) });
  }));

  router.post("/links/:listId/sync", handle(async (req, res) => {
    if (!access.forList(req.params.listId, req.auth.userId)) throw new HttpError(404, "Task list not found", "task_list_not_found");
    const link = store.linkFor(req.params.listId);
    if (!link) throw new HttpError(404, "This list is not linked to a repo", "forgejo_not_linked");
    await forgejo.sync(link.id);
    res.json({ link: await linkShown(store.link(link.id), req.auth.userId) });
  }));

  router.get("/links/:listId/people", handle(async (req, res) => {
    const link = ownLink(req.params.listId, req.auth.userId);
    const account = store.accountFor(req.auth.userId, link.baseUrl);
    if (!account) throw new HttpError(409, "Connect your account again first.", "forgejo_account_needed");
    const seen = await forgejo.look(account, link.owner, link.repo);
    res.json({ people: personShown(link, seen.people.map((p) => ({ ...p, baseUrl: link.baseUrl }))) });
  }));

  router.put("/links/:listId/people", handle(async (req, res) => {
    const { people } = z.object({ people: z.array(person).max(200) }).parse(req.body ?? {});
    const link = ownLink(req.params.listId, req.auth.userId);
    const account = store.accountFor(req.auth.userId, link.baseUrl);
    if (!account) throw new HttpError(409, "Connect your account again first.", "forgejo_account_needed");
    const seen = await forgejo.look(account, link.owner, link.repo);
    await forgejo.setPeople(link, seen.people, people);
    res.json({ members: access.members(link.listId) });
  }));

  return router;
}
