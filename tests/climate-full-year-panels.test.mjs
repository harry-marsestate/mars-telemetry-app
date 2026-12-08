// The real-climate panels' whole-vintage windows (archive/classic-ui/index.html applyScroll,
// scrollLimits, calendarYearWindow, seasonGate). A vintage runs Nov 1 - Oct 31
// (docs/SECURITY.md): 1Y is the vintage's Nov - Oct; 30D scrolls back to Nov 1
// of the year before (Jan 1 for 2022, the first) and, for an archived vintage
// or in compare mode, forward to Oct 31; simulated panels keep Apr 1 and the
// default end; real data shows before Apr 1. Runs the page's own code.
//
//   TZ=America/Los_Angeles node --test tests/climate-full-year-panels.test.mjs
//   TZ=America/New_York node --test tests/climate-full-year-panels.test.mjs   (1Y window: zone-independent)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const HTML = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
const fn = (name) => {
  const at = HTML.indexOf(`function ${name}(`);
  assert.ok(at > -1, `${name} not found`);
  let depth = 0, end = HTML.indexOf("{", at);
  for (; end < HTML.length; end++) { if (HTML[end] === "{") depth++; if (HTML[end] === "}" && --depth === 0) break; }
  return HTML.slice(at, end + 1);
};
const load = (CURRENT, real = new Map()) => new Function("CURRENT", "realMap", `
  const CLIMATE_KEYS = new Set(['air_temp','humidity','precipitation','soil_moisture','soil_temp','gdd_cumulative_calibrated','dtr_f','vpd_kpa','et0_in']);
  const VCHAR = {2022:1, 2023:1, 2024:1, 2025:1, 2026:1};
  const FIRST_VINTAGE = 2022;
  const VINTAGE_AGNOSTIC_PANELS = new Set(['map','tanks']);
  const PANEL_REAL_EXTRA = {irrigblk: new Set([2025])};
  const GATE_DOMAIN = {et0:'et0_in'};
  const PANEL_DOMAIN = {airtemp:'air_temp', irrig:'irrigation_volume'};
  const domainRealCache = realMap;
  let fakeNow = new Date(2026, 10, 5, 9);
  const appNow = () => fakeNow;
  // the as-of every default view ends at: Oct 31 23:59 Pacific for an archived vintage, a fixed instant for the current one
  const realClimateSeriesEnd = (k, v) => v === CURRENT ? new Date('2026-11-11T22:20:00Z') : new Date(Date.parse(v + '-11-01T06:59:59Z'));
  ${fn("pacificYearMonth")} ${fn("seasonStarted")} ${fn("isDomainRealStrict")} ${fn("seasonGate")}
  ${fn("pacificWallTime")} ${fn("applyScroll")} ${fn("scrollLimits")} ${fn("calendarYearWindow")}
  ${fn("latestAsOf")} ${fn("viewAsOf")} ${fn("vintageYearLabel")}
  return { applyScroll, scrollLimits, calendarYearWindow, seasonGate, viewAsOf, vintageYearLabel };
`)(CURRENT, real);
const ymd = (d) => d.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }); // the estate's calendar date

