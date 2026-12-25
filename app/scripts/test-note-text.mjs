/**
 * Component: tests for the note reader's parser (data/noteText.ts)
 * Documentation: documentation/frontend/pages/notes/rich-text.md
 *
 * usage: node scripts/test-note-text.mjs   (Node 22.18 or later, which runs TypeScript as it is)
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
// The build leaves the ending off a file's name, which Node does not.
registerHooks({ resolve: (name, context, next) => next(/^\.\.?\/[^.]*$/.test(name) ? `${name}.ts` : name, context) });
const { linkedTitles, noteBlocks, previewText, wordsOf } = await import('../data/noteText.ts');

const kinds = (t) => noteBlocks(t).map((b) => b.kind);
const said = (pieces) => pieces.map((p) => (p.kind === 'text' ? p.text : `<${p.kind}:${p.text}>`) + (p.gap ? ' ' : '')).join('');
const line = (t) => said(noteBlocks(t).at(0).pieces);

// As before: plain text stays one run, boxes, code, rules, tables and pictures stand alone.
assert.deepEqual(kinds('a\n\nb\n- c\n[x](https://y)\n> q'), ['md']);
assert.deepEqual(kinds('a\n- [ ] b\n*   \\[x\\] c\n```js\nlet a\n```\n---\n| a | b |\n|--|--|\n| 1 | 2 |\nafter\n![a](b)\n\n![c](d)\n`x`\nsay `x` now'), ['md', 'task', 'task', 'code', 'rule', 'table', 'md', 'gallery', 'code', 'inline']);
const [, box, old] = noteBlocks('a\n- [ ] b\n  *   \\[x\\] c');
assert.deepEqual([box.index, box.text, box.checked, old.index, old.text, old.checked, old.indent], [1, 'b', false, 2, 'c', true, 2]);
assert.equal(noteBlocks('```\n[[x]] # not\n```').at(0).lines.length, 1);

assert.deepEqual(kinds('-[ ] no space\n-\t[ ] a tab\n- [x]done'), ['md', 'task']);
assert.deepEqual(noteBlocks('> [!note]\n>   - [ ] deep').at(0).parts.map((p) => [p.kind, p.index, p.indent]), [['task', 1, 2]]);

// Links to notes and tasks.
assert.equal(line('See [[Plan]], [[Plan|the *plan*]] and \\[\\[Old\\]\\].'), 'See <note:Plan>, <note:the *plan*> and <note:Old>.');
assert.equal(line('- [Buy paint](task:a_B-1) for **the [[Shed]]** (`code`)'), '<task:Buy paint> for the <note:Shed> (<code:code>)');
assert.deepEqual(noteBlocks('- **a** [[B]] c').at(0).pieces.map((p) => p.bold), [true, false, false]);
assert.equal(line('[[A]] 2*3 snake_case_x https://a.example/b_c. \\*no\\*'), '<note:A> 2*3 snake_case_x <web:https://a.example/b_c>. *no*');
assert.deepEqual(kinds('[[]] [[a\nb]] `[[c]]`'), ['md', 'inline']);
assert.deepEqual(noteBlocks('- [ ] ask [[Dana]]').at(0).pieces.map((p) => p.kind), ['text', 'note']);
assert.deepEqual(noteBlocks('1. a [[B]]').at(0).marker, '1.');
assert.deepEqual(linkedTitles('[[A]] [[b|c]] `[[D]]`\n```\n[[E]]\n```\n\\[\\[F\\]\\]'), ['a', 'b', 'f']);
assert.equal(wordsOf('| [[A]] | [[B|c]] | [d](task:x) |'), '| A | c | d |');
for (const t of ['[[a]] [x](javascript:alert(1))', '[[a]] [x](data:text/html,hi)', '[[a]] [x](file:///etc)']) assert.ok(noteBlocks(t).at(0).pieces.every((p) => p.kind !== 'web'), t);

// Headings fold what is under them, down to the next of their kind.
const heads = noteBlocks('top\n# A\na\n## B\nb\n# C\nc');
assert.deepEqual(heads.map((b) => [b.kind, b.within.length]), [['md', 0], ['head', 0], ['md', 1], ['head', 1], ['md', 2], ['head', 0], ['md', 1]]);
assert.deepEqual(noteBlocks('## **Big** [[Plan|p]] `x` ##').at(0).title, 'Big p x');

// Callouts, and what they hold.
const [note, shut, quote] = noteBlocks('> [!warning] Mind **this**\n> text\n> - [ ] do\n> see [[A]]\n> ```\n> x\n> ```\n\n> [!tip]-\n> hidden\n\n> only a quote');
assert.deepEqual([note.kind, note.title, note.tone, note.fold], ['callout', 'Mind this', 'orange', '']);
assert.deepEqual(note.parts.map((p) => [p.kind, p.index, p.text]), [['md', 1, 'text'], ['task', 2, 'do'], ['inline', 3, ''], ['code', 4, 'x']]);
assert.deepEqual([shut.title, shut.tone, shut.fold, quote.kind], ['Tip', 'green', 'callout8-', 'md']);

// Footnotes: numbered as they are met, their text at the end; a mark without text is left alone.
const foots = noteBlocks('a[^b] c[^a], d[^x]\n\n[^a]: one\n  more\n[^b]: two [[N]]\nend');
assert.equal(said(foots.at(0).pieces), 'a<foot:1> c<foot:2>, d[^x]');
assert.deepEqual(foots.slice(-3).map((b) => [b.kind, b.marker, said(b.pieces), b.depth]), [['rule', '', '', 0], ['foot', '1', 'two <note:N>', 0], ['foot', '2', 'one more', 0]]);
assert.deepEqual(foots.map((b) => b.kind), ['inline', 'md', 'rule', 'foot', 'foot']);

assert.equal(previewText('# Spring\n\nPaint [[The shed|the old plan]].[^1]\n- [ ] **ask** [Dana](task:x)\n---\n![a](b)\n> [!tip]- Hey\n> you\n```\ncode\n```\n[^1]: no'), 'Spring Paint the old plan. ask Dana Hey you code');

// A long note, every line of it special, and every key its own.
const long = Array.from({ length: 5000 }, (_, i) => (i % 5 === 0 ? `## H${i}` : i % 5 === 1 ? `- [ ] [[N${i}]]` : i % 5 === 2 ? `> [!note] n${i}` : i % 5 === 3 ? `see [[A]] and \`b\` **c** ${'word '.repeat(20)}` : ''))
  .join('\n');
const began = performance.now();
const many = noteBlocks(long);
const took = performance.now() - began;
assert.ok(took < 1000, `5,000 lines took ${Math.round(took)} ms`);
assert.equal(new Set(many.map((b) => b.key)).size, many.length);
for (const t of ['*'.repeat(20000), '['.repeat(20000), '`'.repeat(20001), '[[a'.repeat(5000), '_a '.repeat(5000), '[^'.repeat(9000)]) {
  const from = performance.now();
  noteBlocks(`[[x]] ${t}`);
  assert.ok(performance.now() - from < 2000, `slow on ${t.slice(0, 6)}`);
}
console.log(`ok   the note reader's parser (5,000 lines in ${Math.round(took)} ms)`);
