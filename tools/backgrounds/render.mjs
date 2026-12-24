/**
 * Component: renders the page backgrounds
 * Documentation: documentation/frontend/pages/backgrounds.md
 *
 * bun tools/backgrounds/render.mjs [name ...] [--out <folder>]     (needs `cwebp` on PATH)
 *
 * Colours are worked out in floating point and rounded to 8 bits once, with dither, so a gradient shows no bands. The files
 * must stay lossless: lossy WebP drops the dither. For each design: `<name>.webp` for wide pages, `<name>-tall.webp` for tall
 * ones, and unless it has no texture a seamless tile, `<name>-tile.webp` (2x) and `<name>-tile-phone.webp` (3x).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESIGNS, RIPPLES } from './designs.mjs';

// Sizes are in points. A tall page is an iPhone's with the bleed under its bars.
const WIDE = [1600, 1000], TALL = [440, 1256];
// A soft picture is enlarged on screen, never shrunk: shrinking would average the dither away. Hard edges need every pixel.
const SOFT = { wide: 0.9, tall: 1.5 }, SHARP = { wide: 2, tall: 3 };
const hardEdged = new Set(['cherry-petal', 'halftone-pop', 'sunrise-horizon', 'terrazzo-fragment']);
const TILES = [['tile', 840, 840, 2], ['tile-phone', 420, 840, 3]];

const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const length = (v, whole) => {
  if (typeof v === 'number') return v;
  const calc = /^calc\(([\d.]+)% - ([\d.]+)px\)$/.exec(v);
  if (calc) return (calc[1] / 100) * whole - calc[2];
  return v.endsWith('%') ? (parseFloat(v) / 100) * whole : parseFloat(v);
};

/** [r, g, b, a] with r, g and b 0-255. */
function colour(s) {
  if (s === 'transparent') return [0, 0, 0, 0];
  if (s[0] === '#') {
    const h = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join('') : s.slice(1);
    const n = h.match(/../g).map((x) => parseInt(x, 16));
    return [n[0], n[1], n[2], n.length > 3 ? n[3] / 255 : 1];
  }
  return s.match(/[\d.]+/g).map(Number);
}

/** Splits at commas outside brackets. */
function parts(s) {
  const out = [];
  let deep = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') deep++;
    else if (s[i] === ')') deep--;
    else if (s[i] === ',' && deep === 0) out.push(s.slice(from, i).trim()), (from = i + 1);
  }
  return [...out, s.slice(from).trim()];
}

const stops = (list) => list.map((s) => {
  const at = s.lastIndexOf(' ');
  const [r, g, b, a] = colour(s.slice(0, at));
  return [parseFloat(s.slice(at + 1)) / 100, r * a, g * a, b * a, a];
});

/** A gradient as (x, y, out) => premultiplied colour, for a box w by h. */
function gradient(css, w, h) {
  const [, kind, body] = /^([\w-]+)\((.*)\)$/.exec(css);
  const [head, ...rest] = parts(body);
  const list = stops(rest);
  let where;
  if (kind === 'linear-gradient') {
    const a = (parseFloat(head) * Math.PI) / 180, dx = Math.sin(a), dy = -Math.cos(a);
    const long = Math.abs(w * dx) + Math.abs(h * dy);
    where = (x, y) => ((x - w / 2) * dx + (y - h / 2) * dy) / long + 0.5;
  } else if (kind === 'radial-gradient') {
    const [shape, at = 'center'] = head.split(/ ?at /);
    const [cx, cy] = at === 'center' ? [w / 2, h / 2] : at.split(' ').map((v, i) => length(v, i ? h : w));
    let rx, ry;
    if (shape === 'closest-side') [rx, ry] = [w / 2, h / 2];
    else if (shape === 'circle') rx = ry = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
    else [rx, ry] = shape.split(' ').map((v, i) => length(v, i ? h : w));
    where = (x, y) => Math.hypot((x - cx) / rx, (y - cy) / ry);
  } else throw new Error(`unknown gradient ${css}`);
  return (x, y, out) => {
    const t = where(x, y);
    let i = 0;
    while (i < list.length && list[i][0] <= t) i++;
    const a = list[Math.max(0, i - 1)], b = list[Math.min(list.length - 1, i)];
    const f = a === b ? 0 : (t - a[0]) / (b[0] - a[0]);
    for (let c = 0; c < 4; c++) out[c] = a[c + 1] + (b[c + 1] - a[c + 1]) * f;
  };
}