test("1Y on a climate panel is the vintage's year, Nov 1 - Oct 31; other panels keep theirs", () => {
  const { calendarYearWindow } = load(2027);
  for (const v of [2022, 2025, 2026, 2027]) {
    const w = calendarYearWindow("air_temp", v, "1Y");
    // Pacific midnights (Nov 1 is always PDT), whatever the browser's zone
    assert.equal(w.start.toISOString(), `${v - 1}-11-01T07:00:00.000Z`);
    assert.equal(w.end.toISOString(), `${v}-11-01T07:00:00.000Z`);
  }
  assert.equal(ymd(calendarYearWindow("gdd_cumulative_calibrated", 2024, "1Y").start), "2023-11-01");
  assert.equal(calendarYearWindow("air_temp", 2024, "30D"), null);
  // The 1Y chip names the same window (it said "Jan – Dec <v>" until 2026-11-18).
  assert.equal(load(2027).vintageYearLabel(2026), "Nov 2025 – Oct 2026");
  assert.ok(!/Jan – Dec \$\{/.test(HTML), "no calendar-year 1Y label left in the page");
  assert.equal(calendarYearWindow("irrigation_volume", 2024, "1Y"), null);
});

test("30D scroll: climate back to Nov 1 (Jan 1 for 2022) and forward to Oct 31 (archived/compare); simulated panels unchanged", () => {
  const { applyScroll } = load(2027);
  const oct31 = new Date(Date.parse("2024-11-01T06:59:59.999Z")); // Oct 31 23:59:59.999 PDT
  const full = { fullYear: true };
  assert.equal(ymd(applyScroll(oct31, 2024, "30D", 400, full)), "2023-12-01"); // window Nov 1 - 30, 2023
  assert.equal(ymd(applyScroll(new Date(Date.parse("2022-11-01T06:59:59.999Z")), 2022, "30D", 400, full)), "2022-01-31"); // no earlier data
  assert.equal(ymd(applyScroll(oct31, 2024, "30D", -30, full)), "2024-10-31"); // the vintage ends Oct 31
  assert.equal(ymd(applyScroll(oct31, 2024, "30D", -90, full)), "2024-10-31");
  assert.equal(+applyScroll(oct31, 2024, "30D", 400), +new Date(2024, 3, 1)); // simulated: Apr 1 (browser-local), as before
  assert.equal(+applyScroll(oct31, 2024, "30D", -30), +oct31);          // simulated: never past its end
  // The current vintage (2027 from Nov 1 2026): never past its as-of, unless compare mode shares Oct 31.
  const asOf = new Date(Date.parse("2026-11-10T22:20:00Z"));
  assert.equal(+applyScroll(asOf, 2027, "30D", -30, full), +asOf);
  assert.equal(+applyScroll(asOf, 2027, "30D", 400, full), +asOf); // its first month: nothing earlier to scroll to
  const jan20 = new Date(Date.parse("2027-01-20T22:20:00Z"));
  assert.equal(ymd(applyScroll(jan20, 2027, "30D", 400, full)), "2026-12-01");
  assert.equal(ymd(applyScroll(new Date(Date.parse("2026-11-01T06:59:00Z")), 2026, "30D", -60, { fullYear: true, align: true })), "2026-10-31");
  assert.equal(+applyScroll(asOf, 2027, "1D", 400, full), +asOf); // 1D/5D never scroll
});

test("season gate: real climate shows from Nov 1 (mocked 5 Nov 2026, vintage 2027); no source still says the season begins Apr 1", () => {
  const real = new Map([["air_temp", new Set([2027])], ["et0_in", new Set([2027])]]);
  const { seasonGate } = load(2027, real);
  assert.equal(seasonGate({ id: "airtemp" }, { primary: 2027 }), null);
  assert.equal(seasonGate({ id: "et0" }, { primary: 2027 }), null);
  assert.deepEqual(seasonGate({ id: "irrig" }, { primary: 2027 }), { kind: "offseason", v: 2027 });
  const { seasonGate: noData } = load(2027, new Map());
  assert.deepEqual(noData({ id: "airtemp" }, { primary: 2027 }), { kind: "offseason", v: 2027 });
  assert.equal(seasonGate({ id: "airtemp" }, { primary: 2025 }), null); // seeded vintages untouched
});

test("headline anchor (viewAsOf): archived 1Y ends Oct 31 (Pacific), the vintage's last day; current vintage unchanged", () => {
  const { viewAsOf } = load(2027);
  assert.equal(viewAsOf("air_temp", 2025, "1Y").toISOString(), "2025-11-01T06:59:59.999Z"); // Oct 31 23:59:59.999 PDT
  assert.equal(viewAsOf("gdd_cumulative_calibrated", 2022, "1Y").toISOString(), "2022-11-01T06:59:59.999Z");
  for (const r of ["1D", "5D", "30D"]) assert.equal(viewAsOf("air_temp", 2025, r).toISOString(), "2025-11-01T06:59:59.000Z");
  for (const r of ["1D", "30D", "1Y"]) assert.equal(viewAsOf("air_temp", 2027, r).toISOString(), "2026-11-11T22:20:00.000Z");
  assert.equal(viewAsOf("irrigation_volume", 2025, "1Y").toISOString(), "2025-11-01T06:59:59.000Z"); // not a climate panel
});
