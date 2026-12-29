/**
 * Component: app.contract as the web takes it (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * usage: node scripts/web-source.mjs <app folder copy>   (rewrites its app.contract)
 *
 * One app.contract serves every host. The web refuses a few things in it outright, so its build works on a copy with those
 * changed here: a style bound to a colour that could be anything, drags between elements, and material behind glass.
 * Each rule must find what it changes, so a rename in the app shows up as a failed build and not as a broken page.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { settled } from './ios-source.mjs';
import { PAINTS } from '../modules/notient/web/paints.mjs';

const file = join(process.argv[2], 'app.contract');
let s = settled(readFileSync(file, 'utf8'), false);
function swap(from, to, least = 1) {
  const n = s.split(from).length - 1;
  if (typeof from === 'string' ? n < least : !s.match(from)) throw new Error(`web-source: nothing matches ${from}`);
  s = s.replaceAll(from, to);
}

// --- Colours. A web style takes a value from a fixed set (modules/notient/web/paints.mjs, which also says which is nearest).
const arms = (shade) => PAINTS.slice(0, -1).map((c, i) => `i == ${i} ? "${c}${shade}"`).join(' : ') + ` : "${PAINTS.at(-1)}${shade}"`;
swap(/^fn colorOr\(c: string\) -> string = .*$/gm, `fn paintOf(c: string) -> number = [${PAINTS.map((c) => `"${c}"`).join(', ')}].indexOf(c.slice(0, 7))
fn paintAt(i: number) -> string = ${arms('')}
fn tintAt(i: number) -> string = ${arms('1f')}
fn colorOr(c: string) -> string = c == "" ? "-exact-label" : paintAt(paintOf(c))`);
swap(/^fn dotOf\(c: string\) -> string = .*$/gm, 'fn dotOf(c: string) -> string = c == "" ? "-exact-system-blue" : paintAt(paintOf(c))');
swap(/^fn calColor\((.*)\) -> string = .*$/gm, 'fn calColor($1) -> string = dotOf(calOf(calendars, id).color)');
swap(/^fn tintOf\(c: string\) -> string = .*$/gm, 'fn tintOf(c: string) -> string = c == "-exact-system-blue" ? "#007AFF1f" : !c.startsWith("#") ? "light-dark(#f2f2f7, #1c1c1e)" : tintAt(paintOf(c))');
// Where a component is handed a colour and draws it.
swap('stroke=(color == "" ? "currentColor" : color)', 'stroke=(color == "" ? "currentColor" : color == "-exact-secondary-label" ? "-exact-secondary-label" : color == "AccentColor" ? "AccentColor" : color == "#ffffff" ? "#ffffff" : color == "-exact-label" ? "-exact-label" : paintAt(paintOf(color)))');
swap('color=(color == "" ? serviceColor(id) : color)', 'color=(color == "" ? serviceColor(id) : color == "-exact-tertiary-label" ? "-exact-tertiary-label" : paintAt(paintOf(color)))');
swap('background-color=(color == "" ? "AccentColor" : color)', 'background-color=(color == "" ? "AccentColor" : paintAt(paintOf(color)))', 2);
swap('justify-content="center" background-color=c:', 'justify-content="center" background-color=paintAt(paintOf(c)):');

// Worked out once for the row: written into the style it is more than the web build will follow.
swap('  view:\n    link href=path("eventDetail", ev.id) testId=`event-${ev.id}`', '  derive hue = calOf(calendars, ev.calendarId).color\n  derive paint = hue == "" ? 7 : paintOf(hue)\n  view:\n    link href=path("eventDetail", ev.id) testId=`event-${ev.id}`');
swap('background-color=calColor(calendars, ev.calendarId)', 'background-color=paintAt(paint)');

// --- The web draws links in Markdown text itself.
swap('fn linksDrawn() -> bool = false', 'fn linksDrawn() -> bool = true');

// --- Drags between elements: the page module does them (modules/notient/web), found by test id.
swap(/ draggable=true dataTransfer=DataTransfer\([^)]*\) dragstart=\w+\([^)]*\) dragend=\w+/g, '');
swap(/ dropAccept="[^"]*" drop=\w+(?:\([^)]*\))? dragenter=\w+\((?:[^()`]|`[^`]*`)*\) dragleave=\w+\((?:[^()`]|`[^`]*`)*\)/g, '');
swap(/ dragover=boardOver dragleave=boardLeft/g, '');

// --- What only Apple hosts have: material behind glass, and a swipe to delete (every such row has its button too).
swap(/ delete=\w+\([^)]*\)/g, '');
swap(/ backgroundMaterial=(\([^()]*\)|"[^"]*")/g, '');
swap(/^ +rel="search"\n/gm, '');

// --- The main button of a page: the web has no buttonStyle, so its colours are written out (web/look.css does the plain ones).
swap(/^( +button .*?) buttonStyle="(?:filled|bordered-prominent)"/gm, '$1 appearance="none" background-color="AccentColor" color="AccentColorText" border-radius=8 padding="7px 14px"');

// A Mac symbol by its own name has no picture here, and one unknown picture stops the whole page from drawing.
if (s.includes('"symbol:sf/')) throw new Error('web-source: use a symbol role or an icon.* token of app.forma instead of symbol:sf/');

writeFileSync(file, s);

// The web has no build settings, and Exact refuses to read them there. The page's own server answers instead (`home`).
const platform = join(process.argv[2], 'data/platform.ts');
const data = readFileSync(platform, 'utf8');
if (!data.includes('import.meta.env.API_BASE_URL ?? ')) throw new Error('web-source: nothing matches import.meta.env.API_BASE_URL');
writeFileSync(platform, data.replace('import.meta.env.API_BASE_URL ?? ', ''));
