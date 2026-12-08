// Soil moisture by depth (single vintage with on-site probes): one small chart
// per depth (shared time axis and %VWC scale), each with the three blocks as
// lines, from the engine's per-depth series (soil_moisture_<d>in via
// buildSeriesReal, the call classic's depth chart makes). Each block keeps one
// hue and one line style on every depth chart. Values as stored (%VWC).
export const BLOCK_STYLE = { B1: { hue: '#ffad66', dash: '' }, B2: { hue: '#ffe3ad', dash: '6 4' }, B3: { hue: '#d87832', dash: '1 4' } };
export function soilStyle(blockId) {
  const b = BLOCK_STYLE[blockId] || { hue: '#ffad66', dash: '' };
  return { color: b.hue, dash: b.dash };
}
// The per-depth charts: [{ depth, series: [{ block, color, dash, pts }] }], shallow first.
export function byDepth(d) { return d ? d.depths.map((depth) => ({ depth, series: d.series.filter((s) => s.depth === depth) })) : []; }
// Engine-side fetch, cached per view (vintage, range, offset). Loaded results
// and in-flight loads are kept apart: a caller during a load gets the same
// pending promise (never an instantly-resolved placeholder, which made a redraw
// that asks again loop without yielding and froze the page).
const done = new Map(), pending = new Map();
// Whether this account can read any block's probe rows (null until known). Probe readings
// are per block, and RLS returns a block's rows only to an account that has that block: an
// account with none has no live soil moisture to show, which the chart says plainly.
let scopeNone = null;
export const noBlocksInScope = () => scopeNone === true;
export async function primeScope() { if (scopeNone == null) await mineOf([]); return noBlocksInScope(); }
async function mineOf(blocks) {
  const mine = typeof getAccessibleBlocks === 'function' ? await getAccessibleBlocks().catch(() => []) : [];
  scopeNone = !mine.length;
  return mine.length ? { ids: blocks.filter((b) => mine.includes(b)), known: true } : { ids: blocks, known: false };
}
export function depthKeyFor(v, range, sd) { return `${v}|${range}|${sd || 0}`; }
export function depthSeries(v, range, sd) { return done.get(depthKeyFor(v, range, sd)) || null; }
export function loadDepthSeries(v, range, sd, blocks) {
  const key = depthKeyFor(v, range, sd);
  if (done.has(key)) return Promise.resolve(done.get(key));
  if (pending.has(key)) return pending.get(key);
  const depths = SOIL_DEPTHS;
  // Only this user's blocks (accessible_blocks(), the list RLS uses): a Block 2 customer's
  // charts and legend never name Block 1 or 3. If that list cannot be read, a block with no
  // reading at any depth is left out instead (RLS returns nothing for a block not theirs).
  const run = mineOf(blocks).then(({ ids, known }) => Promise.all(ids.flatMap((id) => depths.map(async (d) => ({ block: id, depth: d, pts: await buildSeriesReal(depthKey(d), id, v, range, { scrollDays: sd }) }))))
    .then((all) => known ? all : all.filter((s) => all.some((o) => o.block === s.block && o.pts.some((p) => p.v != null)))))
    .then((all) => {
      // Only depths with any data.
      const present = depths.filter((d) => all.some((s) => s.depth === d && s.pts.some((p) => p.v != null)));
      const raw = all.filter((s) => present.includes(s.depth)).map((s) => ({ ...s, ...soilStyle(s.block) }));
      done.set(key, { depths: present, series: alignBlocks(raw), stale: staleBlocks(raw) });
      return done.get(key);
    })
    // A failed load is not "loading" forever: it draws as no readings for a minute, then is retried on the next draw.
    .catch((e) => { console.warn('soil depths', e); const empty = { depths: [], series: [], failed: true }; done.set(key, empty); setTimeout(() => { if (done.get(key) === empty) done.delete(key); }, 60_000); return empty; })
    .finally(() => pending.delete(key));
  pending.set(key, run);
  return run;
}

// Each block's series ends at that block's own newest reading (engine patch per-block-latest), so a
// silent block's window ends earlier than the live blocks'. The charts share one time axis (the
// series that reaches furthest): every other block's points are placed on it by their own time
// (nearest bucket, within half a step); a point outside the axis is not drawn. Values are never
// moved in time, filled or invented; a block with no point on the axis draws no line.
export function alignBlocks(series) {
  const lastT = (s) => { for (let i = s.pts.length - 1; i >= 0; i--) if (s.pts[i].t) return +s.pts[i].t; return -Infinity; };
  const ref = series.reduce((a, s) => (!a || lastT(s) > lastT(a) ? s : a), null);
  if (!ref || ref.pts.length < 2) return series;
  const step = +ref.pts[1].t - +ref.pts[0].t, t0 = +ref.pts[0].t, n = ref.pts.length;
  return series.map((s) => {
    if (s === ref || (s.pts.length === n && +s.pts[0].t === t0)) return s;
    const pts = ref.pts.map((p) => ({ t: p.t, v: null, lbl: p.lbl }));
    for (const p of s.pts) {
      if (p.v == null) continue;
      const i = Math.round((+p.t - t0) / step);
      if (i < 0 || i >= n || Math.abs(+p.t - (t0 + i * step)) > step / 2) continue;
      pts[i] = { t: p.t, v: p.v, lbl: ref.pts[i].lbl };
    }
    const l = s.pts.latest;
    if (l) { const i = Math.round((+l.t - t0) / step); if (i >= 0 && i < n && Math.abs(+l.t - (t0 + i * step)) <= step / 2 && pts[i].v != null) pts.latest = { ...l, idx: i }; }
    return { ...s, pts };
  });
}
// Blocks whose newest reading is older than the axis end by more than one step: [{ block, t }], with
// that block's true newest reading time (the legend says "no reading since ..."). Live blocks: none.
export function staleBlocks(series) {
  const ends = new Map();
  for (const s of series) for (let i = s.pts.length - 1; i >= 0; i--) if (s.pts[i].v != null || s.pts.latest) { const t = s.pts.latest ? +s.pts.latest.t : +s.pts[i].t; ends.set(s.block, Math.max(ends.get(s.block) ?? -Infinity, t)); break; }
  const axis = series.reduce((m, s) => Math.max(m, ...s.pts.map((p) => +p.t)), -Infinity);
  const step = series[0]?.pts.length > 1 ? +series[0].pts[1].t - +series[0].pts[0].t : 0;
  return [...ends].filter(([, t]) => Number.isFinite(t) && axis - t > step).map(([block, t]) => ({ block, t: new Date(t) })).sort((a, b) => a.block.localeCompare(b.block));
}
