import {
  stringifyJsonArray,
  parseJsonArray,
  booleanToInteger,
  integerToBoolean,
  coerceNullableNumber,
  coerceNullableString,
} from "./utils.js";
import { normalizeRecurrence } from "../lib/recurrence.js";

const TASK_COLUMNS = `
  id, user_id, list_id, parent_id, section_id, title, notes, is_done,
  note_id, start_at, due_at, due_has_time, remind_at, priority, tags, sort_order,
  flagged, recurrence, url, assignee_id, assignee_ids, completed_at,
  created_at, updated_at, deleted_at, archived_at, version, updated_by
`;

const FIELD_MAP = new Map([
  ["title", "title"],
  ["notes", "notes"],
  ["list_id", "list_id"],
  ["listId", "list_id"],
  ["parent_id", "parent_id"],
  ["parentId", "parent_id"],
  ["section_id", "section_id"],
  ["sectionId", "section_id"],
  ["is_done", "is_done"],
  ["isDone", "is_done"],
  ["start_at", "start_at"],
  ["startAt", "start_at"],
  ["note_id", "note_id"],
  ["noteId", "note_id"],
  ["due_at", "due_at"],
  ["dueAt", "due_at"],
  ["due_has_time", "due_has_time"],
  ["dueHasTime", "due_has_time"],
  ["remind_at", "remind_at"],
  ["remindAt", "remind_at"],
  ["flagged", "flagged"],
  ["recurrence", "recurrence"],
  ["url", "url"],
  ["assigneeId", "assignee_id"],
  ["assignee_id", "assignee_id"],
  ["priority", "priority"],
  ["tags", "tags"],
  ["sort_order", "sort_order"],
  ["sortOrder", "sort_order"],
  ["deleted_at", "deleted_at"],
  ["deletedAt", "deleted_at"],
  ["version", "version"],
  ["updated_at", "updated_at"],
  ["updatedAt", "updated_at"],
]);

/** The people a task has once `data` is applied. `assigneeId` alone (older apps) changes the first; the others stay. */
export function assigneesAfter(current, data) {
  if (data.assigneeIds !== undefined) return [...new Set((data.assigneeIds ?? []).filter(Boolean))];
  if (data.assigneeId === undefined) return current;
  return data.assigneeId ? [...new Set([data.assigneeId, ...current.slice(1)])] : [];
}

function mapRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    userId: row.user_id,
    listId: row.list_id,
    parentId: coerceNullableString(row.parent_id),
    sectionId: coerceNullableString(row.section_id),
    title: row.title,
    notes: row.notes ?? "",
    isDone: integerToBoolean(row.is_done),
    noteId: row.note_id ?? null,
    startAt: coerceNullableNumber(row.start_at ?? null),
    dueAt: coerceNullableNumber(row.due_at),
    dueHasTime: integerToBoolean(row.due_has_time ?? 1),
    remindAt: coerceNullableNumber(row.remind_at),
    flagged: integerToBoolean(row.flagged ?? 0),
    recurrence: normalizeRecurrence(row.recurrence) ?? "none",
    url: coerceNullableString(row.url),
    assigneeId: coerceNullableString(row.assignee_id),
    assigneeIds: parseJsonArray(row.assignee_ids),
    completedAt: coerceNullableNumber(row.completed_at),
    priority: coerceNullableNumber(row.priority),
    tags: parseJsonArray(row.tags),
    sortOrder: coerceNullableNumber(row.sort_order),
    // Only set on list rows (listStmt), so other responses omit it.
    subtaskCount:
      row.subtask_count === undefined ? undefined : Number(row.subtask_count),
    // The newest note of the task's thread (list rows only): the card's subtext.
    latestNote: row.last_note_at ? { body: row.last_note_body ?? "", userId: row.last_note_user ?? null, createdAt: row.last_note_at } : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: coerceNullableNumber(row.deleted_at),
    archivedAt: coerceNullableNumber(row.archived_at ?? null),
    version: row.version,
    updatedBy: row.updated_by || null,
  };
}

/** A row of any list, with what tells where it is. */
const mapAnywhere = (row) => ({ ...mapRow(row), listName: row.list_name, listColor: row.list_color, parentTitle: row.parent_title, doneSectionId: row.done_section });

