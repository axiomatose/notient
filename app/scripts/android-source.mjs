/**
 * Component: app.contract as Android takes it (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/android-source.mjs <app folder copy>   (rewrites its app.contract and module.contract)
 *
 * Android gets the phone's screens, like the iPhone (ios-source.mjs), and its own way round what Exact cannot do there yet.
 * Each rule must find what it changes, so a rename in the app shows up as a failed build.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { drop, settled, until } from './ios-source.mjs';

function swapper(text) {
  let s = text;
  const swap = (from, to, least = 1) => {
    const n = typeof from === 'string' ? s.split(from).length - 1 : (s.match(from) ?? []).length;
    if (n < least) throw new Error(`android-source: nothing matches ${from}`);
    s = s.replaceAll(from, to);
  };
  return { swap, done: () => s, set: (next) => { s = next; } };
}

export function androidSource(source) {
  const { swap, done, set } = swapper(source);

  // --- Dialogs the desktop has as popovers, which only a button can open here: always there.
  swap('      if onPhone():\n        dialog id="new-list-folder"', '      if true:\n        dialog id="new-list-folder"');
  // --- One app for a phone and a tablet: held upright it has the phone's screens, and from 900 wide the desktop's.
  swap('  action openNewCalendar:\n    if onPhone():', '  action openNewCalendar:\n    if true:');
  let part = '';
  set(done().split('\n').map((l) => {
    part = /^component (\w+):/.exec(l)?.[1] ?? part;
    return ['App', 'TaskEditor', 'NoteEditor', 'Settings'].includes(part) ? l.replaceAll('!onPhone()', 'wide').replaceAll('onPhone()', '!wide') : l;
  }).join('\n'));
  set(settled(done(), true, true));
  // Exact tells no width here; the module does.
  swap(/^ +resize=onWinResize\n/gm, '');
  // No scrollBy there; no card drag either (exact3-data.md).
  swap(/      if [^\n]*:\n        scrollBy\([^\n]*\n      else:\n        scrollBy\([^\n]*\n/g, '      boardEdge = 0\n');
  swap('  state winW = 0\n', '  derive winW = screen.width\n');
  swap('  state winH = 0\n', '  derive winH = screen.height\n  state nothing = 0\n');
  swap('    winW = w\n    winH = h\n', '    nothing = 0\n');
  set(drop(done(), /^\s*input hatch=/));
  swap(/^ +outline="none"\n/gm, '');
  swap(/ outline="none"/g, '');

  // --- An SVG's lines are fixed when the app is built, so the module draws the icons the app fetches (LucideView.kt).
  swap(/(component LucideIcon:\n(?:.*\n)*?    column width=size) flex-shrink=0:\n(?:      .*\n)+/g, '$1 flex-shrink=0:\n      lucide-icon(d=paths.map(p => "M0 0" + p).join(""), color=color, filled="", width=size, aspect-ratio="1 / 1")\n');
  swap(/      \/\/ Through currentColor: iOS takes no computed fill\.\n      svg [^\n]*color=(\([^\n]*?\)) fill="currentColor":\n        path d=servicePath\(id\)\n/g, '      lucide-icon(d=servicePath(id), color=$1, filled="yes", width=size, aspect-ratio="1 / 1")\n');
  swap('use fileDrops, FileDrop, liveEvents, LiveEvent, titlebar, Titlebar from "local/notient"', 'use fileDrops, FileDrop, liveEvents, LiveEvent, titlebar, Titlebar, lucide-icon from "local/notient"');

  swap('image "symbol:sf/folder" alt="" color="AccentColor" object-fit="none" font-size=17 width=22', 'LucideIcon(paths=glyph("folder"), color="AccentColor", size=20)');

  // --- Android keeps what a page does not paint over from the frame before, and draws nothing under the clock by itself.
  swap('    main viewport-fit="cover"\n', '    main background-color="-exact-background"\n');

  swap('padding-bottom="calc(env(safe-area-inset-bottom) + 6px)"', 'padding-bottom=0');
  swap(/^( *)textarea /gm, '$1textarea background-color="transparent" ', 4);

  // --- A drawn icon takes no colour of the system's, and one refused colour takes the whole update with it.
  const bar = done().indexOf('component MarkdownToolbar:');
  set(done().slice(0, bar) + done().slice(bar).replaceAll('"-exact-link"', '"light-dark(#007aff, #0a84ff)"').replaceAll('"-exact-label"', '"light-dark(#000000, #ffffff)"'));

  // --- Popovers open and shut by the button that names them, or by a tap beside them, never by an action.
  for (const [button, popover] of [['testId="add-folder":', 'new-folder-pop'], ['testId="menu-reorder-sections":', 'list-menu-pop'], ['testId="side-add-folder":', 'side-folder-pop'], ['testId=`folder-suggest-${i}`', 'note-folder-pop']]) {
    swap(new RegExp(`^( +button (?!.*(?:commandfor|popovertarget)).*)${button.replace(/[$`{}]/g, '\\$&')}`, 'gm'), (_, before) => `${before}popovertarget="${popover}" popovertargetaction="hide" ${button}`);
  }
  const app = done().indexOf('\ncomponent EditListSheet:');
  set(done().slice(0, app).replace(/^( *)(?:hide|show)Popover\(.*$/gm, '$1nothing = 0') + done().slice(app).replace(/^ *hidePopover\(.*\n/gm, ''));

  // Only what holds nothing can turn, so the name of a folded column turns instead of its box.
  swap(/ rotate="90deg"( aria-hidden=true:\n +text [^\n]*?)( line-clamp=1)/g, '$1 rotate="90deg"$2');
  // A symbol without a box of its own is not drawn.
  swap(/^( *image (?:"symbol:|\(.*"symbol:|symbol ).*?) (?:object-fit="none" font-size=(\d+)|font-size=(\d+) object-fit="none")(.*)$/gm, (_, a, one, other, rest) => `${a} width=${one ?? other} height=${one ?? other}${rest.replace(/ (?:width|font-weight)=\d+/g, '')}`);
  swap('border="3px dashed AccentColor"', 'border="3px solid AccentColor"');

  // --- The iPhone's module puts the count on its bell; here it is drawn.
  swap('image (unreadCount > 0 ? "symbol:notifications-fill" : "symbol:notifications")', 'BellCount(count=unreadCount)', 2);

  // --- No pull to refresh. Live updates and coming back to the app load the same things.
  swap(/ refresh=\w+ refreshing=pending\(\w+\)/g, '', 3);

  // --- Only `scale` moves by itself; the rest jumps to where it is going.
  swap(/ transition="translate [^"]*"/g, '', 2);
  swap(/transition="scale ([^"]*?), opacity [^"]*"/g, 'transition="scale $1"');
  swap(/transition="opacity (?:-exact-spring\([^)]*\)|[^",]*), scale /g, 'transition="scale ');
  swap(/ transition="opacity [^"]*"/g, '');
  swap(/^ *user-select="\w+"\n/gm, '');
  swap(/ user-select="\w+"/g, '');

  // --- The Markdown fields: the module says where the caret is and changes the text at it (Notient.kt).
  swap(/^ *selectionchange=selMoved\n/gm, '');
  swap(/ selectionchange=selMoved/g, '');
  swap(/^  action selMoved\(e: InputEvent\):\n(?:    .*\n)+/gm, '', 3);
  swap(/^    if !wide && v != formatted:\n(?:      .*\n)+|^    if v != formatted:\n(?:      .*\n)+/gm, '    formatted = ""\n', 3);
  swap(/^ *(?:selStart|selEnd|caret) = .*\n/gm, '');
  for (const [name, id] of [['TaskEditor', 'task-notes'], ['NoteEditor', 'note-body'], ['EventEditor', 'event-notes']]) {
    swap(new RegExp(`(^component ${name}:\\n  props:\\n)([^]*?)  state selStart = 0\\n  state selEnd = 0\\n`, 'gm'), `$1    field: Caret\n    put: action\n    putMade: action\n$2  derive selStart = field.id == "${id}" ? field.start : 0\n  derive selEnd = field.id == "${id}" ? field.end : 0\n`);
    swap(new RegExp(`^( +)${name}\\(\\n`, 'gm'), `$1${name}(\n$1  field=field,\n$1  put=putText,\n$1  putMade=putFormat,\n`);
  }
  swap('  state caret = 0\n', '  derive caret = field.id == "note-body" ? field.end : 0\n');
  swap('  action caretMoved(e: InputEvent):\n', '  action caretMoved(e: InputEvent):\n    lastEdit = lastEdit\n');
  swap('  resource chrome = titlebar()', `  resource screen = screenSize() as shape Screen else empty()
  resource field = caretAt() as shape Caret else empty()
  mutation fieldEdited as shape bool
  mutation caretPut as shape bool
  mutation formatPut as shape bool
  action putFormat(id: string, words: string, from: number, to: number, start: number, end: number):
    send formatPut = editField(id=id, text=words, from=from, to=to, start=start, end=end)
  action putText(id: string, words: string, from: number, to: number, start: number, end: number):
    send fieldEdited = editField(id=id, text=words, from=from, to=to, start=start, end=end)
  resource chrome = titlebar()`);
  swap('lucide-icon from "local/notient"', 'lucide-icon, native-switch, native-pick, caretAt, Caret, editField, screenSize, Screen from "local/notient"');
  set(edits(done()));

  // --- The box round the comment field is a button that focuses it. Here it can't, and it hides the real button from TalkBack.
  swap(' role="button" aria-label="Add a comment" press=focusNoteDraft', '');

  // --- Exact takes these controls but draws none of them yet; the module's are Android's own (Controls.kt).
  set(controls(done()));
  // Nor a spinner: a word instead.
  swap(/^( *)progress aria-label=("[^"]*"|\([^\n]*?\))([^\n]*)$/gm, '$1text "Loading…" color="-exact-secondary-label" font="-exact-footnote"$3', 5);
  return done();
}

/** `setRangeText` and `setSelectionRange` as one `put(id, words, from, to, start, end)`; it leaves the caret after new words. */
function edits(source) {
  const lines = source.split('\n');
  const out = [];
  const args = (line, name) => {
    const m = new RegExp(`^(\\s*)${name}\\((.*)\\)$`).exec(line ?? '');
    if (!m) return null;
    const found = [];
    for (let at = 0; at < m[2].length; ) {
      const end = until(m[2], at, [', ']);
      found.push(m[2].slice(at, end));
      at = end + 2;
    }
    return { pad: m[1], found };
  };
  let app = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^component /.test(lines[i])) app = lines[i] === 'component App:';
    const text = args(lines[i], 'setRangeText');
    const place = args(lines[i], 'setSelectionRange');
    if (text) {
      const [id, words, from, to] = text.found;
      const next = args(lines[i + 1], 'setSelectionRange');
      if (next) i++;
      const [start, end] = next ? next.found.slice(1) : [`(${from}) + (${words}).length`, `(${from}) + (${words}).length`];
      // One press may do two things to the field (a link, and what its box was for), and each needs its own.
      const put = app ? 'putText' : words === 'made.text' ? 'putMade' : 'put';
      out.push(`${text.pad}${put}(${id}, ${words}, ${from}, ${to}, ${start}, ${end})`);
    } else if (place && app) out.push(`${place.pad}send caretPut = editField(id=${place.found[0]}, text="", from=0 - 1, to=0 - 1, start=${place.found[1]}, end=${place.found[2]})`);
    else if (place) out.push(`${place.pad}put(${place.found[0]}, "", 0 - 1, 0 - 1, ${place.found[1]}, ${place.found[2]})`);
    else out.push(lines[i]);
  }
  return out.join('\n');
}