/** Distance to a rounded box's edge, below 0 inside. */
function edge(w, h, radius = '0px') {
  if (radius === '50%') return (x, y) => { const k = Math.hypot((x - w / 2) / (w / 2), (y - h / 2) / (h / 2)); return (k - 1) * Math.min(w, h) / 2; };
  const all = radius.split(' ');
  const corner = [0, 1, 2, 3].map((i) => {
    const v = all[i] ?? all[0];
    return v.endsWith('%') ? [length(v, w), length(v, h)] : Array(2).fill(Math.min(parseFloat(v), w / 2, h / 2));
  });
  return (x, y) => {
    const straight = Math.max(-x, x - w, -y, y - h);
    for (const [i, left, top] of [[0, true, true], [1, false, true], [2, false, false], [3, true, false]]) {
      const [rx, ry] = corner[i], dx = left ? rx - x : x - (w - rx), dy = top ? ry - y : y - (h - ry);
      if (rx > 0 && dx > 0 && dy > 0) {
        const u = dx / rx, v = dy / ry, k = Math.hypot(u, v);
        return k === 0 ? straight : ((k - 1) * k) / Math.hypot(u / rx, v / ry);
      }
    }
    return straight;
  };
}

class Picture {
  constructor(w, h, scale) {
    Object.assign(this, { w, h, scale, pw: Math.round(w * scale), ph: Math.round(h * scale) });
    this.px = new Float32Array(this.pw * this.ph * 4);
  }
  /** Lays `paint` (x, y in points, out: premultiplied colour) over the pixels of a box. */
  over(x0, y0, x1, y1, opacity, paint) {
    const { px, pw, ph } = this, sx = pw / this.w, sy = ph / this.h, c = [0, 0, 0, 0];
    const left = Math.max(0, Math.floor(x0 * sx)), right = Math.min(pw, Math.ceil(x1 * sx));
    for (let j = Math.max(0, Math.floor(y0 * sy)); j < Math.min(ph, Math.ceil(y1 * sy)); j++) {
      for (let i = left, o = (j * pw + left) * 4; i < right; i++, o += 4) {
        paint((i + 0.5) / sx, (j + 0.5) / sy, c);
        if (c[3] === 0) continue;
        const keep = 1 - c[3] * opacity;
        for (let k = 0; k < 4; k++) px[o + k] = px[o + k] * keep + c[k] * opacity;
      }
    }
  }
}

const solid = (s) => { const [r, g, b, a] = colour(s); return (out, much) => { out[0] = r * a * much; out[1] = g * a * much; out[2] = b * a * much; out[3] = a * much; }; };
const dotted = (step, r, scale) => (x, y) => clamp((r - Math.hypot((((x % step) + step) % step) - step / 2, (((y % step) + step) % step) - step / 2)) * scale + 0.5);

function place(n, box) {
  const [bx, by, bw, bh] = box;
  const { top, right, bottom, left } = n.inset === undefined ? n : { top: n.inset, right: n.inset, bottom: n.inset, left: n.inset };
  const w = n.width === undefined ? bw - length(left, bw) - length(right, bw) : length(n.width, bw);
  const h = n.height === undefined ? bh - length(top, bh) - length(bottom, bh) : length(n.height, bh);
  const x = left === undefined ? bw - length(right, bw) - w : length(left, bw);
  const y = top === undefined ? bh - length(bottom, bh) - h : length(top, bh);
  return [bx + x, by + y, w, h];
}

// How much a dune covers, by distance from its middle (0-1): solid to 0.2, then easing out.
const dune = (d) => { const t = clamp((1 - d) / 0.8); return t * t * (3 - 2 * t); };

/** The y of each ripple by x, in its 1440 by 900 box. */
const waves = RIPPLES.map(([wide, much, path]) => {
  const [, x0, y0, rest] = /^M(-?[\d.]+) (-?[\d.]+)(.*)$/.exec(path);
  const at = [];
  let x = +x0, y = +y0;
  for (const q of rest.split('q').slice(1)) {
    const [cx, cy, ex, ey] = q.trim().split(/\s+/).map(Number);
    for (let s = 0; s <= 400; s++) {
      const t = s / 400, k = Math.round((x + 2 * t * (1 - t) * cx + t * t * ex) * 2);
      if (k >= 0 && k <= 2880) at[k] = y + 2 * t * (1 - t) * cy + t * t * ey;
    }
    x += ex; y += ey;
  }
  for (let k = 1; k <= 2880; k++) at[k] ??= at[k - 1];
  return { at, half: wide / 2, much };
});

