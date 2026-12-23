/**
 * Component: AI agents repository
 * Documentation: documentation/backend/services/agents.md
 *
 * An agent is a user row nobody signs in as (kind 'agent'): a member of the boards its owner ticked, assigned and writing under
 * its own name. Its key is kept as a hash only.
 */
import { createHash, randomBytes } from "node:crypto";
import { nanoid } from "nanoid";

export const KEY_PREFIX = "ntag_";
const hashOf = (key) => createHash("sha256").update(key).digest("hex");

export function createAgentsRepository(db) {
  const columns = "a.user_id AS id, a.owner_id AS ownerId, a.app, a.key_hash IS NOT NULL AS hasKey, a.created_at AS createdAt, a.seen_at AS seenAt, a.seen_as AS seenAs, u.display_name AS name, u.avatar_color AS color";
  const from = "FROM agents a JOIN users u ON u.id = a.user_id WHERE a.removed_at IS NULL";
  const boards = db.prepare(`
    SELECT s.list_id AS id FROM task_list_shares s JOIN task_lists l ON l.id = s.list_id
    WHERE s.shared_with_user_id = ? AND l.deleted_at IS NULL ORDER BY l.name COLLATE NOCASE
  `);
  const agentOf = (r) => r && { ...r, hasKey: r.hasKey === 1, listIds: boards.all(r.id).map((b) => b.id) };
  const newKey = () => KEY_PREFIX + randomBytes(32).toString("base64url");
  const assigned = db.prepare("SELECT id, assignee_ids FROM tasks WHERE EXISTS (SELECT 1 FROM json_each(assignee_ids) a WHERE a.value = ?) AND (? IS NULL OR list_id = ?)");
  const unassignOne = db.prepare("UPDATE tasks SET assignee_ids = ?, assignee_id = ?, updated_at = ?, version = version + 1 WHERE id = ?");

  return {
    list: (ownerId) => db.prepare(`SELECT ${columns} ${from} AND a.owner_id = ? ORDER BY a.created_at`).all(ownerId).map(agentOf),
    find: (id) => agentOf(db.prepare(`SELECT ${columns} ${from} AND a.user_id = ?`).get(id)) ?? null,
    /** True for one that was removed, too: what it wrote stays its own. */
    isAgent: (userId) => db.prepare("SELECT kind FROM users WHERE id = ?").get(userId)?.kind === "agent",
    /** Makes the agent. The key is in the answer and never again. */
    create({ ownerId, name, app, color }) {
      const [id, key, now] = [nanoid(), newKey(), Date.now()];
      db.transaction(() => {
        // No password hash matches "!", and findByEmail leaves every kind out.
        db.prepare("INSERT INTO users (id, email, display_name, password_hash, created_at, kind, avatar_color) VALUES (?, ?, ?, '!', ?, 'agent', ?)").run(id, `${id.toLowerCase()}@agent.invalid`, name, now, color ?? null);
        db.prepare("INSERT INTO devices (id, user_id, name, last_seen) VALUES (?, ?, 'Agent', ?)").run(`agent-${id}`, id, now);
        db.prepare("INSERT INTO agents (user_id, owner_id, app, key_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(id, ownerId, app, hashOf(key), now);
      })();
      return { agent: this.find(id), key };
    },
    rename: (id, name) => db.prepare("UPDATE users SET display_name = ? WHERE id = ? AND kind = 'agent'").run(name, id),
    /** A new key; the one before stops at once. */
    rekey(id) {
      const key = newKey();
      db.prepare("UPDATE agents SET key_hash = ?, seen_at = NULL, seen_as = NULL WHERE user_id = ?").run(hashOf(key), id);
      return key;
    },
    byKey(key) {
      const row = db.prepare(`SELECT ${columns} ${from} AND a.key_hash = ?`).get(hashOf(key));
      return row ? { ...row, deviceId: `agent-${row.id}` } : null;
    },
    seen: (id, as) => db.prepare("UPDATE agents SET seen_at = ?, seen_as = COALESCE(?, seen_as) WHERE user_id = ?").run(Date.now(), as ?? null, id),
    /** Takes the agent off the tasks of a list, or off all of them. */
    unassign(id, listId = null) {
      for (const t of assigned.all(id, listId, listId)) {
        const left = JSON.parse(t.assignee_ids).filter((x) => x !== id);
        unassignOne.run(JSON.stringify(left), left[0] ?? null, Date.now(), t.id);
      }
    },
    remove(id) {
      db.transaction(() => {
        this.unassign(id);
        db.prepare("DELETE FROM task_list_shares WHERE shared_with_user_id = ?").run(id);
        db.prepare("UPDATE agents SET key_hash = NULL, removed_at = ? WHERE user_id = ?").run(Date.now(), id);
      })();
    },
  };
}
