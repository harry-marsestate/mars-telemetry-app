# Amber Archive UI: mapping (scope of 2026-11-20, "exactly the mockup")

Amber looks exactly like Operator B's mockup (design/amber-mockup/, reference
screenshots in design/amber-mockup-screens/), with real data in place of the
mockup's hard-coded data. Classic (`web/index.html`) is untouched and stays the
default until the owner says go (docs/UI-SWITCH.md). Features classic has and
the mockup lacks are deferred: docs/amber-deferred.md.

## How it is built

- **Look:** the mockup's markup (ported template strings) and its six
  stylesheets byte-for-byte (`web/amber/css/`, only the Google Fonts `@import`
  replaced by the same fonts self-hosted). `css/real.css` adds only what the
  mockup lacks (placeholder states, the engine's chat/auth elements dressed in
  the mockup's existing styles, admin screens).
- **Data, auth, chat:** the engine, generated from classic by
  `scripts/amber-sync-engine.mjs` (7 named patches, `web/amber/engine/PATCHES.md`),
  renders classic's panels into a hidden host (`#amb-engine`) with every data
  rule. `web/amber/capture.js` records what it draws (series, statuses,
  coverage notes, source labels, tiles, labour bars); the mockup's renderers
  read only that. So values are classic's by construction; scripts/amber-values.mjs
  checks it.
- Panels the mockup does not have are not run (`AMBER_PANELS`, readings.js).

## Vineyard

| Mockup | Real data |
|---|---|
| Vintage picker (VINTAGES / COMPARE) | `VINTAGES` from the vintage rule (current never hard-coded); classic's selection rule (sorted, primary = latest, compare cap 4, period offsets reset). Picker note = the engine's climate source label (role-aware) instead of "Simulated climate data". |
| Growing season panel | Follows the selected vintage (latest when comparing); both roles. Operator B's stage names (Dormancy, Budburst, Growth, Flowering, Veraison, Harvest) on our stage calendar's dates (`VINEYARD_STAGES`, Pacific). Current vintage: NOW stage and countdown "TO TYPICAL HARVEST · 01 OCT" or "TO ESTIMATED HARVEST · ESTIMATE" (GDD method below). Finished vintage: the mockup's "Cycle complete / VINTAGE COMPLETE" state. |
| 01 / Field atlas preview + Explore atlas | `web/amber/atlas/` (mockup's atlas; changes in its AMBER-CHANGES.md), loaded after the dashboard's data. |
| 02 / Climate signals: six tiles | LIVE (the current vintage alone): classic's overview tiles (`formatVineyardTiles`), the latest reading (NOW); "–" with the reason when gated. A finished vintage alone, or several vintages: each selected vintage's whole-vintage figure (see "Summary tiles" below). LIVE badge only when the newest real reading is under 3 h old, else DELAYED. |
| Reading dropdown (12 readings) | Registry `READINGS` (readings.js) → the engine panel at its default estate-wide level: airtemp, gdd, soilmoist, soiltemp, rh, vpd, dtr, precip, et0, wind, solar, and pmi (Powdery Mildew Index, 2026-12-05: Amber-only engine panel, patch `pmi-reading`, ranges 30D/1Y; daily DMI bars on 30D with one vintage, DMI in the tooltip, hollow markers on days outside the model's table; docs/POWDERY-MILDEW-INDEX.md). Placeholder / empty-view states as classic. |
| 1D / 5D / 30D / 1Y | Sets `state.range[id]` and re-renders that engine panel; buttons a panel does not offer are disabled (wind has a fixed window). |
| Chart | The mockup's chart (geometry, axes, hover, keyboard, vintage colours) fed with the engine's series; gaps stay gaps. No source, station, depth or coverage text on any metric (owner, 2026-11-20); units stay on axes and values. |
| Explain this reading | Opens Ask Mars and sends classic's "Ask about this" question once, through the same path as SEND. |
| 03 / Labour by operation | Hours: classic's hours data (customers via `labour_hours`, operators via `labour_actuals_by_category`). Cost (operators, HOURS/COST): total cost per operation from `labour_actuals_by_category`, the source of classic's cost table (2022–2024 labour only, no expenses on file). No badge; an empty vintage shows classic's sentence quietly. |
| 2025 smoke-taint notice | Classic's rule (customers; dismissible; returns on re-selection), as one small notice. |
| Section numbers | From the visible order. |

### Harvest estimate (unchanged definition)

Current vintage's cumulative calibrated GDD to date, projected with the mean
daily accrual by day of season over completed calibrated vintages
(2022–2026), to `HARVEST_BAND[0]` (3,050 GDD). Shown only after the season
starts with ≥30 in-season days; otherwise "Typical harvest: Oct 1".
Browser-only, lazy (web/amber/harvest.js, tests/amber-ui.test.mjs).

## Winery (operators; customers keep classic's "Winery data coming soon" text)

| Mockup | Real data |
|---|---|
| Snapshot / source caption | `innovint_sync_status` date; source = the engine's winery note (operators see the vendor as in classic). |
| Cellar totals, register, grid/list, filters, search, vessel dialog | Real `vessels` (classic's `fetchVessels`), active vessels as classic; "To review" = capacity flags + volume over capacity + unresolved lots (vessels.js). |
| Harvest | Classic's `harvest_receipts_current` query and block rule; vintages without receipts show the mockup's empty panel with classic's text. |
| Environment | Cellar temperature/humidity: "–" and "Cellar sensors not installed yet" (no simulated numbers). |

## Ask Mars

The mockup's conversation layout with the real streaming chat (same edge
function, role-aware tools, suggestions by role, New conversation, retry,
feedback). SEND becomes STOP while an answer streams (aborts the request;
engine patches chat-stop-*). Floating window / side panel deferred.

## Account and auth

Account menu (mockup): Profile (real name, membership, email), Create/Change
password (shown when classic shows it), User management (admins only),
Sign out. Sign-in, create account, reset password, mailing list (six-box
code), pending, finish profile, set password, signed out: the mockup's
access screen with classic's flows and calls (reset uses the mockup's form
instead of classic's window.prompt, same `resetPasswordForEmail` call).
Startup console: fresh sign-in only, ~2 s, skippable, true lines only.

## Mockup content not shown (no real source)

Sample tile numbers and curves, "299 days / 15 SEP 2027 · ESTIMATE",
"SAMPLE TOTALS" and labour samples, "Simulated climate data",
winery-data.js (snapshot 14 NOV 2026, vessels, harvests), environment-charts.js,
scripted chat replies and prompts, "SCRIPTED PREVIEW", "LOCAL PREVIEW ·
SIGN-IN NOT CONNECTED", "Preview startup", the startup log's claims, the
command/ studies, the source library dialog.

## Empty states with several vintages

The rule (2026-11-21), for every vintage-aware panel (Readings on the dashboard
and EXPAND, labour hours and cost, summaries):

- With several vintages selected, a panel shows every selected vintage that has
  data, and is empty only when NONE of them has data.
- A selected vintage with no data is left out of that panel's series and
  totals and named in a quiet legend note ("2027: no data yet" for the current
  vintage, "2022: data not available" for a past one). It is never zero-filled
  or estimated; "–" appears only where a single value is missing (e.g. that
  vintage's figure in the labour summary strip, never counted as 0).
- A vintage with data but no reading inside the window shown is also noted,
  not drawn flat ("no reading in this view").
- Soil moisture comparisons (owner decision 2026-11-21): the estate 0-7 cm
  series ended at the Nov 13, 2026 source cutover. A vintage with on-site
  probes (2027 on) draws its live probe average at the selected depth (8 in
  by default), over the viewer's own blocks, labelled "2027 · probes 8 in";
  the others are labelled "2026 · 0–7 cm model". They are different
  measurements (probes read about 57 %VWC at 8 in, the model about 20), so
  the legend names each and the 0-7 cm target band is hidden while a probe
  line is shown (patch `soil-compare-probe-line`).
- One vintage selected: unchanged; an empty vintage shows the existing placeholder.
- Comparing with the current vintage selected: the shared axis (1D/5D/30D) ends
  at the current vintage's latest reading, mapped to the same calendar date in
  each vintage. Finished vintages compared alone keep Oct 31; 1Y keeps the full
  vintage year (Nov 1 - Oct 31, Pacific).

Where: engine patches `multi-vintage-panel-vintages` / `multi-vintage-panel-run`
(which vintages have data, by classic's own gates; the rest reported as
`missing`), `compare-bars-no-zero-fill`, `compare-axis-current-vintage`, `soil-compare-probe-line`;
`web/amber/vintages.js` (`missingNote`, `readingView`, `labour`). Checked by
`node scripts/amber-browser-check.mjs --only multivintage` (every Reading and
labour, each vintage alone, every pair and the largest selection, against
`domain_reality` / `labour_hours`, as operator, customer and Block 2 customer;
`scripts/amber-multi-vintage.mjs`).

## Live soil moisture, block scope and stale tabs (2026-11-22)

- **Drawn, not just modelled.** The checks above read the model; a 2027 soil
  chart could still be blank on screen. `soilLiveCheck`
  (`scripts/amber-multi-vintage.mjs`) reads the rendered page: the Climate
  signals chart, the SOIL MOISTURE tile and the EXPAND card, for 2027 alone
  and with each other vintage, at 1D/5D/30D/1Y. Whenever the database holds
  probe rows for the user's blocks, the current vintage must draw a line (or a
  dot for a lone reading), never a "no data" state. It runs in a fresh browser
  and after a reload (a returning user), at desktop and phone width:
  `node scripts/amber-browser-check.mjs --only soillive`. Legend entries carry
  `data-series-key`, matching the `data-series` of what they draw.
- **Block scope.** Probe series are built only for the viewer's own blocks
  (`accessible_blocks()`, the list RLS uses; `web/amber/soil.js`). A Block 2
  customer's charts and legend never name Block 1 or 3; previously they listed
  them with "–". Both checks fail if a customer's legend, series label or
  Vineyard page text names a block outside their scope (`scopeLeak`).
- **No blocks.** Live soil moisture is per block. An account with no block
  reads "Soil moisture is measured by probes in each block. No block is
  assigned to this account yet…" instead of "Data not available for this
  vintage." (In a comparison: "2027: no block readings for this account".)
  Since migration `20261125120000`, every customer gets every block at sign-up
  (docs/SECURITY.md, "Customer block access at sign-up").
- **Stale tabs.** Every Amber file is served `max-age=0, must-revalidate`, so a
  reload always gets the deployed code. A tab left open, though, keeps the code
  it loaded, and the 5-minute data refresh makes it look live.
  `web/amber/update-check.js` compares the ETags of the page's Amber files
  (HEAD, no-store) when the tab comes back into view and every 30 minutes. After
  a deploy it shows "Mars Telemetry has been updated. Reload". It never reloads
  by itself. P3 `frontend.amber.assets` fails if any Amber file could be reused
  without revalidation (`scripts/cache-policy.mjs`). Customer-visible; the owner
  may veto it. It never shows on the sign-in screen (it is removed if the
  sign-in screen returns) or on a hidden tab. It never reloads by itself:
  only its Reload button reloads (unit-tested).
- **Tab title.** Every page and state reads exactly "Mars Telemetry": the
  `<title>` of `web/amber/index.html` and `atlas/index.html`, and
  `app.js` on every page switch. The engine sets no title. Checked by P3
  `frontend.amber.load` (signed out) and `amber-browser-check.mjs` (signed in,
  every page).

## 1Y: every month is a month (2026-11-22)

- On 1Y, every bucket shows its month's aggregate, the same one every other month uses: the mean, or the total for precipitation. That includes the newest month and a still-running current month.
- The engine's `withLatest()` used to overwrite the newest bucket with the latest single reading on every range. Solar 2026 Oct therefore read 0 (a night-time reading), 2026 Oct air temperature read 40.6 °F instead of 59.9, and so on.
- 1D/5D/30D keep the latest-reading rule. On every range the latest reading is also drawn as the end marker (see "Latest reading on every timescale").
- The probe depth charts (`soil_moisture_<d>in`) now use the vintage's calendar months on 1Y like every other climate reading. They were on a rolling 12 × 30-day window, whose newest bucket was labelled "Oct" while holding November readings.
- The current vintage's running month says "month to date" in its tooltip.
- Where:
  - Engine patches `1y-newest-bucket-mean` (+ `-keep`, `-series`, `-derived`, `-blocks`) and `1y-probe-calendar-months`.
  - `web/amber/vintages.js` `monthToDate`, `charts.js` tooltip.
- Checked by `yearBucketCheck` (`scripts/amber-multi-vintage.mjs`, part of `--only multivintage`, or alone with `--only yearbuckets`).
  - Every drawn 1Y bucket of every stored-series reading is compared with one `series_bucketed` bucket of exactly that month.
  - Per-block lines use the mean of the blocks' month means.
  - The newest drawn day of a derived reading (GDD, DTR, VPD, ET0, daily rows) is compared with its `daily_derived` row.
  - The current running month may differ by readings that arrive between the draw and the check (at most 0.5 %).

## Latest reading on every timescale (2026-11-22)

Owner rule: the latest point on any timescale equals the latest data available.
- One vintage, every range (1D, 5D, 30D, 1Y): three places show the latest stored reading (value and time), and they must be equal:
  - the panel's latest chip (the headline);
  - the chart's **end marker**, a ring at the right end of the line (`.amb-latest`, with `data-latest-v` / `data-latest-t`);
  - the lead line of the newest point's tooltip: "Latest · 22 Nov 08:27 · 38.1 °F" ("Latest hour · …" for precipitation).
- For the current vintage that is the newest reading. For a finished vintage it is the last reading inside that vintage's window.
- 1D/5D/30D: the newest point already is the latest reading, so the ring sits on the line's end.
- 1Y: the line keeps each month's aggregate, the running month included ("month to date"). The ring shows the reading itself, on the newest month, and is never written into the month's bucket.
- Precipitation (a flux): the newest bar keeps its bucket total and the ring shows the latest hourly reading, as on 1Y.
- The tooltip of a point whose value is an aggregate (1Y month, flux total) shows the bucket's label under the lead line.
- Comparison mode (several vintages) is unchanged: no ring.
- The per-block probe soil view has no ring: its lines are blocks at depths, while the chip averages the selected depth.
- Where: `web/amber/charts.js` (`latestOf`, the ring in `plotHtml`, the tooltip lead in `bindPlot`) and `vintages.js` `seriesFor`. The reading is the engine's `pts.latest` (`withLatest`), the same one the chip reads. The engine is unchanged.
- Checked by P3 `frontend.latest.consistent` (see SECURITY.md). It reads the rendered ring and tooltip through `__amberView.endMarkers(id)`.

## Axis labels never overlap or repeat (2026-11-22)

- Before: x labels sat at fixed fractions of the series (0, ¼, ½, ¾, 1; phone 0, ½, 1). With few points, several fractions landed on the same point, so 2027 on 1Y (one month) printed "Nov Nov Nov" on top of itself.
- `charts.js` `xTicks`:
  - one label per point, so a one-point series gets a single label;
  - labels are thinned left to right so neighbours keep an 8-unit gap at the chart's width;
  - no label repeats the text before it;
  - the first label is always kept, and the last whenever it fits.
- `yTicks`: grid labels get up to 3 more decimals when neighbours would otherwise print the same text. Any repeat left unprinted keeps its grid line.
- The same code draws the dashboard chart, the per-depth soil charts and EXPAND.
- Checked on the rendered page by `scripts/amber-chart-labels.mjs`:
  - It measures every chart's label bounding boxes (x axis: labels sharing a `y`; y axis: labels sharing an `x`).
  - It fails if two overlap or two neighbours have the same text.
  - Where it runs:
    - `amber-browser-check.mjs`, group `multivintage` (or `--only labels` alone). Desktop: every vintage alone, the current pair, and the largest selection. Phone: the current vintage, the previous one, and both. Every reading and range, EXPAND, and the Atlas.
    - P3 `frontend.amber.chart_labels` (operator; dashboard chart, current vintage alone and with the previous one, every reading and range).

## No "Amber" on the page (2026-11-22)

User-visible "Amber" text was removed:
- The Atlas header "AMBER ARCHIVE 02" now reads "MARS TELEMETRY".
- The Atlas "Save image" caption is now "MARS ESTATE / FIELD ATLAS".
- The page description is now "Mars Estate telemetry".

Internal names (file names, CSS variables, `data-ui="amber"`, console messages, comments) are unchanged. Checked by the signed-in browser check (rendered text, alt, aria-label, title and description on every page, the embedded and full-page Atlas, and the image caption's code) and by P3 `frontend.amber.load` (signed-out page and Atlas HTML).

## P3 contract

Amber publishes `window.__amberContract` (tab selector, shell selector,
panels); `scripts/p3-frontend.mjs --dashboard <origin>/amber/` uses it. The
hidden engine keeps `window.__panelData` / `__overviewData` with statuses
ok / placeholder / empty_view for the panels Amber shows.

## Pages stay mounted

Vineyard, Winery, Ask Mars and the atlas are each rendered once per sign-in and
shown/hidden; switching pages makes no data requests and redraws nothing.
Data is refetched only by the engine's rules: vintage or range change,
sign-in, its 5-minute soil refresh and realtime inserts.

## Ask Mars suggestions

Four, in the mockup's 2×2 start grid, the same for customers and operators
(`START_SUGGESTIONS` in `web/amber/app.js`), hidden once the conversation has a
question. The operator model picker stays. Each was sent once to the real chat
as a customer and as an operator:

| Slot | Question | Result |
|---|---|---|
| 1 | Summarize the vineyard blocks (mockup) | used |
| 2 | How much rain has fallen this vintage? (owner's replacement for "Which residence is higher?", which the chat could not answer) | used: real total (6.12, 1–21 Nov 2026, matching the dashboard), no vendor name; both answers noted the tool gave no unit (2026-11-21) |
| 3 | Explain the soil moisture reading (mockup) | used |
| 4 | What does the winery show? (mockup) | used (owner, 2026-11-21): the customer answer was fine; operators may see the winery system's name, as in classic |

## Added 2026-11-20 (part A/B)

- Soil moisture: %VWC (vendor-confirmed); one line per block and depth on single-vintage views with on-site probes (block hue + line style, depth = brightness); comparing vintages shows the engine's one estate line per vintage in vintage colours.
- Labour: summary strip in the climate tiles' format (operators: crew hours, labour, expense, total, blended rate; customers: crew hours), from classic's labour source.
- Ask Mars: no intro article; one row of four suggestions, hidden once the conversation has a message; the log scrolls and follows the newest answer.
- Bands, info icons, stage explanations: web/amber/content.js (docs/amber-feature-content.md).
- Period shifting ‹ › LATEST on 1D/5D/30D (one period per step, engine offset and limits; 1Y is the fixed vintage year).
- Wind: current direction (compass + degrees) on the wind reading; per-point direction on hover (see "Wind direction compass").
- Side panel: Explain this reading opens the engine's chat window as a side panel, sharing the one conversation with Ask Mars.
- EXPAND: all 11 readings on one page (overlay), from the series already loaded.

## Changed 2026-11-20 (follow-up batch)

- Ask Mars start: the mockup's own start article (MARS eyebrow, "Ask Mars", 2×2 suggestion cards with ↗, divider), with the four real role-aware suggestions; hidden once the conversation has a message. Operators' model picker sits quietly top-left. Side panel unchanged.
- Winery: Cellar conditions is a "coming soon" state for every role (operators: Environment tab; customers: under the Winery coming-soon). No numbers, no vendor.
- Season timeline: no per-stage info icons; the current stage's one-line explanation stays.
- Soil moisture (single vintage with probes): one small chart per depth, shared time axis and %VWC scale, the three blocks as lines (block hue + line style). Comparing vintages: one estate line per vintage, as before.
- EXPAND: classic's vineyard layout (Climate: air temperature, GDD s6; diurnal range, humidity, wind s4; solar s12. Soil & water: soil moisture s8 with its depth charts in a grid; soil temperature, VPD, reference ET, precipitation s4). Each chart has 1D/5D/30D/1Y and ‹ › LATEST on the dashboard's state (`setRange`/`shiftPeriod`), the vintage picker sits at the top, info icons stay. Shared plot code: `web/amber/charts.js`; layout and control state: `web/amber/expand-layout.js`.
- Atlas: `resize()` ignores collapsed sizes (< 200 px), so the camera never clamps to its widest zoom (atlas/AMBER-CHANGES.md, 8).

## Changed 2026-11-21 (polish)

- Cellar conditions text: "Cellar temperature and humidity monitoring are coming soon." (every role).
- EXPAND soil moisture: until the per-depth series load, the single soil chart is drawn at the card's full width (it was drawn at one depth column's width and stretched, which scaled its text about 3×); the depth charts then use the column width. Same text sizes as every other EXPAND chart.
- EXPAND "← DASHBOARD": the atlas page's `.back-dashboard` button, on the vintage box's row (same top, bottom and baseline), right edge at the content edge.
- Ask Mars: one centred column, the mockup's chat page (1100px message column centred in main; padding clamp(24px, 5vw, 90px), 20px at phone width): header, suggestions, conversation, input bar content and footer line all in it (the bars keep their full-width line and background).

### Font step: owner-approved deviation from the mockup (2026-11-21)

Small text is 1px (0.75pt) larger than the mockup; large values, headings,
page titles, section labels and units are unchanged. One setting each:
`--amb-text-step` (the FONT STEP block at the end of `web/amber/css/real.css`)
and `--atlas-text-step` (end of `web/amber/atlas/amber-atlas.css`, which also
widens the expanded atlas's details panel from 300px to 340px and lets it run
taller). The mirrored mockup CSS files are untouched. Revert: set both steps
to 0px (and the panel width back), or delete the two blocks.

| Text (1440 wide) | Mockup px (pt) | Now px (pt) |
|---|---|---|
| Body text (base; chat messages) | 12 (9) | 13 (9.75) |
| Body text (panel paragraphs, stage note) | 11 (8.25) | 12 (9) |
| Axis and tick labels | 10 (7.5) | 11 (8.25) |
| Chart legends | 10 (7.5) | 11 (8.25) |
| Tile labels / tile year line / tile notes | 8 / 9 / 9 (6 / 6.75 / 6.75) | 9 / 10 / 10 (6.75 / 7.5 / 7.5) |
| Season stage names / months | 10 / 7 (7.5 / 5.25) | 11 / 8 (8.25 / 6) |
| Chart tooltip date and values / unit; info tooltip | 10 / 9; 11 (7.5 / 6.75; 8.25) | 11 / 10; 12 (8.25 / 7.5; 9) |
| Atlas panel labels / values / note text | 8 / 10 / 10 (6 / 7.5 / 7.5) | 9 / 11 / 11 (6.75 / 8.25 / 8.25) |
| Atlas controls (presets, camera, layers, hints) | 9 / 8 / 9 / 8 | 10 / 9 / 10 / 9 |
| Unchanged: tile units 10, tile values 38.9, section labels 10, stage title 34, page title 44.6, atlas title 23 | | |

### Label step (owner, 2026-11-21, second request)

Timeline labels, metric labels, timescale options and period indicators about
1pt (1.33px) larger again, capped at the section headers above them
(`--amb-label-step` and `--amb-label-cap` in the FONT STEP block of
`web/amber/css/real.css`; revert: step 0px).

| Text (1440 wide) | Was | Now |
|---|---|---|
| Season stage names / months | 11 / 8 | 12.33 / 9.33 |
| Metric (tile) labels, e.g. AIR TEMPERATURE, EXPENSE COST | 9 | 10 (= section headers) |
| Timescale options (1D/5D/30D/1Y, ‹ › LATEST, HOURS/COST) | 9 | 10 |
| Period indicator ("16 Nov – 21 Nov 2026") | 9 | 10 |
| EXPAND card controls and period | 8 / 9 | 9 / 9 (= card headers) |
| Phones (≤520px): labels capped at the 9px section headers | | |

User management (Accounts, API keys): one spacing rhythm (16px inside rows and
the keys toolbar, 12px between rows, 16px between fields, 8px label to field);
secondary lines in key rows on their own muted line.

### Auth emails

`scripts/amber-email-templates.mjs` writes the Amber versions of the three
Supabase auth emails to `supabase/templates/amber/` (dark Amber palette by
default; same subjects, wording, links, code and expiry) and applies them with
`--apply` (rollback copy saved first).

## Wind direction compass (2026-11-22)

Owner report: "Wind speed and direction" showed no compass or arrow.

Root cause:
- Amber never drew the engine's compass (`renderWind` draws a 120 px compass in the hidden engine panel). Amber showed direction only as a legend caption (B5, #78): a 12 px arrow. That arrow rendered huge because the mockup's `#climate-chart svg { width: 100%; height: 160px }` outranked `.amb-wind svg`.
- #91 (the same commit as the "Wind speed and direction" rename) shrank the arrow to 11 px. It did not remove it.
- The caption showed the arrow only when the newest reading was not calm. The on-site vane (Picovale 1065, real since the 2026-11-13 cutover) reports 0 mph for about half of its readings, including every reading on the morning of 2026-11-22. So the caption read "CALM", with no arrow.
- The caption was also left out entirely when comparing vintages.
- The EXPAND wind card's headline and the Climate Signals tiles never carried direction.
- Wind for 2022–2026 is simulated (`weather_station`, not a real source), so those vintages show no wind panel.

What it is now (web/amber/wind.js, vintages.js, expand.js; CSS in real.css):
- **The compass:** a ring with N/E/S/W ticks (N in the accent colour) and ONE needle at the bearing the wind blows FROM. This is the engine's `renderWind` convention. The Atlas has no wind display. The compass is followed by "FROM NW · 315°". Colours come from the stylesheet tokens only (`--amber`, `--muted`). Strokes stay 1 px (`vector-effect: non-scaling-stroke`).
- **Where it appears:**
  - Dashboard: in the wind chart's legend line, 16 px.
  - EXPAND: on the wind card's headline line, right-aligned, 22 px (about the headline's text height). The card keeps its row height.
- **What it follows:** the reading the headline shows, for the newest selected vintage (also when comparing; the year is shown then).
  - One vintage, latest window: the latest stored reading (the chart's end ring). The direction is the `wind_dir` reading at that instant.
  - An earlier window, or comparing: the headline is the newest bucket. The compass shows that bucket's circular mean.
- **No direction:** "–" and an empty ring, with no needle, when:
  - the reading is calm (0 mph; the vane rests at 45° when still, so that bearing means nothing). "CALM" is shown with it.
  - the vintage's wind is not from a real source (the engine's `isRealClimateVintage`). Amber waits for the engine's real-source registry before deciding. `latest_reading` / `series_bucketed` would otherwise fall back to the simulated rows.
- **Tooltip:** every range shows "FROM SW · 233°" for the hovered bucket. This is the circular mean (unit vectors) of the bucket's raw readings, with calm and unpaired readings left out, never an average of degrees.
  - Raw rows come from `sensor_readings`, read as the user (estate rows; `wind_dir` / `wind_speed` are `min_role = all`; RLS unchanged).
  - They are read on first hover: the whole window on 1D/5D/30D, the hovered month on 1Y. Reads are paged at 1,000 rows.
- **Chart direction arrows:** none along the line (Amber never had them). They are not added.
- **EXPAND headlines** (every card) now show the latest stored reading where the chart marks it (the end ring). Before, they showed the newest bucket's aggregate, which broke the latest-reading rule on 1Y and 5D. Comparing or earlier windows keep the newest point.

Checks:
- `node scripts/amber-browser-check.mjs --only wind [--wind-users operator]` (scripts/amber-wind.mjs) covers:
  - operator, customer and Block 2 customer;
  - 1440, 390 and 2560 wide;
  - the current vintage alone, with the previous one, and the newest vintage without real wind;
  - 1D/5D/30D/1Y, plus one 5D period back.

  Each case checks against raw `sensor_readings` rows, read independently:
  - the needle's rotation;
  - the text, or "–" with no needle;
  - the compass within its allowance;
  - the compass on the headline's line without overlap;
  - the EXPAND card as tall as its row neighbours;
  - no wind element past the viewport or the card;
  - the tooltip's direction at two buckets (desktop).
- P3 `frontend.amber.wind_compass` runs the same cheaply for every user: the shown range only, dashboard and EXPAND, no tooltips.
- Known, not wind: on a 390 px phone the page is 16 px wider than the screen (52 px when comparing: the tile row), and every EXPAND card's 1D period controls overflow by 3 px. Both are the same on production before this change.

## Operator B's QA notes (2026-11-23), fixed 2026-11-24
Every role (operator, admin, customer) sees the same screens; nothing about who sees what changed.
1. **View climate signals / View comparison** (under the vintage picker) opens the expanded Climate Signals view, as EXPAND ↗ does. The expanded view's own picker has no such link (it is that view). Regression check: P3 `frontend.amber.climate_controls`.
2. **Expanded view, every card, every vintage** (owner, 2026-11-24, extending Operator B's item 2 from Solar & UV and Soil & Water): plain chart legend only (line sample + label). No value rows ("Block 1 · 8 in 41.9 %VWC", "NOW 51.1 °F", "2026 43.5 °F"). The wind card's compass (latest direction) sits in its legend, as on the dashboard chart. The dashboard's six overview tiles and the labour summary are tiles, not chart legends, and stay.
10. **Vintage picker label** (dashboard and expanded view, 2026-11-24): follows the selection at once, while the dropdown is open and after it closes (`syncSelector`). It used to keep the old label until some later refresh happened to find the dropdown closed.
3. **"NOW" sample** (climate tiles, expanded-view headlines: live readings only): the chart's latest-reading marker in miniature (`nowSwatch`, a dot in a ring), never a line. A vintage label (2027) keeps its line. The labour summary never says NOW (no live labour reading): each row is its vintage with the vintage's line, in every mode (owner, 2026-11-24).
4. **30D comparison with the current vintage**: the shared window never starts before Nov 1 (engine patch `compare-30d-vintage-start`). In the current vintage's first month it is Nov 1 – 30: closed vintages span the whole window, and the current one draws up to its latest reading. 1D/5D/1Y, single vintages and windows after Dec 1 are unchanged.
5. **Headers**: the expanded view reads "ALL READINGS" over "Climate Signals" (once). The season header has no status tag after the stage line ("COMPLETE" on 2022–2026, "NOW" on the current vintage; owner: both removed).
6. **Clear-sky line** shows as "Clear-sky potential" (display name only; the engine series is still "Clear-sky expected", the line is unchanged), with one plain line under the solar legend and in the solar "i" text: the most sunlight the site could receive with no clouds; the gap to the Solar line is sunlight lost to cloud, haze or smoke.
7. **Dashboard range** is one choice for the visit (page state, never stored), 5D by default, kept while switching Readings. Classic's per-reading defaults (30D, 1Y) no longer apply on the dashboard. Each expanded-view card keeps its own controls.
8. **2025 Pickett Fire note**: "We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire." Text from `public.vintage_production_notes` (web/amber/production-notes.js; built-in fallback `HARVEST_GAP_NOTES` in content.js if the read fails or has no row, so it never disappears; `data-note-source` says which). Shown (a) on top of the **season timeline panel** ("THE GROWING SEASON / <year> VINTAGE", the Nov–Oct stage timeline under the Vineyard heading) whenever 2025 is selected or part of a comparison, and (b) on the Winery Harvest view for 2025, whether or not 2025 has receipts. The harvest data is unchanged (2025 has no receipts). Ask Mars carries the same rule (chat/site-knowledge.ts `VINTAGE_FACTS`).
9. **Sign-in**: no caption under the Google / Mailing list buttons. The Terms/Privacy consent step after a Google sign-in, the sign-up consent box and the Terms/Privacy links are unchanged.

## Harvest vintage picker (2026-11-30)

The Winery > Harvest vintage dropdown was the mockup's native `<select>`, whose open list is the
operating system's menu. It is now the vintage control the vineyard uses (`vintages.js`
`selector()` markup: `.vintage-control > details > summary + fieldset`), one vintage at a time
(radios): `winery.js harvestPicker()`, styles in `css/real.css` (mockup CSS unchanged), no engine
change (PATCHES.md unchanged). Keyboard: Enter/Space/arrows on the summary open onto the chosen
vintage; arrows choose (the panel follows at once); Enter or Escape close back to the summary; Tab
out closes it. A tap or click chooses and closes. Rows are 44 px; the summary is labelled
"VINTAGE <year>"; each radio "Harvest vintage <year>[, no records]". The footnote now names every
source of the receipts shown (2022 has InnoVint and the Joseph Cellars crush invoice).
Check: `node scripts/amber-browser-check.mjs --only harvestpicker` (3 users x 1440/390/2560).

Native selects left as they are (each is a select in the mockup or an admin tool, none a vintage
picker): Reading `#metric`; Cellar `#winery-filter`, `#winery-type`; Atlas `#feature`; admin
`#keys-account`, `#chatModelSelect`, engine `.queue-role-select`, `.keys-account-select`. Their
closed state is themed (`real.css`), their open list is the OS menu.

## Summary tiles: whole-vintage figures for finished vintages and comparisons (2026-12-06)

- **LIVE** (the current vintage alone, the open vintage by `CURRENT`, never a hard-coded year): unchanged, each tile shows the latest reading with the NOW marker.
- **A finished vintage alone** (2022-2026) and **comparing vintages** (every selected vintage, the open one included): each tile summarises the WHOLE vintage, 1 Nov - 31 Oct (the open vintage from 1 Nov to its newest reading), from one value per day, ignoring days with no value. It does not follow the chart range. No value: "–"; "…" while it loads. `web/amber/vintage-summary.js` reads through the engine's own chart paths (`getSeries` = `series_bucketed` with 1-day buckets for air temperature, humidity, soil moisture; `getDerivedSeries` = `daily_derived` for GDD, VPD, diurnal range), under the viewer's RLS, and applies the engine tiles' real-only gate (`realOnlyBlocked`; withheld: "–" and the engine's reason). Soil moisture follows its chart: on-site probes at the selected depth over the viewer's blocks (2027), else the estate series where real, else the mean of the viewer's blocks. One read per reading and vintage per session (the open vintage refreshed every 10 minutes). Summary rules: `web/amber/summary.js`. Both unit-tested in `tests/amber-ui.test.mjs`.
- Per reading (`SUMMARY_KIND`), labelled so a summary never reads as a latest value:
  | Reading | Summary | Label (finished / open vintage) |
  |---|---|---|
  | Air temperature, humidity, soil moisture, VPD, diurnal range (tiles); soil temperature, reference ET, solar (measured, never clear-sky), wind speed | mean of the daily values | `2026 · VINTAGE AVG` / `2027 · AVG TO DATE` |
  | GDD to date, Powdery Mildew Index (running totals: never averaged) | the last value in the vintage, i.e. the season total | `2026 · VINTAGE TOTAL` / `2027 · TOTAL TO DATE` |
  | Precipitation | sum of the daily totals | `VINTAGE TOTAL` / `TOTAL TO DATE` |
  | Wind direction (circular) | not summarised (the compass keeps its circular-mean / "–" rule) | – |
  Only the six tile readings are on the page today (and only they are fetched); the other rules are recorded so a new tile needs no new decision.
- Units, decimals and number format per tile are unchanged (°F 1 dp, % 0 dp, °F·d 0 dp, %VWC 1 dp, kPa 2 dp).
- **Open-vintage note** (above the tiles, in the 2025 production note's format, `.amb-vintage-gap`), only when the current vintage is compared with others: "The 2027 vintage is still under way, so its figures here cover only part of the season and may be skewed when compared with finished vintages." Not shown for finished vintages only, or for the current vintage alone.
- P3 `frontend.latest.consistent` is unaffected and unchanged: it compares the engine's latest chip, overview tile (`__overviewData`) and Amber's chart end markers, which are still latest values in every view; it never reads these tiles. The live-view rule is not weakened.
- Browser check: `node scripts/amber-browser-check.mjs --only summarytiles` (closed incl. same figure on 1D and 5D / live / compare with the open vintage / finished only, plus the Ask Mars clear confirmation at 1440 and 390 px).

## Ask Mars: clear confirmation row (2026-12-06)

- "Clear this conversation?" with CLEAR and CANCEL sits on its own row below the MODEL selector and "+ NEW CONVERSATION" (both absolutely placed at the top of the Ask Mars page), so neither covers it, at desktop and phone width; it wraps on narrow screens. CSS only (`web/amber/css/real.css`); what clear does is the engine's, unchanged.
