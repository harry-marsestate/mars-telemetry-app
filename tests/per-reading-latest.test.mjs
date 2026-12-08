// Daily check RED 2026-11-28 regression (engine patch per-reading-latest).
// Fixture = production on 2026-11-28 19:27 UTC: station marssm1 (1077, Block 3
// soil) silent since 05:12 UTC, every other series current to 19:12-19:20.
// The headline of a reading is latest_reading(metric, asOf = the view's end);
// before the fix the view's end was real_climate_as_of_ts (the OLDEST series'
// newest), so wind's headline was the 05:12 reading.
//
//   node --test tests/per-reading-latest.test.mjs
//   AMBER_ENGINE=/path/to/old/engine.js node --test tests/per-reading-latest.test.mjs   # must fail before the fix
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const engine = readFileSync(process.env.AMBER_ENGINE || new URL("../web/amber/engine/engine.js", import.meta.url), "utf8");
const fn = (name) => { const i = engine.indexOf(`function ${name}(`); if (i < 0) return ""; return engine.slice(engine.lastIndexOf("\n", i) + 1, engine.indexOf("\n}\n", i) + 2); };

// Newest stored reading per (metric, block) -- the fixture's raw rows reduced to their newest instants,
// plus one older row per series so a lookup at an earlier as-of finds that one.
const T = (s) => +new Date(s);
const NEWEST = {
  air_temp: { _: "2026-11-28T19:12:00Z" }, humidity: { _: "2026-11-28T19:12:00Z" }, precipitation: { _: "2026-11-28T19:12:00Z" },
  soil_temp: { _: "2026-11-28T19:12:00Z" }, solar: { _: "2026-11-28T19:12:00Z" },
  wind_speed: { _: "2026-11-28T19:12:00Z" }, wind_dir: { _: "2026-11-28T19:12:00Z" },
  soil_moisture_8in: { B1: "2026-11-28T19:12:00Z", B2: "2026-11-28T19:20:00Z", B3: "2026-11-28T05:12:00Z" },
  soil_moisture_16in: { B1: "2026-11-28T19:12:00Z", B2: "2026-11-28T19:20:00Z", B3: "2026-11-28T05:12:00Z" },
};
const rows = Object.entries(NEWEST).flatMap(([m, per]) => Object.entries(per).flatMap(([b, t]) => {
  const out = []; for (let x = T(t); x >= T("2026-11-27T00:00:00Z"); x -= 15 * 60e3) out.push({ m, b: b === "_" ? null : b, t: x }); return out;
}));
// real_climate_as_of_ts(): min over the required series of each one's newest (per block).
const REQUIRED = ["air_temp", "humidity", "precipitation", "soil_temp", "soil_moisture_8in", "soil_moisture_16in"];
const SHARED = new Date(Math.min(...REQUIRED.flatMap((m) => Object.values(NEWEST[m]).map(T))));
// latest_reading(p_metric, p_block, p_vintage, p_as_of): newest row at or before p_as_of.
const latestReading = (m, block, asOf) => { const r = rows.filter((x) => x.m === m && (block == null || x.b === block) && x.t <= +asOf); return r.length ? new Date(Math.max(...r.map((x) => x.t))) : null; };
const sb = { rpc: async (name, a) => { assert.equal(name, "latest_reading"); const t = latestReading(a.p_metric, a.p_block, new Date(a.p_as_of)); return { data: t ? [{ t: t.toISOString(), v: 1 }] : [], error: null }; } };

async function boot(vintages = [2027]) {
  const src = `${fn("ambMetricNewest")}\n${fn("realClimateSeriesEnd")}\nreturn { realClimateSeriesEnd, ambMetricNewest: typeof ambMetricNewest === 'function' ? ambMetricNewest : null };`;
  const args = ["CURRENT", "REAL_CLIMATE_RAW_METRICS", "sb", "realClimateAsOfCurrentTs", "realClimateAsOfCurrent", "isRealClimateVintage", "seriesEndReal", "pacificWallTime", "state", "REAL_METRIC_NEWEST"];
  const vals = [2027, [...Object.keys(NEWEST), "soil_moisture"], sb, SHARED, "2026-11-27", (m, v) => v === 2027, (v, align) => (align ? new Date(`${v - 1}-11-01T08:00:00Z`) : new Date(`${v}-10-31T23:59:59Z`)), () => SHARED, { vineyard: { vintages } }];
  // The engine's session refresh fills REAL_METRIC_NEWEST (when the patch exists).
  const probe = new Function(...args, src)(...vals, new Map());
  const map = probe.ambMetricNewest ? await probe.ambMetricNewest() : new Map();
  return new Function(...args, src)(...vals, map).realClimateSeriesEnd;
}

test("fixture: today's shape, the shared as-of is the silent station's 05:12", () => {
  assert.equal(SHARED.toISOString(), "2026-11-28T05:12:00.000Z");
});

test("one station stale: the wind headline is wind's own newest reading (19:12), not 05:12", async () => {
  const end = await boot();
  const head = latestReading("wind_speed", null, end("wind_speed", 2027));
  assert.equal(head?.toISOString(), "2026-11-28T19:12:00.000Z");
  // and the compass reads wind_dir at that same instant
  assert.equal(latestReading("wind_dir", null, head)?.toISOString(), "2026-11-28T19:12:00.000Z");
});

test("one station stale: every other current reading ends at its own newest", async () => {
  const end = await boot();
  for (const m of ["air_temp", "humidity", "precipitation", "soil_temp", "solar"]) assert.equal(latestReading(m, null, end(m, 2027))?.toISOString(), "2026-11-28T19:12:00.000Z", m);
  // soil: the newest of the viewer's blocks; the silent block's own headline is still its real last reading
  assert.equal(end("soil_moisture_8in", 2027).toISOString(), "2026-11-28T19:20:00.000Z");
  assert.equal(latestReading("soil_moisture_8in", "B3", end("soil_moisture_8in", 2027))?.toISOString(), "2026-11-28T05:12:00.000Z");
});

test("one station stale: comparing with the current vintage, the axis ends at wind's own newest", async () => {
  const end = await boot([2026, 2027]);
  assert.equal(end("wind_speed", 2027, true).toISOString(), "2026-11-28T19:12:00.000Z");
});
