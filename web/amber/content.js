// Amber feature content in one place (owner review: docs/amber-feature-content.md).
// All items there were approved by the owner on 2026-11-21 (docs/amber-review-sheet.md).

// Optimal-range bands per reading: [lo, hi] (null = open edge), a label, and
// where the numbers come from. Readings without an entry get no band.
// `fn` bands read classic's live values (thresholds, HARVEST_BAND) at run time.
export const BANDS = {
  // In classic (shaded on classic's charts):
  gdd: { fn: () => [HARVEST_BAND[0], HARVEST_BAND[1]], label: 'Harvest window', source: 'classic HARVEST_BAND' },
  vpd: { fn: () => [0.16, interpolateThreshold?.(THRESHOLDS?.byKey.get('vpd_high'), THRESHOLDS?.byKey)?.threshold ?? 3.1], label: 'Productive band', source: 'classic VPD panel (vpd_high threshold, 0.16 floor)' },
  // Classic's deficit-irrigation target applies to the estate-level model layer only; the
  // on-site probe view (by depth) has no band in classic, so none here either.
  soilmoist: { fn: () => [THRESHOLDS?.byKey.get('soil_below_refill')?.threshold ?? 13.8, 29], label: 'Target band', source: 'classic soil moisture panel (estate model layer only)', notForProbes: true },
  // From thresholds classic states in its panel texts and tiles (owner-approved 2026-11-21):
  airtemp: { fn: () => [50, THRESHOLDS?.byKey.get('air_temp_high')?.threshold ?? 92], label: 'Growing range', source: 'classic text: 50 °F growing threshold, ~92 °F heat stress', unverified: true },
  rh: { fn: () => [null, THRESHOLDS?.byKey.get('humidity_high')?.threshold ?? 88], label: 'Below mildew pressure', source: 'classic tile: above ~88 % = mildew pressure', unverified: true },
  dtr: { fn: () => [THRESHOLDS?.byKey.get('dtr_low')?.threshold ?? 21, null], label: 'Good acid retention', source: 'classic tile: ≥ 21 °F = good acid retention', unverified: true },
  wind: { fn: () => [null, 22], label: 'Below spray-drift risk', source: 'classic text: sustained wind above ~22 mph = spray drift risk', unverified: true },
};

// Reading explanations: classic's own panel text (PANELS[].info) at run time.
// Drafts only where classic has none or does not fit the view (owner-approved 2026-11-21).
export const READING_INFO_DRAFTS = {
  // Solar: classic's panel text with its clear-sky sentence in plain words (Operator B QA 2026-11-23, item 6).
  solar: 'Higher means more radiation reaching the canopy: faster photosynthesis and sugar accumulation, with more heat load and sunburn risk. Lower means slower ripening, and combined with high humidity, more mildew pressure. The clear-sky potential line is the most sunlight this site could receive with no clouds; it falls through the season. Compare the Solar line with it, not with a fixed number: the gap between them is sunlight lost to cloud, haze or smoke.',
  // Powdery Mildew Index (owner brief 2026-12-05; only what the UC IPM page says; 0.043 and 0.167 are
  // the smallest and largest values in the stored Table 1, public.pmi_dmi_table). No heat caution, no sulfur advice.
  pmi: "Powdery Mildew Index (PMI), the UC IPM model from Snyder et al. (UC Cooperative Extension Leaflet 21342, 1983). Each day's high and low temperature give a daily mildew index from the model's table (0.043 to 0.167); these are added up from twelve days after leaf appearance or 6-inch shoot growth until the berries contain 12–15% sugar. We do not have recorded dates, so the season start and end are estimates (budburst estimated from temperature, end capped at our first sugar sample), and days outside the table add nothing, so the value is a minimum. Temperatures are from a weather model until 13 Nov 2026, then from the on-site station.",
  soilmoistProbes: 'Percent of soil volume held as water (%VWC), measured by on-site probes at several depths in each block. Shallow readings respond quickly to rain and irrigation; deeper readings show the reserve in the root zone.',
};

// Stage explanations: general viticulture, not estate-specific (owner-approved 2026-11-21).
export const STAGE_TEXT = {
  Dormancy: 'After leaf fall the vine rests through the cool months, storing carbohydrates in its wood and roots. Pruning takes place in this period.',
  Budburst: 'As soils warm in spring, buds swell and open and the first green shoots appear. Young shoots are sensitive to frost.',
  Growth: 'Shoots and leaves grow rapidly. Canopy work such as shoot thinning and positioning shapes the vine for the season.',
  Flowering: 'The vine flowers and the fertilised flowers set as small green berries. Weather at this stage affects how many berries set.',
  Veraison: 'Berries soften and change colour as they begin to ripen, accumulating sugar while acidity falls.',
  Harvest: 'Fruit is picked when sugar, acidity and flavour reach the balance the winemaker wants.',
};

// Harvest view: why a vintage has no Estate Cabernet Sauvignon receipts. Owner's exact words
// (Operator B QA 2026-11-23, item 8a). A separate 2025 Chardonnay was made: this is about the Estate
// Cabernet only, never "no 2025 vintage". Ask Mars carries the same rule (chat/site-knowledge.ts).
export const HARVEST_GAP_NOTES = {
  2025: 'We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire.',
};
