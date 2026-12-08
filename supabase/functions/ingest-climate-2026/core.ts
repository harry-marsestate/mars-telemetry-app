// Open-Meteo fetch and row building shared by the scheduled ingest
// (index.ts) and the one-time full-calendar-year backfill
// (scripts/climate-backfill/run.ts), so both write rows the same way: the
// same pinned model per metric group, the same labels, UTC stamping, scale,
// future-hour cutoff and vintage guard. Moved out of index.ts unchanged.
import { isTransientStatus, RETRY_DELAYS_MS, withRetry } from "../_shared/retry.ts";
import { archiveUrl, ELEVATION_M, harvestVintage, isEndDateOutOfRange, stampUtc, type ClimateSource } from "./window.ts";

export interface OpenMeteoResponse {
  elevation?: number;
  utc_offset_seconds?: number;
  hourly?: { time: string[]; [key: string]: unknown };
}
export interface FetchResult { data?: OpenMeteoResponse; error?: string; outOfRange?: boolean }

// Retries a 429/5xx or a dropped connection a couple of times
// (_shared/retry.ts) -- Open-Meteo's 503 "overloaded" on 2026-11-02 failed
// the whole day's run on a single try. fetchImpl/delays are for tests and
// the backfill (which waits longer between tries).
export async function fetchHourly(
  startDate: string, endDate: string, hourlyVars: string[], models?: string,
  opts: { fetchImpl?: typeof fetch; delaysMs?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<FetchResult> {
  const { transient: _transient, ...outcome } = await withRetry(
    () => fetchHourlyOnce(startDate, endDate, hourlyVars, models, opts.fetchImpl ?? fetch), (r) => !!r.transient,
    opts.delaysMs ?? RETRY_DELAYS_MS, opts.sleep);
  return outcome;
}

async function fetchHourlyOnce(
  startDate: string, endDate: string, hourlyVars: string[], models: string | undefined, fetchImpl: typeof fetch,
): Promise<FetchResult & { transient?: boolean }> {
  try {
    const resp = await fetchImpl(archiveUrl(startDate, endDate, hourlyVars, models));
    if (!resp.ok) {
      const text = await resp.text();
      return {
        error: `Open-Meteo ${resp.status}: ${text}`, outOfRange: isEndDateOutOfRange(resp.status, text),
        transient: isTransientStatus(resp.status),
      };
    }
    const data: OpenMeteoResponse = await resp.json();
    if (data.elevation == null || Math.abs(data.elevation - ELEVATION_M) > 1) {
      return { error: `elevation mismatch: got ${data.elevation}, expected ${ELEVATION_M} -- refusing to ingest` };
    }
    if (data.utc_offset_seconds !== 0) {
      return { error: `utc_offset_seconds is ${data.utc_offset_seconds}, expected 0 for timezone=UTC -- refusing to ingest` };
    }
    return { data };
  } catch (err) {
    // A network failure (no HTTP answer at all) is worth another try too.
    return { error: String(err), transient: true };
  }
}

export interface ClimateRow {
  metric_key: string; sensor_id: string; block_id: null; tank_id: null;
  recorded_at: string; value: number; source_system: string; vintage: number;
}
export interface BuiltRows {
  rows: ClimateRow[]; nulls: number; futureSkipped: number; unknownVintage: number; outside: number;
  missing: Set<number>; written: Set<number>;
}

// One metric's rows from a response. Never an hour after cutoffMs (not yet
// elapsed), never an hour whose vintage public.vintages lacks (counted, so
// the caller can fail loudly), never a null. `keep`, when given, limits the
// rows to the instants the caller asked for (the backfill's target window);
// hours outside it are counted in `outside`, not written.
export function buildRows(
  data: OpenMeteoResponse, variable: string, metricKey: string, scale: number, source: ClimateSource,
  knownVintages: Set<number>, cutoffMs: number, keep?: (ms: number) => boolean,
): BuiltRows {
  const times = data.hourly?.time ?? [];
  const values = (data.hourly?.[variable] as (number | null)[] | undefined) ?? [];
  const out: BuiltRows = { rows: [], nulls: 0, futureSkipped: 0, unknownVintage: 0, outside: 0, missing: new Set(), written: new Set() };
  for (let i = 0; i < times.length; i++) {
    const recordedAt = stampUtc(times[i]);
    const ms = Date.parse(recordedAt);
    if (keep && !keep(ms)) { out.outside++; continue; }
    if (ms > cutoffMs) { out.futureSkipped++; continue; }
    // Calendar-year vintage; refuse (loudly) a vintage public.vintages lacks.
    const vintage = harvestVintage(ms);
    if (!knownVintages.has(vintage)) { out.unknownVintage++; out.missing.add(vintage); continue; }
    const v = values[i];
    if (v == null) { out.nulls++; continue; }
    out.written.add(vintage);
    out.rows.push({
      metric_key: metricKey, sensor_id: source.sensor_id, block_id: null, tank_id: null,
      recorded_at: recordedAt, value: v * scale, source_system: source.source_system, vintage,
    });
  }
  return out;
}
