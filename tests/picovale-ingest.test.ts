// ingest-picovale: parser, DST guard, catch-up plan and the run loop, against
// the redacted discovery fixtures (tests/fixtures/picovale/). No network.
//   npx deno test --no-lock --config supabase/functions/mcp/deno.json -A tests/picovale-ingest.test.ts
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  addDays, apiDate, CHUNK_DAYS, extractRows, MAX_HOLE_CHUNKS_PER_RUN, pacificDate, planHoleChunks, type FetchResult, type IngestConfig, isAmbiguous, type LandingRow, missingSlots, pacificToUtc, parseWddx,
  planChunks, redact, runIngest, STAMP_FIELDS, type StationConfig, type WddxTable, WddxError,
} from "../supabase/functions/ingest-picovale/core.ts";
import { summarizePicovale } from "../supabase/functions/_shared/ingestion-log.ts";

const FX = new URL("./fixtures/picovale/", import.meta.url);
const fx = (name: string) => Deno.readTextFileSync(new URL(name, FX));
const RANGE = (k: string) => fx(`range_2026-11-12_2026-11-18_${k}.xml`);
const NOW = Date.parse("2026-11-18T13:30:00Z"); // 05:30 PST, just after discovery

Deno.test("parse: full ranges, case-insensitive field names, row counts as discovered", () => {
  const counts: Record<string, number> = { marsw: 552, marssm1: 543, marssm2: 551 };
  for (const [k, n] of Object.entries(counts)) {
    const t = parseWddx(RANGE(k));
    assertEquals(t.rowCount, n, k);
    for (const f of STAMP_FIELDS) assert(t.fields.has(f));
  }
  const w = parseWddx(RANGE("marsw"));
  // fieldNames says AIRTEMP/PRECIP, the <field> elements say airtemp/precip.
  assert(w.fields.has("AIRTEMP") && w.fields.has("PRECIP") && !w.fields.has("airtemp"));
  assertEquals([...w.fields.keys()].length, 19);
  assertEquals(parseWddx(fx("oneday_marsw.xml")).rowCount, 96);
});

Deno.test("parse: empty range is 0 rows; HTML 500 page, truncation and count mismatch are refused", () => {
  const e = parseWddx(fx("empty_marsw.xml"));
  assertEquals(e.rowCount, 0);
  assertEquals(extractRows(e, "pacific_wall", NOW).rows.length, 0);
  assertThrows(() => parseWddx(fx("bad_namekey_500.html")), WddxError, "not a WDDX packet");
  const full = fx("latest_marsw.xml");
  assertThrows(() => parseWddx(full.slice(0, full.length - 40)), WddxError);
  assertThrows(() => parseWddx(full.replace("rowCount='1'", "rowCount='2'")), WddxError, "values for rowCount");
  assertThrows(() => parseWddx(full.replace("<number>43.9</number>", "<string>x</string>")), WddxError, "unexpected <string>");
});

Deno.test("rows: Pacific wall time -> UTC, 15-min cadence, the known gaps, plausibility counted not dropped", () => {
  const t = parseWddx(RANGE("marsw"));
  const ex = extractRows(t, "pacific_wall", NOW, { BATTERY: [11, 15] });
  assertEquals(ex.stamps.length, 552);
  assertEquals(ex.rows.length, 552 * 14);
  assertEquals(ex.rows[0].local_stamp, "2026-11-12 11:14:00");
  assertEquals(ex.rows[0].recorded_at, "2026-11-12T19:14:00.000Z"); // PST = UTC-8
  assertEquals(missingSlots(ex.stamps), 1);  // around 2026-11-16 13:12 PST
  assertEquals(missingSlots(extractRows(parseWddx(RANGE("marssm1")), "pacific_wall", NOW).stamps), 2);
  assertEquals(missingSlots(extractRows(parseWddx(RANGE("marssm2")), "pacific_wall", NOW).stamps), 0);
  const sm2 = extractRows(parseWddx(RANGE("marssm2")), "pacific_wall", NOW, { BATTERY: [11, 15] });
  assertEquals(sm2.out_of_range, { BATTERY: 1 }); // the 22.3 V glitch, stored and counted
  assert(sm2.rows.some((r) => r.field === "BATTERY" && r.value === 22.3));
  // A row more than 5 min in the future (station clock skew) is rejected.
  const early = extractRows(t, "pacific_wall", Date.parse("2026-11-14T12:00:00Z"));
  assert(early.rejected.future > 0 && early.stamps.every((ms) => ms <= Date.parse("2026-11-14T12:05:00Z")));
});

