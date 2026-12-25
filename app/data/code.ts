/**
 * Component: code in a note, cut into coloured pieces
 * Documentation: documentation/frontend/pages/notes/rich-text.md
 */
// Syntax colouring for fenced code blocks (language-agnostic: comments, strings, numbers, keywords, calls, types).
const keywords = (): Set<string> => new Set(('let const var function return if else for while do switch case break continue class extends implements interface type enum import export from as default new this super async await try catch finally throw typeof instanceof in of void null undefined true false def lambda None True False self elif except pass with yield not and or is fn mut pub struct impl trait use mod match loop func package go defer chan range static public private protected final abstract guard where some any init deinit override extension protocol typealias throws rethrows inout fi then done echo local readonly').split(' '));
const sqlWords = (): Set<string> => new Set('SELECT FROM WHERE INSERT INTO VALUES UPDATE DELETE CREATE TABLE ALTER DROP JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER LIMIT AND OR NOT NULL AS SET PRIMARY KEY DEFAULT INDEX UNIQUE'.split(' '));
export type CodeTok = { i: number; t: string; k: string };
export function tokenizeCode(code: string): CodeTok[] {
  const src = code.slice(0, 20000);
  const out: CodeTok[] = [];
  const [words, sql] = [keywords(), sqlWords()];
  const push = (t: string, k: string) => {
    const last = out.at(-1);
    if (last && last.k === k && (k === 'plain' || k === 'com')) last.t += t;
    else out.push({ i: out.length, t, k });
  };
  const isIdent = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_$]/.test(c);
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    const prev = i === 0 ? undefined : src.charAt(i - 1);
    if (src.startsWith('//', i) || (c === '#' && (i === 0 || prev === '\n' || prev === ' ' || prev === '\t'))) {
      let j = src.indexOf('\n', i);
      if (j < 0) j = src.length;
      push(src.slice(i, j), 'com');
      i = j;
    } else if (src.startsWith('/*', i)) {
      let j = src.indexOf('*/', i + 2);
      j = j < 0 ? src.length : j + 2;
      push(src.slice(i, j), 'com');
      i = j;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src.charAt(j) !== c && (c === '`' || src.charAt(j) !== '\n')) j += src.charAt(j) === '\\' ? 2 : 1;
      j = Math.min(src.length, j + 1);
      push(src.slice(i, j), 'str');
      i = j;
    } else if (/[0-9]/.test(c) && !isIdent(prev)) {
      let j = i + 1;
      while (j < src.length && /[0-9a-fA-FxX._]/.test(src.charAt(j))) j += 1;
      push(src.slice(i, j), 'num');
      i = j;
    } else if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < src.length && isIdent(src.charAt(j))) j += 1;
      const word = src.slice(i, j);
      let k = 'plain';
      if (words.has(word) || sql.has(word)) k = 'kw';
      else if (/^[ \t]*\(/.test(src.slice(j, j + 8))) k = 'fn';
      else if (/^[A-Z]/.test(word)) k = 'type';
      push(word, k);
      i = j;
    } else {
      push(c, 'plain');
      i += 1;
    }
  }
  return out;
}
// The tokens by line, uncoloured text cut before its spaces so a long line can wrap between the pieces.
export type CodeLine = { i: number; tokens: CodeTok[] };
export function linesOf(tokens: CodeTok[]): CodeLine[] {
  const lines: CodeLine[] = [{ i: 0, tokens: [] }];
  for (const tok of tokens) {
    tok.t.split('\n').forEach((part, n) => {
      if (n > 0) lines.push({ i: lines.length, tokens: [] });
      const line = lines.at(-1) as CodeLine;
      for (const t of tok.k === 'plain' || tok.k === 'com' || tok.k === 'str' ? (part.match(/\s*\S+|\s+$/g) ?? []) : part === '' ? [] : [part]) line.tokens.push({ i: line.tokens.length, t, k: tok.k });
    });
  }
  return lines;
}
