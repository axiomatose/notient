# Backgrounds

**Status:** ✅ Implemented | 26 backgrounds (18 light, 8 dark); Mac and iPhone

## Overview
Per-device page background, chosen separately for light and dark mode in Settings; `None` by default.

## Key Details
- **Source:** opensourceui.in background gradients, MIT, Copyright (c) 2026 Bidyut Kundu (github.com/bidyut10/opensourceui). Converted by script, not at build time.
- **`app/app.contract`:** `Backdrop(kind, uid)` draws one design to fill its parent; `Dots` tiles a dot with an SVG `pattern`; `Swatches` is the picker (`background-<light|dark>-<kind>`); `backdropName`.
- **State:** `backdrop` = dark or light choice by `darkNow` (appearance, else `exactViewport().prefersColorScheme`). `app.ts` `loadPrefs` / `saveBackground(scheme, kind)`; store keys `background`, `background-dark`.
- **Placement:** wide: first child of `main`, behind the content and the sidebar; with a background the sidebar is frosted (`backdrop-filter`, translucent fill, `position="relative"`) and `titlebar-left` is clear. Phone: **last** child of each screen (before `header` it removes the native large title), `z-index=-1`, bled -180/-120pt under the bars, grouped list `background-color="transparent"`.
- **Frosted cards:** `app.forma` overrides `-exact-secondary-grouped-background` with a translucent colour (a row's own fill, material or `backdrop-filter` paints over the opaque iOS cell). Tasks home is `inset-grouped`. Wide note, list and template cards use `backdrop-filter` when a background is chosen.
- **Calendar:** month day cells and week day blocks take a translucent fill and soft border when a background is chosen (no `backdrop-filter`: iOS draws it heavy grey).
- **Conversion differences:** blurred blobs are radial fades; small shape blurs dropped; grain opacity ×1.5. Exact limits: 4 `background-image` layers per box, no `background-size`.