Deno.test("DST: spring-forward gap rejected, fall-back hour PDT then PST by served order, fixed_pst mode", () => {
  // 2027-03-14 02:30 does not exist in Pacific time.
  assertEquals(pacificToUtc(2027, 3, 14, 2, 30, "pacific_wall"), { error: "nonexistent" });
  assertEquals(pacificToUtc(2027, 3, 14, 3, 0, "pacific_wall"), { ms: Date.parse("2027-03-14T10:00:00Z") });
  // 2027-11-07 01:30 happens twice.
  assert(isAmbiguous(2027, 11, 7, 1, 30) && !isAmbiguous(2027, 11, 7, 2, 30));
  assertEquals(pacificToUtc(2027, 11, 7, 1, 30, "pacific_wall"), { ms: Date.parse("2027-11-07T08:30:00Z") });
  assertEquals(pacificToUtc(2027, 11, 7, 1, 12, "pacific_wall", Date.parse("2027-11-07T08:57:00Z")), { ms: Date.parse("2027-11-07T09:12:00Z") });
  assertEquals(pacificToUtc(2027, 7, 1, 12, 0, "fixed_pst"), { ms: Date.parse("2027-07-01T20:00:00Z") });
  assertEquals(pacificToUtc(2027, 2, 30, 0, 0, "pacific_wall"), { error: "invalid" });
  // A served fall-back sequence 00:57, 01:12 ... 01:57, 01:12 ... 01:57, 02:12 maps to strictly increasing instants.
  const walls: [number, number][] = [[0, 57], [1, 12], [1, 27], [1, 42], [1, 57], [1, 12], [1, 27], [1, 42], [1, 57], [2, 12]];
  const t = table(walls.map(([h, mi]) => [2027, 11, 7, h, mi, 50]));
  const ex = extractRows(t, "pacific_wall", Date.parse("2027-11-08T00:00:00Z"));
  assertEquals(ex.stamps.length, 10);
  assertEquals(missingSlots(ex.stamps), 0);
  assertEquals(ex.rejected.ambiguous_dst_resolved, 8);
  assertEquals(new Date(ex.stamps[5]).toISOString(), "2027-11-07T09:12:00.000Z");
});

Deno.test("plan: whole Pacific days from the watermark day, both bounds, 3-day chunks, 4 per run, 31-day cap", () => {
  assertEquals(apiDate("2026-11-12"), "11/12/26");
  assertEquals(planChunks(null, "2026-11-12", "2026-11-18"), {
    start: "2026-11-12", capped_from: null, backlog_days: 0,
    chunks: [{ from: "2026-11-12", to: "2026-11-14" }, { from: "2026-11-15", to: "2026-11-17" }, { from: "2026-11-18", to: "2026-11-18" }],
  });
  // Steady state: the watermark's own day again (late rows earlier that day are caught).
  assertEquals(planChunks("2026-11-18 05:12:00", "2026-11-12", "2026-11-18").chunks, [{ from: "2026-11-18", to: "2026-11-18" }]);
  assertEquals(planChunks("2026-11-18 23:57:00", "2026-11-12", "2026-11-19").chunks, [{ from: "2026-11-18", to: "2026-11-19" }]);
  // A 20-day outage drains oldest first: 12 days this run, 8 left.
  const p = planChunks("2026-12-01 10:00:00", "2026-11-12", "2026-12-21");
  assertEquals(p.chunks.length, 4);
  assertEquals([p.chunks[0].from, p.chunks[3].to, p.backlog_days], ["2026-12-01", "2026-12-12", 9]);
  // Beyond 31 days: start at today - 31 and record the loss.
  const c = planChunks("2026-11-20 08:00:00", "2026-11-12", "2027-01-15");
  assertEquals([c.start, c.capped_from], ["2026-12-15", "2026-11-20"]);
});

// ── run loop against a fake Picovale built from the fixtures ───────────

