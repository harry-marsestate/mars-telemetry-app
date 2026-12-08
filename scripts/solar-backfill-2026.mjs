#!/usr/bin/env node
// PROPOSAL, awaiting the owner's approval (docs/SECURITY.md, "Solar 2026 gap").
// Backfills the ECMWF IFS solar (shortwave_radiation, W/m²) hours that were never imported:
// 2026-01-01 00:00 Pacific (08:00 UTC) up to the Picovale cutover, 2026-11-13 00:00 Pacific
// (08:00 UTC). Same source, model, sensor id, units and row shape as every other stored IFS
// row (ingest-climate-2026's buildRows; backfill_climate_round2.py wrote 2022-2025 the same way).
//   node scripts/solar-backfill-2026.mjs            dry run (default): fetch and count, write nothing
//   node scripts/solar-backfill-2026.mjs --apply    insert (ON CONFLICT DO NOTHING), then refresh daily_weather
// Rollback: delete from sensor_readings where metric_key = 'solar' and sensor_id = 'OM-IFS'
//   and recorded_at >= '2026-01-01T08:00:00Z' and recorded_at < '2026-11-13T08:00:00Z';
//   then the same refresh_daily_weather_range calls.
import { readFileSync } from "node:fs";
import pg from "pg";
import { archiveUrl, CLIMATE_SOURCES } from "../supabase/functions/ingest-climate-2026/window.ts";
import { harvestVintage } from "../supabase/functions/_shared/vintage.ts";

const APPLY = process.argv.includes("--apply");
const LO = Date.parse("2026-01-01T08:00:00Z"), HI = Date.parse("2026-11-13T08:00:00Z");
const src = CLIMATE_SOURCES.weather;
const url = archiveUrl("2026-01-01", "2026-11-13", ["shortwave_radiation"], src.model);
const res = await fetch(url), d = await res.json();
if (!res.ok || d.utc_offset_seconds !== 0 || d.hourly_units?.shortwave_radiation !== "W/m²") throw new Error(`unexpected response: ${res.status} ${JSON.stringify(d).slice(0, 200)}`);
const rows = [];
d.hourly.time.forEach((t, i) => {
  const ms = Date.parse(`${t}:00Z`), v = d.hourly.shortwave_radiation[i];
  if (ms < LO || ms >= HI || v == null) return;
  rows.push([new Date(ms).toISOString(), v, harvestVintage(ms)]);
});
const byVintage = rows.reduce((a, r) => ({ ...a, [r[2]]: (a[r[2]] || 0) + 1 }), {});
const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const db = new pg.Client({ connectionString: env.DATABASE_URL });
await db.connect();
try {
  await db.query("begin");
  if (!APPLY) await db.query("set transaction read only");
  const { rows: [{ n }] } = await db.query("select count(*)::int n from sensor_readings where metric_key = 'solar' and sensor_id = $1 and recorded_at >= $2 and recorded_at < $3", [src.sensor_id, new Date(LO), new Date(HI)]);
  console.log(JSON.stringify({ mode: APPLY ? "apply" : "dry run", model: src.model, would_write: rows.length, by_vintage: byVintage, already_stored_in_window: n }));
  if (APPLY) {
    for (let i = 0; i < rows.length; i += 1000) {
      const part = rows.slice(i, i + 1000);
      await db.query(`insert into sensor_readings (metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system, vintage)
        select 'solar', $1, null, null, t, v, $2, y from unnest($3::timestamptz[], $4::numeric[], $5::int[]) as x(t, v, y)
        on conflict (metric_key, sensor_id, recorded_at) do nothing`, [src.sensor_id, src.source_system, part.map((r) => r[0]), part.map((r) => r[1]), part.map((r) => r[2])]);
    }
    await db.query("select refresh_daily_weather_range(2026, '2026-01-01', '2026-10-31')");
    await db.query("select refresh_daily_weather_range(2027, '2026-11-01', '2026-11-12')");
  }
  await db.query(APPLY ? "commit" : "rollback");
} finally { await db.end(); }
