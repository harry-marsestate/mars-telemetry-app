# Powdery Mildew Index (PMI) and daily mildew index (DMI)

Added 2026-12-05 (owner brief). A derived reading, computed on read from `daily_weather`.
Migrations `20261202120000_powdery_mildew_index.sql` (tables, functions) and
`20261202120100_p1_powdery_mildew.sql` (P1 checks). Nothing measured is written.

## Source

UC IPM, "Models: Powdery Mildew of Grape", **Model 2 of 2**:
<https://ipm.ucanr.edu/DISEASE/DATABASE/grapepowderymildew.html>.

- Citation: R. L. Snyder, La Vine, P. D., Sall, M. A., Wrysinski, J. E., and Schick, F. J.,
  *Grape Mildew Control in the Central Valley of California Using the Powdery Mildew Index*,
  U.C. Cooperative Extension Leaflet 21342 (April 1983).
- **The page is archived.** It says: "archived content made available for reference, research, or
  record keeping purposes. These materials are not actively maintained ... All links have been
  removed." It was revised March 17, 2020. Leaflet 21342 is not linked from it.
- Fetched 2026-12-05 22:08:47 GMT. Table 1 is stored exactly as printed in
  `docs/sources/ucipm-grape-powdery-mildew-table1.txt` (snapshot) and in `public.pmi_dmi_table`.

The page's rules, which are the only rules used here:

> Daily mildew indexes (DMI) are calculated from daily minimum and maximum temperatures (see
> Table 1). DMI are accumulated to determine the powdery mildew index (PMI). DMI begin accumulating
> twelve days after initial leaf appearance or 6-inch shoot growth (whichever comes first) and
> continue throughout the season until the berries contain 12-15% sugar.

The page gives no unit, no risk bands and no display advice. Its Model 2 dusting rules (a 1.0
rise since the last dusting; re-dust after more than 0.10 inch of rain) are **not** shown. Its
footnote "\*" is sulfur advice about how much sulfur to apply, not a value. It is not in the
hover text either.

## Table 1 → DMI

- Rows are daily low bins (40-45 … 85-90 °F); columns are daily high bins (55-60 … 105-110 °F).
  10 × 11 = 110 cells.
- Owner rule: a bin **includes its lower bound and excludes its upper bound**. A low of exactly
  50.0 °F is in 50-55; a high of exactly 80.0 °F is in 80-85.
- Owner rule: stray spaces inside printed cells are removed. "0.05 0" → 0.050; the same applies to
  0.053, 0.059, 0.063, "0 .111", "0. 143", "0.1 67" and "0.14 3".
- Cross-check: every value is 1/n for a whole n (rounded to 3 dp). All 82 values pass; no cell
  failed. The range is **0.043 (1/23) to 0.167 (1/6)**.
- The page's HTML leaves some `<td>` tags unclosed (rows 65-70, 75-80, 85-90). Each cell was read
  in order from its own opening tag; none was unreadable.
- **No value** (`pmi_dmi_for` returns null and a reason) when:

  | Reason | Condition |
  |---|---|
  | `low_below_table` | low < 40 |
  | `low_above_table` | low ≥ 90 |
  | `high_below_table` | high < 55 |
  | `high_above_table` | high ≥ 110 |
  | `blank_cell` | the cell is printed `----` |
  | `star_cell` | the cell is printed `*` |
  | `no_data` | no high or low that day |

  Values are never substituted, extrapolated or clamped.

## PMI

- `pmi_daily(vintage)` gives the running sum of DMI from the season start through the season stop
  (both inclusive).
- A day with no DMI adds nothing and keeps its reason. **The PMI is therefore a minimum.** It never
  decreases.
- Before the start and after the stop there is no value (never zero), and the chart draws nothing.
- Each vintage starts from its own first day. Nothing carries over from one vintage to the next.
- Days use the same rules as `daily_derived`: the Pacific day label stored at UTC midnight, and
  `vintage_of_date(day) = vintage`.
- Temperatures are `daily_weather.tmax_f` / `tmin_f`, the max/min of the in-force real readings
  for each Pacific day:
  - 2022-2026 and 1-12 Nov 2026: the Open-Meteo ECMWF IFS weather model, hourly.
  - From 13 Nov 2026: Picovale station 1065 `marsw` (Block 1, estate-wide), every 15 minutes.
  - Sources are never averaged or converted.
  - 2022 has no Nov-Dec 2021 data, so nothing is shown there.

## Season dates (ESTIMATES; the owner reviews these)

