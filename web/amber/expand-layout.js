// EXPAND layout and control state (pure; unit-tested).
// Layout: classic's previous vineyard tab, two themed sections on a 12-column
// grid with classic's own panel spans (PANELS[].span: s12 / s8 / s6 / s4). The
// Powdery Mildew Index (2026-12-05) takes a full row under Solar.
export const EXPAND_LAYOUT = [
  { title: 'CLIMATE', cards: [['airtemp', 6], ['gdd', 6], ['dtr', 4], ['rh', 4], ['wind', 4], ['solar', 12], ['pmi', 12]] },
  { title: 'SOIL & WATER', cards: [['soilmoist', 8], ['soiltemp', 4], ['vpd', 4], ['et0', 4], ['precip', 4]] },
];
// Plot height (viewBox units = px) by span: wider cards get taller charts.
export const HEIGHT_BY_SPAN = { 12: 200, 8: 200, 6: 230, 4: 170 };
export const SOIL_DEPTH_COLUMNS = 3;

// The range buttons and period arrows for one reading, from the same inputs the
// dashboard uses (classic's range options, the reading's range, its window).
export const RANGE_BUTTONS = ['1D', '5D', '30D', '1Y'];
export function controlState(avail, cur, w) {
  return {
    ranges: RANGE_BUTTONS.map((p) => ({ p, pressed: p === cur, disabled: !avail.includes(p) })),
    nav: w ? { backDisabled: !w.canBack, fwdDisabled: !w.canFwd, latestDisabled: !!w.latest, label: w.label } : null,
  };
}
