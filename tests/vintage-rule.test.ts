// "Current vintage" is one rule everywhere (docs/SECURITY.md, "Vintage =
// Nov 1 - Oct 31"): vintage N runs Nov 1 of N-1 - Oct 31 of N, Pacific. Checked here: the
// shared module, the dashboard's copy, P3 (imports the shared one), the Python
// ingestion's ingestion/vintage.py, chat's and the gateway's defaults, and the
// P4 check -- around 31 Oct / 1 Nov (also the DST day), 31 Dec / 1 Jan, 1 Apr
// and a leap day.
//   npx deno test --no-lock --config supabase/functions/mcp/deno.json -A tests/vintage-rule.test.ts
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import {
  currentVintage, harvestVintage, latestCompleteVintage, seasonEnded, seasonStarted, vintageContext, vintageFirstDay, vintageLastDay, vintageOfDate, vintagesThrough,
} from "../supabase/functions/_shared/vintage.ts";
import { runTool, setToolClockForTests } from "../supabase/functions/chat/tools.ts";
import { runDataTool } from "../supabase/functions/mcp/data-tools.ts";
import { withGatewayVintageCheck } from "../supabase/functions/mcp/health-tools.ts";

const D = {
  today: new Date("2026-09-30T19:00:00Z"),
  oct31: new Date("2026-10-31T19:00:00Z"),
  nov1: new Date("2026-11-01T12:00:00Z"), // 04:00 PST, the DST day
  dec15: new Date("2026-12-15T20:00:00Z"),
  dec31: new Date("2027-01-01T07:30:00Z"), // 23:30 PST Dec 31
  jan1: new Date("2027-01-01T08:30:00Z"), // 00:30 PST Jan 1
  apr2: new Date("2027-04-02T18:00:00Z"),
};

Deno.test("shared rule: vintage N = Nov 1 (N-1) - Oct 31 (N), Pacific; season Apr 1 - Oct 31", () => {
  assertEquals(Object.values(D).map((d) => currentVintage(d)), [2026, 2026, 2027, 2027, 2027, 2027, 2027]);
  assertEquals(vintagesThrough(D.oct31), [2022, 2023, 2024, 2025, 2026]);
  assertEquals(vintagesThrough(D.nov1), [2022, 2023, 2024, 2025, 2026, 2027]);
  assertEquals(
    [seasonStarted(2026, D.nov1), seasonEnded(2026, D.oct31), seasonEnded(2026, D.nov1), seasonStarted(2027, D.nov1), seasonStarted(2027, D.jan1), seasonStarted(2027, D.apr2)],
    [true, false, true, false, false, true],
  );
  assertEquals([D.oct31, D.nov1, D.dec31, D.jan1, D.apr2].map((d) => latestCompleteVintage(d)), [2025, 2026, 2026, 2026, 2026]);
  assertEquals(["2026-01-01", "2026-10-31", "2026-11-01", "2026-12-31", "2027-01-01", "2028-02-29"].map(vintageOfDate), [2026, 2026, 2027, 2027, 2027, 2028]);
  assertEquals([vintageFirstDay(2027), vintageLastDay(2027)], ["2026-11-01", "2027-10-31"]);
  assertMatch(vintageContext(D.today), /Today is 2026-09-30.*current vintage is 2026: vintage 2026 runs November 1, 2025 - October 31, 2026.*in progress/);
  assertMatch(vintageContext(D.nov1), /Today is 2026-11-01.*current vintage is 2027.*off-season: the 2027 growing season typically begins in March or April \(GDD counts from April 1\), and 2026 is the latest complete season/);
  assertMatch(vintageContext(D.dec31), /Today is 2026-12-31.*current vintage is 2027.*off-season/);
  assertMatch(vintageContext(D.apr2), /current vintage is 2027.*in progress/);
});

