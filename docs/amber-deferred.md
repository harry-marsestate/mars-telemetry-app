# Amber: deferred features

Owner decision 2026-11-20: Amber matches Operator B's mockup now; these classic
features are not built yet and have no visible UI. Each has a place ready so
adding it is an addition, not a rewrite. The data for all of them is already
computed by the engine (web/amber/engine/engine.js, generated from classic),
which renders hidden; nothing below needs a backend change.

| Feature | Where it goes | Proposed approach |
|---|---|---|
| Insights / anomalies / patterns | New Vineyard section | Re-enable `anom-v` in `AMBER_PANELS` (readings.js) so the engine renders it, capture its rows, render as mockup `.labour`-style list. P3's insights_scope check then covers the panel again. |
| Irrigation, irrigation by block | Reading list or new section | Re-enable `soilmoist` depth chips (engine `state.soilDepth`) and `irrig`, `irrigblk` (operators) in `AMBER_PANELS`; add them to `READINGS` or a "Soil & water" section in the mockup's panel style. |
| Sensor stations | Operator section | Removed from classic on 2026-11-19 (#66); would return from the Picovale battery data if wanted. |
| Block filter | Vineyard heading | The engine keeps `state.vineyard.blocks` (all blocks today). Add a mockup-style details/checkbox control beside the vintage picker; on change set `state.vineyard.blocks` and `renderTabPreserveScroll('vineyard')` (classic's `rerenderVineyardBlocks`). |
| Lot lab history drawer | Vessel dialog | The engine's `ferm` panel (operators); select the vessel's lot (`state.lotSelect.ferm`) and render its series with the mockup chart. |
| "Cellar sensors live" pill in classic | Classic only | Classic shows a constant "Cellar sensors live" pill though there is no cellar source. Left unfixed on purpose (classic is being retired); Amber never shows it. |

| Block elevations in classic | classic `BLOCKS[].elev` (web/index.html: B1 1735, B2 1665, B3 1620) | Classic stays byte-identical until retired; the DB migration for `blocks.elev_ft` is prepared separately (Part C, not applied). Change classic's config only when classic is retired, or drop it with classic. |
