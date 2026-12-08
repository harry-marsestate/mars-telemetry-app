// ingest-picovale core: WDDX parsing, Pacific stamps with a DST guard, the
// per-station catch-up plan, and the run loop. No I/O of its own: index.ts
// wires the Picovale fetch and the two database RPCs, the tests wire fixtures.
// docs/picovale-pipeline-plan.md §9.2.
import { withRetry } from "../_shared/retry.ts";

export const STAMP_FIELDS = ["YEAR", "MONTH", "DAY", "HOUR", "MIN"] as const;
export const LOOKBACK_CAP_DAYS = 31;   // older gaps are recorded as data loss, never fetched
export const CHUNK_DAYS = 3;           // ~100 KB per request for marsw
export const MAX_CHUNKS_PER_STATION = 4;
export const MAX_HOLE_CHUNKS_PER_RUN = 1;  // hole re-checks per station per run, on top of the forward chunks
export const STALE_AFTER_MIN = 45;
export const FUTURE_SKEW_MS = 5 * 60_000;
export const LAND_BATCH = 500;

// ── WDDX ────────────────────────────────────────────────────────────────

export class WddxError extends Error {}

export interface WddxTable {
  rowCount: number;
  // Upper-cased field name -> one value per row (null for <null/> or empty).
  fields: Map<string, (number | null)[]>;
}

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// Picovale answers with a ColdFusion QueryTable as WDDX 1.0. Field names come
// back in inconsistent case ('AIRTEMP' in fieldNames, 'airtemp' as the
// <field>), so every name is upper-cased. Anything that isn't a well-formed
// recordset (an IIS HTML error page, a truncated body, a field whose value
// count disagrees with rowCount) throws: the caller writes nothing from it.
export function parseWddx(body: string): WddxTable {
  const text = body.trim();
  if (!/^<wddxPacket\b/i.test(text) || !/<\/wddxPacket>\s*$/i.test(text)) throw new WddxError("not a WDDX packet");
  const rs = text.match(/<recordset\b([^>]*)>([\s\S]*)<\/recordset>/i);
  if (!rs) throw new WddxError("no recordset");
  const attr = (name: string) => rs[1].match(new RegExp(`\\b${name}\\s*=\\s*['"]([^'"]*)['"]`, "i"))?.[1];
  const rowCount = Number(attr("rowCount"));
  if (!Number.isInteger(rowCount) || rowCount < 0) throw new WddxError("bad rowCount");
  const declared = (attr("fieldNames") ?? "").split(",").map((f) => f.trim().toUpperCase()).filter(Boolean);
  const fields = new Map<string, (number | null)[]>();
  for (const m of rs[2].matchAll(/<field\s+name\s*=\s*['"]([^'"]+)['"]\s*(?:\/>|>([\s\S]*?)<\/field>)/gi)) {
    const name = m[1].trim().toUpperCase();
    if (fields.has(name)) throw new WddxError(`field ${name} appears twice`);
    const values: (number | null)[] = [];
    for (const v of (m[2] ?? "").matchAll(/<(number|null|string|boolean|dateTime)\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/gi)) {
      const tag = v[1].toLowerCase();
      if (tag === "null") { values.push(null); continue; }
      const raw = decode((v[2] ?? "").trim());
      if (tag !== "number") throw new WddxError(`field ${name}: unexpected <${tag}> value`);
      if (raw === "") { values.push(null); continue; }
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new WddxError(`field ${name}: not a number`);
      values.push(n);
    }
    if (values.length !== rowCount) throw new WddxError(`field ${name}: ${values.length} values for rowCount ${rowCount}`);
    fields.set(name, values);
  }
  const got = [...fields.keys()].sort().join(",");
  if (declared.length && [...declared].sort().join(",") !== got) throw new WddxError("fieldNames disagree with the <field> elements");
  for (const f of STAMP_FIELDS) if (!fields.has(f)) throw new WddxError(`no ${f} field`);
  return { rowCount, fields };
}

// ── Time ────────────────────────────────────────────────────────────────

