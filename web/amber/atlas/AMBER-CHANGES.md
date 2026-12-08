# Atlas: changes from the mockup's /vineyard-3d/

Source: design/amber-mockup/vineyard-3d/ (mirrored 2026-11-20; identical to Operator B's package). Everything not listed here is the mockup's code as mirrored: layout, sizes, controls, grade profile, terrain elevation line, feature menu, "Ask about this selection".

1. **Always embedded** (`index.html`): header, archive bar and footer never show, also at the atlas's own URL. `noindex`.
2. **Survey, assessor and parcel text removed** (owner rule): References keeps the privacy line and the USGS/layout sources; Model notes keeps the ground-surface and block-records sections (survey, map-alignment and assessor sections and the Napa County parcels link removed); Block register keeps its table (the MRS-3 assessor footnote and the MRS-1 history removed); Grade profile keeps its chart and method note (the residence floor-height survey paragraph removed). In `records.js`: the block histories, the residence survey names/facts, the parcel alignment fact and the estate's survey reference check are removed at source; the creek's county stream-map source fact is removed (`geometry.js`). The "Save image" caption credits USGS 3DEP and Silverado Farming only (Silverado Farming is the estate's farming contractor; owner: keep it).
3. **"Terminal studies" link removed** (pointed to the mockup's `/command/` studies).
4. **Our data wins** (`records.js` tail, `blocks-config.js`): rows and planting year come from our records at block level ("29 (Block 2)", "2006 (Block 2)"); Block 1's planting year shows "Not recorded" until the owner confirms it. Lookups use the atlas record id and our durable block id (B1–B3), never a display label.
5. **Fonts self-hosted** (`amber-atlas.css`, `@font-face` only; the Google Fonts `@import` removed from `field.css` and `atlas-layout.css`). No size changes.
6. **three.js**: the minified builds of the same release (r180) replace the unminified files (`vendor/README.md`); `THREE-LICENSE.txt` kept.

7. **Block wording** (owner, 2026-11-20): three blocks (Block 1, Block 2, Block 3), Block 1 divided into four sub-blocks (MRS-1A to 1D), six planting units in total (estate details, guided-tour intro, block register heading).

8. **Camera keeps its zoom through collapsed sizes** (`field.js` `resize()`, 2026-11-20): the mockup re-fits zoom by the ratio of old to new fit, clamped to 0.25–7. A viewport that briefly collapses (hidden, or near-zero height during a dashboard re-render) drove the fit to near zero, the clamp kept 0.25, and the view stayed zoomed out. Sizes under 200 px are now ignored. `window.__atlasCamera()` exposes the zoom (read-only) for the browser check.

9. **Font step** (owner-approved deviation, 2026-11-21; `amber-atlas.css`, end): details-panel and map-control text +1px, the details panel 340px wide (was 300px) and allowed to run taller so the larger text fits; panel title, map labels and camera unchanged. Revert: `--atlas-text-step: 0px` and the width back. Item 5's "No size changes" now applies to the fonts only.
10. **MRS-3 rootstock** (owner-confirmed 2026-11-21; `records.js`): 110R everywhere it is shown. The mockup's conflict flag ("Rootstock differs: 110R in 2025; 101-14 in 2024.") is removed, so the details panel shows "110R" instead of "Unconfirmed" and the block register drops its "*".

- 2026-11-22: header "AMBER ARCHIVE 02" -> "MARS TELEMETRY"; Save-image caption "MARS ESTATE / AMBER FIELD ATLAS" -> "MARS ESTATE / FIELD ATLAS"; `<title>` "Mars Telemetry" (owner: no user-visible "Amber").