Deno.test("boundaries: Oct 31 23:59:59 vs Nov 1 00:00 Pacific, UTC-vs-Pacific edges, DST", () => {
  // Nov 1 00:00 is always PDT (DST ends on the first Sunday of November at 02:00), i.e. 07:00 UTC.
  assertEquals(harvestVintage(Date.parse("2026-11-01T06:59:59Z")), 2026); // Oct 31 23:59:59 PDT
  assertEquals(harvestVintage(Date.parse("2026-11-01T07:00:00Z")), 2027); // Nov 1 00:00 PDT
  // UTC already says Nov 1 while Pacific is still Oct 31 (17:00-23:59 PDT), and vice versa at the year end.
  assertEquals(harvestVintage(Date.parse("2026-11-01T00:30:00Z")), 2026);
  assertEquals(harvestVintage(Date.parse("2027-01-01T07:30:00Z")), 2027); // Dec 31 23:30 PST: still 2027 either way
  // 2026-11-01 is itself the DST change day: 01:30 happens twice, both in vintage 2027.
  assertEquals([harvestVintage(Date.parse("2026-11-01T08:30:00Z")), harvestVintage(Date.parse("2026-11-01T09:30:00Z"))], [2027, 2027]);
  // Spring forward (2027-03-14) changes nothing.
  assertEquals(harvestVintage(Date.parse("2027-03-14T10:30:00Z")), 2027);
});

Deno.test("fake clock: the current vintage rolls over at every Nov 1 00:00 Pacific, 2026-2035", () => {
  for (let y = 2026; y <= 2035; y++) {
    const nov1 = Date.parse(`${y}-11-01T07:00:00Z`);
    assertEquals(currentVintage(new Date(nov1 - 1000)), y, `${y}-10-31 23:59:59 PDT`);
    assertEquals(currentVintage(new Date(nov1)), y + 1, `${y}-11-01 00:00 PDT`);
    assertEquals(latestCompleteVintage(new Date(nov1)), y);
    assertEquals(vintagesThrough(new Date(nov1)).at(-1), y + 1);
    // Jan 1 is not a boundary any more.
    assertEquals(currentVintage(new Date(Date.parse(`${y + 1}-01-01T08:00:00Z`) - 1000)), y + 1);
    assertEquals(currentVintage(new Date(`${y + 1}-01-01T08:00:00Z`)), y + 1);
  }
});

function extract(src: string, names: string[]): string {
  return names.map((n) => {
    const i = src.indexOf(`function ${n}(`);
    assert(i >= 0, `function ${n} not found`);
    let depth = 0, j = src.indexOf("{", i);
    for (let k = j; k < src.length; k++) { if (src[k] === "{") depth++; if (src[k] === "}" && --depth === 0) return src.slice(i, k + 1); }
    throw new Error(n);
  }).join("\n");
}

Deno.test("the dashboard's and Python's copies equal the shared rule, hour by hour across every boundary; P3 imports it", async () => {
  const web = await Deno.readTextFile(new URL("../archive/classic-ui/index.html", import.meta.url));
  const webRule = new Function(`${extract(web, ["pacificYearMonth", "harvestVintage", "seasonStarted", "seasonEnded"])}; return { harvestVintage, seasonStarted, seasonEnded };`)();
  const p3 = await Deno.readTextFile(new URL("../scripts/p3-frontend.mjs", import.meta.url));
  assertMatch(p3, /import \{ harvestVintage as vintageOfMs \} from "\.\.\/supabase\/functions\/_shared\/vintage\.ts";/);
  assert(!/function harvestVintage\(/.test(p3), "P3 must not keep its own copy");
  const pacificDay = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(t));
  const hours: number[] = [];
  for (const [from, to] of [["2026-10-30T00:00:00Z", "2026-11-03T00:00:00Z"], ["2026-12-30T00:00:00Z", "2027-01-03T00:00:00Z"],
    ["2027-03-30T00:00:00Z", "2027-04-03T00:00:00Z"], ["2028-02-28T00:00:00Z", "2028-03-02T00:00:00Z"]]) {
    for (let t = Date.parse(from); t < Date.parse(to); t += 3600_000) hours.push(t);
  }
  for (const t of hours) {
    const d = new Date(t);
    assertEquals(webRule.harvestVintage(d), harvestVintage(t), d.toISOString());
    for (const v of [2026, 2027, 2028]) {
      assertEquals(webRule.seasonStarted(v, d), seasonStarted(v, d), d.toISOString());
      assertEquals(webRule.seasonEnded(v, d), seasonEnded(v, d), d.toISOString());
    }
  }
  // Python: ingestion/vintage.py on the same instants' Pacific dates.
  const py = new Deno.Command("python3", {
    args: ["-I", "-c", "import sys,json; sys.path.insert(0, sys.argv[1]); from vintage import vintage_of; print(json.dumps([vintage_of(d) for d in json.loads(sys.stdin.read())]))",
      new URL("../ingestion", import.meta.url).pathname],
    stdin: "piped", stdout: "piped",
  }).spawn();
  const w = py.stdin.getWriter();
  await w.write(new TextEncoder().encode(JSON.stringify(hours.map(pacificDay))));
  await w.close();
  const out = await py.output();
  assertEquals(JSON.parse(new TextDecoder().decode(out.stdout)), hours.map((t) => harvestVintage(t)));
  assert(hours.length > 300);
});