const deep = (l) => l.length - l.trimStart().length;

/** An element's attributes, from its first line and the lines under it that hold nothing else. */
function attributes(text) {
  const attrs = {};
  for (let at = 0; at < text.length; ) {
    const k = /^\s*([\w-]+)=/.exec(text.slice(at));
    if (!k) break;
    const from = at + k[0].length;
    at = until(text, from, [' ']);
    attrs[k[1]] = text.slice(from, at);
  }
  return attrs;
}

function controls(source) {
  const lines = source.split('\n');
  const out = [];
  // Android's own control has no size the page knows of.
  const sized = (a) => (a.flex || a.width ? a : { ...a, width: '120' });
  const place = (a, height) => `${['width', 'flex', 'min-width', 'max-width', 'flex-shrink', 'testId'].filter((k) => a[k]).map((k) => `, ${k}=${a[k]}`).join('')}, height=${height}`;
  for (let i = 0; i < lines.length; i++) {
    const input = /^(\s*)input type="(checkbox|date|time)"( switch)?(.*)$/.exec(lines[i]);
    const select = /^(\s*)select (.*):$/.exec(lines[i]);
    if (input) {
      const [, pad, type, isSwitch] = input;
      let text = input[4];
      while (i + 1 < lines.length && deep(lines[i + 1]) > pad.length) text += ' ' + lines[++i].trim();
      const a = attributes(text);
      if (!a['aria-label']) throw new Error(`android-source: a control without a name: ${text}`);
      if (type !== 'checkbox') out.push(`${pad}native-pick(kind="${type}", value=${a.value}, choices="", label=${a['aria-label']}, picked=${a.input ?? a.change}${a.blur ? `, left=${a.blur}` : ''}${place(sized(a), 40)})`);
      else if (isSwitch || !a['aria-label'].startsWith('`Check off')) out.push(`${pad}native-switch(on=${a.checked}, label=${a['aria-label']}, changed=${a.change}${place({ ...a, width: '52', flex: '' }, 32)})`);
      else {
        // What is checked off is a circle to tap.
        const press = a.change.replace(/\)$/, `, !${a.checked})`);
        const rest = ['aria-label', 'testId', 'disabled'].filter((k) => a[k]).map((k) => `${k}=${a[k]}`).join(' ');
        out.push(
          `${pad}button appearance="none" press=${press} aria-pressed=${a.checked} ${rest} flex-shrink=0 width=30 height=36 display="flex" align-items="center" justify-content="center":`,
          `${pad}  view width=22 height=22 border-radius=11 box-sizing="border-box" border-style="solid" border-width=(${a.checked} ? 7 : 2) border-color=(${a.checked} ? "AccentColor" : "-exact-tertiary-label")`,
        );
      }
    } else if (select) {
      const [, pad, text] = select;
      const parts = [];
      let loop = null;
      while (i + 1 < lines.length && deep(lines[i + 1]) > pad.length) {
        const line = lines[++i];
        const each = /^\s*for (\w+) in (.*?)(?: key=\S+)?:$/.exec(line);
        const option = /^(\s*)option (.*) value=(.*)$/.exec(line);
        if (each) loop = { name: each[1], of: each[2], pad: deep(line) };
        else if (option) {
          const row = `${option[2]} + "\\t" + ${option[3]}`;
          if (loop && option[1].length > loop.pad) parts.push(`${loop.of}.map(${loop.name} => ${row})`);
          else parts.push(`[${row}]`);
        } else if (line.trim() && !line.trim().startsWith('//')) throw new Error(`android-source: a list to pick from with more than options: ${line}`);
      }
      const a = attributes(text);
      out.push(`${pad}native-pick(kind="list", value=${a.value}, choices=${parts[0]}${parts.slice(1).map((p) => `.concat(${p})`).join('')}.join("\\n"), label=${a['aria-label']}, picked=${a.change}${place(sized(a), 40)})`);
    } else out.push(lines[i]);
  }
  return out.join('\n');
}

export function androidModule(source) {
  const { swap, done } = swapper(source);
  swap('module:\n', `type Caret = {\n  end: number,\n  id: string,\n  start: number,\n}\n\ntype Screen = {\n  height: number,\n  width: number,\n}\n\nmodule:\n  view lucide-icon:\n    prop d: string\n    prop color: string\n    prop filled: string\n  view native-switch:\n    prop on: boolean\n    prop label: string\n    event changed(on: boolean)\n  view native-pick:\n    prop kind: string\n    prop value: string\n    prop choices: string\n    prop label: string\n    event picked(value: string)\n    event left()\n`);
  swap('  stream titlebar:', '  async editField(id: string, text: string, from: number, to: number, start: number, end: number) -> bool\n  stream caretAt: Caret latest-value\n  stream screenSize: Screen latest-value\n  stream titlebar:');
  return done();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rewrite = (path, by) => writeFileSync(join(process.argv[2], path), by(readFileSync(join(process.argv[2], path), 'utf8')));
  rewrite('app.contract', androidSource);
  rewrite('modules/notient/module.contract', androidModule);
}
