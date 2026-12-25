/**
 * Component: a note's earlier versions
 * Documentation: documentation/frontend/pages/notes/notes.md
 *
 * The app saves two seconds after each pause in typing, so not every save is a version: one person's changes within
 * GROUP_MS of the last version count as one. Somebody else's text is always kept.
 */
import { nanoid } from "nanoid";

const GROUP_MS = 10 * 60 * 1000;
const KEPT = 100;

export function createNoteVersionsRepository(db) {
  const newest = db.prepare("SELECT made_at FROM note_versions WHERE note_id = ? ORDER BY made_at DESC, rowid DESC LIMIT 1");
  const insert = db.prepare("INSERT INTO note_versions (id, note_id, user_id, title, body, saved_at, made_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const trim = db.prepare("DELETE FROM note_versions WHERE note_id = ? AND id NOT IN (SELECT id FROM note_versions WHERE note_id = ? ORDER BY made_at DESC, rowid DESC LIMIT ?)");
  const writer = db.prepare("SELECT user_id FROM devices WHERE id = ?");
  const COLUMNS = "v.id, v.title, v.body, v.saved_at AS savedAt, v.user_id AS userId, COALESCE(u.display_name, u.email) AS byName";

  return {
    /** `row`: the note as it is, before the change; `body`: its text; `by`: who changes it now. `always`: a version whatever the time. */
    keep(row, body, by, always = false) {
      if (body.trim() === "") return;
      const wrote = (row.updated_by ? writer.get(row.updated_by)?.user_id : null) ?? row.user_id;
      const now = Date.now();
      const last = newest.get(row.id)?.made_at ?? 0;
      if (!always && wrote === by && now - last < GROUP_MS) return;
      insert.run(nanoid(), row.id, wrote, row.title, body, row.updated_at, now);
      trim.run(row.id, row.id, KEPT);
    },
    /** Newest first, with how many words each has. */
    list(noteId) {
      return db.prepare(`SELECT ${COLUMNS} FROM note_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.note_id = ? ORDER BY v.made_at DESC, v.rowid DESC`).all(noteId)
        .map(({ body, ...v }) => ({ ...v, words: body.split(/\s+/).filter(Boolean).length }));
    },
    find(noteId, id) {
      return db.prepare(`SELECT ${COLUMNS} FROM note_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.note_id = ? AND v.id = ?`).get(noteId, id) ?? null;
    },
    clear(noteId) {
      return db.prepare("DELETE FROM note_versions WHERE note_id = ?").run(noteId).changes;
    },
  };
}