function normalizeIncoming(payload, { userId, deviceId }) {
  const createdAt =
    typeof payload.createdAt === "number" ? payload.createdAt : Date.now();
  const updatedAt =
    typeof payload.updatedAt === "number" ? payload.updatedAt : createdAt;

  const people = assigneesAfter([], payload);
  return {
    raw: {
      id: payload.id,
      user_id: userId,
      list_id: payload.listId,
      parent_id: coerceNullableString(payload.parentId),
      section_id: coerceNullableString(payload.sectionId),
      title: payload.title ?? "",
      notes:
        payload.notes !== undefined && payload.notes !== null
          ? String(payload.notes)
          : "",
      is_done: booleanToInteger(Boolean(payload.isDone)),
      note_id: payload.noteId || null,
      start_at: coerceNullableNumber(payload.startAt),
      due_at: coerceNullableNumber(payload.dueAt),
      due_has_time: booleanToInteger(payload.dueHasTime !== false), // Default to true
      remind_at: coerceNullableNumber(payload.remindAt),
      flagged: booleanToInteger(Boolean(payload.flagged)),
      recurrence: normalizeRecurrence(payload.recurrence),
      url: coerceNullableString(payload.url),
      assignee_id: people[0] ?? null,
      assignee_ids: stringifyJsonArray(people),
      completed_at: payload.isDone ? (typeof payload.completedAt === "number" ? payload.completedAt : updatedAt) : null,
      priority: coerceNullableNumber(payload.priority),
      tags: stringifyJsonArray(payload.tags ?? []),
      sort_order: coerceNullableNumber(payload.sortOrder),
      created_at: createdAt,
      updated_at: updatedAt,
      deleted_at:
        typeof payload.deletedAt === "number" ? payload.deletedAt : null,
      version:
        typeof payload.version === "number" && payload.version > 0
          ? payload.version
          : 1,
      updated_by: deviceId ?? null,
    },
    changedFields: Array.isArray(payload.changedFields)
      ? payload.changedFields
      : [],
  };
}

function comparePriority(existingRow, incomingRow, incomingDeviceId) {
  if (incomingRow.updated_at > existingRow.updated_at) {
    return 1;
  }
  if (incomingRow.updated_at < existingRow.updated_at) {
    return -1;
  }

  if (incomingRow.version > existingRow.version) {
    return 1;
  }
  if (incomingRow.version < existingRow.version) {
    return -1;
  }

  const existingDevice = existingRow.updated_by || "";
  const incomingDevice = incomingDeviceId || "";

  if (incomingDevice > existingDevice) {
    return 1;
  }
  if (incomingDevice < existingDevice) {
    return -1;
  }

  return 0;
}