Deno.test("archived charts end at the season end (Oct 31), 2026 included; the current vintage runs on its own clock", async () => {
  const web = await Deno.readTextFile(new URL("../archive/classic-ui/index.html", import.meta.url));
  for (const [d, cur] of [[D.oct31, 2026], [D.nov1, 2027], [D.dec31, 2027], [D.jan1, 2027]] as const) {
    const page = new Function("CURRENT", "NOW", "currentRealAnchor",
      `${extract(web, ["seriesEnd", "seriesEndReal"])}; return { seriesEnd, seriesEndReal };`)(currentVintage(d), d, () => d);
    assertEquals(currentVintage(d), cur, d.toISOString());
    for (const v of [2022, 2025, 2026]) {
      if (v === cur) continue;
      for (const fn of [page.seriesEnd, page.seriesEndReal]) {
        const e = fn(v, false);
        assertEquals([e.getFullYear(), e.getMonth() + 1, e.getDate()], [v, 10, 31], `${v} at ${d.toISOString()}`);
      }
    }
    if (cur === 2026) assertEquals(+page.seriesEnd(2026, false), +d, "the current vintage ends at now, not Oct 31");
  }
});

Deno.test("chat get_anomalies default vintage / as_of follow the rule (MOCK_NOW only while the mock season is current)", async () => {
  const seen: Record<string, unknown>[] = [];
  const stub = { rpc: (_n: string, p: Record<string, unknown>) => { seen.push(p); return Promise.resolve({ data: [], error: null }); } };
  for (const d of [D.today, D.nov1, D.jan1, D.apr2]) { setToolClockForTests(() => d); await runTool(stub, "get_anomalies", {}, "all", new Map()); }
  setToolClockForTests(() => D.jan1); await runTool(stub, "get_anomalies", { vintage: 2026 }, "all", new Map());
  setToolClockForTests(() => new Date());
  assertEquals(seen.map((p) => p.p_vintage), [2026, 2027, 2027, 2027, 2026]);
  assertEquals(seen.map((p) => p.p_as_of), ["2026-07-28T14:20:00-07:00", D.nov1.toISOString(), D.jan1.toISOString(), D.apr2.toISOString(), "2026-10-31T23:59:59-07:00"]);
});

Deno.test("gateway get_anomalies reports vintage_used from the rule", async () => {
  const run = () => Promise.resolve({ content: "[]", isError: false });
  const ctx = { dataMode: "all", reality: new Map(), count: () => Promise.resolve(0) };
  for (const [d, want] of [[D.today, 2026], [D.oct31, 2026], [D.nov1, 2027], [D.dec15, 2027], [D.dec31, 2027], [D.jan1, 2027]] as const) {
    setToolClockForTests(() => d);
    const r = await runDataTool("get_anomalies", { as_of: d.toISOString() }, run, ctx);
    assertEquals((r.structuredContent as { vintage_used: number }).vintage_used, want);
  }
  const explicit = await runDataTool("get_anomalies", { vintage: 2024, as_of: "2024-07-06T02:00:00Z" }, run, ctx);
  assertEquals((explicit.structuredContent as { vintage_used: number }).vintage_used, 2024);
  setToolClockForTests(() => new Date());
});

Deno.test("P4: gateway.p4.current_vintage passes only when gateway == database and the vintage exists", () => {
  const base = { overall: "pass", p4_gateway_self_check: [{ check_id: "x", status: "pass" }] };
  const ok = withGatewayVintageCheck({ ...base, current_vintage: 2027, current_vintage_in_table: true }, 2027);
  assertEquals([ok.overall, ok.p4_gateway_self_check.at(-1).status], ["pass", "pass"]);
  const disagree = withGatewayVintageCheck({ ...base, current_vintage: 2027, current_vintage_in_table: true }, 2026);
  assertEquals([disagree.overall, disagree.p4_gateway_self_check.at(-1).status], ["fail", "fail"]);
  const missing = withGatewayVintageCheck({ ...base, current_vintage: 2027, current_vintage_in_table: false }, 2027);
  assertEquals(missing.overall, "fail");
  assertEquals(withGatewayVintageCheck({ error: "x" }, 2027), { error: "x" }, "non-status payloads pass through");
});
