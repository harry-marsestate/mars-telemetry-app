# Amber feature content (owner review)

Everything here was approved by the owner on 2026-11-21 (docs/amber-review-sheet.md); items once marked UNVERIFIED are marked **APPROVED 2026-11-21**. The values and
texts live in one data file, `web/amber/content.js`; reading explanations that
already exist in classic are used from classic at run time (with classic's live
thresholds) and are listed here for reference only.

## B1 Optimal-range bands

| Reading | Band | Label | Source | Status |
|---|---|---|---|---|
| Growing degree days | 3,050 – 3,650 °F·d | Harvest window | classic `HARVEST_BAND` | in classic |
| VPD | 0.16 – `vpd_high` (3.1 kPa today) | Productive band | classic VPD panel | in classic |
| Soil moisture (estate model layer only, 2022–2026) | `soil_below_refill` (13.8) – 29 %VWC | Target band | classic soil panel; no band on the on-site probe view (as classic) | in classic |
| Air temperature | 50 – `air_temp_high` (92) °F | Growing range | classic text: "Below the 50°F growing threshold the vine is essentially dormant"; "above roughly 92°F photosynthesis slows" | **APPROVED 2026-11-21** |
| Humidity | up to `humidity_high` (88) % | Below mildew pressure (legend: "Below mildew pressure up to 88") | classic tile: above 88 % = "mildew pressure" | **APPROVED 2026-11-21** |
| Diurnal range | from `dtr_low` (21) °F up | Good acid retention (legend: "Good acid retention 21 or more") | classic tile: ≥ 21 °F = "good acid retention" | **APPROVED 2026-11-21** |
| Wind speed | up to 22 mph | Below spray-drift risk (legend: "Below spray-drift risk up to 22") | classic text: "Sustained wind above about 22 mph creates spray drift risk" | **APPROVED 2026-11-21** |
| Soil temperature, Precipitation, Reference ET, Solar & UV | none | | no range in the repo or the mockup | no band |

## B2 Reading explanations

All 11 readings use classic's panel text (`PANELS[].info`), unchanged. One draft:

- **Soil moisture, on-site probes by depth** (classic's text describes the 0–7 cm model layer, which does not fit this view) — **APPROVED 2026-11-21**:
  "Percent of soil volume held as water (%VWC), measured by on-site probes at several depths in each block. Shallow readings respond quickly to rain and irrigation; deeper readings show the reserve in the root zone."

## B3 Stage explanations (general viticulture, no estate-specific facts) — all **APPROVED 2026-11-21**

Shown only as one line under the season timeline for the current stage. The per-stage info icons were removed (owner, 2026-11-20: too messy).

- **Dormancy:** After leaf fall the vine rests through the cool months, storing carbohydrates in its wood and roots. Pruning takes place in this period.
- **Budburst:** As soils warm in spring, buds swell and open and the first green shoots appear. Young shoots are sensitive to frost.
- **Growth:** Shoots and leaves grow rapidly. Canopy work such as shoot thinning and positioning shapes the vine for the season.
- **Flowering:** The vine flowers and the fertilised flowers set as small green berries. Weather at this stage affects how many berries set.
- **Veraison:** Berries soften and change colour as they begin to ripen, accumulating sugar while acidity falls.
- **Harvest:** Fruit is picked when sugar, acidity and flavour reach the balance the winemaker wants.
