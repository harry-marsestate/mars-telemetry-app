// The climate summary tiles away from the live view (docs/amber-ui-mapping.md, "Summary tiles:
// averages for finished vintages and comparisons"). Pure; unit-tested in tests/amber-ui.test.mjs.
//
// LIVE (the current vintage alone): unchanged, the tiles show the latest reading (NOW).
// A finished vintage alone, or several vintages: each vintage's figure summarises the WHOLE
// vintage (1 Nov - 31 Oct; the open vintage to date), from one value per day
// (vintage-summary.js), ignoring days with no value. No value at all is "–" (never 0).
//
// Per reading (the summary must be meaningful for what the series is):
//   avg    the mean of the daily values: air and soil temperature, soil moisture, humidity, VPD,
//          diurnal range, reference ET (in/day), solar (the measured line, never the clear-sky
//          reference), wind SPEED.
//   end    a running total is never averaged: its last value in the vintage, i.e. the season's
//          total (to date for the open vintage) (GDD, Powdery Mildew Index).
//   total  precipitation: the sum of the daily totals, as the chart's "in · x.xx total".
// Wind DIRECTION is circular: it is never summarised here (the compass keeps its own rule:
// a circular mean of raw readings, or "–").
export const SUMMARY_KIND = {
  airtemp: 'avg', gdd: 'end', soilmoist: 'avg', soiltemp: 'avg', rh: 'avg', vpd: 'avg', dtr: 'avg',
  precip: 'total', et0: 'avg', pmi: 'end', wind: 'avg', solar: 'avg',
};
export const summaryKind = (id) => SUMMARY_KIND[id] || 'avg';

const finite = (v) => v != null && v !== '' && Number.isFinite(Number(v));
// values: one value per day (null where there is none). Returns a number or null.
export function summarise(kind, values) {
  const xs = (values || []).filter(finite).map(Number);
  if (!xs.length) return null;
  if (kind === 'end') return xs[xs.length - 1];
  const sum = xs.reduce((s, v) => s + v, 0);
  return kind === 'total' ? sum : sum / xs.length;
}
// The words beside the figure, so it never reads as a latest value: a finished vintage is
// "VINTAGE AVG" / "VINTAGE TOTAL"; the open vintage "AVG TO DATE" / "TOTAL TO DATE".
export function summaryLabel(kind, open = false) {
  const word = kind === 'avg' ? 'AVG' : 'TOTAL';
  return open ? `${word} TO DATE` : `VINTAGE ${word}`;
}
// The note above the tiles when the open (current) vintage is compared with others.
export const openVintageNote = (year) => `The ${year} vintage is still under way, so its figures here cover only part of the season and may be skewed when compared with finished vintages.`;