const inTile = (n) => n.grain || n.image?.startsWith('repeating');

/** The page without its texture. */
function page(design, [w, h], scale) {
  const pic = new Picture(w, h, scale);
  const draw = (n, box, dotsHere) => {
    if (inTile(n)) return;
    const at = n.dots ? box : place(n, box), [x, y, bw, bh] = at, opacity = n.opacity ?? 1;
    if (n.in?.[0]?.dots) {
      // Dots over the whole page are texture; Halftone Pop's patches are part of the picture.
      if (n.inset === 0) return;
      const [c, step, r] = n.in[0].dots, ink = solid(c), much = dotted(step, r, scale);
      pic.over(x, y, x + bw, y + bh, opacity, (px, py, out) => ink(out, much(px - x, py - y)));
      return;
    }
    if (n.color) {
      const ink = solid(n.color), far = edge(bw, bh, n.radius), turn = ((n.rotate ?? 0) * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn);
      const reach = n.rotate ? Math.hypot(bw, bh) / 2 + 1 : 0, cx = x + bw / 2, cy = y + bh / 2;
      const span = n.rotate ? [cx - reach, cy - reach, cx + reach, cy + reach] : [x - 1, y - 1, x + bw + 1, y + bh + 1];
      pic.over(...span, opacity, (px, py, out) => {
        const dx = px - cx, dy = py - cy;
        ink(out, n.inset === 0 ? 1 : clamp(0.5 - far(dx * cos + dy * sin + bw / 2, dy * cos - dx * sin + bh / 2) * scale));
      });
    }
    if (n.image) {
      const far = n.radius && edge(bw, bh, n.radius);
      for (const layer of parts(n.image).reverse()) {
        const g = gradient(layer, bw, bh);
        pic.over(x, y, x + bw, y + bh, opacity, (px, py, out) => {
          g(px - x, py - y, out);
          if (far) { const k = clamp(0.5 - far(px - x, py - y) * scale); for (let c = 0; c < 4; c++) out[c] *= k; }
        });
      }
    }
    if (n.mound) {
      const ink = solid(n.mound);
      pic.over(x, y, x + bw, y + bh, opacity, (px, py, out) => ink(out, dune(Math.hypot((px - x) / bw - 0.5, (py - y) / bh - 0.5) * 2)));
    }
    if (n.ripples) {
      const ink = solid(n.ripples);
      pic.over(x, y, x + bw, y + bh, opacity, (px, py, out) => {
        const vx = Math.round(((px - x) / bw) * 2880), vy = ((py - y) / bh) * 900;
        let clear = 1;
        for (const { at, half, much } of waves) {
          const d = Math.abs(vy - at[vx]) / half;
          if (d < 1) clear *= (1 - much) ** (7 * (1 - d));
        }
        ink(out, 1 - clear);
      });
    }
    for (const c of n.in ?? []) draw(c, at);
  };
  for (const n of design) draw(n, [0, 0, w, h]);
  return pic;
}

