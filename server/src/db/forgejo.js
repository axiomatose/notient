/**
 * Component: Forgejo accounts, linked boards, issues and people
 * Documentation: documentation/backend/services/forgejo.md
 */
import { nanoid } from "nanoid";
import { decrypt, encrypt } from "../utils/encryption.js";

const json = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

export function createForgejoRepository(db) {
  const tokens = new Map(); // account id -> token: deriving the key takes a tenth of a second and 64 MB each time

  const accountOf = (r) => r && { id: r.id, userId: r.user_id, provider: r.provider, baseUrl: r.base_url, remoteId: r.remote_id, login: r.login, avatarUrl: r.avatar_url ?? "", createdAt: r.created_at };
  const linkOf = (r) =>
    r && {
      id: r.id,
      listId: r.list_id,
      provider: r.provider,
      hookId: r.hook_id,
      hookSeenAt: r.hook_seen_at,
      hookVersion: r.hook_version,
      baseUrl: r.base_url,
      owner: r.owner,
      repo: r.repo,
      columns: json(r.columns, []), // [{ sectionId, labelId, labelName }]
      cursor: r.cursor,
      commentsCursor: r.comments_cursor,
      fullAt: r.full_at,
      syncedAt: r.synced_at,
      lastError: r.last_error,
      failedAt: r.failed_at,
      notified: json(r.notified, null),
    };
  const issueOf = (r) =>
    r && { linkId: r.link_id, taskId: r.task_id, number: r.number, url: r.html_url, updatedAt: r.remote_updated_at, due: r.due, commentsAt: r.comments_at, blockedBy: json(r.blocked_by, []) };
  const personOf = (r) => r && { userId: r.user_id, baseUrl: r.base_url, remoteId: r.remote_id, login: r.login, isBot: r.is_bot === 1, avatarSource: r.avatar_source };

  return {
    // --- accounts: a Notient user's own sign-in to a Forgejo server
    accounts: (userId) => db.prepare("SELECT * FROM forgejo_accounts WHERE user_id = ? ORDER BY created_at").all(userId).map(accountOf),
    account: (id) => accountOf(db.prepare("SELECT * FROM forgejo_accounts WHERE id = ?").get(id)),
    accountFor: (userId, baseUrl) => accountOf(db.prepare("SELECT * FROM forgejo_accounts WHERE user_id = ? AND base_url = ?").get(userId, baseUrl)),
    async saveAccount({ userId, provider, baseUrl, remoteId, login, token, avatarUrl = "" }) {
      const sealed = await encrypt(token, userId);
      db.prepare(
        `INSERT INTO forgejo_accounts (id, user_id, provider, base_url, remote_id, login, token, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, base_url) DO UPDATE SET provider = excluded.provider, remote_id = excluded.remote_id, login = excluded.login, token = excluded.token, avatar_url = excluded.avatar_url`,
      ).run(nanoid(), userId, provider, baseUrl, remoteId, login, sealed, avatarUrl, Date.now());
      // They may have been someone else there before: that one is a stand-in again when next met.
      db.prepare("DELETE FROM forgejo_users WHERE base_url = ? AND user_id = ? AND remote_id != ?").run(baseUrl, userId, remoteId);
      const account = this.accountFor(userId, baseUrl);
      tokens.set(account.id, token);
      return account;
    },
    removeAccount(id) {
      tokens.delete(id);
      db.prepare("DELETE FROM forgejo_accounts WHERE id = ?").run(id);
    },
    async token(account) {
      if (!tokens.has(account.id)) {
        const row = db.prepare("SELECT token FROM forgejo_accounts WHERE id = ?").get(account.id);
        tokens.set(account.id, await decrypt(row.token, account.userId));
      }
      return tokens.get(account.id);
    },

    // --- links: one repo per list
    links: () => db.prepare("SELECT f.* FROM forgejo_links f JOIN task_lists l ON l.id = f.list_id WHERE l.deleted_at IS NULL").all().map(linkOf),
    /** How many boards of this person stand on the account. */
    boardsOf: (account) =>
      db.prepare("SELECT COUNT(*) AS n FROM forgejo_links f JOIN task_lists l ON l.id = f.list_id WHERE l.deleted_at IS NULL AND l.user_id = ? AND f.base_url = ?").get(account.userId, account.baseUrl).n,
    link: (id) => linkOf(db.prepare("SELECT * FROM forgejo_links WHERE id = ?").get(id)),
    linkFor: (listId) => linkOf(db.prepare("SELECT * FROM forgejo_links WHERE list_id = ?").get(listId)),
    async createLink({ listId, provider, baseUrl, owner, repo, columns, secret, ownerId }) {
      const id = nanoid();
      const sealed = await encrypt(secret, ownerId);
      db.prepare(
        "INSERT INTO forgejo_links (id, list_id, provider, base_url, owner, repo, columns, webhook_secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, listId, provider, baseUrl, owner, repo, JSON.stringify(columns), sealed, Date.now());
      return this.link(id);
    },
    async secret(link, ownerId) {
      return decrypt(db.prepare("SELECT webhook_secret FROM forgejo_links WHERE id = ?").get(link.id).webhook_secret, ownerId);
    },
    setColumns: (id, columns) => db.prepare("UPDATE forgejo_links SET columns = ? WHERE id = ?").run(JSON.stringify(columns), id),
    synced: (id, { cursor, commentsCursor, full }) =>
      db
        .prepare("UPDATE forgejo_links SET cursor = ?, comments_cursor = ?, synced_at = ?, full_at = CASE WHEN ? THEN ? ELSE full_at END, last_error = NULL, failed_at = NULL WHERE id = ?")
        .run(cursor, commentsCursor, Date.now(), full ? 1 : 0, Date.now(), id),
    failed: (id, message) => db.prepare("UPDATE forgejo_links SET last_error = ?, failed_at = ? WHERE id = ?").run(message, Date.now(), id),
    setHook: (id, hookId, version = 1) => db.prepare("UPDATE forgejo_links SET hook_id = ?, hook_seen_at = NULL, hook_version = ? WHERE id = ?").run(hookId, version, id),
    setHookVersion: (id, version) => db.prepare("UPDATE forgejo_links SET hook_version = ? WHERE id = ?").run(version, id),
    hookSeen: (id) => db.prepare("UPDATE forgejo_links SET hook_seen_at = ? WHERE id = ?").run(Date.now(), id),
    setNotified: (id, notified) => db.prepare("UPDATE forgejo_links SET notified = ? WHERE id = ?").run(JSON.stringify(notified), id),
    removeLink: (id) => db.prepare("DELETE FROM forgejo_links WHERE id = ?").run(id),

    // --- issues: which task is which issue
    issue: (linkId, number) => issueOf(db.prepare("SELECT * FROM forgejo_issues WHERE link_id = ? AND number = ?").get(linkId, number)),
    issueOfTask: (taskId) => issueOf(db.prepare("SELECT * FROM forgejo_issues WHERE task_id = ?").get(taskId)),
    issues: (linkId) => db.prepare("SELECT * FROM forgejo_issues WHERE link_id = ?").all(linkId).map(issueOf),
    /** A card of the list that has the issue's address and is no issue now. */
    cardOf: (listId, url) =>
      db.prepare("SELECT id FROM tasks WHERE list_id = ? AND url = ? AND parent_id IS NULL AND id NOT IN (SELECT task_id FROM forgejo_issues)").get(listId, url)?.id ?? null,
    addIssue: ({ linkId, taskId, number, url, updatedAt, due }) =>
      db
        .prepare("INSERT INTO forgejo_issues (link_id, task_id, number, html_url, remote_updated_at, due) VALUES (?, ?, ?, ?, ?, ?)")
        .run(linkId, taskId, number, url, updatedAt, due),
    updateIssue: ({ linkId, number, updatedAt, due }) =>
      db.prepare("UPDATE forgejo_issues SET remote_updated_at = ?, due = ? WHERE link_id = ? AND number = ?").run(updatedAt, due, linkId, number),
    commentsRead: (linkId, number, at) => db.prepare("UPDATE forgejo_issues SET comments_at = ? WHERE link_id = ? AND number = ?").run(at, linkId, number),
    setBlockedBy: (linkId, number, blockers) =>
      db.prepare("UPDATE forgejo_issues SET blocked_by = @is WHERE link_id = @linkId AND number = @number AND blocked_by != @is").run({ is: JSON.stringify(blockers), linkId, number }).changes > 0,
    removeIssue: (linkId, number) => db.prepare("DELETE FROM forgejo_issues WHERE link_id = ? AND number = ?").run(linkId, number),

    // --- pull requests that close issues of the board
    pulls: (linkId) =>
      db
        .prepare("SELECT * FROM forgejo_pulls WHERE link_id = ? ORDER BY number DESC")
        .all(linkId)
        .map((r) => ({ number: r.number, title: r.title, url: r.url, state: r.state, checks: r.checks, review: r.review, issues: json(r.issues, []) })),
    savePull: (linkId, p) =>
      db
        .prepare("INSERT OR REPLACE INTO forgejo_pulls (link_id, number, title, url, state, checks, review, issues) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(linkId, p.number, p.title, p.url, p.state, p.checks, p.review, JSON.stringify(p.issues)),
    removePull: (linkId, number) => db.prepare("DELETE FROM forgejo_pulls WHERE link_id = ? AND number = ?").run(linkId, number),

    // --- people: every Forgejo user Notient has met is a user row here, their own once they connect, else a stand-in
    person: (baseUrl, remoteId) => personOf(db.prepare("SELECT * FROM forgejo_users WHERE base_url = ? AND remote_id = ?").get(baseUrl, remoteId)),
    personOfUser: (baseUrl, userId) => personOf(db.prepare("SELECT * FROM forgejo_users WHERE base_url = ? AND user_id = ?").get(baseUrl, userId)),
    addPerson({ baseUrl, remoteId, login, name, isBot, userId = null }) {
      return db.transaction(() => {
        let id = userId;
        if (!id) {
          id = nanoid();
          // No password hash matches "!", and findByEmail leaves stand-ins out: nobody signs in as one or shares with one.
          db.prepare("INSERT INTO users (id, email, display_name, password_hash, created_at, kind) VALUES (?, ?, ?, '!', ?, 'forgejo')").run(
            id,
            `${id.toLowerCase()}@forgejo.invalid`,
            name || login,
            Date.now(),
          );
        }
        db.prepare("INSERT INTO forgejo_users (base_url, remote_id, login, user_id, is_bot) VALUES (?, ?, ?, ?, ?)").run(baseUrl, remoteId, login, id, isBot ? 1 : 0);
        return personOf(db.prepare("SELECT * FROM forgejo_users WHERE base_url = ? AND remote_id = ?").get(baseUrl, remoteId));
      })();
    },
    renamePerson(person, { login, name }) {
      db.prepare("UPDATE forgejo_users SET login = ? WHERE base_url = ? AND remote_id = ?").run(login, person.baseUrl, person.remoteId);
      db.prepare("UPDATE users SET display_name = ? WHERE id = ? AND kind = 'forgejo'").run(name || login, person.userId);
    },
    setBot: (person, isBot) =>
      db.prepare("UPDATE forgejo_users SET is_bot = ? WHERE base_url = ? AND remote_id = ?").run(isBot ? 1 : 0, person.baseUrl, person.remoteId),
    setAvatarSource: (person, source) =>
      db.prepare("UPDATE forgejo_users SET avatar_source = ? WHERE base_url = ? AND remote_id = ?").run(source, person.baseUrl, person.remoteId),
    isStandIn: (userId) => db.prepare("SELECT kind FROM users WHERE id = ?").get(userId)?.kind === "forgejo",
    /** The person behind a stand-in has connected their own account: what the stand-in had is theirs, and it goes. */
    claimPerson(person, userId) {
      db.transaction(() => {
        const old = person.userId;
        db.prepare("UPDATE forgejo_users SET user_id = ?, is_bot = 0 WHERE base_url = ? AND remote_id = ?").run(userId, person.baseUrl, person.remoteId);
        db.prepare("UPDATE tasks SET assignee_id = ? WHERE assignee_id = ?").run(userId, old);
        // Ids are quoted in the list, so one is never a part of another.
        db.prepare("UPDATE tasks SET assignee_ids = replace(assignee_ids, @old, @now) WHERE instr(assignee_ids, @old) > 0").run({ old: `"${old}"`, now: `"${userId}"` });
        db.prepare("UPDATE task_notes SET user_id = ? WHERE user_id = ?").run(userId, old);
        db.prepare("UPDATE OR IGNORE forgejo_people SET user_id = ? WHERE user_id = ?").run(userId, old);
        db.prepare("DELETE FROM users WHERE id = ? AND kind = 'forgejo'").run(old);
      })();
    },

    // --- the people of one board, for assigning
    people: (linkId) =>
      db
        .prepare(
          `SELECT f.*, p.link_id FROM forgejo_people p JOIN forgejo_links l ON l.id = p.link_id
           JOIN forgejo_users f ON f.user_id = p.user_id AND f.base_url = l.base_url WHERE p.link_id = ? ORDER BY f.login`,
        )
        .all(linkId)
        .map(personOf),
    addToBoard: (linkId, userId) => db.prepare("INSERT OR IGNORE INTO forgejo_people (link_id, user_id) VALUES (?, ?)").run(linkId, userId),
    removeFromBoard: (linkId, userId) => db.prepare("DELETE FROM forgejo_people WHERE link_id = ? AND user_id = ?").run(linkId, userId),

    transaction: (fn) => db.transaction(fn)(),
  };
}
