/**
 * Component: a task note's Markdown, cut into the blocks the task shows
 * Documentation: documentation/frontend/pages/tasks/tasks.md
 *
 * Issue texts are GitHub's kind of Markdown, with HTML in it: comments bots leave for themselves, <details> that fold.
 * Exact draws Markdown but neither of those, so they are taken out here. `index` and `line` are the source's own, for
 * ticking a box there.
 */
export type TextLink = { name: string; url: string };
/** `kind`: md, head (`depth` is its level), task, code, quote, table (`rows`, the head first), image, rule, or fold (`key` opens the blocks that have it in `within`). */
export type TextBlock = { key: string; kind: string; text: string; index: number; line: string; checked: boolean; depth: number; within: string[]; url: string; links: TextLink[]; rows: TextRow[] };
export type TextRow = { cells: string[] };

const BOX = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s*(.*)$/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE = /^\s*(?:(?:-\s*){3,}|(?:_\s*){3,}|(?:\*\s*){3,})$/;
const IMAGE = /^\s*(?:!\[([^\]]*)\]\(([^)\s]+)[^)]*\)|\[!\[([^\]]*)\]\(([^)\s]+)[^)]*\)\]\(([^)\s]+)\))\s*$/;
const LINK = /(\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|!?\[(?:[^\[\]]|\[[^\]]*\])*\]\([^)]*\)|https?:\/\/[^\s<>]+)/;
const unEntity = (t: string): string =>
  t.replace(/&nbsp;|&#160;/g, ' ').replace(/&#8203;|\u200b/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * An address in the text, whole: "pulls/12" and "../pull/12" are the repo's. Anyone may have written it, so only web and
 * mail addresses come through; anything else ("javascript:…") is "" and its words stay plain text.
 */
const whole = (url: string, repoUrl: string): string => {
  if (/^(?:https?:\/\/|mailto:)[^\s]+$/i.test(url)) return url;
  if (repoUrl === '' || url === '' || !/^[\w./#?~%-]/.test(url) || /^[^/?#]*:/.test(url)) return '';
  if (url.startsWith('#')) return '';
  if (url.startsWith('/')) return `${/^https?:\/\/[^/]+/.exec(repoUrl)?.at(0) ?? ''}/${url.replace(/^\/+/, '')}`;
  return `${repoUrl}/${url.replace(/^(?:\.{1,2}\/)+/, '')}`;
};
const linked = (name: string, url: string, repoUrl: string): string => {
  const to = whole(url, repoUrl);
  const words = name.replace(/\]\([^)]*\)/g, ']'); // no link inside a link's words
  return to === '' ? words : `[${words}](${to})`;
};
const attr = (tag: string, name: string): string => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((x) => x !== undefined) ?? '';

// The HTML people write in Markdown, as Markdown.
const unHtml = (t: string): string =>
  unEntity(t
    .replace(/<img\b[^>]*>/gi, (tag) => `![${attr(tag, 'alt') || 'image'}](${attr(tag, 'src')})`)
    .replace(/<a\b([^>]*)>(.*?)<\/a>/gi, (_, tag: string, text: string) => `[${text}](${attr(tag, 'href')})`)
    .replace(/<\/?(?:b|strong)>/gi, '**')
    .replace(/<\/?(?:i|em)>/gi, '*')
    .replace(/<\/?(?:s|del|strike)>/gi, '~~')
    .replace(/<\/?(?:code|kbd|samp|tt)>/gi, '`')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `${'#'.repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:p|div|span|sub|sup|blockquote|h[1-6]|ul|ol|li|center|picture|source|details|summary|u|ins|small|font|hr|table|thead|tbody|tr|td|th)\b[^>]*>/gi, ''));

/**
 * The last word on every text that is drawn as Markdown: whatever the steps before it left or put together, no link can
 * form but to a web or mail address. "](" before anything else is parted, "<scheme:" loses its bracket, and "[name]:"
 * (an address given elsewhere) is no longer one.
 */
const guarded = (t: string): string =>
  t
    .replace(/<+(?=[a-z][a-z0-9+.-]*:)(?!<*(?:https?:\/\/|mailto:))/gi, '')
    .replace(/\](\s*):/g, '] $1:')
    .replace(/\]\((?!(?:https?:\/\/|mailto:)[^\s<>]+\))/gi, '] (');

/** One piece of text with its HTML turned into Markdown and its links made whole; code in it is left alone. */
const inline = (t: string, repoUrl: string): string =>
  t
    .split(/(`+[^`]*`+)/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : unHtml(part)
            .split(LINK)
            .map((p, j) => {
              if (j % 2 === 0) return repoUrl === '' ? p : p.replace(/(^|[\s(,:])#(\d+)\b/g, (_, before: string, n: string) => `${before}[#${n}](${repoUrl}/issues/${n})`);
              if (p.startsWith('http')) return p;
              // A picture among words is its name, linked: Exact draws none there.
              const badge = /^\[!\[([^\]]*)\]\([^)]*\)\]\(([^)\s]*)[^)]*\)$/.exec(p) ?? /^!\[([^\]]*)\]\(([^)\s]*)[^)]*\)$/.exec(p);
              if (badge) return linked(badge.at(1) || 'image', badge.at(2) ?? '', repoUrl);
              const link = /^\[([\s\S]*)\]\(\s*([^)\s]*)[^)]*\)$/.exec(p);
              return link ? linked(link.at(1) ?? '', link.at(2) ?? '', repoUrl) : p;
            })
            .join(''),
    )
    .join('');

