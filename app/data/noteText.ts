/**
 * Component: a note's Markdown, cut into the blocks the reader draws
 * Documentation: documentation/frontend/pages/notes/rich-text.md
 *
 * Most text goes to Exact's own Markdown reader as it is ("md"). What that one cannot do is drawn piece by piece: links to
 * notes ([[Title]]) and tasks, footnotes, code to tap. `index` is always the line in the note itself, for ticking a box there.
 */
import type { CodeLine } from './code';
import { linesOf, tokenizeCode } from './code';

/** `kind`: text, code, note (`to` its title), task (`to` its id), web (`to` the address) or foot (`at` the line it goes to). `gap`: a space follows. */
export type Piece = { k: string; kind: string; text: string; to: string; at: number; bold: boolean; italic: boolean; strike: boolean; gap: boolean };
/** What a callout holds: md, inline, task or code. */
export type Part = { key: string; kind: string; text: string; index: number; checked: boolean; indent: number; pieces: Piece[] };
/**
 * `kind`: md, inline, task, head (`depth` its level), callout (`tone`, `title`, `parts`), foot, code (`lines` coloured), table,
 * image, gallery or rule. `within`: the headings it is under. `fold` is the callout's or heading's own key when it can fold;
 * a key that ends in "-" starts folded.
 */
export type NoteBlock = {
  key: string; kind: string; text: string; title: string; index: number; checked: boolean; indent: number; depth: number; tone: string;
  marker: string; fold: string; within: string[]; pieces: Piece[]; parts: Part[]; lines: CodeLine[];
};

const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE = /^\s*(?:(?:-\s*){3,}|(?:_\s*){3,}|(?:\*\s*){3,})$/;
const HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
// (With its space, as `taskRest` in app.contract has it: what draws a box and what ticks it must agree.)
const BOX = /^(\s*)[-*+] \s*(?:\[([ xX])\]|\\\[([ xX])\\?\])\s*(.*)$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const CALLOUT = /^\s*>\s*\\?\[!(\w+)\\?\]([+-]?)\s*(.*)$/;
const QUOTED = /^\s*>\s?(.*)$/;
const DEFINED = /^\s{0,3}\\?\[\^([^\]\s\\]+)\\?\]:\s*(.*)$/;
const TICKED = /^\s*`([^`]+)`\s*$/;
// Titles hold no [ ] or |; the old editor put a backslash before each bracket.
const NOTE = /\\?\[\\?\[([^[\]|\\\n]+)(?:\|([^[\]\n]*?))?\\?\]\\?\]/;
const TASK = /\[((?:[^[\]]|\\[[\]])+)\]\(task:([\w-]+)\)/;
const FOOT = /\\?\[\^([^\]\s\\]+)\\?\]/;
const WEB = /\[((?:[^[\]]|\\[[\]])+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"])/;
const anyMark = (): RegExp => new RegExp(`(\`+)(.+?)\\1|${NOTE.source}|${TASK.source}|${FOOT.source}|${WEB.source}|(\\*\\*|__|~~|\\*|(?<!\\w)_|_(?!\\w))`, 'g');

