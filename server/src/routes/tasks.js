import { Router } from "express";
import { z } from "zod";
import { nanoid } from "nanoid";
import { HttpError } from "../errors.js";
import { setCheckbox } from "../lib/checkbox.js";
import { createListAccess } from "../lib/listAccess.js";
import { isRecurrence, isRepeating, nextDueAt, offsetOfAllDay } from "../lib/recurrence.js";

const recurrenceSchema = z.string().max(80).refine(isRecurrence);
// Minutes from UTC where the person is, so that "the last Friday" and "the day it was done" are theirs.
const offsetSchema = z.number().int().min(-840).max(840);
const urlSchema = z.string().trim().max(2000);

const querySchema = z.object({
  includeDeleted: z
    .string()
    .transform((value) => value.toLowerCase() === "true")
    .optional(),
  listId: z.string().trim().min(1).optional(),
  parentId: z.string().trim().min(1).optional(),
  since: z
    .string()
    .transform((value) => Number(value))
    .pipe(z.number().nonnegative())
    .optional(),
});

const createSchema = z.object({
  id: z.string().trim().min(10).max(64).optional(),
  listId: z.string().trim().min(1),
  parentId: z.string().trim().min(1).nullable().optional(),
  sectionId: z.string().trim().min(1).nullable().optional(),
  title: z.string().trim().min(1),
  notes: z.string().optional(),
  isDone: z.boolean().optional(),
  noteId: z.string().trim().max(64).nullable().optional(),
  startAt: z.number().finite().nullable().optional(),
  dueAt: z.number().finite().nullable().optional(),
  dueHasTime: z.boolean().optional(),
  remindAt: z.number().finite().nullable().optional(),
  flagged: z.boolean().optional(),
  recurrence: recurrenceSchema.nullable().optional(),
  url: urlSchema.nullable().optional(),
  assigneeId: z.string().trim().min(1).nullable().optional(),
  assigneeIds: z.array(z.string().trim().min(1)).max(20).optional(),
  priority: z.number().finite().nullable().optional(),
  tags: z.array(z.string().trim()).optional(),
  sortOrder: z.number().finite().nullable().optional(),
});

const updateSchema = z
  .object({
    listId: z.string().trim().min(1).optional(),
    parentId: z.string().trim().min(1).nullable().optional(),
    sectionId: z.string().trim().min(1).nullable().optional(),
    title: z.string().optional(),
    notes: z.string().optional(),
    isDone: z.boolean().optional(),
    noteId: z.string().trim().max(64).nullable().optional(),
    startAt: z.number().finite().nullable().optional(),
    dueAt: z.number().finite().nullable().optional(),
    dueHasTime: z.boolean().optional(),
    remindAt: z.number().finite().nullable().optional(),
    flagged: z.boolean().optional(),
    recurrence: recurrenceSchema.nullable().optional(),
    url: urlSchema.nullable().optional(),
    assigneeId: z.string().trim().min(1).nullable().optional(),
    assigneeIds: z.array(z.string().trim().min(1)).max(20).optional(),
    priority: z.number().finite().nullable().optional(),
    tags: z.array(z.string().trim()).optional(),
    sortOrder: z.number().finite().nullable().optional(),
    deletedAt: z.number().nonnegative().nullable().optional(),
    utcOffset: offsetSchema.optional(),
    // The due date a repeating task was ticked for, sent with a tick that waited on a device: it moves on from that date once.
    doneFor: z.number().finite().nullable().optional(),
  })
  .refine(
    ({ utcOffset, doneFor, ...data }) =>
      Object.values(data).some(
        (value) => value !== undefined,
      ),
    {
      message: "No changes provided",
    },
  );

const flagSchema = z.enum(["0", "1"]).transform((v) => v === "1");
const findSchema = z.object({
  text: z.string().trim().max(200).default(""),
  tag: z.string().trim().max(100).default(""),
  listId: z.string().trim().max(64).default(""),
  priority: z.coerce.number().int().min(0).max(3).default(0),
  flagged: flagSchema.default(false),
  assigned: z.enum(["any", "me", "none"]).default("any"),
  before: z.coerce.number().int().positive().optional(),
  undated: flagSchema.default(false),
});

const bulkSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(64)).min(1).max(200),
  utcOffset: offsetSchema.default(0),
  change: z.union([
    z.object({ isDone: z.boolean() }).strict(),
    z.object({ sectionId: z.string().trim().min(1).nullable() }).strict(),
    z.object({ listId: z.string().trim().min(1) }).strict(),
    z.object({ dueAt: z.number().finite().nullable() }).strict(),
    z.object({ addTags: z.array(z.string().trim().min(1).max(100)).min(1).max(20) }).strict(),
    z.object({ archived: z.literal(true) }).strict(),
    z.object({ deleted: z.literal(true) }).strict(),
  ]),
});

const DAY_MS = 86400000;

export function createTasksRouter({ repos, requireAuth, liveHub = null, notificationService = null, forgejo = null }) {
  const router = Router();
  const access = createListAccess(repos);

  const given = (input) => [...(input.assigneeIds ?? []), ...(input.assigneeId ? [input.assigneeId] : [])];
  function checkAssignees(listId, input) {
    if (given(input).some((id) => !listId || !access.isMember(listId, id))) throw new HttpError(400, "Assignee is not on this list", "invalid_assignee");
  }

  // Tell people they were given a task: a notification row (the bell lists it) and a live nudge to refresh it.
  function notifyAssignees(task, actorId, before = []) {
    for (const id of task?.assigneeIds ?? []) if (!before.includes(id)) notifyAssignee(task, id, actorId);
  }
  function notifyAssignee(task, assigneeId, actorId) {
    if (assigneeId === actorId || repos.forgejo.isStandIn(assigneeId)) return;
    const actor = repos.users.getProfile(actorId);
    const list = repos.taskLists.findByIdOnly(task.listId);
    const now = Date.now();
    repos.taskNotifications.create({
      taskId: task.id,
      userId: assigneeId,
      type: "assigned",
      scheduledAt: now,
      sentAt: now,
      payload: {
        taskTitle: task.title,
        listName: list?.name ?? "",
        listId: task.listId,
        byUserId: actorId,
        byName: actor?.display_name || actor?.email || "Someone",
      },
    });
    liveHub?.send([assigneeId], { type: "notify", kind: "notifications" });
    // Reaches a closed app too (web push); a failed push never fails the request.
    notificationService
      ?.sendPushNotification(assigneeId, "Task assigned to you", {
        body: `${actor?.display_name || actor?.email || "Someone"} assigned you "${task.title}"`,
        data: { url: `/tasks?list=${task.listId}` },
      })
      .catch(() => {});
  }

  router.use(requireAuth);

  router.get("/", (req, res, next) => {
    try {
      const query = querySchema.parse(req.query ?? {});
      const { userId: me } = req.auth;
      // A list shared with me is read as its owner's.
      const shared = query.listId
        ? access.forList(query.listId, me)
        : query.parentId
          ? access.forTask(query.parentId, me)
          : null;
      const userId = access.readAs(shared, me);

      if (query.since !== undefined) {
        const tasks = repos.tasks.listSince({
          userId,
          since: query.since,
        });
        res.json({ tasks, since: query.since, count: tasks.length });
        return;
      }

      const tasks = repos.tasks.list({
        userId,
        listId: query.listId ?? null,
        parentId: query.parentId ?? null,
        includeDeleted: query.includeDeleted ?? false,
        hideArchived: true,
      });
      res.json({ tasks: query.listId && forgejo ? forgejo.decorate(query.listId, tasks, me) : tasks, count: tasks.length });
    } catch (error) {
      if (error instanceof z.ZodError) {
        next(new HttpError(400, "Invalid query parameters", "invalid_query"));
        return;
      }
      next(error);
    }
  });

  // Open tasks due before a moment, across every list the person can see. The app gives the moment: days are its own time zone's.
  router.get("/due", (req, res, next) => {
    try {
      // `starts=1` adds what starts before then; apps from before start dates do not ask for it.
      const { before, starts } = z.object({ before: z.coerce.number().int().positive(), starts: flagSchema.default(false) }).parse(req.query ?? {});
      res.json({ tasks: repos.tasks.due({ userId: req.auth.userId, before, starts }) });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid query parameters", "invalid_query") : error);
    }
  });

  // A saved filter's tasks (or any other search by what a task is). As in /due, the app says when its days end.
  router.get("/find", (req, res, next) => {
    try {
      res.json({ tasks: repos.tasks.find({ userId: req.auth.userId, ...findSchema.parse(req.query ?? {}) }) });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid query parameters", "invalid_query") : error);
    }
  });

  // What is assigned to the person, in any list: an agent's "what should I do".
  router.get("/mine", (req, res, next) => {
    try {
      const { userId } = req.auth;
      const tasks = repos.tasks.mine(userId);
      const shown = forgejo ? [...new Set(tasks.map((t) => t.listId))].flatMap((id) => forgejo.decorate(id, tasks.filter((t) => t.listId === id), userId)) : tasks;
      const byId = new Map(shown.map((t) => [t.id, t]));
      res.json({ tasks: tasks.map((t) => byId.get(t.id)) });
    } catch (error) {
      next(error);
    }
  });

  // What was put away: the person's lists, and single tasks of the lists they can still see.
  router.get("/archived", (req, res, next) => {
    try {
      const { userId } = req.auth;
      res.json({ lists: repos.taskLists.list({ userId, archived: true }), tasks: repos.tasks.archived({ userId }) });
    } catch (error) {
      next(error);
    }
  });

  // The same change to many tasks. Each goes the way of a single one, so one that is refused (an issue's card can't change
  // lists) leaves the others done: `failed` says which and why.
  router.post("/bulk", async (req, res, next) => {
    try {
      const { ids, change: wanted, utcOffset } = bulkSchema.parse(req.body ?? {});
      const failed = [];
      const lists = new Set();
      let changed = 0;
      for (const id of new Set(ids)) {
        try {
          const task = repos.tasks.findAnyById(id);
          if (!task || task.deletedAt) throw new HttpError(404, "Task not found", "task_not_found");
          noteAccess(id, req.auth.userId, true);
          lists.add(task.listId);
          if (wanted.archived) repos.tasks.setArchived([id], true);
          else {
            const fields = bulkFields(task, wanted, utcOffset);
            if (fields) await change(id, { ...fields, utcOffset }, req.auth);
          }
          changed += 1;
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          failed.push({ id, error: error.message });
        }
      }
      if (wanted.listId) lists.add(wanted.listId);
      for (const listId of lists) liveHub?.listChanged(listId, req.auth.userId);
      res.json({ changed, failed });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid request body", "invalid_body") : error);
    }
  });

  /** What a bulk change is for this one task; null when it is so already. */
  function bulkFields(task, wanted, utcOffset) {
    if (wanted.deleted) return { deletedAt: Date.now() };
    if (wanted.addTags) {
      const more = wanted.addTags.filter((t) => !task.tags.includes(t));
      return more.length > 0 ? { tags: [...task.tags, ...new Set(more)] } : null;
    }
    if (wanted.sectionId !== undefined || wanted.isDone !== undefined) {
      const done = task.parentId ? null : repos.tasks.doneSection(task.listId);
      if (wanted.isDone === undefined) {
        // On a board with a Done column, where a card sits says whether it is finished.
        return { sectionId: wanted.sectionId, ...(done ? { isDone: wanted.sectionId === done } : {}) };
      }
      if (wanted.isDone === task.isDone) return null;
      if (!done) return { isDone: wanted.isDone };
      return wanted.isDone ? { isDone: true, sectionId: done } : { isDone: false, ...(task.sectionId === done ? { sectionId: null } : {}) };
    }
    if (wanted.listId !== undefined) return wanted.listId === task.listId ? null : { listId: wanted.listId, sectionId: null };
    if (wanted.dueAt === null) return { dueAt: null, dueHasTime: false, remindAt: null, recurrence: null };
    // Another day: the time of day stays, and the start and the reminder move along.
    const shift = utcOffset * 60000;
    const clock = (ms) => (((ms + shift) % DAY_MS) + DAY_MS) % DAY_MS;
    const dueAt = task.dueAt !== null && task.dueHasTime ? wanted.dueAt - clock(wanted.dueAt) + clock(task.dueAt) : wanted.dueAt;
    // A task never starts after it is due.
    if (task.dueAt === null) return { dueAt, dueHasTime: false, ...(task.startAt !== null && task.startAt > dueAt ? { startAt: dueAt } : {}) };
    const by = dueAt - task.dueAt;
    return { dueAt, dueHasTime: task.dueHasTime, ...(task.remindAt === null ? {} : { remindAt: task.remindAt + by }), ...(task.startAt === null ? {} : { startAt: task.startAt + by }) };
  }

  // Puts a task away or brings it back. An issue's card is only put away here: its issue stays as it is.
  router.post("/:id/archive", (req, res, next) => {
    try {
      const { archived } = z.object({ archived: z.boolean() }).parse(req.body ?? {});
      const task = repos.tasks.findAnyById(req.params.id);
      const shared = task ? access.forTask(task.id, req.auth.userId) : null;
      if (!task || (!shared && task.userId !== req.auth.userId)) throw new HttpError(404, "Task not found", "task_not_found");
      access.writeAs(shared, req.auth.userId);
      repos.tasks.setArchived([task.id], archived);
      res.json({ task: repos.tasks.findAnyById(task.id) });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid request body", "invalid_body") : error);
    }
  });

  // Everything a board or list screen shows, in one round trip: the list's sections, top-level tasks,
  // every subtask of those tasks, and the people on the list. Same access as the four reads it combines.
  router.get("/board", (req, res, next) => {
    try {
      const { listId } = z.object({ listId: z.string().trim().min(1) }).parse(req.query ?? {});
      const { userId: me } = req.auth;
      const shared = access.forList(listId, me);
      if (!shared) {
        throw new HttpError(404, "Task list not found", "task_list_not_found");
      }
      const userId = access.readAs(shared, me);
      const tasks = repos.tasks.list({ userId, listId, hideArchived: true });
      const subtasks = tasks
        .filter((task) => (task.subtaskCount ?? 0) > 0)
        .flatMap((task) => repos.tasks.list({ userId, parentId: task.id }));
      res.json({
        sections: repos.taskSections.list({ userId, listId }),
        tasks: forgejo ? forgejo.decorate(listId, tasks, me) : tasks,
        subtasks,
        members: access.members(listId),
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        next(new HttpError(400, "Invalid query parameters", "invalid_query"));
        return;
      }
      next(error);
    }
  });

  router.post("/", (req, res, next) => {
    (async () => {
      const { deviceId } = req.auth;
      const input = await createSchema.parseAsync(req.body ?? {});
      const list = access.forList(input.listId, req.auth.userId);
      if (!list) throw new HttpError(404, "List not found", "list_not_found");
      const userId = access.writeAs(list, req.auth.userId);
      checkAssignees(input.listId, input);

      // The same task again, by an app that never got the answer: it stays as it is by now, and a repo gets no second issue.
      const there = input.id ? repos.tasks.findAnyById(input.id) : null;
      if (there) {
        if (there.userId !== userId || !access.forTask(there.id, req.auth.userId)) throw new HttpError(409, "That id is taken", "id_taken");
        res.json({ task: there });
        return;
      }

      const timestamp = Date.now();
      // Notes given with a new task are its first note, by whoever made it.
      const { notes: firstNote, ...fields } = input;
      const data = {
        ...fields,
        id: input.id ?? nanoid(),
        createdAt: timestamp,
        updatedAt: timestamp,
        version: 1,
      };

      // On a board linked to a repo the card is an issue first (forgejoSync), and only then a task here.
      const linked = await forgejo?.create({ listId: input.listId, data, notes: firstNote, userId: req.auth.userId });
      if (linked) {
        notifyAssignees(linked, req.auth.userId);
        res.status(201).json({ task: linked });
        return;
      }

      const task = repos.tasks.create({
        userId,
        deviceId,
        data,
      });
      if (firstNote?.trim()) repos.taskNotes.create({ taskId: task.id, userId: req.auth.userId, body: firstNote.trim() });
      notifyAssignees(task, req.auth.userId);

      res.status(201).json({ task });
    })().catch((error) => {
      if (error instanceof z.ZodError) {
        next(new HttpError(400, "Invalid request body", "invalid_body"));
        return;
      }
      next(error);
    });
  });

  // A task's notes: a thread of notes, each with its author and time. Anyone who can read the task reads it;
  // anyone who can write adds a note; a note's author (or the list's owner) removes it.
  // The task's access for this person: through its list, or as the task's own owner; anyone else is told it is not there.
  function noteAccess(taskId, me, writing) {
    const task = repos.tasks.findAnyById(taskId);
    const shared = task ? access.forTask(taskId, me) : null;
    if (!task || (!shared && task.userId !== me)) throw new HttpError(404, "Task not found", "task_not_found");
    return writing ? access.writeAs(shared, me) : access.readAs(shared, me);
  }

  router.get("/:id", (req, res, next) => {
    try {
      noteAccess(req.params.id, req.auth.userId, false);
      const task = repos.tasks.findAnyById(req.params.id);
      if (task.deletedAt) throw new HttpError(404, "Task not found", "task_not_found");
      res.json({ task });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/notes", (req, res, next) => {
    try {
      noteAccess(req.params.id, req.auth.userId, false);
      res.json({ notes: repos.taskNotes.list(req.params.id), repoUrl: forgejo?.repoUrl(req.params.id) ?? "" });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/notes", async (req, res, next) => {
    try {
      const { body } = z.object({ body: z.string().trim().min(1).max(20000) }).parse(req.body ?? {});
      noteAccess(req.params.id, req.auth.userId, true);
      const externalId = (await forgejo?.comment(req.params.id, body, req.auth.userId)) ?? null;
      // The comment may have been read back already, by a sync that ran meanwhile.
      const note =
        (externalId && repos.taskNotes.list(req.params.id).find((n) => n.externalId === externalId)) ||
        repos.taskNotes.create({ taskId: req.params.id, userId: req.auth.userId, body, externalId });
      res.status(201).json({ note });
    } catch (error) {
      if (error instanceof z.ZodError) {
        next(new HttpError(400, "A note needs some text", "invalid_note"));
        return;
      }
      next(error);
    }
  });

  // What happened to the issue a card is (labels, people, commits…), beside its notes. An ordinary task has none.
  router.get("/:id/history", async (req, res, next) => {
    try {
      noteAccess(req.params.id, req.auth.userId, false);
      res.json({ history: (await forgejo?.history(req.params.id, req.auth.userId)) ?? [] });
    } catch (error) {
      next(error);
    }
  });

  // Ticks a checkbox in a note: anyone who can write to the list may, as on the services themselves.
  router.patch("/:id/notes/:noteId/checkbox", async (req, res, next) => {
    try {
      const box = z.object({ index: z.number().int().nonnegative(), line: z.string().max(20000), checked: z.boolean() }).parse(req.body ?? {});
      noteAccess(req.params.id, req.auth.userId, true);
      const note = repos.taskNotes.find(req.params.noteId);
      if (!note || note.taskId !== req.params.id) throw new HttpError(404, "Note not found", "note_not_found");
      const text = (await forgejo?.check(req.params.id, note, box, req.auth.userId)) ?? setCheckbox(note.body, box);
      if (text === null) throw new HttpError(409, "That text has changed. Look at it again.", "note_changed");
      repos.taskNotes.edit(note.id, text);
      res.json({ note: repos.taskNotes.find(note.id) });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid request body", "invalid_body") : error);
    }
  });

  router.delete("/:id/notes/:noteId", async (req, res, next) => {
    try {
      const ownerId = noteAccess(req.params.id, req.auth.userId, true);
      const note = repos.taskNotes.find(req.params.noteId);
      if (!note || note.taskId !== req.params.id) throw new HttpError(404, "Note not found", "note_not_found");
      if (note.userId !== req.auth.userId && ownerId !== req.auth.userId) {
        throw new HttpError(403, "Only the author can remove this note", "access_denied");
      }
      await forgejo?.removeComment(req.params.id, note, req.auth.userId);
      repos.taskNotes.remove(note.id);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  // "Blocked by" on a board linked to a repo: the issue waits for another card's issue.
  const blockerRoute = (schema, on) => async (req, res, next) => {
    try {
      const blocker = schema.parse(on ? (req.body ?? {}) : (req.query ?? {}));
      noteAccess(req.params.id, req.auth.userId, true);
      if (!forgejo) throw new HttpError(404, "Not found", "not_found");
      await forgejo.setBlocker(req.params.id, blocker, on, req.auth.userId);
      res.json({ ok: true });
    } catch (error) {
      next(error instanceof z.ZodError ? new HttpError(400, "Invalid request body", "invalid_body") : error);
    }
  };
  router.post("/:id/blockers", blockerRoute(z.object({ taskId: z.string().trim().min(1) }), true));
  router.delete("/:id/blockers", blockerRoute(z.object({ repo: z.string().trim().regex(/^[^/\s]+\/[^/\s]+$/), number: z.coerce.number().int().positive() }), false));

  /** One task's change, as PATCH and the bulk call make it: access, repeats, the repo behind a card, notices, subtasks. */
  async function change(id, fields, { userId: me, deviceId }) {
    const { utcOffset, doneFor, ...input } = fields;
    const userId = access.writeAs(access.forTask(id, me), me);
    if (given(input).length > 0) checkAssignees(input.listId ?? repos.tasks.findAnyById(id)?.listId, input);

    const from = repos.tasks.findAnyById(id);
    if (from && input.listId !== undefined && input.listId !== from.listId) {
      // A list's tasks are its owner's: one moved into somebody else's list would show in neither.
      const to = access.forList(input.listId, me);
      if (!to || access.writeAs(to, me) !== userId) throw new HttpError(400, "A task can only move to a list of the same person", "invalid_list");
    }

    // Checking off a repeating task moves it to its next occurrence and
    // keeps it open (Reminders behaviour), so every client sees the advance.
    let data = input;
    if (input.isDone === true && input.dueAt === undefined) {
      const current = repos.tasks.findById({ userId, id });
      if (
        current &&
        !current.isDone &&
        current.dueAt !== null &&
        isRepeating(current.recurrence)
      ) {
        // This tick has been counted already: the task stands on a later date.
        if (doneFor !== undefined && doneFor !== current.dueAt) {
          const { isDone: _done, sectionId: _section, ...others } = input;
          return Object.keys(others).length === 0 ? current : change(id, others, { userId: me, deviceId });
        }
        const offset = utcOffset ?? (current.dueHasTime ? 0 : offsetOfAllDay(current.dueAt));
        const dueAt = nextDueAt(current.dueAt, current.recurrence, Date.now(), offset);
        const shift = dueAt - current.dueAt;
        // It is open again, so it stays in its column: Done shows finished tasks only.
        const { sectionId: _done, ...rest } = input;
        data = {
          ...rest,
          isDone: false,
          startAt: current.startAt === null ? null : current.startAt + shift,
          dueAt,
          remindAt:
            current.remindAt === null ? null : current.remindAt + shift,
        };
      }
    }

    const before = repos.tasks.findAnyById(id);
    // An issue's card changes in its repo first; a refusal there ends the request with nothing changed here.
    const settle = before && before.userId === userId ? await forgejo?.push(before, data, me) : null;
    let task = repos.tasks.update({
      userId,
      id,
      deviceId,
      data,
    });
    if (task && settle) {
      await settle();
      task = repos.tasks.findById({ userId, id: task.id });
    }
    if (task) notifyAssignees(task, me, before?.assigneeIds);

    if (!task) {
      throw new HttpError(404, "Task not found", "task_not_found");
    }

    // Deleting a task takes its subtasks with it.
    if (typeof input.deletedAt === "number" && input.deletedAt > 0) {
      const children = repos.tasks.list({
        userId,
        listId: null,
        parentId: task.id,
        includeDeleted: false,
      });
      for (const child of children) {
        repos.tasks.update({
          userId,
          id: child.id,
          deviceId,
          data: { deletedAt: input.deletedAt },
        });
      }
    }
    return task;
  }

  router.patch("/:id", (req, res, next) => {
    (async () => {
      const task = await change(req.params.id, await updateSchema.parseAsync(req.body ?? {}), req.auth);
      res.json({ task });
    })().catch((error) => {
      if (error instanceof HttpError) {
        next(error);
        return;
      }
      if (error instanceof z.ZodError) {
        next(new HttpError(400, "Invalid request body", "invalid_body"));
        return;
      }
      next(error);
    });
  });

  return router;
}