type Row = [number, number, number, number, number, ...number[]];
function table(rows: Row[], fields = ["BATTERY"]): WddxTable {
  const names = [...STAMP_FIELDS, ...fields];
  return { rowCount: rows.length, fields: new Map(names.map((n, j) => [n, rows.map((r) => r[j] ?? null)])) };
}
function toWddx(t: WddxTable, keep: (i: number) => boolean): string {
  const idx = [...Array(t.rowCount).keys()].filter(keep);
  const names = [...t.fields.keys()];
  const flds = names.map((n) => `<field name='${n.toLowerCase()}'>${idx.map((i) => `<number>${t.fields.get(n)![i]}</number>`).join("")}</field>`).join("");
  return `<wddxPacket version='1.0'><header/><data><recordset rowCount='${idx.length}' fieldNames='${names.join(",")}' type='coldfusion.sql.QueryTable'>${flds}</recordset></data></wddxPacket>`;
}
const SOURCE: Record<string, WddxTable> = Object.fromEntries(["marsw", "marssm1", "marssm2"].map((k) => [k, parseWddx(RANGE(k))]));
const dayOf = (t: WddxTable, i: number) => {
  const g = (f: string) => String(t.fields.get(f)![i]).padStart(2, "0");
  return `${t.fields.get("YEAR")![i]}-${g("MONTH")}-${g("DAY")}`;
};
const stampOf = (t: WddxTable, i: number) => {
  const g = (f: string) => String(t.fields.get(f)![i]).padStart(2, "0");
  return `${dayOf(t, i)} ${g("HOUR")}:${g("MIN")}:00`;
};

// The same rule as picovale_ingest_config().hole_days (migration
// 20261203120000): every Pacific day touched by a gap of >= 1 missing 15-min
// slot between consecutive stored stamps, within the 31-day look-back.
function holeDaysOf(stampsMs: number[], today: string, firstData: string): string[] {
  const u = [...new Set(stampsMs)].sort((a, b) => a - b);
  const out = new Set<string>();
  for (let i = 1; i < u.length; i++) {
    if (Math.round((u[i] - u[i - 1]) / 900_000) - 1 < 1) continue;
    for (let d = pacificDate(u[i - 1]); d <= pacificDate(u[i]); d = addDays(d, 1)) {
      if (d >= addDays(today, -31) && d >= firstData) out.add(d);
    }
  }
  return [...out].sort();
}

class FakeWorld {
  store = new Map<string, LandingRow & { namekey: string }>();
  calls: { namekey: string; from: string; to: string }[] = [];
  down = new Set<string>();      // namekeys answering 500
  visibleUntil = "9999";         // local stamps after this are not published yet (outage)
  hidden: (namekey: string, localStamp: string) => boolean = () => false;  // published later (buffered upload)
  holeRecheck = true;            // false: a config without hole_days (the pre-fix behaviour)
  fieldsOf: Record<string, string[]> = Object.fromEntries(Object.entries(SOURCE).map(([k, t]) => [k, [...t.fields.keys()].filter((f) => !(STAMP_FIELDS as readonly string[]).includes(f))]));
  ids: Record<string, [number, string]> = { marsw: [1065, "B1"], marssm2: [1078, "B2"], marssm1: [1077, "B3"] };

  config(today: string): IngestConfig {
    return {
      pacific_today: today,
      stations: Object.keys(this.ids).map((namekey): StationConfig => {
        const mine = [...this.store.values()].filter((r) => r.namekey === namekey);
        const wl = mine.reduce<string | null>((a, r) => (a === null || r.local_stamp > a ? r.local_stamp : a), null);
        const wa = mine.reduce<string | null>((a, r) => (a === null || r.recorded_at > a ? r.recorded_at : a), null);
        return {
          station_id: this.ids[namekey][0], namekey, block_id: this.ids[namekey][1], role: namekey === "marsw" ? "weather+soil" : "soil",
          dst_mode: "pacific_wall", first_data_local: "2026-11-12",
          fields: this.fieldsOf[namekey].map((field) => ({ field, plausible_min: field === "BATTERY" ? 11 : null, plausible_max: field === "BATTERY" ? 15 : null })),
          watermark_local: wl, watermark_at: wa ? new Date(wa).toISOString() : null,
          ...(this.holeRecheck ? { hole_days: holeDaysOf(mine.map((r) => Date.parse(r.recorded_at)), today, "2026-11-12") } : {}),
        };
      }),
    };
  }
  fetchRange = (namekey: string, from: string, to: string): Promise<FetchResult> => {
    this.calls.push({ namekey, from, to });
    if (this.down.has(namekey)) return Promise.resolve({ status: 500, contentType: "text/html", body: fx("bad_namekey_500.html"), latencyMs: 1 });
    const t = SOURCE[namekey];
    const body = toWddx(t, (i) => dayOf(t, i) >= from && dayOf(t, i) <= to && stampOf(t, i) <= this.visibleUntil && !this.hidden(namekey, stampOf(t, i)));
    return Promise.resolve({ status: 200, contentType: "text/xml;charset=UTF-8", body, latencyMs: 1 });
  };
  land = (namekey: string, rows: LandingRow[]) => {
    let inserted = 0, revised = 0;
    for (const r of rows) {
      const k = `${namekey}|${r.field}|${r.recorded_at}`;
      const old = this.store.get(k);
      if (old) { if (old.value !== r.value) revised++; continue; }
      this.store.set(k, { ...r, namekey });
      inserted++;
    }
    return Promise.resolve({ received: rows.length, inserted, revised_values: revised });
  };
  run(today: string, nowMs: number) {
    return runIngest({ config: this.config(today), fetchRange: this.fetchRange, land: this.land, nowMs, sleep: () => Promise.resolve(), retryDelaysMs: [0, 0] });
  }
}

