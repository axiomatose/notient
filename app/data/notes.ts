/**
 * Component: the notes library (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 */
import { kept, loadCache, saveCache } from 'local/notient';
import { call, failure, OFFLINE } from './api';

export type Note = { id: string; title: string; body: string; isPinned: boolean; tags: string[]; folder: string; updatedAt: number; deletedAt: number; version: number };
export type Notes = { owner: string; notes: Note[]; folders: string[]; tags: string[]; stale: boolean };

// Fallback only: the API returns the raw Markdown as `bodyMarkdown`; HTML-only
// responses (older servers) are converted once at this seam.
const toMarkdown = (html: string): string => html
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
  .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
  .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
  .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n')
  .replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, '\n##### $1\n')
  .replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, '\n###### $1\n')
  .replace(/<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*>/gi, '![$2]($1)')
  .replace(/<img[^>]*src="([^"]*)"[^>]*>/gi, '![]($1)')
  .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
  .replace(/<(strong|b)\s*>([\s\S]*?)<\/\1>/gi, '**$2**')
  .replace(/<(em|i)\s*>([\s\S]*?)<\/\1>/gi, '*$2*')
  .replace(/<del\s*>([\s\S]*?)<\/del>/gi, '~~$1~~')
  .replace(/<pre\s*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, inner: string) => `\n\`\`\`\n${inner.replace(/^\n|\n$/g, '')}\n\`\`\`\n`)
  .replace(/<code\s*>([\s\S]*?)<\/code>/gi, '`$1`')
  .replace(/<hr\s*\/?>/gi, '\n---\n')
  .replace(/<blockquote\s*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => `${String(inner).trim().split('\n').map((l) => `> ${l.trim()}`).join('\n')}\n`)
  .replace(/<li\s*>([\s\S]*?)<\/li>/gi, '- $1\n')
  .replace(/<\/?(ul|ol)\s*>/gi, '\n')
  .replace(/<\/(p|div)>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

const markdownOf = (md: unknown, html: unknown): string =>
  typeof md === 'string' ? md : toMarkdown(String(html ?? ''));

type NoteBody = { id: string; title: string; body: string; bodyMarkdown?: unknown; isPinned?: boolean; updatedAt: number; tags?: unknown; folder?: string | null; deletedAt?: number | null; version?: number };
const isNoteBody = (v: unknown): v is NoteBody =>
  typeof v === 'object' && v !== null && typeof (v as NoteBody).id === 'string'
  && typeof (v as NoteBody).title === 'string' && typeof (v as NoteBody).body === 'string';
const tagsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);

// A folder path "A/B/C" implies "A" and "A/B": the folder list carries every level, parents before their children.
const withAncestors = (folders: string[]): string[] => {
  const all = new Set<string>();
  for (const f of folders) {
    const parts = f.split('/');
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'));
  }
  return [...all].sort((a, b) => a.split('/').join('\u0000').toLowerCase().localeCompare(b.split('/').join('\u0000').toLowerCase()));
};

// The last good answer for the signed-in account, kept for a lost connection.
async function cachedNotes(owner: string): Promise<Notes | null> {
  try {
    const kept = JSON.parse(await loadCache({ name: 'notes' })) as Notes;
    if (kept.owner === owner && Array.isArray(kept.notes) && Array.isArray(kept.folders) && Array.isArray(kept.tags)) return { ...kept, folders: withAncestors(kept.folders), stale: true };
  } catch { /* no cache yet */ }
  return null;
}

export async function readNotes(): Promise<Notes> {
  const owner = await kept({ key: 'email' });
  if (owner === '') return { owner, notes: [], folders: [], tags: [], stale: false };
  const r = await call('GET', '/notes?includeDeleted=true');
  if (!r.ok) {
    const cached = r.error === OFFLINE ? await cachedNotes(owner) : null;
    if (cached) return cached;
    throw failure(r.error);
  }
  const got = (r.body as { notes?: unknown }).notes;
  if (!Array.isArray(got) || !got.every(isNoteBody)) throw failure('The server returned an invalid note list.');
  // Pinned first, then the most recently updated: the order the list relies on.
  const notes = got
    .map((n) => ({ id: n.id, title: n.title, body: markdownOf(n.bodyMarkdown, n.body), isPinned: n.isPinned === true, tags: tagsOf(n.tags), folder: n.folder ?? '', updatedAt: n.updatedAt, deletedAt: n.deletedAt ?? 0, version: typeof n.version === 'number' ? n.version : 0 }))
    .sort((a, b) => (a.isPinned === b.isPinned ? b.updatedAt - a.updatedAt : a.isPinned ? -1 : 1));
  // Folders made on purpose come along (an older server has none: that is no failure).
  const made = await call('GET', '/note-folders');
  const extra = made.ok ? tagsOf((made.body as { folders?: unknown }).folders) : [];
  const live = notes.filter((n) => n.deletedAt === 0);
  const folders = withAncestors([...new Set([...live.filter((n) => n.folder !== '').map((n) => n.folder), ...extra])]);
  const tags = [...new Set(live.flatMap((n) => n.tags))].sort();
  const answer = { owner, notes, folders, tags, stale: false };
  try {
    await saveCache({ name: 'notes', text: JSON.stringify(answer) });
  } catch { /* a full disk loses the offline copy, not the notes */ }
  return answer;
}