const LA = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function pacificParts(ms: number): { y: number; mo: number; d: number; h: number; mi: number } {
  const p = Object.fromEntries(LA.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute };
}
export function pacificDate(ms: number): string {
  const p = pacificParts(ms);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}
export function localStamp(y: number, mo: number, d: number, h: number, mi: number): string {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${y}-${z(mo)}-${z(d)} ${z(h)}:${z(mi)}:00`;
}

export type StampResult = { ms: number } | { error: "nonexistent" | "invalid" };

// A Pacific wall-clock stamp -> the instant. 'pacific_wall' follows DST:
// a stamp inside the spring-forward gap (02:00-02:59 on the second Sunday of
// March) does not exist and is rejected; a stamp in the repeated fall-back hour
// (01:00-01:59 on the first Sunday of November) is PDT on its first pass and
// PST once the sequence has gone back (prevMs: the previous row's instant).
// 'fixed_pst' is UTC-8 all year (flip picovale.stations.dst_mode if Picovale
// says so; open question 1).
export function pacificToUtc(y: number, mo: number, d: number, h: number, mi: number, mode: "pacific_wall" | "fixed_pst", prevMs?: number): StampResult {
  if (![y, mo, d, h, mi].every(Number.isInteger) || mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59) return { error: "invalid" };
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).getUTCDate() !== d) return { error: "invalid" };
  if (mode === "fixed_pst") return { ms: wall + 8 * 3600_000 };
  const cands = [7, 8].map((off) => wall + off * 3600_000).filter((ms) => {
    const p = pacificParts(ms);
    return p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi;
  });
  if (cands.length === 0) return { error: "nonexistent" };
  if (cands.length === 1) return { ms: cands[0] };
  const [pdt, pst] = cands;  // pdt < pst
  return { ms: prevMs !== undefined && pdt <= prevMs ? pst : pdt };
}

// True inside the repeated fall-back hour (both offsets give this wall time).
export function isAmbiguous(y: number, mo: number, d: number, h: number, mi: number): boolean {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  return [7, 8].every((off) => {
    const p = pacificParts(wall + off * 3600_000);
    return p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi;
  });
}

// ── Rows ────────────────────────────────────────────────────────────────

export interface LandingRow { field: string; local_stamp: string; recorded_at: string; value: number }
export interface ExtractResult {
  rows: LandingRow[];
  stamps: number[];                 // distinct instants, ascending
  rejected: { nonexistent: number; invalid: number; future: number; null_values: number; ambiguous_dst_resolved: number };
  out_of_range: Record<string, number>;
}

export function extractRows(
  t: WddxTable, mode: "pacific_wall" | "fixed_pst", nowMs: number,
  plausible: Record<string, [number | null, number | null]> = {},
): ExtractResult {
  const col = (f: string) => t.fields.get(f)!;
  const data = [...t.fields.keys()].filter((f) => !(STAMP_FIELDS as readonly string[]).includes(f));
  const out: ExtractResult = { rows: [], stamps: [], rejected: { nonexistent: 0, invalid: 0, future: 0, null_values: 0, ambiguous_dst_resolved: 0 }, out_of_range: {} };
  // Rows in the order served (the API returns them in time order). Not
  // re-sorted: in the repeated fall-back hour the served order is the only
  // evidence of which pass a stamp belongs to.
  let prevMs: number | undefined;
  for (let i = 0; i < t.rowCount; i++) {
    const k = STAMP_FIELDS.map((f) => col(f)[i]);
    if (k.some((x) => x === null || x === undefined)) { out.rejected.invalid++; continue; }
    const [y, mo, d, h, mi] = k as number[];
    const wall = localStamp(y, mo, d, h, mi);
    const r = pacificToUtc(y, mo, d, h, mi, mode, prevMs);
    if ("ms" in r && mode === "pacific_wall" && isAmbiguous(y, mo, d, h, mi)) out.rejected.ambiguous_dst_resolved++;
    if ("error" in r) { out.rejected[r.error]++; continue; }
    if (r.ms > nowMs + FUTURE_SKEW_MS) { out.rejected.future++; continue; }
    prevMs = r.ms;
    out.stamps.push(r.ms);
    const iso = new Date(r.ms).toISOString();
    for (const f of data) {
      const v = col(f)[i];
      if (v === null || v === undefined) { out.rejected.null_values++; continue; }
      const [lo, hi] = plausible[f] ?? [null, null];
      if ((lo !== null && v < lo) || (hi !== null && v > hi)) out.out_of_range[f] = (out.out_of_range[f] ?? 0) + 1;
      out.rows.push({ field: f, local_stamp: wall, recorded_at: iso, value: v });
    }
  }
  out.stamps = [...new Set(out.stamps)].sort((a, b) => a - b);
  return out;
}

// Missing 15-min slots between consecutive stamps (a 30-min step = 1 missing).
// Stations stamp on their own drifting clocks, so a step of up to 22.5 min is
// one interval.
export function missingSlots(stamps: number[]): number {
  let n = 0;
  for (let i = 1; i < stamps.length; i++) n += Math.max(0, Math.round((stamps[i] - stamps[i - 1]) / 900_000) - 1);
  return n;
}

// ── Catch-up plan ───────────────────────────────────────────────────────

export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
export const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
export const apiDate = (date: string) => `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(2, 4)}`;  // MM/DD/YY

export interface Plan {
  start: string;                         // first Pacific day requested
  chunks: { from: string; to: string }[];
  capped_from: string | null;            // the watermark day, when the look-back cap cut it
  backlog_days: number;                  // days still to fetch after this run's chunks
}

// Whole Pacific days from the watermark's day to today, so a row stamped
// earlier on the watermark day that arrived late is still caught (the PK
// makes the re-pulled rows no-ops). Both bounds always set: the API silently
// ignores `from` without `to`. Oldest first, at most MAX_CHUNKS per run, so
// the watermark only moves forward and a long outage drains over a few runs.
export function planChunks(watermarkLocal: string | null, firstData: string, today: string): Plan {
  let start = watermarkLocal ? watermarkLocal.slice(0, 10) : firstData;
  if (start < firstData) start = firstData;
  const floor = addDays(today, -LOOKBACK_CAP_DAYS);
  let capped_from: string | null = null;
  if (start < floor) { capped_from = start; start = floor; }
  if (start > today) start = today;
  const chunks: { from: string; to: string }[] = [];
  for (let from = start; from <= today && chunks.length < MAX_CHUNKS_PER_STATION; from = addDays(from, CHUNK_DAYS)) {
    const to = addDays(from, CHUNK_DAYS - 1);
    chunks.push({ from, to: to > today ? today : to });
  }
  const lastTo = chunks.at(-1)!.to;
  return { start, chunks, capped_from, backlog_days: Math.max(0, dayDiff(lastTo, today)) };
}

// Hole re-check: the days before the forward plan's start that still have a
// gap (picovale_ingest_config().hole_days), grouped into contiguous runs of at
// most CHUNK_DAYS. The watermark jumps past an outage as soon as a station
// resumes, so readings Picovale receives later for those days (a logger
// uploading its buffer after its live readings) are only caught here. Each run
// re-requests MAX_HOLE_CHUNKS_PER_RUN of them, rotating by the 15-min run slot,
// so every hole is re-checked every few runs until it fills or leaves the
// 31-day look-back (the database's hole_days stops listing it).
export function planHoleChunks(holeDays: readonly string[] | null | undefined, forwardStart: string, slot: number): { all: { from: string; to: string }[]; pick: { from: string; to: string }[] } {
  const days = [...new Set(holeDays ?? [])].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < forwardStart).sort();
  const all: { from: string; to: string }[] = [];
  for (const d of days) {
    const last = all.at(-1);
    if (last && addDays(last.to, 1) === d && dayDiff(last.from, d) < CHUNK_DAYS) last.to = d;
    else all.push({ from: d, to: d });
  }
  const n = Math.min(MAX_HOLE_CHUNKS_PER_RUN, all.length);
  const off = all.length ? ((slot % all.length) + all.length) % all.length : 0;
  const pick = [...Array(n).keys()].map((i) => all[(off + i) % all.length]);
  return { all, pick };
}

// ── Run ─────────────────────────────────────────────────────────────────

export interface StationConfig {
  station_id: number; namekey: string; block_id: string; role: string;
  dst_mode: "pacific_wall" | "fixed_pst"; first_data_local: string;
  fields: { field: string; plausible_min: number | null; plausible_max: number | null }[];
  watermark_local: string | null; watermark_at: string | null;
  hole_days?: string[];             // Pacific days in the look-back with a gap (absent from older configs: none)
}
export interface IngestConfig { pacific_today: string; stations: StationConfig[] }
export interface FetchResult { status: number | null; contentType: string | null; body: string; latencyMs: number; networkError?: string }
export interface LandStats { received: number; inserted: number; revised_values: number }

export interface Deps {
  config: IngestConfig;
  fetchRange: (namekey: string, from: string, to: string) => Promise<FetchResult>;
  land: (namekey: string, rows: LandingRow[]) => Promise<LandStats>;
  nowMs: number;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
  pauseBetweenStationsMs?: number;
}

export interface StationReport {
  station_id: number; block_id: string;
  ok: boolean; api_ok: boolean; error: string | null;
  http_status: number | null; latency_ms: number[];
  watermark_before: string | null; watermark_after: string | null;
  chunks: { from: string; to: string; rows: number; status: number | null }[];
  capped_from: string | null; backlog_days: number;
  rows_fetched: number; inserted: number; duplicate: number; revised_values: number;
  hole_days: number; hole_chunks: { from: string; to: string; rows: number; status: number | null }[]; hole_inserted: number;
  missing_slots_fetched: number; rejected: ExtractResult["rejected"]; out_of_range: Record<string, number>;
  unknown_fields: string[]; missing_fields: string[];
  newest_at: string | null; newest_age_min: number | null; stale: boolean;
}

const snippet = (s: string) => s.replace(/\s+/g, " ").slice(0, 200);

export async function runIngest(deps: Deps): Promise<{ ok: boolean; status: number; stations: Record<string, StationReport>; rows_written: number }> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const stations: Record<string, StationReport> = {};
  let first = true;
  for (const s of deps.config.stations) {
    if (!first && deps.pauseBetweenStationsMs) await sleep(deps.pauseBetweenStationsMs);
    first = false;
    const plan = planChunks(s.watermark_local, s.first_data_local, deps.config.pacific_today);
    const rep: StationReport = {
      station_id: s.station_id, block_id: s.block_id, ok: true, api_ok: true, error: null, http_status: null, latency_ms: [],
      watermark_before: s.watermark_at, watermark_after: s.watermark_at, chunks: [], capped_from: plan.capped_from, backlog_days: plan.backlog_days,
      rows_fetched: 0, inserted: 0, duplicate: 0, revised_values: 0, missing_slots_fetched: 0,
      hole_days: (s.hole_days ?? []).length, hole_chunks: [], hole_inserted: 0,
      rejected: { nonexistent: 0, invalid: 0, future: 0, null_values: 0, ambiguous_dst_resolved: 0 }, out_of_range: {}, unknown_fields: [], missing_fields: [],
      newest_at: s.watermark_at, newest_age_min: null, stale: false,
    };
    const expected = new Set(s.fields.map((f) => f.field));
    const plausible = Object.fromEntries(s.fields.map((f) => [f.field, [f.plausible_min, f.plausible_max] as [number | null, number | null]]));
    const allStamps: number[] = [];
    // One chunk: fetch, parse, land. False (and rep.error set) stops the station.
    const doChunk = async (c: { from: string; to: string }, hole: boolean): Promise<boolean> => {
      const log = hole ? rep.hole_chunks : rep.chunks;
      const pre = hole ? "hole re-check: " : "";
      const res = await withRetry(
        () => deps.fetchRange(s.namekey, c.from, c.to),
        (r) => r.status === null || r.status === 429 || r.status >= 500,
        deps.retryDelaysMs, sleep,
      );
      rep.http_status = res.status;
      rep.latency_ms.push(res.latencyMs);
      if (res.status !== 200) {
        rep.ok = false; rep.api_ok = false;
        rep.error = pre + (res.status === null ? `network error: ${res.networkError ?? "unknown"}`
          : res.status === 500 ? `HTTP 500 (Picovale server fault, or a bad namekey) ${res.contentType ?? ""}: ${snippet(res.body)}`
          : `HTTP ${res.status} ${res.contentType ?? ""}: ${snippet(res.body)}`);
        log.push({ ...c, rows: 0, status: res.status });
        return false;
      }
      let table: WddxTable;
      try {
        table = parseWddx(res.body);
      } catch (e) {
        rep.ok = false; rep.api_ok = false;
        rep.error = pre + `unparseable response (${(e as Error).message}) ${res.contentType ?? ""}: ${snippet(res.body)}`;
        log.push({ ...c, rows: 0, status: res.status });
        return false;
      }
      const got = [...table.fields.keys()].filter((f) => !(STAMP_FIELDS as readonly string[]).includes(f));
      const unknown = got.filter((f) => !expected.has(f));
      const missing = table.rowCount > 0 ? [...expected].filter((f) => !table.fields.has(f)) : [];
      if (unknown.length || missing.length) {
        rep.ok = false;
        rep.unknown_fields = unknown; rep.missing_fields = missing;
        rep.error = pre + `field set changed: unknown [${unknown.join(",")}] missing [${missing.join(",")}] -- nothing written; update picovale.channels`;
        log.push({ ...c, rows: table.rowCount, status: res.status });
        return false;
      }
      const ex = extractRows(table, s.dst_mode, deps.nowMs, plausible);
      for (const k of Object.keys(ex.rejected) as (keyof ExtractResult["rejected"])[]) rep.rejected[k] += ex.rejected[k];
      for (const [f, n] of Object.entries(ex.out_of_range)) rep.out_of_range[f] = (rep.out_of_range[f] ?? 0) + n;
      if (!hole) allStamps.push(...ex.stamps);
      rep.rows_fetched += table.rowCount;
      log.push({ ...c, rows: table.rowCount, status: res.status });
      for (let i = 0; i < ex.rows.length; i += LAND_BATCH) {
        const st = await deps.land(s.namekey, ex.rows.slice(i, i + LAND_BATCH));
        rep.inserted += st.inserted;
        if (hole) rep.hole_inserted += st.inserted;
        rep.duplicate += st.received - st.inserted;
        rep.revised_values += st.revised_values;
      }
      if (ex.stamps.length) {
        const newest = new Date(ex.stamps.at(-1)!).toISOString();
        if (!rep.newest_at || newest > rep.newest_at) rep.newest_at = newest;
      }
      return true;
    };
    let okSoFar = true;
    for (const c of plan.chunks) if (!(okSoFar = await doChunk(c, false))) break;
    if (okSoFar) {
      const holes = planHoleChunks(s.hole_days, plan.start, Math.floor(deps.nowMs / 900_000));
      for (const c of holes.pick) if (!await doChunk(c, true)) break;
    }
    const uniq = [...new Set(allStamps)].sort((a, b) => a - b);
    rep.missing_slots_fetched = missingSlots(uniq);
    rep.watermark_after = rep.newest_at;
    if (rep.newest_at) {
      rep.newest_age_min = Math.round((deps.nowMs - Date.parse(rep.newest_at)) / 60_000);
      rep.stale = rep.newest_age_min > STALE_AFTER_MIN;
    } else {
      rep.stale = true;
    }
    stations[s.namekey] = rep;
  }
  const reps = Object.values(stations);
  const failed = reps.filter((r) => !r.ok).length;
  const rows_written = reps.reduce((a, r) => a + r.inserted, 0);
  const status = failed === 0 ? 200 : failed < reps.length ? 207 : 502;
  return { ok: failed === 0, status, stations, rows_written };
}

// Strip the sitekey (raw and URL-encoded) from anything that might be logged.
export function redact(text: string, secret: string | undefined): string {
  if (!secret) return text;
  return text.split(secret).join("REDACTED").split(encodeURIComponent(secret)).join("REDACTED");
}