export function createTasksRepository(db) {
  const listStmt = db.prepare(`
    SELECT ${TASK_COLUMNS},
      (SELECT COUNT(*) FROM tasks c WHERE c.parent_id = tasks.id AND c.deleted_at IS NULL) AS subtask_count,
      (SELECT body FROM task_notes WHERE task_id = tasks.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_note_body,
      (SELECT user_id FROM task_notes WHERE task_id = tasks.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_note_user,
      (SELECT created_at FROM task_notes WHERE task_id = tasks.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_note_at
    FROM tasks
    WHERE user_id = @userId
      AND (@includeDeleted = 1 OR deleted_at IS NULL)
      AND (@listId IS NULL OR list_id = @listId)
      AND ((@parentId IS NULL AND parent_id IS NULL) OR parent_id = @parentId)
      AND (@hideArchived = 0 OR (archived_at IS NULL
        AND (@listId IS NOT NULL OR NOT EXISTS (SELECT 1 FROM task_lists l WHERE l.id = tasks.list_id AND l.archived_at IS NOT NULL))))
    ORDER BY COALESCE(sort_order, 0) ASC, updated_at DESC
  `);

      const findByIdStmt = db.prepare(`
    SELECT ${TASK_COLUMNS}
    FROM tasks
    WHERE id = ? AND user_id = ?
  `);

  const findAnyByIdStmt = db.prepare(`
    SELECT ${TASK_COLUMNS}
    FROM tasks
    WHERE id = ?
  `);

      const findByIdOrSharedStmt = db.prepare(`
        SELECT t.id, t.user_id, t.list_id, t.parent_id, t.section_id, t.title, t.notes, t.is_done,
          t.note_id, t.start_at, t.due_at, t.due_has_time, t.remind_at, t.flagged, t.recurrence, t.url, t.priority, t.tags, t.sort_order,
          t.created_at, t.updated_at, t.deleted_at, t.version, t.updated_by,
          tls.permission as list_permission, tls.shared_with_user_id as shared_with_user_id
        FROM tasks t
        LEFT JOIN task_list_shares tls ON t.list_id = tls.list_id
        WHERE t.id = ? 
          AND (t.user_id = ? OR (tls.shared_with_user_id = ? AND tls.permission IN ('edit', 'admin')))
      `);

  const findByIdOnlyStmt = db.prepare(`
    SELECT ${TASK_COLUMNS}
    FROM tasks
    WHERE id = ?
  `);

  const findListByIdStmt = db.prepare(`
    SELECT id FROM task_lists WHERE id = ?
  `);

  const findSectionByIdStmt = db.prepare(`
    SELECT id FROM task_sections WHERE id = ?
  `);

  const insertStmt = db.prepare(`
    INSERT INTO tasks (
      id, user_id, list_id, parent_id, section_id, title, notes, is_done,
      note_id, start_at, due_at, due_has_time, remind_at, flagged, recurrence, url, assignee_id, assignee_ids, completed_at, priority, tags, sort_order,
      created_at, updated_at, deleted_at, version, updated_by
    ) VALUES (
      @id, @user_id, @list_id, @parent_id, @section_id, @title, @notes, @is_done,
      @note_id, @start_at, @due_at, @due_has_time, @remind_at, @flagged, @recurrence, @url, @assignee_id, @assignee_ids, @completed_at, @priority, @tags, @sort_order,
      @created_at, @updated_at, @deleted_at, @version, @updated_by
    )
  `);

  const updateStmt = db.prepare(`
    UPDATE tasks
    SET
      list_id = @list_id,
      parent_id = @parent_id,
      section_id = @section_id,
      title = @title,
      notes = @notes,
      is_done = @is_done,
      note_id = @note_id,
      start_at = @start_at,
      due_at = @due_at,
      due_has_time = @due_has_time,
      remind_at = @remind_at,
      flagged = @flagged,
      recurrence = @recurrence,
      url = @url,
      assignee_id = @assignee_id,
      assignee_ids = @assignee_ids,
      completed_at = @completed_at,
      priority = @priority,
      tags = @tags,
      sort_order = @sort_order,
      updated_at = @updated_at,
      deleted_at = @deleted_at,
      version = @version,
      updated_by = @updated_by
    WHERE id = @id AND user_id = @user_id
  `);

  const archiveStmt = db.prepare("UPDATE tasks SET archived_at = @at, updated_at = @now, version = version + 1 WHERE id = @id AND (archived_at IS NULL) != (@at IS NULL)");
  const archiveDoneStmt = db.prepare(`
    UPDATE tasks SET archived_at = @now, updated_at = @now, version = version + 1
    WHERE list_id = @listId AND parent_id IS NULL AND is_done = 1 AND deleted_at IS NULL AND archived_at IS NULL
  `);
  const columns = TASK_COLUMNS.split(",").map((c) => `t.${c.trim()}`).join(", ");
  const MINE = `(l.user_id = @userId OR EXISTS (SELECT 1 FROM task_list_shares s WHERE s.list_id = l.id AND s.shared_with_user_id = @userId))`;
  const archivedStmt = db.prepare(`
    SELECT ${columns}, l.name AS list_name
    FROM tasks t JOIN task_lists l ON l.id = t.list_id
    WHERE t.archived_at IS NOT NULL AND t.deleted_at IS NULL AND t.parent_id IS NULL
      AND l.deleted_at IS NULL AND l.archived_at IS NULL AND ${MINE}
    ORDER BY t.archived_at DESC LIMIT @limit
  `);
  const mineStmt = db.prepare(`
    SELECT ${columns}, l.name AS list_name, s.name AS section_name, p.title AS parent_title
    FROM tasks t JOIN task_lists l ON l.id = t.list_id LEFT JOIN task_sections s ON s.id = t.section_id LEFT JOIN tasks p ON p.id = t.parent_id
    WHERE t.is_done = 0 AND t.deleted_at IS NULL AND t.archived_at IS NULL AND l.deleted_at IS NULL AND l.archived_at IS NULL
      AND EXISTS (SELECT 1 FROM json_each(t.assignee_ids) a WHERE a.value = @userId) AND ${MINE}
    ORDER BY COALESCE(t.priority, 0) DESC, t.due_at IS NULL, t.due_at ASC, t.created_at ASC LIMIT 200
  `);
  const DONE_SECTION = "(SELECT s.id FROM task_sections s WHERE s.list_id = l.id AND s.deleted_at IS NULL AND lower(trim(s.name)) = 'done' LIMIT 1)";
  // Open tasks and subtasks of every list the person can see, with what a row outside its list shows.
  const OPEN_ANYWHERE = `
    SELECT ${columns}, l.name AS list_name, l.color AS list_color, p.title AS parent_title, ${DONE_SECTION} AS done_section
    FROM tasks t JOIN task_lists l ON l.id = t.list_id LEFT JOIN tasks p ON p.id = t.parent_id
    WHERE t.is_done = 0 AND t.deleted_at IS NULL AND t.archived_at IS NULL AND l.deleted_at IS NULL AND l.archived_at IS NULL
      AND (p.id IS NULL OR (p.deleted_at IS NULL AND p.archived_at IS NULL AND p.is_done = 0))
      AND ${MINE}`;
  const ASSIGNED_TO_ME = "EXISTS (SELECT 1 FROM json_each(t.assignee_ids) a WHERE a.value = @userId)";
  const dueStmt = db.prepare(`${OPEN_ANYWHERE}
      AND (t.due_at < @before OR (@starts = 1 AND t.start_at < @before))
      AND (t.assignee_ids = '[]' OR ${ASSIGNED_TO_ME})
    ORDER BY COALESCE(t.due_at, t.start_at) ASC, COALESCE(t.priority, 0) DESC, t.created_at ASC LIMIT @limit
  `);
  const findStmt = db.prepare(`${OPEN_ANYWHERE}
      AND (@text = '' OR instr(lower(t.title), lower(@text)) > 0)
      AND (@tag = '' OR EXISTS (SELECT 1 FROM json_each(t.tags) g WHERE lower(g.value) = lower(@tag)))
      AND (@listId = '' OR t.list_id = @listId)
      AND COALESCE(t.priority, 0) >= @priority
      AND (@flagged = 0 OR t.flagged = 1)
      AND (@assigned = 'any' OR (@assigned = 'none' AND t.assignee_ids = '[]') OR (@assigned = 'me' AND ${ASSIGNED_TO_ME}))
      AND (@before IS NULL OR t.due_at < @before)
      AND (@undated = 0 OR t.due_at IS NULL)
    ORDER BY t.due_at IS NULL, t.due_at ASC, COALESCE(t.priority, 0) DESC, t.created_at ASC LIMIT @limit
  `);
  const doneSectionStmt = db.prepare("SELECT id FROM task_sections WHERE list_id = ? AND deleted_at IS NULL AND lower(trim(name)) = 'done' LIMIT 1");

  const listSinceStmt = db.prepare(`
    SELECT ${TASK_COLUMNS}
    FROM tasks
    WHERE user_id = ? AND updated_at > ?
    ORDER BY updated_at ASC
  `);

  return {
    /** Archived tasks are among them unless `hideArchived`: a repo's sync has to find its cards wherever they are. */
    list({ userId, listId = null, parentId = null, includeDeleted = false, hideArchived = false }) {
      // Get tasks user owns or has access to via shared lists
      const rows = listStmt.all({
        userId,
        listId,
        parentId,
        includeDeleted: includeDeleted ? 1 : 0,
        hideArchived: hideArchived ? 1 : 0,
      });
      return rows.map(mapRow);
    },
    listWithAccess({ userId, listId = null, parentId = null, includeDeleted = false }) {
      // Get tasks from shared lists that user has access to
      const stmt = db.prepare(`
        SELECT ${TASK_COLUMNS}
        FROM tasks t
        JOIN task_list_shares tls ON t.list_id = tls.list_id
        WHERE tls.shared_with_user_id = ?
          AND (@includeDeleted = 1 OR t.deleted_at IS NULL)
          AND (@listId IS NULL OR t.list_id = @listId)
          AND ((@parentId IS NULL AND t.parent_id IS NULL) OR t.parent_id = @parentId)
          AND tls.permission IN ('edit', 'admin')
        ORDER BY COALESCE(t.sort_order, 0) ASC, t.updated_at DESC
      `);
      const rows = stmt.all({
        userId,
        listId,
        parentId,
        includeDeleted: includeDeleted ? 1 : 0,
      });
      return rows.map(mapRow);
    },
    findById({ userId, id }) {
      const row = findByIdStmt.get(id, userId);
      return mapRow(row);
    },
    /** A task whoever owns it: callers check access to its list. */
    findAnyById(id) {
      return mapRow(findAnyByIdStmt.get(id));
    },
    create({ userId, data, deviceId }) {
      const normalized = normalizeIncoming(
        {
          ...data,
          createdAt: data.createdAt ?? Date.now(),
          updatedAt: data.updatedAt ?? Date.now(),
          version: data.version ?? 1,
        },
        { userId, deviceId },
      );
      insertStmt.run(normalized.raw);
      return this.findById({ userId, id: normalized.raw.id });
    },
    update({ userId, id, data, deviceId }) {
      const current = findByIdStmt.get(id, userId);
      if (!current) {
        return null;
      }

      const updatedAt = data.updatedAt ?? Date.now();
      const people = assigneesAfter(parseJsonArray(current.assignee_ids), data);

      const newRow = {
        ...current,
        list_id: data.listId ?? current.list_id,
        parent_id:
          data.parentId !== undefined
            ? coerceNullableString(data.parentId)
            : current.parent_id,
        section_id:
          data.sectionId !== undefined
            ? coerceNullableString(data.sectionId)
            : current.section_id,
        title: data.title ?? current.title,
        notes:
          data.notes !== undefined && data.notes !== null
            ? String(data.notes)
            : current.notes,
        is_done:
          data.isDone !== undefined
            ? booleanToInteger(Boolean(data.isDone))
            : current.is_done,
        note_id: data.noteId !== undefined ? data.noteId || null : current.note_id,
        start_at:
          data.startAt !== undefined
            ? coerceNullableNumber(data.startAt)
            : current.start_at,
        due_at:
          data.dueAt !== undefined
            ? coerceNullableNumber(data.dueAt)
            : current.due_at,
        due_has_time:
          data.dueHasTime !== undefined
            ? booleanToInteger(data.dueHasTime)
            : current.due_has_time ?? 1,
        remind_at:
          data.remindAt !== undefined
            ? coerceNullableNumber(data.remindAt)
            : current.remind_at,
        flagged:
          data.flagged !== undefined
            ? booleanToInteger(Boolean(data.flagged))
            : current.flagged ?? 0,
        recurrence:
          data.recurrence !== undefined
            ? normalizeRecurrence(data.recurrence)
            : current.recurrence,
        url:
          data.url !== undefined ? coerceNullableString(data.url) : current.url,
        assignee_id: people[0] ?? null,
        assignee_ids: stringifyJsonArray(people),
        // When a task was finished: set as it becomes done, cleared as it reopens (the Done column sorts by it).
        completed_at:
          data.isDone === undefined
            ? current.completed_at
            : data.isDone && !current.is_done
              ? updatedAt
              : data.isDone
                ? current.completed_at ?? updatedAt
                : null,
        priority:
          data.priority !== undefined
            ? coerceNullableNumber(data.priority)
            : current.priority,
        tags:
          data.tags !== undefined
            ? stringifyJsonArray(data.tags)
            : current.tags,
        sort_order:
          data.sortOrder !== undefined
            ? coerceNullableNumber(data.sortOrder)
            : current.sort_order,
        updated_at: updatedAt,
        deleted_at:
          data.deletedAt === undefined
            ? current.deleted_at
            : coerceNullableNumber(data.deletedAt),
        version: current.version + 1,
        updated_by: deviceId ?? current.updated_by,
      };

      updateStmt.run(newRow);
      // A finished task that is opened again comes back from the archive.
      if (current.archived_at && current.is_done && !newRow.is_done) archiveStmt.run({ id, at: null, now: updatedAt });
      return mapRow(findByIdStmt.get(id, userId));
    },
    /** Puts tasks away (`archived`) or brings them back, with who did it left to the caller's access check. */
    setArchived(ids, archived, now = Date.now()) {
      return db.transaction(() => ids.reduce((n, id) => n + archiveStmt.run({ id, at: archived ? now : null, now }).changes, 0))();
    },
    /** Puts away every finished task of a list. */
    archiveDone(listId, now = Date.now()) {
      return archiveDoneStmt.run({ listId, now }).changes;
    },
    archived({ userId, limit = 200 }) {
      return archivedStmt.all({ userId, limit }).map((row) => ({ ...mapRow(row), listName: row.list_name }));
    },
    /** Open tasks and subtasks assigned to the person, in any list they can see: the most urgent first. */
    mine(userId) {
      return mineStmt.all({ userId }).map((row) => ({ ...mapRow(row), listName: row.list_name, sectionName: row.section_name, parentTitle: row.parent_title }));
    },
    /**
     * Open tasks and subtasks due (with `starts`, or starting) before `before`, from the person's own lists and those shared with them, soonest first.
     * What is assigned to somebody else only is theirs, not this person's.
     */
    due({ userId, before, starts = false, limit = 500 }) {
      return dueStmt.all({ userId, before, starts: starts ? 1 : 0, limit }).map(mapAnywhere);
    },
    /** Open tasks and subtasks of any list the person can see that match all that is asked: "", 0, "any" and false ask nothing. */
    find({ userId, text = "", tag = "", listId = "", priority = 0, flagged = false, assigned = "any", before = null, undated = false, limit = 500 }) {
      return findStmt.all({ userId, text, tag, listId, priority, flagged: flagged ? 1 : 0, assigned, before, undated: undated ? 1 : 0, limit }).map(mapAnywhere);
    },
    /** The list's section for finished tasks, or null. */
    doneSection(listId) {
      return doneSectionStmt.get(listId)?.id ?? null;
    },
    applySync({ userId, record, deviceId }) {
      if (!record?.id) {
        return { applied: false, reason: "missing_id" };
      }

      const { raw, changedFields } = normalizeIncoming(record, {
        userId,
        deviceId,
      });

      const apply = db.transaction(() => {
        // Validate foreign key references exist
        if (raw.list_id) {
          const list = findListByIdStmt.get(raw.list_id);
          if (!list) {
            return { applied: false, reason: "list_not_found" };
          }
        }

        if (raw.parent_id) {
          const parentTask = findByIdOnlyStmt.get(raw.parent_id);
          if (!parentTask) {
            return { applied: false, reason: "parent_task_not_found" };
          }
        }

        if (raw.section_id) {
          const section = findSectionByIdStmt.get(raw.section_id);
          if (!section) {
            return { applied: false, reason: "section_not_found" };
          }
        }

        // Check if user owns the task OR has edit permission on the list
        const existingWithAccess = findByIdOrSharedStmt.get(raw.id, userId, userId);

        if (!existingWithAccess) {
          // User doesn't own this task and doesn't have access via shared list
          insertStmt.run(raw);
          return { applied: true, action: "inserted" };
        }

        const existing = mapRow(existingWithAccess);
        const listPermission = existingWithAccess.list_permission;
        // An app from before start dates sends none: it stays.
        if (record.startAt === undefined) raw.start_at = existing.startAt;
        if (record.noteId === undefined) raw.note_id = existing.noteId;

        // If user is accessing via shared list, preserve the original userId
        if (listPermission) {
          raw.user_id = existing.userId;
        }

        const priority = comparePriority(existing, raw, deviceId);
        if (priority > 0) {
          const updatedRow = {
            ...raw,
            created_at: existing.created_at,
          };
          updateStmt.run(updatedRow);
          return { applied: true, action: "replaced" };
        }

        if (priority === 0 && changedFields.length > 0) {
          const mergedRow = {
            ...existing,
          };

          for (const field of changedFields) {
            const key = FIELD_MAP.get(field);
            if (!key) {
              continue;
            }
            mergedRow[key] = raw[key];
          }

          mergedRow.updated_at = raw.updated_at;
          mergedRow.version = existing.version + 1;
          mergedRow.updated_by = deviceId ?? existing.updated_by;

          updateStmt.run(mergedRow);
          return { applied: true, action: "merged" };
        }

        return { applied: false, action: "skipped" };
      });

      return apply();
    },
    listSince({ userId, since }) {
      const rows = listSinceStmt.all(userId, since);
      return rows.map(mapRow);
    },
    listFromSharedLists({ userId, since }) {
      const stmt = db.prepare(`
        SELECT t.id, t.user_id, t.list_id, t.parent_id, t.section_id, t.title, t.notes, t.is_done,
          t.note_id, t.start_at, t.due_at, t.due_has_time, t.remind_at, t.flagged, t.recurrence, t.url, t.priority, t.tags, t.sort_order,
          t.created_at, t.updated_at, t.deleted_at, t.version, t.updated_by
        FROM tasks t
        JOIN task_list_shares tls ON t.list_id = tls.list_id
        WHERE tls.shared_with_user_id = ?
          AND t.updated_at > ?
          AND t.deleted_at IS NULL
        ORDER BY t.updated_at ASC
      `);
      const rows = stmt.all(userId, since);
      return rows.map(mapRow);
    },
    listInOwnedLists({ userId, since }) {
      // Get tasks created by other users in lists owned by this user (via list shares)
      const stmt = db.prepare(`
        SELECT t.id, t.user_id, t.list_id, t.parent_id, t.section_id, t.title, t.notes, t.is_done,
          t.note_id, t.start_at, t.due_at, t.due_has_time, t.remind_at, t.flagged, t.recurrence, t.url, t.priority, t.tags, t.sort_order,
          t.created_at, t.updated_at, t.deleted_at, t.version, t.updated_by
        FROM tasks t
        JOIN task_list_shares tls ON t.list_id = tls.list_id
        WHERE tls.shared_by_user_id = ?
          AND t.user_id != ?
          AND t.updated_at > ?
          AND t.deleted_at IS NULL
          AND tls.permission IN ('edit', 'admin')
        ORDER BY t.updated_at ASC
      `);
      const rows = stmt.all(userId, userId, since);
      return rows.map(mapRow);
    },
    countOverdue(userId) {
      const stmt = db.prepare(`
        SELECT COUNT(*) as count
        FROM tasks
        WHERE user_id = ?
          AND is_done = 0
          AND due_at < ?
          AND deleted_at IS NULL AND archived_at IS NULL
      `);
      const result = stmt.get(userId, Date.now());
      return result ? result.count : 0;
    },

    findTasksDueWithoutNotification(cutoffTime) {
      const stmt = db.prepare(`
        SELECT t.*
        FROM tasks t
        LEFT JOIN task_notifications tn ON t.id = tn.task_id AND tn.type IN ('due', 'due_date')
        WHERE t.due_at <= ? 
          AND t.is_done = 0 
          AND t.deleted_at IS NULL AND t.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM task_lists l WHERE l.id = t.list_id AND l.archived_at IS NOT NULL)
          AND tn.id IS NULL
      `);
      const rows = stmt.all(cutoffTime);
      return rows.map(mapRow);
    },

    findTasksNeedingReminders(cutoffTime) {
      const stmt = db.prepare(`
        SELECT t.*
        FROM tasks t
        LEFT JOIN task_notifications tn ON t.id = tn.task_id AND tn.type = 'reminder'
        WHERE t.remind_at <= ? 
          AND t.is_done = 0 
          AND t.deleted_at IS NULL AND t.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM task_lists l WHERE l.id = t.list_id AND l.archived_at IS NOT NULL)
          AND tn.id IS NULL
      `);
      const rows = stmt.all(cutoffTime);
      return rows.map(mapRow);
    },

    findOverdueTasks() {
      const now = Date.now();
      const stmt = db.prepare(`
        SELECT t.*
        FROM tasks t
        LEFT JOIN task_notifications tn ON t.id = tn.task_id AND tn.type = 'overdue'
        WHERE t.due_at < ? 
          AND t.is_done = 0 
          AND t.deleted_at IS NULL AND t.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM task_lists l WHERE l.id = t.list_id AND l.archived_at IS NOT NULL)
          AND tn.id IS NULL
      `);
      const rows = stmt.all(now);
      return rows.map(mapRow);
    },
  };
}
