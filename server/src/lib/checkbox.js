/**
 * Component: Ticking a checkbox in Markdown text
 * Documentation: documentation/backend/services/forgejo.md
 */
const BOX = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/;

/**
 * `text` with the box on one line set, and nothing else touched (a bot's marks in HTML comments stay). `line` is that line
 * as the person saw it; the text may have grown or shrunk since, so the nearest line that reads the same is taken. Null
 * when there is none.
 */
export function setCheckbox(text, { index, line, checked }) {
  const lines = String(text ?? "").split("\n");
  // The box itself may have been set meanwhile: that is still the same line.
  const plain = (l) => l.trimEnd().replace(BOX, "$1[ ]");
  const wanted = plain(line);
  if (!BOX.test(line)) return null;
  const at = lines.map((l, i) => i).filter((i) => BOX.test(lines[i]) && plain(lines[i]) === wanted).sort((a, b) => Math.abs(a - index) - Math.abs(b - index))[0];
  if (at === undefined) return null;
  lines[at] = lines[at].replace(BOX, `$1[${checked ? "x" : " "}]`);
  return lines.join("\n");
}
