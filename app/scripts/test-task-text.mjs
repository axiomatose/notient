/**
 * Component: tests for task notes' Markdown (data/taskText.ts)
 * Documentation: documentation/frontend/pages/tasks/tasks.md
 *
 * usage: node scripts/test-task-text.mjs   (Node 22.18 or later, which runs TypeScript as it is)
 */
import assert from 'node:assert/strict';
import { firstWords, textBlocks } from '../data/taskText.ts';

const REPO = 'https://forge.example.com/o/r';
const bad = [
  '[x](javascript:alert(1))', '[x](JaVaScRiPt:alert)', '[x]( <javascript:a>)', '[x](\u0001javascript:a)', '[x](java&#115;cript:a)', '[x](data:text/html,hi)', '[x](file:///etc)',
  '<a href="javascript:alert(1)">y</a>', '<img src="javascript:a">', '![p](javascript:a)', '[![p](https://a/b.png)](javascript:a)', '[a [b](javascript:x)](https://ok)',
  '<javascript:alert(1)>', '<<javascript:a>javascript:b>', '<<b>javascript:a>', '<java<b></b>script:a>', '[r]: javascript:a\n\n[r]', '- [r]: javascript:a\n- [r]', '[r] : javascript:a\n[r][r]',
  '[a ](x)(javascript:b)](https://ok)', '[a](]()](javascript:b)', '[x]](a)(javascript:a)', '[x<b></b>](javascript:a)', '[x]<b></b>(javascript:a)', '[x](\njavascript:a)', '`a [x](javascript:a) ``b', '`` ` [x](javascript:a)',
  '- [ ] [x](vbscript:a)', '| a |\n|-|\n| [x](javascript:a) |', '| a |\n|-|\n| [x]<b></b>(javascript:a) |', '> [x](javascript:a)', '## [x](javascript:a)', '[x](javascript:a)\n---', '[x](https://ok\njavascript:a)',
];
// What a Markdown reader could take for a link to somewhere else.
const unsafe = /\]\((?!(?:https?:\/\/|mailto:))|<(?!https?:|mailto:)[a-z][a-z0-9+.-]*:|\]:/i;
for (const repo of ['', REPO]) {
  for (const text of bad) {
    for (const b of textBlocks(text, repo)) {
      for (const t of [b.text, ...b.rows.flatMap((r) => r.cells)]) assert.ok(!unsafe.test(t), `${JSON.stringify(text)} left ${JSON.stringify(t)}`);
      for (const u of [b.url, ...b.links.map((l) => l.url)]) assert.ok(u === '' || /^(https?:\/\/|mailto:)/i.test(u), `${JSON.stringify(text)} links to ${u}`);
    }
  }
}

const one = (t) => textBlocks(t, REPO).map((b) => b.text).join('|');
assert.equal(one('[a](pulls/8) [b](../pull/3) [e](mailto:a@b.c) #4'), `[a](${REPO}/pulls/8) [b](${REPO}/pull/3) [e](mailto:a@b.c) [#4](${REPO}/issues/4)`);
assert.equal(one('see https://a.example/x_(y) and `#4`'), 'see https://a.example/x_(y) and `#4`');
const dash = textBlocks('Hi <!-- hidden\nstill --> there\n\n - [ ] <!-- approve=a -->[A](pulls/1)\n - [x] B\n<details><summary>More (2)</summary>\n\n- one\n\n</details>\n\n```\n<!-- code -->\n```\n| a | b |\n|---|---|\n| `x|y` | 2 |', REPO);
assert.deepEqual(dash.map((b) => b.kind), ['md', 'task', 'task', 'fold', 'md', 'code', 'table']);
assert.deepEqual([dash[1].line, dash[1].index, dash[1].checked, dash[2].checked], [' - [ ] <!-- approve=a -->[A](pulls/1)', 3, false, true]);
assert.deepEqual([dash[3].text, dash[4].within], ['More (2)', [dash[3].key]]);
assert.equal(dash[5].text, '<!-- code -->');
assert.deepEqual(dash[6].rows.map((r) => r.cells), [['a', 'b'], ['`x|y`', '2']]);
assert.equal(firstWords('<!-- x -->\n## **Hey** [you](u)'), 'Hey you');
console.log(`ok   ${bad.length * 2} bad links stay words, and the rest reads as it should`);