const isImage = (l: string): boolean => /^\s*(?:!\[|\[!\[)/.test(l) && l.includes('](');
const isTableRule = (l: string): boolean => {
  const t = l.replace(/—|–/g, '--');
  return t.includes('|') && t.includes('-') && /^[\s|:-]+$/.test(t);
};
const unescaped = (t: string): string => t.replace(/\\([!-/:-@[-`{-~])/g, '$1');
const uncoded = (l: string): string => l.replace(/(`+)(.+?)\1/g, '');
/** Whether the line has something only the pieces can draw. */
const isOurs = (l: string, notes: Map<string, number>): boolean => {
  const t = uncoded(l);
  return NOTE.test(t) || TASK.test(t) || [...t.matchAll(new RegExp(FOOT.source, 'g'))].some((m) => notes.has(m.at(1) ?? ''));
};
// Links as their words, where only words can be shown (a table's cells, an outline, a preview).
export const wordsOf = (t: string): string =>
  t
    .replace(new RegExp(NOTE.source, 'g'), (_, title: string, words?: string) => (words ?? title).trim())
    .replace(new RegExp(TASK.source, 'g'), '$1');
const plain = (t: string): string => unescaped(wordsOf(t).replace(new RegExp(FOOT.source, 'g'), '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '')).trim();

/** The titles a note links to, in lower case, code left out. */
export const linkedTitles = (body: string): string[] => {
  if (!body.includes('[[') && !body.includes('\\[')) return [];
  const found = new Set<string>();
  let fence = '';
  for (const l of body.split('\n')) {
    const mark = FENCE.exec(l)?.at(1) ?? '';
    if (fence !== '') {
      if (mark.startsWith(fence)) fence = '';
    } else if (mark !== '') fence = mark;
    else for (const m of uncoded(l).matchAll(new RegExp(NOTE.source, 'g'))) found.add((m.at(1) ?? '').trim().toLowerCase());
  }
  return [...found];
};

/** A line as pieces, one for each word, so that a row of them wraps as text does. `foots`: number and line of each footnote. */
const piecesOf = (t: string, foots: Map<string, { n: number; at: number }>): Piece[] => {
  const out: Piece[] = [];
  const on = new Set<string>();
  const words = t.length < 3000;
  let codes = 0;
  const add = (kind: string, text: string, to = '', at = -1): void => {
    // Code keeps the names it always had: the odd places of the line cut at its ticks.
    out.push({ k: kind === 'code' ? `${codes++ * 2 + 1}` : `p${out.length}`, kind, text, to, at, bold: on.has('bold'), italic: on.has('italic'), strike: on.has('strike'), gap: false });
  };
  const space = (gap: boolean): void => {
    const before = out.at(-1);
    if (before) before.gap = gap;
  };
  const addText = (raw: string): void => {
    const text = unescaped(raw);
    if (/^\s/.test(text)) space(true);
    for (const w of words ? text.split(/\s+/) : [text.trim()]) {
      if (w === '') continue;
      add('text', w);
      space(true);
    }
    if (text.trim() !== '' && !/\s$/.test(text)) space(false);
  };
  // Where each mark last stands with a word before it, so that one look tells whether anything closes it.
  const last = new Map<string, number>();
  const closes = (mark: string, from: number): boolean => {
    if (!last.has(mark)) {
      let i = t.lastIndexOf(mark);
      while (i > 0 && /[\s\\]/.test(t.charAt(i - 1))) i = t.lastIndexOf(mark, i - 1);
      last.set(mark, i);
    }
    return (last.get(mark) ?? -1) > from;
  };
  let at = 0;
  for (const m of t.matchAll(anyMark())) {
    const i = m.index ?? 0;
    const [all, ticks, code, note, noteWords, taskWords, task, foot, webWords, web, bare, mark] = m;
    if (i > 0 && t.charAt(i - 1) === '\\' && !all.startsWith('\\')) continue;
    if (mark !== undefined) {
      const what = mark === '~~' ? 'strike' : mark.length === 2 ? 'bold' : 'italic';
      // A mark that nothing closes is a character.
      const before = t.charAt(i - 1);
      const after = i + mark.length;
      if (on.has(what) ? /\s/.test(before) : /^\s?$/.test(t.charAt(after)) || (what === 'italic' && /\w/.test(before)) || !closes(mark, after)) continue;
      addText(t.slice(at, i));
      if (!on.delete(what)) on.add(what);
    } else {
      const known = foot === undefined ? undefined : foots.get(foot);
      if (foot !== undefined && known === undefined) continue;
      addText(t.slice(at, i));
      if (ticks !== undefined) add('code', code ?? '');
      else if (note !== undefined) add('note', unescaped((noteWords ?? '').trim() || note.trim()), note.trim());
      else if (task !== undefined) add('task', unescaped(taskWords ?? ''), task);
      else if (known !== undefined) add('foot', `${known.n}`, '', known.at);
      else add('web', unescaped(webWords ?? bare ?? ''), web ?? bare ?? '');
    }
    at = i + all.length;
  }
  addText(t.slice(at));
  return out;
};

const tones = (): Map<string, string> => new Map<string, string>(
  [
    ['green', 'tip hint success check done'],
    ['orange', 'warning caution attention question help faq'],
    ['red', 'danger error bug failure fail missing'],
    ['purple', 'important example'],
    ['gray', 'quote cite abstract summary'],
  ].flatMap(([tone = '', kinds = '']) => kinds.split(' ').map((k): [string, string] => [k, tone])),
);

export const noteBlocks = (body: string): NoteBlock[] => {
  const all = body.replace(/\r/g, '').split('\n');
  const blocks: NoteBlock[] = [];
  const tone = tones();

  // Footnotes first: their text goes to the end, and a mark is one only when there is text for it.
  const coded: boolean[] = [];
  let fence = '';
  for (const l of all) {
    const mark = FENCE.exec(l)?.at(1) ?? '';
    coded.push(fence !== '' || mark !== '');
    if (fence !== '') {
      if (mark.startsWith(fence)) fence = '';
    } else fence = mark;
  }
  const texts = new Map<string, { at: number; text: string }>();
  const taken = new Set<number>();
  all.forEach((l, i) => {
    const d = coded.at(i) ? null : DEFINED.exec(l);
    const id = d?.at(1) ?? '';
    if (!d || texts.has(id)) return;
    const said = [d.at(2) ?? ''];
    taken.add(i);
    for (let j = i + 1; j < all.length && /^(?: {2,}|\t)\S/.test(all.at(j) ?? ''); j++) {
      said.push((all.at(j) ?? '').trim());
      taken.add(j);
    }
    texts.set(id, { at: i, text: said.join(' ') });
  });
  const foots = new Map<string, { n: number; at: number }>();
  const cited = new Map<string, number>();
  all.forEach((l, i) => {
    if (coded.at(i) || taken.has(i)) return;
    for (const m of uncoded(l).matchAll(new RegExp(FOOT.source, 'g'))) {
      const id = m.at(1) ?? '';
      const text = texts.get(id);
      if (text && !foots.has(id)) {
        foots.set(id, { n: foots.size + 1, at: text.at });
        cited.set(id, i);
      }
    }
  });
  for (const [id, { at }] of texts) if (!foots.has(id)) foots.set(id, { n: foots.size + 1, at });
  const known = new Map([...foots].map(([id, f]) => [id, f.at]));

  const under: { depth: number; key: string }[] = [];
  let run: { index: number; lines: string[] } | null = null;
  const add = (kind: string, index: number, more: Partial<NoteBlock> = {}): void => {
    blocks.push({ key: `${kind}${index}`, kind, text: '', title: '', index, checked: false, indent: 0, depth: 0, tone: '', marker: '', fold: '', within: under.map((u) => u.key), pieces: [], parts: [], lines: [], ...more });
  };
  const flush = (): void => {
    if (run !== null && run.lines.some((l) => l.trim() !== '')) add('md', run.index, { text: run.lines.join('\n') });
    run = null;
  };
  // A line with code or links in it, and the bullet or number before it.
  const inline = (l: string): Partial<NoteBlock> => {
    const item = ITEM.exec(l);
    const text = item ? (item.at(3) ?? '') : (QUOTED.exec(l)?.at(1) ?? l);
    const mark = item?.at(2) ?? '';
    return { text: l, marker: mark === '' ? '' : /\d/.test(mark) ? mark : '•', indent: item?.at(1)?.length ?? 0, pieces: piecesOf(text.trim(), foots) };
  };
  // (Every piece of code is one to tap, and one a vault note can hide.)
  const hasCode = (l: string): boolean => !l.includes('![') && l.split('`').length > 2 && l.split('`').length % 2 === 1;
  const task = (l: string): { text: string; checked: boolean; indent: number; pieces: Piece[] } | null => {
    const box = BOX.exec(l);
    if (!box) return null;
    const text = box.at(4) ?? '';
    return { text, checked: (box.at(2) ?? box.at(3)) !== ' ', indent: box.at(1)?.length ?? 0, pieces: isOurs(text, known) || hasCode(text) ? piecesOf(text, foots) : [] };
  };

  const partsOf = (from: number, to: number): Part[] => {
    const parts: Part[] = [];
    let text: { index: number; lines: string[] } | null = null;
    const part = (kind: string, index: number, more: Partial<Part>): void => {
      parts.push({ key: `${kind}${index}`, kind, text: '', index, checked: false, indent: 0, pieces: [], ...more });
    };
    const end = (): void => {
      if (text !== null && text.lines.some((l) => l.trim() !== '')) part('md', text.index, { text: text.lines.join('\n') });
      text = null;
    };
    for (let i = from; i < to; i++) {
      const l = QUOTED.exec(all.at(i) ?? '')?.at(1) ?? '';
      const mark = FENCE.exec(l)?.at(1) ?? '';
      const box = task(l);
      if (mark !== '') {
        end();
        const code: string[] = [];
        const start = i;
        while (++i < to) {
          const c = QUOTED.exec(all.at(i) ?? '')?.at(1) ?? '';
          if (c.trim().startsWith(mark)) break;
          code.push(c);
        }
        part('code', start, { text: code.join('\n') });
      } else if (box) {
        end();
        part('task', i, box);
      } else if (isOurs(l, known) || hasCode(l)) {
        end();
        const { marker = '', pieces = [], indent = 0 } = inline(l);
        part('inline', i, { text: marker, indent, pieces });
      } else {
        text ??= { index: i, lines: [] };
        text.lines.push(l);
      }
    }
    end();
    return parts;
  };

  for (let i = 0; i < all.length; i++) {
    const l = all.at(i) ?? '';
    if (taken.has(i)) {
      flush();
      continue;
    }
    const mark = FENCE.exec(l)?.at(1) ?? '';
    const tick = TICKED.exec(l);
    if (mark !== '' || tick) {
      flush();
      const start = i;
      const code: string[] = tick ? [tick.at(1) ?? ''] : [];
      if (!tick) while (++i < all.length && !(all.at(i) ?? '').trim().startsWith(mark)) code.push(all.at(i) ?? '');
      const text = code.join('\n');
      add('code', start, { text, lines: tick ? [] : linesOf(tokenizeCode(text)) });
      continue;
    }
    const head = HEAD.exec(l);
    if (head) {
      flush();
      const depth = (head.at(1) ?? '').length;
      while (under.length > 0 && (under.at(-1)?.depth ?? 0) >= depth) under.pop();
      const key = `head${i}`;
      add('head', i, { text: l.trim(), title: plain(head.at(2) ?? ''), depth, fold: key, pieces: isOurs(l, known) || hasCode(l) ? piecesOf(head.at(2) ?? '', foots) : [] });
      under.push({ depth, key });
      continue;
    }
    const callout = CALLOUT.exec(l);
    if (callout) {
      flush();
      const start = i;
      while (QUOTED.test(all.at(i + 1) ?? '') && !CALLOUT.test(all.at(i + 1) ?? '')) i++;
      const kind = (callout.at(1) ?? '').toLowerCase();
      const parts = partsOf(start + 1, i + 1);
      const folds = (callout.at(2) ?? '') !== '' && parts.length > 0;
      add('callout', start, { title: plain(callout.at(3) ?? '') || `${kind.charAt(0).toUpperCase()}${kind.slice(1)}`, pieces: isOurs(callout.at(3) ?? '', known) || hasCode(callout.at(3) ?? '') ? piecesOf(callout.at(3) ?? '', foots) : [], tone: tone.get(kind) ?? 'blue', fold: folds ? `callout${start}${callout.at(2) === '-' ? '-' : ''}` : '', parts });
      continue;
    }
    if (l.includes('|') && isTableRule(all.at(i + 1) ?? '') && !isTableRule(l)) {
      flush();
      const start = i;
      while ((all.at(i + 1) ?? '').includes('|')) i++;
      add('table', start, { text: wordsOf(all.slice(start, i + 1).join('\n')) });
      continue;
    }
    if (RULE.test(l)) {
      flush();
      add('rule', i);
      continue;
    }
    if (isImage(l)) {
      flush();
      const start = i;
      const images = [l.trim()];
      // Pictures with nothing but empty lines between them stand together.
      for (let j = i + 1; j < all.length && ((all.at(j) ?? '').trim() === '' || isImage(all.at(j) ?? '')); j++) {
        if (!isImage(all.at(j) ?? '')) continue;
        images.push((all.at(j) ?? '').trim());
        i = j;
      }
      add(images.length > 1 ? 'gallery' : 'image', start, { text: images.join('\n') });
      continue;
    }
    const box = task(l);
    if (box) {
      flush();
      add('task', i, box);
      continue;
    }
    if (isOurs(l, known) || hasCode(l)) {
      flush();
      add('inline', i, inline(l));
      continue;
    }
    run ??= { index: i, lines: [] };
    run.lines.push(l);
  }
  flush();
  for (const [i, b] of blocks.entries()) if (b.kind === 'head' && !(blocks.at(i + 1)?.within.includes(b.key) ?? false)) b.fold = '';
  // Under no heading, so no fold hides them.
  under.length = 0;
  if (foots.size > 0) {
    add('rule', all.length);
    for (const [id, f] of [...foots].sort((a, b) => a[1].n - b[1].n)) add('foot', f.at, { marker: `${f.n}`, depth: cited.get(id) ?? -1, pieces: piecesOf(texts.get(id)?.text ?? '', foots) });
  }
  return blocks;
};

/** The start of a note as plain words, for the lists of notes. */
export const previewText = (body: string): string => {
  const said: string[] = [];
  let length = 0;
  let fence = '';
  for (const raw of body.split('\n')) {
    const mark = FENCE.exec(raw)?.at(1) ?? '';
    if (mark !== '' && (fence === '' || mark.startsWith(fence))) {
      fence = fence === '' ? mark : '';
      continue;
    }
    if (fence === '' && (isImage(raw) || RULE.test(raw) || isTableRule(raw) || DEFINED.test(raw))) continue;
    const l = CALLOUT.exec(raw)?.at(3) ?? QUOTED.exec(raw)?.at(1) ?? raw;
    const text = fence !== '' ? raw.trim() : plain(BOX.exec(l)?.at(4) ?? HEAD.exec(l)?.at(2) ?? l.replace(/^\s*[-*+]\s+/, ''));
    if (text === '') continue;
    said.push(text);
    length += text.length;
    if (length > 400) break;
  }
  return said.join(' ').slice(0, 400);
};