const linksIn = (text: string): TextLink[] => {
  const bare = text.replace(/`[^`]*`/g, '');
  const found: TextLink[] = [...bare.matchAll(/\[((?:[^\[\]]|\[[^\]]*\])*)\]\((https?:[^)\s]+)\)/g)].map((m) => ({ name: plain(m.at(1) ?? ''), url: m.at(2) ?? '' }));
  const rest = bare.replace(/\[(?:[^\[\]]|\[[^\]]*\])*\]\([^)]*\)/g, '');
  return [...found, ...[...rest.matchAll(/https?:\/\/[^\s<>)]+/g)].map((m) => ({ name: m.at(0) ?? '', url: m.at(0) ?? '' }))];
};

// Text without its marks.
const plain = (t: string): string =>
  t
    .replace(/\[!\[([^\]]*)\]\([^)]*\)\]\([^)]*\)/g, '$1')
    .replace(/!?\[((?:[^\[\]]|\[[^\]]*\])*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
    .trim();

/** Blanks out HTML comments (they may run over several lines) and keeps every line where it is. Code keeps its own. */
const withoutComments = (lines: string[]): string[] => {
  let fence = '';
  let open = false;
  return lines.map((l) => {
    if (!open) {
      const f = FENCE.exec(l)?.at(1) ?? '';
      if (fence !== '') {
        if (f.startsWith(fence)) fence = '';
        return l;
      }
      if (f !== '') {
        fence = f;
        return l;
      }
    }
    let out = '';
    let at = 0;
    while (at < l.length) {
      const next = l.indexOf(open ? '-->' : '<!--', at);
      if (!open) out += l.slice(at, next < 0 ? l.length : next);
      if (next < 0) break;
      at = next + (open ? 3 : 4);
      open = !open;
    }
    return out;
  });
};

// "| a | b |" as its cells; a bar in code or behind a backslash is text.
const cellsOf = (l: string): string[] =>
  l
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/\|(?=(?:[^`]*`[^`]*`)*[^`]*$)/)
    .map((c) => c.trim());

/** The first line worth showing, without marks: a card's line about its newest note. */
export const firstWords = (body: string): string => {
  for (const l of withoutComments(body.slice(0, 4000).split('\n'))) {
    const t = plain(unHtml(l).replace(/^\s*(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?)+/, ''));
    if (t !== '' && !FENCE.test(l) && !RULE.test(l)) return t;
  }
  return '';
};