Deno.test("run: first run backfills from 2026-11-12, a second run adds no duplicates", async () => {
  const w = new FakeWorld();
  const r1 = await w.run("2026-11-18", NOW);
  assertEquals(r1.status, 200);
  assertEquals(r1.rows_written, 552 * 14 + 543 * 7 + 551 * 7);
  assertEquals(Object.fromEntries(Object.entries(r1.stations).map(([k, v]) => [k, [v.rows_fetched, v.chunks.length, v.missing_slots_fetched]])),
    { marsw: [552, 3, 1], marssm2: [551, 3, 0], marssm1: [543, 3, 2] });
  // Every request carried both bounds and stayed within 3 days.
  assert(w.calls.every((c) => c.from <= c.to && c.from >= "2026-11-12"));
  for (const s of Object.values(r1.stations)) assert(!s.stale && s.newest_age_min! < 45, JSON.stringify(s));
  const n = w.store.size;
  const r2 = await w.run("2026-11-18", NOW + 15 * 60_000);
  assertEquals([r2.status, r2.rows_written, w.store.size], [200, 0, n]);
  assertEquals(r2.stations.marsw.chunks, [{ from: "2026-11-18", to: "2026-11-18", rows: 21, status: 200 }]);
  // Forward chunk (21 stamps) plus this run's hole re-check (the fixture's own
  // one-slot gap), 14 fields each, all already stored.
  const holeRows = r2.stations.marsw.hole_chunks.reduce((a, c) => a + c.rows, 0);
  assertEquals(r2.stations.marsw.hole_chunks.length, 1);
  assertEquals([r2.stations.marsw.duplicate, r2.stations.marsw.hole_inserted], [(21 + holeRows) * 14, 0]);
  assertEquals(r2.stations.marsw.revised_values, 0);
  const s = summarizePicovale(r2);
  assertEquals([s.rows_written, s.error], [0, null]);
});

Deno.test("run: Starlink outage -- all stations stale while the API answers, then catch-up fills the gap", async () => {
  const w = new FakeWorld();
  w.visibleUntil = "2026-11-14 06:00:00";
  const r1 = await w.run("2026-11-14", Date.parse("2026-11-14T14:00:00Z"));
  assert(r1.ok);
  const afterOutage = Date.parse("2026-11-17T20:00:00Z"); // 3 days later, nothing new published
  const r2 = await w.run("2026-11-17", afterOutage);
  assert(r2.ok, "the pipeline itself is healthy");
  assert(Object.values(r2.stations).every((s) => s.stale && s.api_ok && s.inserted === 0));
  w.visibleUntil = "9999"; // uplink back: the base station's buffer is published
  const r3 = await w.run("2026-11-18", NOW);
  assert(Object.values(r3.stations).every((s) => !s.stale && s.inserted > 0));
  assertEquals(r3.stations.marsw.chunks[0].from, "2026-11-14"); // from the watermark's day
  // Same final contents as an uninterrupted backfill.
  const ref = new FakeWorld();
  await ref.run("2026-11-18", NOW);
  assertEquals(w.store.size, ref.store.size);
});

