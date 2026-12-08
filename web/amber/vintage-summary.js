// Whole-vintage figures for the climate summary tiles away from the live view (summary.js decides
// the summary per reading; docs/amber-ui-mapping.md, "Summary tiles"). A vintage runs 1 Nov - 31 Oct;
// the open (current) vintage is summarised to date. Read through the engine's own data paths, the
// ones its charts use (getSeries: series_bucketed; getDerivedSeries: daily_derived), at one bucket
// per day, under the viewer's RLS and the same real-only gate as the engine's tiles
// (realOnlyBlocked). Days with no value are ignored; nothing is filled or invented.
// One read per (reading, vintage, scope), kept for the session (the open vintage for 10 minutes).
// Engine globals are read as plain identifiers (CURRENT, state are top-level consts, not on window).
import { summaryKind, summarise } from './summary.js';

// Tile reading -> how its chart reads it. dom: the engine's real-only domain for the tile.
const SOURCE = {
  airtemp: { metric: 'air_temp', dom: 'air_temp' },
  rh: { metric: 'humidity', dom: 'humidity' },
  gdd: { field: 'gdd_cumulative_calibrated', dom: 'gdd_cumulative_calibrated' },
  vpd: { field: 'vpd_kpa', dom: 'vpd_kpa' },
  dtr: { field: 'dtr_f', dom: 'dtr_f' },
  soilmoist: { soil: true, dom: 'soil_moisture' },
};
export const VINTAGE_SUMMARY_READINGS = Object.keys(SOURCE);
const OPEN_TTL = 10 * 60e3;
const cache = new Map(); // key -> { at, p: Promise<{ v, blocked }> }

// [start, end] of vintage v: 1 Nov (v-1) to 1 Nov v (closed), or to just past the newest reading (open).
function bounds(key, v) {
  const start = pacificWallTime(`${v - 1}-11-01`, 0, 0);
  const close = pacificWallTime(`${v}-11-01`, 0, 0);
  if (v !== CURRENT) return { start, end: close };
  const newest = realClimateSeriesEnd(key, v);
  return { start, end: new Date(Math.min(+close, +newest + 3600e3)) };
}
async function daily(metric, scope, v) {
  const { start, end } = bounds(metric, v);
  const r = await getSeries({ metric, scope, vintage: v, range: '30D', start, end, agg: 'avg' });
  if (r.stale) throw new Error(`series ${metric} ${v}`);
  return r.points.map((p) => p.v);
}
async function derivedDaily(field, v) {
  const { start, end } = bounds(field, v);
  // daily_derived rows are calendar days: the vintage's last day is 31 Oct.
  const last = new Date(Math.min(+end, +pacificWallTime(`${v}-10-31`, 0, 0)));
  const r = await getDerivedSeries({ field, vintage: v, range: '30D', start, end: last });
  if (r.stale) throw new Error(`daily_derived ${field} ${v}`);
  return r.points.map((p) => p.v);
}
// Several blocks: each day is the mean of the blocks that have a value (as the chart's meanSeriesReal).
const meanByDay = (series) => series[0].map((_, i) => { const xs = series.map((s) => s[i]).filter((x) => x != null); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; });
async function values(id, v, blocks) {
  const s = SOURCE[id];
  if (s.metric) return daily(s.metric, 'estate', v);
  if (s.field) return derivedDaily(s.field, v);
  // Soil moisture, as its chart: on-site probes at the selected depth over the viewer's blocks; else the
  // estate series where it is real for the vintage; else the mean of the viewer's blocks.
  if (hasDepthSoil(v)) return meanByDay(await Promise.all(blocks.map((b) => daily(`soil_moisture_${soilDepth()}in`, b, v))));
  if (isRealClimateVintage('soil_moisture', v)) return daily('soil_moisture', 'estate', v);
  return meanByDay(await Promise.all(blocks.map((b) => daily('soil_moisture', b, v))));
}
const keyOf = (id, v, blocks) => `${id}|${v}|${id === 'soilmoist' ? `${blocks.join(',')}|${hasDepthSoil(v) ? soilDepth() : ''}` : ''}`;
// The figure if it is known: { v: number|null, blocked: bool } or undefined while loading.
const done = new Map();
export function vintageSummary(id, v, blocks) { return done.get(keyOf(id, v, blocks)); }
// Starts the reads that are missing (or stale, for the open vintage); calls onLoad as each lands.
export function loadVintageSummaries(ids, vintages, blocks, onLoad) {
  for (const id of ids) for (const v of vintages) {
    const k = keyOf(id, v, blocks), c = cache.get(k);
    if (c && (v !== CURRENT || Date.now() - c.at < OPEN_TTL)) continue;
    const p = (async () => {
      if (realOnlyBlocked(SOURCE[id].dom, [v])) return { v: null, blocked: true };
      return { v: summarise(summaryKind(id), await values(id, v, blocks)), blocked: false };
    })();
    cache.set(k, { at: Date.now(), p });
    p.then((r) => { done.set(k, r); onLoad?.(); })
      .catch((e) => { cache.delete(k); done.set(k, { v: null, blocked: false, error: true }); console.warn('vintage summary', id, v, e?.message || e); onLoad?.(); });
  }
}
