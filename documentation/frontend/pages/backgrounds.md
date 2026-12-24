# Backgrounds

**Status:** ✅ Implemented | 26 backgrounds (18 light, 8 dark), all apps

## Overview
Per-device page background, chosen separately for light and dark mode in Settings; `None` by default.

## Key Details
- **Source:** opensourceui.in background gradients, MIT, Copyright (c) 2026 Bidyut Kundu (github.com/bidyut10/opensourceui). Converted by script, not at build time.
- **`app/app.contract`:** `Backdrop(kind, w, h)` (window size in points): one picture filling the page, plus a seamless texture tile repeated over it at its own size. `Swatches` is the picker, showing `backdropThumb(kind)`; `backdropName`.
- **Files, `app/assets/backgrounds/`** (about 11 MB, lossless WebP):

| File | Shown when | Page or tile, points | Pixels per point |
|---|---|---|---|
| `<kind>.webp` (`backdropPicture`) | window wider than tall | 1600x1000 | 0.9; 2 for hard edges |
| `<kind>-tall.webp` (`backdropTall`) | taller than wide | 440x1256 (iPhone and its bleed) | 1.5; 3 for hard edges |
| `<kind>-tile.webp` (`backdropTile`) | shorter side 600 or more | 840x840 | 2 |
| `<kind>-tile-phone.webp` (`backdropPhoneTile`) | shorter side under 600 | 420x840 | 3 |

- Hard edges: Cherry Petal, Halftone Pop, Sunrise Horizon, Terrazzo (`hardEdged`; `object-fit="cover"`, the rest `fill`). Halftone Pop has no tile. By shape, not `wide`: the iPad app is never `wide`.
- **Designs:** `tools/backgrounds/designs.mjs` (CSS terms). Edit, then `bun tools/backgrounds/render.mjs [name ...]` (needs `cwebp`). Paths in the app must be literal: a computed path is not bundled. Texture spacing must divide 420.
- **No banding:** colours are computed in floating point and rounded once, with ordered dither. Keep files lossless (lossy WebP drops the dither) and soft pictures smaller than the screen (shrinking averages it away).
- **Why pictures:** drawn in the app, their dozens of see-through layers doubled WindowServer CPU while scrolling on macOS (5-6 s per 5 s, against 2-3 s with none). As pictures they cost the same as none.
- **Exact 3 limits:** `radial-gradient` and `repeating-linear-gradient` are refused on macOS, iOS, Android and Linux (checked 2026-12-23 at `337645f630`); web takes them.
- Frosted cards use `backgroundMaterial="thin"` instead of `backdrop-filter`.
- **Swatch thumbnails:** `app/assets/backgrounds/<kind>.png`, 216x156, rendered from the original gradients. Paths must be literal: a computed path is not bundled. A new or changed design needs a new thumbnail.
- **State:** `backdrop` = dark or light choice by `darkNow` (appearance, else `exactViewport().prefersColorScheme`). `app.ts` `loadPrefs` / `saveBackground(scheme, kind)`; store keys `background`, `background-dark`.
- **Placement:** wide: first child of `main`, behind the content and the sidebar; with a background the sidebar is frosted (`backdrop-filter`, translucent fill, `position="relative"`) and `titlebar-left` is clear. Phone: **last** child of each screen (before `header` it removes the native large title), `z-index=-1`, bled -180/-120pt under the bars, grouped list `background-color="transparent"`.
- **Frosted cards:** `app.forma` overrides `-exact-secondary-grouped-background` with a translucent colour (a row's own fill, material or `backdrop-filter` paints over the opaque iOS cell). Tasks home is `inset-grouped`. Wide note, list and template cards use `backdrop-filter` when a background is chosen.
- **Calendar:** month day cells and week day blocks take a translucent fill and soft border when a background is chosen (no `backdrop-filter`: iOS draws it heavy grey).
- **Conversion differences:** blurred blobs are radial fades; small shape blurs dropped; grain opacity ×1.5. Sand Drift was redrawn for Notient (dunes, ripples, grain).

## Fixed Issues
- Bands and blur (2026-12-23): glows were stacks of about 30 flat ellipses (steps of 6-10 levels), saved as lossy WebP at 1600x1000; phones stretched that landscape picture and showed the texture at 1 pixel per point.