We have no recorded leaf-out, shoot length, or berry sugar below 22 Brix. Every
`pmi_season_dates` row is therefore `estimated = true`. To replace a row with recorded dates, write
a migration that updates the row and re-baselines `database.pmi.season_dates`. No code changes.

**Start** = estimated budburst + 12 days.
- Budburst is the first day on which the sum, from 1 January, of `max((Tmax + Tmin)/2 − 5 °C, 0)`
  reaches **318.6 °C-days**.
- Source: García de Cortázar-Atauri I, Brisson N, Gaudillère JP (2009), *Performance of several
  models for predicting budburst date of grapevine (Vitis vinifera L.)*, Int J Biometeorol
  53:317-326, doi:10.1007/s00484-009-0217-4.
  - Model: "cumulative daily (n) mean temperatures minus a base (or threshold) temperature (T0)
    ... starting from 1 January".
  - The GDD model with a 5 °C base "can be considered as the best model so far to predict
    grapevine budburst date in France". Table 8 gives Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8
    days).
  - Budburst there is Baggiolini stage C (Coombe stage 4).
- Leaves appear shortly after stage C, so this start may be a few days early. The paper was fitted
  on French sites, not Napa.

**Stop**:
- Where the vintage has an ETS berry-maturity sample, the first sample date. Berries were already
  at 22.1-26.4 Brix then, so the stop is a late **upper bound** of "12-15% sugar".
- Otherwise, the day the same GDD5 sum reaches **2345.5 °C-days**. That is its value on
  2026-08-25, the earliest first sample in thermal time.
- Never after 31 October.
- No readable cultivar-specific rule for 12-15% sugar was found. Parker et al. 2020 (OENO One
  54:955-974) defines GFV/GSR models but gives no Cabernet Sauvignon thresholds in readable text.

| Vintage | Budburst (est.) | Start | Stop | Stop basis | Season days | PMI at stop | Days with no DMI |
|---|---|---|---|---|---|---|---|
| 2022 | 2022-03-24 | 2022-04-05 | 2022-09-01 | GDD5 2345.5 (no sample) | 150 | 10.549 | 22 |
| 2023 | 2023-05-11 | 2023-05-23 | 2023-10-18 | first ETS sample (date inferred from the receipt) | 149 | 12.461 | 0 |
| 2024 | 2024-04-20 | 2024-05-02 | 2024-09-06 | first ETS sample | 128 | 10.056 | 5 |
| 2025 | 2025-04-19 | 2025-05-01 | 2025-09-16 | GDD5 2345.5 (no sample) | 139 | 11.724 | 1 |
| 2026 | 2026-03-18 | 2026-03-30 | 2026-08-25 | first ETS sample | 149 | 11.173 | 18 |
| 2027 | live | live | live | the same rule, live | – | – | – |