export const textBlocks = (body: string, repoUrl: string): TextBlock[] => {
  const source = body.replace(/\r/g, '').split('\n');
  const shown = withoutComments(source);
  const blocks: TextBlock[] = [];
  const folds: { key: string; summary: string; at: number }[] = [];
  let summing = false;
  let count = 0; // folds are named in order, so one stays open when the text above it grows
  let run: { kind: string; lines: string[]; index: number } | null = null;
  const within = (): string[] => folds.map((f) => f.key);
  const add = (kind: string, text: string, index: number, more: Partial<TextBlock> = {}): void => {
    // Code and a picture's words are not read as Markdown.
    const safe = kind === 'code' || kind === 'image' ? text : guarded(text);
    blocks.push({ key: `${kind}${index}-${blocks.length}`, kind, text: safe, index, line: '', checked: false, depth: 0, within: within(), url: '', links: kind === 'code' || kind === 'image' ? [] : linksIn(safe), rows: [], ...more });
  };
  const flush = (): void => {
    if (run === null) return;
    const { kind, lines, index } = run;
    run = null;
    // A new line is a new line, as the services show it; lists and tables have their own.
    const own = (l: string): boolean => ITEM.test(l) || l.trimStart().startsWith('|') || /^\s{2,}\S/.test(l);
    if (kind === 'table') {
      add('table', lines.join('\n'), index, { rows: lines.filter((_, i) => i !== 1).map((l) => ({ cells: cellsOf(l).map(guarded) })) });
      return;
    }
    const text = lines.map((l, i) => (i < lines.length - 1 && !own(l) && !own(lines.at(i + 1) ?? '') ? `${l.trimEnd()}  ` : l)).join('\n');
    if (text.trim() !== '') add(kind, text, index);
  };
  const more = (kind: string, text: string, index: number): void => {
    if (run === null || run.kind !== kind) {
      flush();
      run = { kind, lines: [], index };
    }
    run.lines.push(text);
  };
  const plainText = (l: string, i: number): void => {
    if (l.trim() === '') return flush();
    const box = BOX.exec(l);
    if (box) {
      flush();
      return add('task', inline(box.at(3) ?? '', repoUrl), i, { line: source.at(i) ?? '', checked: box.at(2) !== ' ', depth: Math.floor((box.at(1) ?? '').length / 2) });
    }
    const quote = /^\s*>\s?(.*)$/.exec(l);
    if (quote) {
      const alert = /^\[!(\w+)\]\s*$/.exec(quote.at(1) ?? '');
      return more('quote', alert ? `**${(alert.at(1) ?? '').charAt(0)}${(alert.at(1) ?? '').slice(1).toLowerCase()}**` : inline(quote.at(1) ?? '', repoUrl), i);
    }
    // "Title" with --- or === under it is a heading.
    if (run !== null && run.kind === 'md' && run.lines.length === 1 && !ITEM.test(run.lines.at(0) ?? '') && /^\s*(?:-{2,}|={2,})\s*$/.test(l)) {
      const { lines, index } = run;
      run = null;
      return add('head', (lines.at(0) ?? '').trim(), index, { depth: l.includes('=') ? 1 : 2 });
    }
    if (RULE.test(l)) {
      flush();
      return add('rule', '', i);
    }
    const text = inline(l, repoUrl);
    const head = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/.exec(text);
    if (head) {
      flush();
      return add('head', head.at(2) ?? '', i, { depth: (head.at(1) ?? '').length });
    }
    const image = IMAGE.exec(unHtml(l));
    const picture = image ? whole(image.at(2) ?? image.at(4) ?? '', repoUrl) : '';
    if (image && picture.startsWith('http')) {
      flush();
      const to = whole(image.at(5) ?? '', repoUrl);
      return add('image', image.at(1) ?? image.at(3) ?? '', i, { url: picture, links: to === '' ? [] : [{ name: image.at(3) || to, url: to }] });
    }
    // A table: a line of cells with a line of dashes under it, and every line of cells after.
    if (/\|/.test(l) && ((run !== null && run.kind === 'table') || /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(shown.at(i + 1) ?? '') && (shown.at(i + 1) ?? '').includes('|'))) return more('table', text, i);
    more('md', text, i);
  };

  for (let i = 0; i < shown.length; i++) {
    const l = shown.at(i) ?? '';
    const fence = FENCE.exec(l)?.at(1) ?? '';
    if (fence !== '') {
      flush();
      const code: string[] = [];
      const start = i;
      while (++i < shown.length && !(shown.at(i) ?? '').trim().startsWith(fence)) code.push(shown.at(i) ?? '');
      add('code', code.join('\n'), start);
      continue;
    }
    const parts = l.split(/(<\/?(?:details|summary)\b[^>]*>)/i);
    if (parts.length === 1 && !summing) {
      plainText(l, i);
      continue;
    }
    for (const p of parts) {
      if (/^<details/i.test(p)) {
        flush();
        folds.push({ key: `fold${++count}`, summary: '', at: i });
      } else if (/^<\/details/i.test(p)) {
        flush();
        folds.pop();
      } else if (/^<summary/i.test(p)) summing = folds.length > 0;
      else if (/^<\/summary/i.test(p)) {
        summing = false;
        const fold = folds.at(-1);
        if (fold) blocks.push({ key: fold.key, kind: 'fold', text: plain(inline(fold.summary, '')), index: fold.at, line: '', checked: false, depth: folds.length - 1, within: within().slice(0, -1), url: '', links: [], rows: [] });
      } else if (summing) {
        const fold = folds.at(-1);
        if (fold) fold.summary += ` ${p}`;
      } else if (p.trim() !== '') plainText(p, i);
    }
  }
  flush();
  return blocks;
};
