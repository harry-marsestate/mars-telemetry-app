// Part C proposal (not applied): mean ground elevation inside each block's
// atlas polygon, from the atlas terrain model (USGS 3DEP 1 m, NAVD88, metres),
// sampled every map pixel (~0.35 m) and averaged with equal area weight.
import { blockRecords } from "../web/amber/atlas/records.js";
import { inside } from "../web/amber/atlas/geometry.js";
import { elevation, terrainMeta } from "../web/amber/atlas/terrain-data.js";
import { ATLAS_BLOCKS } from "../web/amber/atlas/blocks-config.js";
const FT = 0.3048, out = {};
for (const b of ATLAS_BLOCKS) {
  let n = 0, sum = 0, lo = Infinity, hi = -Infinity;
  for (const r of blockRecords.filter((r) => b.atlasIds.includes(r.id))) {
    const xs = r.polygon.map((p) => p[0]), ys = r.polygon.map((p) => p[1]);
    for (let y = Math.floor(Math.min(...ys)); y <= Math.max(...ys); y++)
      for (let x = Math.floor(Math.min(...xs)); x <= Math.max(...xs); x++)
        if (inside(x + 0.5, y + 0.5, r.polygon)) { const e = elevation(x + 0.5, y + 0.5); n++; sum += e; lo = Math.min(lo, e); hi = Math.max(hi, e); }
  }
  out[b.id] = { samples: n, meanM: +(sum / n).toFixed(1), meanFt: Math.round(sum / n / FT), minFt: Math.round(lo / FT), maxFt: Math.round(hi / FT) };
}
console.log(JSON.stringify({ source: terrainMeta.source, datum: terrainMeta.datum, blocks: out }, null, 1));