Cross-check against published reports:
- 2023 Napa Cabernet budburst was "mid-April" (The Wine Independent, 2025-02-06: "late budburst,
  starting from early April for Chardonnay and mid-April for Cabernet Sauvignon ... (late March is
  the norm)"). Our estimate (11 May) is about 3-4 weeks later.
- Howell Mountain breaks later than the valley floor (Del Dotto: "Bud break on Howell Mountain is
  later than on the valley floor"). That explains part of the gap, but not all.
- The weather model reads cooler than this site: raw IFS GDD is below the Grapegrowers Angwin
  totals that `vintage_climate_calibration` corrects for. The GDD calibration factor is **not**
  applied here.

**2027 (open):**
- `pmi_season(2027)` computes the start and stop live from the same rule once its 1 January data
  exist.
- Until then the hidden engine note says "Starts about May 1, 2027 (estimated)": the median
  2022-2026 start. Amber itself shows the standard empty state.
- 2027's first ETS sample cap is applied when the vintage closes: the migration that adds 2027 to
  the closed vintages freezes its row.

## Where it shows

- **Dashboard (Amber):** the reading "Powdery Mildew Index", ranges 30D / 1Y, **default 1Y**: a
  finished vintage's 30D view (2-31 Oct) falls after its estimated season and shows "No reading in
  this view" (owner, 2026-12-05). Unit label "PMI"; no "no unit" text anywhere (owner, 2026-12-05).
  - One cumulative line per vintage. Comparing vintages puts each on the shared Nov-Oct axis, as GDD
    does.
  - The headline is the newest PMI at or before the view's as-of. It is the same on every range
    (P3 `frontend.latest.consistent`).
  - **Daily DMI:** thin bars along the bottom (fixed 0-0.2 scale, at most a quarter of the plot) on
    **30D with one vintage only**, on the dashboard and in EXPAND. A year of daily bars, or several
    vintages' bars, would not stay legible.
  - The day's DMI is in the tooltip everywhere: "DMI 0.091".
  - An in-season day with no DMI has a hollow marker (one vintage) and the tooltip "Outside the
    model's table".
  - Not drawn: bands, thresholds, risk colours, dusting or rain prompts.
  - **Amber shows no source or coverage text for this reading** (owner rule 2026-11-20 for every
    metric, confirmed for PMI on 2026-12-05). The estimate and minimum caveats and the temperature
    sources are in the hover text only.
  - In compare mode, a vintage with no value in the window gets the existing note ("no reading in
    this view"). Code: engine patch `pmi-reading` (`scripts/amber-sync-engine.mjs`),
    `web/amber/{readings,content,vintages,charts,expand-layout}.js`.
- **Ask Mars and MCP:** `get_derived_series` rows gain `pmi`, `dmi` and `dmi_note`. They come from
  `pmi_daily()` under the caller's RLS, with a server-computed note: the season dates are
  estimated, the value is a minimum, no unit, no bands. The gateway tags PMI by `domain_reality`'s
  `pmi`/`dmi` domains. The test `tests/pmi-parity.test.ts` checks one real day (2026-06-27: PMI
  6.209, DMI 0.100) across chat, the gateway and the dashboard engine.

## Hover text

> Powdery Mildew Index (PMI), the UC IPM model from Snyder et al. (UC Cooperative Extension Leaflet
> 21342, 1983). Each day's high and low temperature give a daily mildew index from the model's
> table (0.043 to 0.167); these are added up from twelve days after leaf appearance or 6-inch shoot
> growth until the berries contain 12–15% sugar. We do not have recorded dates, so the season start
> and end are estimates (budburst estimated from temperature, end capped at our first sugar
> sample), and days outside the table add nothing, so the value is a minimum.
> Temperatures are from a weather model until 13 Nov 2026, then from the on-site station.

## Worked example (P1 `database.pmi.worked_example`)

2026-06-20 … 2026-07-01, from `daily_weather`:

| Day | High °F | Low °F | DMI |
|---|---|---|---|
| Jun 20 | 75.2 | 47.3 | 0.091 |
| Jun 21 | 81.8 | 48.8 | 0.083 |
| Jun 22 | 83.7 | 49.4 | 0.083 |
| Jun 23 | 84.7 | 48.7 | 0.083 |
| Jun 24 | 81.0 | 48.1 | 0.083 |
| Jun 25 | 81.4 | 48.7 | 0.083 |
| Jun 26 | 79.9 | 50.5 | 0.100 |
| Jun 27 | 77.1 | 50.0 | 0.100 |
| Jun 28 | 80.6 | 51.3 | 0.091 |
| Jun 29 | 84.7 | 52.1 | 0.091 |
| Jun 30 | 81.9 | 53.3 | 0.091 |
| Jul 1 | 83.1 | 49.8 | 0.083 |

The sum is **1.062**. Jun 27's low of exactly 50.0 is in the 50-55 bin.

## Access, checks, rollback

- **Tables.** `pmi_dmi_table` and `pmi_season_dates` have RLS on. SELECT is allowed when
  `current_role_name()` is `operator` or `customer`, the same as `daily_weather`. Grants:
  `authenticated` table-wide, `mcp_reader` column-level. No API role can write.
- **Functions.** `pmi_dmi_for`, `pmi_season` and `pmi_daily` are SECURITY INVOKER with
  `search_path ''`. PUBLIC and anon EXECUTE is revoked; `authenticated`, `service_role` and
  `mcp_reader` hold EXECUTE.
- **P1 checks:**
  - `database.pmi.dmi_table`: md5 `f9157f072fab41244f60337c25e9cdb1` of
    `low|high|printed|dmi`, equal to the snapshot.
  - `database.pmi.worked_example`.
  - `database.pmi.season_dates`: hash of the 2022-2026 rows against its baseline.
  - The four closed-vintage checksums are unchanged. The migration asserts this in its own
    transaction.
- **P3 checks:** `frontend.amber.pmi_panel` (`scripts/amber-pmi.mjs`) and
  `frontend.latest.consistent`. Browser check: `node scripts/amber-browser-check.mjs --only pmi`.
- **Rollback:** run `supabase/rollback/20261202120100_p1_powdery_mildew.sql`, then
  `supabase/rollback/20261202120000_powdery_mildew_index.sql`, then `migration repair --status
  reverted` for both. Restore the two baselines from
  `~/mars-telemetry-rollback/powdery-mildew-index/` and revert the merge. Redeploy chat and mcp
  from main.