Deno.test("run: a station answering HTTP 500 (bad namekey) fails alone -- 207, others land, no URL or key in the detail", async () => {
  const w = new FakeWorld();
  w.down.add("marssm1");
  const r = await w.run("2026-11-18", NOW);
  assertEquals(r.status, 207);
  assert(!r.stations.marssm1.ok && !r.stations.marssm1.api_ok && r.stations.marssm1.inserted === 0);
  assert(r.stations.marssm1.error!.startsWith("HTTP 500 (Picovale server fault, or a bad namekey)"));
  assertEquals(r.stations.marssm1.chunks.length, 1); // stops at the first failed chunk: the watermark can't skip ahead
  assert(r.stations.marsw.ok && r.stations.marssm2.ok);
  assertEquals(w.calls.filter((c) => c.namekey === "marssm1").length, 3); // 1 try + 2 retries
  const s = summarizePicovale(r);
  assert(s.error!.includes("marssm1: HTTP 500"));
  assert(!JSON.stringify(r).includes("sitekey") && !JSON.stringify(r).includes("api.cfc"));
  // all down -> 502
  ["marsw", "marssm2"].forEach((k) => w.down.add(k));
  assertEquals((await w.run("2026-11-18", NOW)).status, 502);
});

Deno.test("run: a changed field set writes nothing for that station", async () => {
  const w = new FakeWorld();
  w.fieldsOf.marssm2 = w.fieldsOf.marssm2.filter((f) => f !== "SM6");
  const r = await w.run("2026-11-18", NOW);
  assertEquals(r.status, 207);
  assertEquals(r.stations.marssm2.unknown_fields, ["SM6"]);
  assertEquals(r.stations.marssm2.inserted, 0);
});

