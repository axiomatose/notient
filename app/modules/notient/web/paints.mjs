/**
 * Component: the colours the web can draw (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * A web style takes its value from a fixed set, so a colour that comes from the server is drawn as the nearest of these
 * (scripts/web-source.mjs writes them into the styles). The first 15 are the app's own palette.
 */
export const PAINTS = [
  '#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#00C7BE', '#30B0C7', '#32ADE6', '#007AFF', '#5856D6', '#AF52DE', '#FF2D55', '#A2845E',
  '#8E8E93', '#3A3A3C', '#7A8F3A', '#0E8A16', '#1D76DB', '#B60205', '#D93F0B', '#FBCA04', '#5319E7', '#C5DEF5', '#FFFFFF', '#D4C5F9',
];
const parts = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

/** "#35c85a" as "#34C759|#35c85a": how it is drawn, then what it is. One of the set stays as it is. */
export function shown(color) {
  const known = PAINTS.find((p) => p === color.toUpperCase());
  if (known) return known === color ? color : `${known}|${color}`;
  const want = parts(color);
  const gap = (p) => parts(p).reduce((sum, v, i) => sum + (v - want[i]) ** 2, 0);
  return `${PAINTS.reduce((a, b) => (gap(b) < gap(a) ? b : a))}|${color}`;
}

const HEX = '#[0-9a-fA-F]{6}';
export const colorsIn = (json) => json.replace(new RegExp(`("(?:color|avatarColor)":\\s*")(${HEX})"`, 'g'), (_, key, c) => `${key}${shown(c)}"`);
export const colorsOut = (json) => json.replace(new RegExp(`("(?:color|avatarColor)":\\s*")${HEX}\\|(${HEX})"`, 'g'), '$1$2"');
