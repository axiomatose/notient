/**
 * Component: Saved task filters repository
 * Documentation: documentation/frontend/pages/tasks/tasks.md
 */
import { nanoid } from "nanoid";

export function createTaskFiltersRepository(db) {
  const listStmt = db.prepare("SELECT * FROM task_filters WHERE user_id = ? ORDER BY created_at ASC, rowid ASC");
  const oneStmt = db.prepare("SELECT * FROM task_filters WHERE id = ? AND user_id = ?");
  const insertStmt = db.prepare("INSERT INTO task_filters (id, user_id, name, query, created_at, updated_at) VALUES (@id, @userId, @name, @query, @now, @now)");
  const updateStmt = db.prepare("UPDATE task_filters SET name = @name, query = @query, updated_at = @now WHERE id = @id AND user_id = @userId");
  const deleteStmt = db.prepare("DELETE FROM task_filters WHERE id = ? AND user_id = ?");

  const map = (row) => (row ? { id: row.id, name: row.name, query: JSON.parse(row.query), createdAt: row.created_at, updatedAt: row.updated_at } : null);

  return {
    list(userId) {
      return listStmt.all(userId).map(map);
    },
    create({ userId, name, query }) {
      const id = nanoid();
      insertStmt.run({ id, userId, name, query: JSON.stringify(query), now: Date.now() });
      return map(oneStmt.get(id, userId));
    },
    update({ id, userId, name, query }) {
      updateStmt.run({ id, userId, name, query: JSON.stringify(query), now: Date.now() });
      return map(oneStmt.get(id, userId));
    },
    remove(id, userId) {
      return deleteStmt.run(id, userId).changes > 0;
    },
  };
}