Deno.test("plan: hole days before the forward start, contiguous 3-day chunks, one per run, rotating", () => {
  assertEquals([CHUNK_DAYS, MAX_HOLE_CHUNKS_PER_RUN], [3, 1]);
  const days = ["2026-11-24", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-05"];
  const h = planHoleChunks(days, "2026-12-05", 0);
  // 12-05 is the forward plan's own day: not a hole chunk.
  assertEquals(h.all, [{ from: "2026-11-24", to: "2026-11-24" }, { from: "2026-11-27", to: "2026-11-29" }, { from: "2026-11-30", to: "2026-12-02" }]);
  assertEquals(h.pick, [h.all[0]]);
  // Successive 15-min slots walk every chunk.
  assertEquals([1, 2, 3].map((k) => planHoleChunks(days, "2026-12-05", k).pick[0]), [h.all[1], h.all[2], h.all[0]]);
  assertEquals(planHoleChunks([], "2026-12-05", 7), { all: [], pick: [] });
  assertEquals(planHoleChunks(undefined, "2026-12-05", 7).pick, []);
  assertEquals(planHoleChunks(["junk", "2026-12-06"], "2026-12-05", 0).all, []);
});

// The 2026-11-27..12-02 marssm1 shape: the station goes silent, resumes with
// live readings first (the watermark jumps past the outage), and Picovale
// only receives the buffered readings for the silent span later.
const SILENT = (k: string, stamp: string) => k === "marssm1" && stamp > "2026-11-14 06:00:00" && stamp < "2026-11-16 12:00:00";

Deno.test("run: late data for a span behind the watermark is back-filled by the hole re-check, without duplicates", async () => {
  const ref = new FakeWorld();
  await ref.run("2026-11-18", NOW);
  const refRows = [...ref.store.values()].filter((r) => r.namekey === "marssm1").length;

  const w = new FakeWorld();
  w.hidden = SILENT;
  await w.run("2026-11-18", NOW);                        // backfill: the silent span is absent at Picovale
  const mine = () => [...w.store.values()].filter((r) => r.namekey === "marssm1").length;
  const before = mine();
  assert(before < refRows);
  const cfg = w.config("2026-11-18").stations.find((s) => s.namekey === "marssm1")!;
  assertEquals(cfg.watermark_local!.slice(0, 10), "2026-11-18");        // jumped past the outage
  assert(["2026-11-14", "2026-11-15", "2026-11-16"].every((d) => cfg.hole_days!.includes(d)), JSON.stringify(cfg.hole_days));

  w.hidden = () => false;                                // the logger uploads its buffer
  let filled = 0;
  for (let k = 1; k <= 8; k++) {                         // a couple of hours of 15-min runs
    const r = await w.run("2026-11-18", NOW + k * 15 * 60_000);
    assert(r.ok, JSON.stringify(r.stations.marssm1.error));
    assert(r.stations.marssm1.hole_chunks.length <= MAX_HOLE_CHUNKS_PER_RUN);
    assertEquals(r.stations.marssm1.chunks, [{ from: "2026-11-18", to: "2026-11-18", rows: r.stations.marssm1.chunks[0].rows, status: 200 }]);
    filled += r.stations.marssm1.hole_inserted;
  }
  assertEquals(mine(), refRows);                          // exactly what an uninterrupted backfill holds
  assertEquals(filled, refRows - before);
  assertEquals(w.store.size, ref.store.size);
  // Every request stayed bounded: <= 3 days, both bounds.
  assert(w.calls.every((c) => c.from <= c.to && addDays(c.from, CHUNK_DAYS - 1) >= c.to));

  // The pre-fix pull (no hole_days) never asks for those days again.
  const old = new FakeWorld();
  old.hidden = SILENT;
  old.holeRecheck = false;
  await old.run("2026-11-18", NOW);
  old.hidden = () => false;
  for (let k = 1; k <= 8; k++) await old.run("2026-11-18", NOW + k * 15 * 60_000);
  assert([...old.store.values()].filter((r) => r.namekey === "marssm1").length < refRows);
});

Deno.test("run: idempotent -- after healing, re-running inserts nothing and revises nothing", async () => {
  const w = new FakeWorld();
  w.hidden = SILENT;
  await w.run("2026-11-18", NOW);
  w.hidden = () => false;
  for (let k = 1; k <= 8; k++) await w.run("2026-11-18", NOW + k * 15 * 60_000);
  const n = w.store.size;
  for (let k = 9; k <= 16; k++) {                        // every hole chunk re-requested again
    const r = await w.run("2026-11-18", NOW + k * 15 * 60_000);
    assertEquals([r.rows_written, r.stations.marssm1.hole_inserted, r.stations.marssm1.revised_values], [0, 0, 0]);
  }
  assertEquals(w.store.size, n);
  // A genuine outage (Picovale never has the rows) stays a hole: re-checked, nothing invented.
  const g = new FakeWorld();
  g.hidden = SILENT;
  for (let k = 0; k <= 8; k++) await g.run("2026-11-18", NOW + k * 15 * 60_000);
  assert(![...g.store.values()].some((r) => r.namekey === "marssm1" && SILENT("marssm1", r.local_stamp)));
  assert(g.config("2026-11-18").stations.find((s) => s.namekey === "marssm1")!.hole_days!.includes("2026-11-15"));
});

Deno.test("run: a failing hole re-check fails the station like any chunk (forward rows already landed)", async () => {
  const w = new FakeWorld();
  w.hidden = SILENT;
  await w.run("2026-11-18", NOW);
  const orig = w.fetchRange;
  w.fetchRange = (k, from, to) => (k === "marssm1" && from < "2026-11-18")
    ? Promise.resolve({ status: 500, contentType: "text/html", body: "x", latencyMs: 1 }) : orig(k, from, to);
  const r = await w.run("2026-11-18", NOW + 15 * 60_000);
  assertEquals(r.status, 207);
  assert(r.stations.marssm1.error!.startsWith("hole re-check: HTTP 500"));
  assertEquals(r.stations.marssm1.chunks[0].status, 200);
});

Deno.test("redact: raw and URL-encoded key", () => {
  const k = "ab/c+d=";
  assertEquals(redact(`x ${k} y ${encodeURIComponent(k)}`, k), "x REDACTED y REDACTED");
  assertEquals(redact("nothing", undefined), "nothing");
});

Deno.test("no hard-coded vintage and no write outside the landing RPC in the function", () => {
  const src = Deno.readTextFileSync(new URL("../supabase/functions/ingest-picovale/index.ts", import.meta.url))
    + Deno.readTextFileSync(new URL("../supabase/functions/ingest-picovale/core.ts", import.meta.url));
  const code = src.replace(/\/\/.*$/gm, "");
  assert(!/vintage/i.test(code), "phase 1 stores no vintage; phase 2 derives it via the shared rule");
  assert(!/sensor_readings|daily_weather|\.from\(/.test(code));
  assert(!/console\.(log|error)\([^)]*(url|sitekey)/i.test(src));
});