/** The texture, or null. Everything in it repeats every 420 points. */
function tile(design, w, h, scale) {
  const pic = new Picture(w, h, scale);
  let any = false;
  const lay = (c, opacity, much) => { any = true; const ink = solid(c); pic.over(0, 0, w, h, opacity, (x, y, out) => ink(out, much(x, y))); };
  for (const n of design) {
    const opacity = n.opacity ?? 1;
    if (n.inset === 0 && n.in?.[0]?.dots) {
      const [c, step, r] = n.in[0].dots;
      if (420 % step) throw new Error(`dots every ${step} do not fit the tile`);
      lay(c, opacity, dotted(step, r, scale));
    } else if (n.grain) {
      // Rows of dots with uneven gaps, so no grid shows.
      const [c, size] = n.grain, rows = 144, dots = [];
      let seed = size * 1000;
      const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      for (let j = 0; j < rows; j++) for (let x = random() * 12; x < 418; x += 5 + random() * 14) dots.push([x, (j + random() * 0.6) * (420 / rows)]);
      const cells = Array.from({ length: 42 * 42 }, () => []);
      for (const [x, y] of dots) for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) cells[((Math.floor(y / 10) + j + 42) % 42) * 42 + ((Math.floor(x / 10) + i + 42) % 42)].push([x, y]);
      const near = (a) => Math.min(a, 420 - a);
      lay(c, opacity, (x, y) => {
        const u = x % 420, v = y % 420;
        let much = 0;
        for (const [dx, dy] of cells[Math.floor(v / 10) * 42 + Math.floor(u / 10)]) much = Math.max(much, clamp((size / 2 - Math.hypot(near(Math.abs(u - dx)), near(Math.abs(v - dy)))) * scale + 0.5));
        return much;
      });
    } else if (inTile(n)) {
      for (const layer of parts(n.image).reverse()) {
        const [head, c, ...rest] = parts(/\((.*)\)$/.exec(layer)[1]);
        const angle = (parseFloat(head) * Math.PI) / 180, period = parseFloat(/([\d.]+)px$/.exec(rest.at(-1))[1]);
        // Whole periods across the tile, so its edges meet.
        const fx = Math.round((Math.sin(angle) / period) * 420) / 420, fy = Math.round((-Math.cos(angle) / period) * 420) / 420;
        const every = 1 / Math.hypot(fx, fy);
        const wide = 1 / scale;
        lay(c.replace(/ 0(px)?( 1px)?$/, ''), opacity, (x, y) => {
          const t = ((((x * fx + y * fy) % 1) + 1) % 1) * every;
          const cover = (from) => Math.max(0, Math.min(t + wide / 2, from + 1) - Math.max(t - wide / 2, from));
          return clamp((cover(0) + cover(every)) / wide);
        });
      }
    }
  }
  return any ? pic : null;
}

// An 8 by 8 ordered dither: as smooth as noise at this strength, and it packs far smaller.
const bayer = (x, y) => { let v = 0; for (let b = 0; b < 3; b++) v |= ((((x ^ y) >> b) & 1) << (5 - 2 * b)) | (((y >> b) & 1) << (4 - 2 * b)); return (v + 0.5) / 64; };
const MASK = Array.from({ length: 64 }, (_, i) => bayer(i & 7, i >> 3));

function save(pic, file, flat) {
  const { px, pw, ph } = pic, out = Buffer.alloc(pw * ph * 4);
  for (let j = 0, o = 0; j < ph; j++) {
    for (let i = 0; i < pw; i++, o += 4) {
      const a = px[o + 3], t = flat ? MASK[((j & 7) << 3) | (i & 7)] : 0.5;
      for (let c = 0; c < 3; c++) out[o + c] = Math.min(255, Math.floor((a > 0 ? px[o + c] / a : 0) + t));
      out[o + 3] = flat ? 255 : Math.round(a * 255);
      if (out[o + 3] === 0) out[o] = out[o + 1] = out[o + 2] = 0;
    }
  }
  const raw = `${file}.pam`;
  writeFileSync(raw, Buffer.concat([Buffer.from(`P7\nWIDTH ${pw}\nHEIGHT ${ph}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), out]));
  return raw;
}

const args = process.argv.slice(2), o = args.indexOf('--out');
const folder = o < 0 ? join(import.meta.dir, '../../app/assets/backgrounds') : args.splice(o, 2)[1];
const tmp = mkdtempSync(join(tmpdir(), 'backgrounds-'));
let total = 0;
for (const name of args.length ? args : Object.keys(DESIGNS)) {
  const design = DESIGNS[name], size = hardEdged.has(name) ? SHARP : SOFT;
  const jobs = [[name, page(design, WIDE, size.wide), true], [`${name}-tall`, page(design, TALL, size.tall), true]];
  for (const [suffix, w, h, scale] of TILES) jobs.push([`${name}-${suffix}`, tile(design, w, h, scale), false]);
  const line = [];
  for (const [file, pic, flat] of jobs) {
    if (!pic) continue;
    const raw = save(pic, join(tmp, file), flat), to = join(folder, `${file}.webp`);
    execFileSync('cwebp', ['-quiet', '-lossless', '-z', '9', raw, '-o', to]);
    rmSync(raw);
    total += statSync(to).size;
    line.push(`${Math.round(statSync(to).size / 1024)}K`);
  }
  console.log(name, line.join(' '));
}
rmSync(tmp, { recursive: true });
console.log(`${(total / 1048576).toFixed(1)} MB`);
