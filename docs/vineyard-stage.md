# Vineyard stage strip (customers)

Customers' Vineyard tab opens with "Where we are in this vintage": six
stages on one line, the current one lit (larger gold circle, glow, bold
label), a one-sentence explanation and "Timing varies with the season."
Operators' Vineyard tab and both Winery tabs are unchanged. The strip shows
no dollar amounts, hours or operations data, and requests nothing: the stage
comes from today's date only.

The strip always describes the live vintage. When anything other than the
current vintage alone is selected (a historical vintage, or a comparison),
its title reads "Where we are in the [current] vintage", e.g. "Where we are
in the 2026 vintage" (`vineyardStageTitle()`, on the shared `CURRENT` /
`harvestVintage()` rule, so it turns to 2027 on Jan 1). The chat still names
the strip by its default title.

Code: `VINEYARD_STAGES` and `stageForDate()` in `web/index.html`, rendered by
`vineyardStagePanel()` from `renderTab()`. Tests: `tests/vineyard-stage.test.mjs`
(every boundary, the year-end wrap, leap day, Pacific vs UTC) and the
customer/operator stage checks in `scripts/chat-launcher-check.mjs`.

## Boundaries

America/Los_Angeles calendar date. Each stage runs from its start to the day
before the next stage's start, so every day maps to exactly one stage.

| Stage | Starts | Ends | Line shown to customers |
|---|---|---|---|
| Winter dormancy | Nov 1 | Mar 31 (wraps the year end; includes Feb 29) | The vines rest through winter, and each one is pruned by hand for the season ahead. |
| Budburst | Apr 1 | Apr 30 | Buds swell and open as the first tender green shoots emerge. |
| Shoot and leaf growth | May 1 | May 31 | Shoots and leaves grow quickly, carefully tended by hand to shape each vine. |
| Flowering and fruitset | Jun 1 | Jul 31 | The vines flower, and tiny green berries set and begin to swell. |
| Veraison and berry ripening | Aug 1 | Sep 14 | The berries soften and turn from green to deep purple as they gather sweetness. |
| Harvest | Sep 15 | Oct 31 | The grapes are picked at perfect ripeness, with sugar and acidity in balance. |

The list has no separate post-harvest stage. The weeks between the last pick
and leaf fall belong to Harvest; its line describes the picking itself. Dormancy starts Nov 1 and runs past
the year end; since 2026-10 a vintage is the calendar year, so Nov-Dec dormancy belongs to the vintage
just harvested and the next vintage begins Jan 1 (docs/SECURITY.md, "Vintage = calendar year").

Flowering and fruitset runs to Jul 31 because the six stages have no
separate "green berry growth" stage: berries form at fruitset and grow until
veraison, and its line says so.

## Evidence from our own records

Read-only aggregates of `labour_actuals` (job category, task, month, hours;
no costs) and `harvest_receipts_current` (pick dates). Coverage: 2023 from
May, 2024 full year, 2026 July to September; no 2025 labour data.
`period_month` is the invoice month, so work can show a month late (2023's
pruning appears in May, the first month on file).

| Stage | Labour / pick evidence | 2023 | 2024 | 2026 |
|---|---|---|---|---|
| Winter dormancy ends | Pruning (incl. pre-pruning, painting cuts, pulling brush), Tying | May (first month on file) | Mar 113 h, Apr 121 h; Tying Apr 87 h | – |
| Budburst | First Disease Control (spray) hours of the year | – | Mar 4 h, Apr 15 h | – |
| Shoot and leaf growth | Sucker / Shoot Thin; Tuck Shoots & Wire movement | Sucker/shoot thin May; tucking May–Jun | Sucker/shoot thin May; tucking May–Jun | – |
| Flowering and fruitset | Shoot Positioning, Leaf/Lateral Removal, Resuckering, Green Drop, Crop Estimate | Positioning Jun–Jul; Canopy Mgmt Jun 419 h, Jul 354 h | Canopy Mgmt Jun 405 h; Green drop Jun–Jul; Crop estimate Jun–Jul | Canopy Mgmt Jul 266 h; Green drop Jul; Crop estimate Jul |
| Veraison and berry ripening | Color Thinning (removing clusters slow to colour); Green Drop; first Sugar Samples | Color thinning Aug–Sep; Crop Thinning Aug 189 h | Color thinning Aug; Crop Thinning Aug 87 h | Sugar samples from Aug |
| Harvest | Harvest crew, hauling, loading, sugar samples; Cabernet pick dates | Harvest Sep 69 h, Oct 131 h, Nov 9 h; picks Sep 27 – Oct 26 | Harvest Sep 19 h, Oct 116 h; pick Sep 30 | Harvest Aug 17 h, Sep 125 h; picks Sep 29 – Oct 2 |
| Dormancy begins | Harvest work ends | Last hours Nov | Last hours Oct | Picks done Oct 2 |

