/**
 * Component: app.contract as iPhone and iPad take it (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/ios-source.mjs <app folder copy>   (rewrites its app.contract)
 *
 * One app.contract serves every host. UIKit's build checks every branch, the desktop ones too, and refuses what only a
 * desktop has. So the iOS build works on a copy that never is `wide`: the desktop branches are taken out, and iPad gets the
 * same screens with the system's own tab bar and sidebar. Each rule must find what it changes, so a rename in the app shows
 * up as a failed build.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const open = '([{', close = ')]}';

/** Where the text that starts at `i` ends: at the first of `stops` outside any bracket, text or template. */
export function until(s, i, stops) {
  let deep = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      while (s[++i] !== '"') if (s[i] === '\\') i++;
    } else if (c === '`') {
      while (s[++i] !== '`') if (s[i] === '$' && s[i + 1] === '{') i = until(s, i + 2, ['}']);
    } else if (deep === 0 && stops.some((x) => s.startsWith(x, i))) return i;
    else if (open.includes(c)) deep++;
    else if (close.includes(c)) {
      if (deep === 0) return i;
      deep--;
    }
  }
  return i;
}

/** Works out what is known in one line: on the phone `onPhone()` is so (§Y) and `wide` is not (§N). */
function settle(line, phone, wide) {
  if (!/\bwide\b|\bonPhone\(\)/.test(line) || /^\s*\/\//.test(line)) return line;
  let s = line.replace(/\bonPhone\(\)/g, phone ? '§Y' : '§N');
  if (phone && !wide) s = s.replace(/(?<![\w.-])wide\b(?!=|:(?! *\w*$)|[-"])/g, '§N');
  for (let was = ''; was !== s; ) {
    was = s;
    s = s.replace(/!§N/g, '§Y').replace(/!§Y/g, '§N').replace(/§Y && | && §Y|§N \|\| | \|\| §N/g, '');
    const and = /§N && /.exec(s);
    if (and) s = s.slice(0, and.index) + '§N' + s.slice(until(s, and.index, [' ? ', ' || ', ':', ' : ']));
    const last = / && §N/.exec(s);
    if (last) {
      let from = last.index;
      while (from > 0 && !/(^\s*(el)?if |[(=])$/.test(s.slice(0, from))) from--;
      s = s.slice(0, from) + '§N' + s.slice(last.index + last[0].length);
    }
    const pick = /§([YN]) \? /.exec(s);
    if (pick) {
      const yes = pick.index + pick[0].length;
      const mid = until(s, yes, [' : ']);
      const end = until(s, mid + 3, []);
      const kept = pick[1] === 'Y' ? s.slice(yes, mid) : s.slice(mid + 3, end);
      // A plain value needs no brackets, and some rules only read a plain one.
      const plain = /^("[^"]*"|[\d.]+)$/.test(kept) && s.slice(0, pick.index).endsWith('=(') && s[end] === ')';
      s = plain ? s.slice(0, pick.index - 1) + kept + s.slice(end + 1) : s.slice(0, pick.index) + kept + s.slice(end);
    }
  }
  return s.replace(/§N/g, 'false').replace(/§Y/g, 'true');
}

const depth = (l) => l.length - l.trimStart().length;

/** Takes out `if false` blocks and lifts what is inside `if true`. */
function prune(lines) {
  const out = [];
  const block = (i) => {
    let j = i + 1;
    while (j < lines.length && (lines[j].trim() === '' || depth(lines[j]) > depth(lines[i]))) j++;
    while (lines[j - 1].trim() === '') j--;
    return j;
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const m = /^(\s*)if (.*):$/.exec(line);
    if (!m) { out.push(line); i++; continue; }
    // The whole chain: if, elifs, else.
    const arms = [];
    let j = i;
    for (;;) {
      const k = /^(\s*)(if|elif|else)(?: (.*))?:$/.exec(lines[j]);
      const end = block(j);
      arms.push({ kind: k[2], test: k[3], body: prune(lines.slice(j + 1, end)) });
      j = end;
      let n = j;
      while (n < lines.length && lines[n].trim() === '') n++;
      if (n < lines.length && depth(lines[n]) === m[1].length && /^\s*(elif .*|else):$/.test(lines[n])) j = n;
      else break;
    }
    const kept = [];
    for (const a of arms) {
      if (a.test === 'false') continue;
      if (a.test === 'true' || a.kind === 'else') { kept.push({ ...a, kind: 'else' }); break; }
      kept.push(a);
    }
    if (kept.length && kept[0].kind === 'else') out.push(...kept[0].body.map((l) => l.replace(/^ {2}/, '')));
    else kept.forEach((a, n) => out.push(`${m[1]}${n === 0 ? 'if ' + a.test : a.kind === 'else' ? 'else' : 'elif ' + a.test}:`, ...a.body));
    i = j;
  }
  return out;
}

/**
 * The app without the other side's screens: the phone's for a desktop or the web, and the desktop's for a phone. With `wide`,
 * a phone keeps the desktop's too, for when it is a tablet on its side.
 */
export function settled(source, phone, wide = false) {
  if (!source.includes('fn onPhone() -> bool = false\n')) throw new Error('ios-source: onPhone() is gone');
  const lines = source.replace('fn onPhone() -> bool = false\n', '').split('\n');
  return prune(lines.map((l) => (/^(fn |\s*(derive wide|wide: bool)\b)/.test(l) ? l : settle(l, phone, wide)))).join('\n');
}

export function iosSource(source) {
  let s = source;
  function swap(from, to, least = 1) {
    const n = typeof from === 'string' ? s.split(from).length - 1 : (s.match(from) ?? []).length;
    if (n < least) throw new Error(`ios-source: nothing matches ${from}`);
    s = s.replaceAll(from, to);
  }

  // --- The desktop's own parts.
  swap('  derive wide = winW >= 900\n', '  derive wide = false\n');
  swap(/^ +resize=onWinResize\n/gm, '');
  s = settled(s, true);

  // --- No page tells its size here; the system does.
  swap("type Viewport = {\n", "type Viewport = {\n  width: number,\n  height: number,\n");
  swap('  state winW = 0\n', '  derive winW = device.width\n');
  swap('  state winH = 0\n', '  derive winH = device.height\n  state nothing = 0\n');
  swap('    winW = w\n    winH = h\n', '    nothing = 0\n');

  // --- UIKit draws no focus outline round a field, so there is none to take away.
  swap(/^ +outline="none"\n/gm, '');
  swap(/ outline="none"/g, '');

  // --- A line takes the colour of the box around it here, never one worked out in the app.
  swap('column width=size flex-shrink=0:\n      svg viewBox="0 0 24 24" width=size fill="none" stroke=(color == "" ? "currentColor" : color)', 'column width=size flex-shrink=0 color=(color == "" ? "currentColor" : color):\n      svg viewBox="0 0 24 24" width=size fill="none" stroke="currentColor"');

  // --- UIKit has no checkbox: what is checked off is a circle to tap, any other is a switch.
  s = boxes(s);

  // --- A name and its menu: UIKit lays out the pair itself, name first and menu at the end, when neither has a size of its own.
  swap(/^( *)row gap=8 align-items="center":\n( +text (?:"[^"]*"))(?: flex=1 min-width=0)?\n( +select .*?) flex=[12] min-width=0:$/gm, '$1row:\n$2\n$3 text-align="end":', 10);

  // --- A task's title is often a sentence (an issue's always is): a box that grows, still one line of text.
  swap('                input value=title\n                  input=editTitle\n', '                textarea value=title\n                  input=editTitle\n                  rows=1\n                  field-sizing="content"\n                  overflow-y="hidden"\n');
  swap('    titleV = v\n', '    titleV = v.split("\\n").join(" ")\n');

  // --- UIKit paints a destructive button in a row like any other; in a menu it is red by itself.
  swap(/^( *button (?!.*popovertarget)(?!.*buttonStyle).*destructive=true.*:\n +text "[^"]*")$/gm, '$1 color="-exact-system-red"', 3);

  // --- The hidden fields of Exact 2's own Swift views (format bar, sorting), which Exact 3 does not load.
  s = drop(s, /^\s*input hatch=/);
  return s;
}

/** Each `input type="checkbox"` without `switch`, with its attributes from the same line or the lines under it. */
function boxes(source) {
  const lines = source.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)input type="checkbox"(?! switch)(.*)$/.exec(lines[i]);
    if (!m) { out.push(lines[i]); continue; }
    let text = m[2];
    while (i + 1 < lines.length && depth(lines[i + 1]) > m[1].length) text += ' ' + lines[++i].trim();
    const attrs = {};
    for (let at = 0; at < text.length; ) {
      const k = /^\s*([\w-]+)=/.exec(text.slice(at));
      if (!k) break;
      const from = at + k[0].length;
      at = until(text, from, [' ']);
      attrs[k[1]] = text.slice(from, at);
    }
    if (!attrs.checked || !attrs.change || !attrs['aria-label']) throw new Error(`ios-source: a checkbox without its parts: ${text}`);
    if (!attrs['aria-label'].startsWith('`Check off')) { out.push(`${m[1]}input type="checkbox" switch${text}`); continue; }
    const on = attrs.checked;
    const press = attrs.change.replace(/\)$/, `, !${on})`);
    const rest = ['aria-label', 'testId', 'disabled', 'flex-shrink'].filter((k) => attrs[k]).map((k) => `${k}=${attrs[k]}`).join(' ');
    out.push(
      `${m[1]}button appearance="none" press=${press} aria-pressed=${on} ${rest} width=30 height=36 display="flex" align-items="center" justify-content="center":`,
      `${m[1]}  image (${on} ? "symbol:select-fill" : "symbol:circle") alt="" object-fit="none" font-size=22 color=(${on} ? "AccentColor" : "-exact-tertiary-label")`,
    );
  }
  return out.join('\n');
}

/** Takes out the elements whose first line matches, with everything under them. */
export function drop(source, first) {
  const lines = source.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!first.test(lines[i])) { out.push(lines[i]); continue; }
    const top = depth(lines[i]);
    while (i + 1 < lines.length && lines[i + 1].trim() !== '' && depth(lines[i + 1]) > top) i++;
  }
  return out.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = join(process.argv[2], 'app.contract');
  writeFileSync(file, iosSource(readFileSync(file, 'utf8')));
  // What only the desktop calls: an export that app.contract no longer names is refused.
  const ts = file.replace(/app\.contract$/, 'app.ts');
  const code = readFileSync(ts, 'utf8');
  if (!code.includes('export function softenBackdrop(')) throw new Error('ios-source: softenBackdrop is gone');
  writeFileSync(ts, code.replace('export function softenBackdrop(', 'function softenBackdrop('));
}