Not used as stage evidence: Wire & Trellis (2024's Sep–Nov hours are a
retrellis project), Irrigation, Erosion/Weed Control, Fertilize, Animals.

## Web cross-check (Cabernet Sauvignon, Napa / Howell Mountain)

- Budburst: valley floor often mid to late March (one Napa Cab estate saw first
  budbreak Mar 27, 2015; others the 2nd–3rd week of March; 2024 began Mar 1 in
  south Napa). Howell Mountain breaks later than the valley floor because of
  cooler spring temperatures.
  [Harvest Napa Valley, 2024 budbreak](https://harvestnapa.com/vintages/2024-napa-valley-vintage/2024-vintage-already-budbreak-is-starting-in-napa-valley),
  [Del Dotto, Howell Mountain](https://www.deldottovineyards.com/?p=1968),
  [Pine Ridge, Howell Mountain](https://pineridgevineyards.com/howell-mountain),
  [Vinography, Howell Mountain "bud break" tasting](https://www.vinography.com/2019/03/howell_mountain_bud_break_tast)
- Bloom and fruitset: no published date range found; Napa reports agree
  Cabernet blooms later than Chardonnay and Pinot noir, and fruit set in Napa
  County completes within about a week of bloom.
  [Farm Progress, Napa crop prospects](https://www.farmprogress.com/grapes/napa-valley-vineyard-crop-prospects-reflect-good-rains-and-good-fruit-set),
  [Napa Valley Register, late rain](https://napavalleyregister.com/wine/napa-grape-growers-say-the-late-rain-should-not-be-a-major-problem/article_57851016-ffdb-5482-94f6-577f7cf0c260.html)
- Veraison: mid-July into August valley-wide; Cabernet typically finishes
  mid-August; cooler Howell Mountain sites are still going through it in mid-August.
  [Napa Valley Register, veraison underway](https://napavalleyregister.com/news/local/veraison-is-underway-in-napa-valley/article_487b5b6c-fee1-11ec-9035-b3b3c908be8f.html),
  [Dyer Vineyard](https://www.dyerwine.com/dyer-vineyard-announces-that-verasion-is-now-underway-for-napa-valley-vineyards/),
  [Napa Valley Register, 2024 harvest report](https://napavalleyregister.com/news/community/star/napa-valley-grape-harvest-report-wine/article_7fd29e86-58e4-11ef-bbb0-af26f9813866.html)
- Harvest: Napa Cabernet through October; on Howell Mountain ripeness usually
  comes near the end of October, in some years early November.
  [Del Dotto](https://www.deldottovineyards.com/?p=1968),
  [Tastings.com, Howell Mountain](https://www.tastings.com/Drinkipedia/Howell-Mountain-Definition.aspx)
- Phenology is moving earlier, with Cabernet Sauvignon shifting the most
  (UC Davis): [eScholarship](https://escholarship.org/uc/item/3cd4358z)

Where the two disagree, our records win:

- Budburst: the valley-floor sources say March; our pruning and tying run
  through April (late pruning delays budburst), so budburst starts Apr 1.
- Bloom: the expected "late May–June". Our shoot thinning and tucking fill May
  and the post-bloom canopy work (positioning, leaf removal, green drop)
  starts in June, so bloom starts Jun 1.
- Veraison: valley sources say from mid-July; our colour thinning is in
  August in both full years, so veraison starts Aug 1.
- Harvest: Howell Mountain sources say late October, sometimes November. Our
  Cabernet picks were Sep 27 – Oct 26 and harvest hours start in September,
  so harvest starts Sep 15 (allowing for sampling and crew set-up) and ends
  Oct 31.

No heat-accumulation sanity check was used.

## Changing the dates

Edit the `start: [month, day]` of a stage in `VINEYARD_STAGES`, in both
`web/index.html` and `supabase/functions/_shared/vineyard-stage.ts`. The order of the array is the order on screen; the
starts can be in any order and a stage ends the day before the next start,
so moving one start moves only that boundary. Then update the boundary
cases and the "today" case in `tests/vineyard-stage.test.mjs` and the table
above, and run `node --test tests/vineyard-stage.test.mjs`. The browser
check's mocked dates (`STAGE_DATES` in `scripts/chat-launcher-check.mjs`)
sit mid-stage and only need changing if a stage moves past them.

## The chat

The chat reads the same table from `supabase/functions/_shared/vineyard-stage.ts`
(`tests/vineyard-stage.test.mjs` fails if it differs from the page's copy).
For customers only, it is in the dashboard map in the system prompt, the
`get_dashboard_guide` result for the Vineyard tab, and the screen context:
today's stage, its line, the calendar, and an instruction to answer "where
are the vines in the year" from that stage without claiming field events
the tools don't show. Change the dates or wording in both files together.
