// P3 frontend.latest.consistent (scripts/p3-latest-check.mjs): the headline
// follows the end of the selected view. An archived vintage's 1Y climate view
// ends Dec 31, so its headline is the Dec 31 value while 1D/5D/30D end at the
// season close; the check compares each range's headline with that view's
// newest point and still fails on any disagreement within a view or between
// views that end at the same instant.
//
//   node --test tests/p3-latest-check.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRanges, latestProblems } from "../scripts/p3-latest-check.mjs";

const OCT31 = Date.parse("2025-11-01T06:59:59Z"), DEC31 = Date.parse("2026-01-01T07:59:59.999Z"), ASOF = Date.parse("2026-11-11T22:20:00Z");
const view = (k, endsAt, atDefault, chip, newest = chip, latest = chip) => ({ k, endsAt, atDefault, chip, sets: [{ name: "Air temp", newest, latest }] });
const run = (ok, ovValue = 72.7) => latestProblems({ id: "airtemp", where: "airtemp 2025", ok, hasOv: true, ovPainted: true, ovValue, tol: 0.05 });
const archived = () => [view("1D", OCT31, true, 72.7), view("5D", OCT31, true, 72.7), view("30D", OCT31, true, 72.7), view("1Y", DEC31, false, 44.36)];

test("archived vintage: 1Y headline = its Dec 31 newest point, 30D = the season close; passes", () => {
  assert.deepEqual(run(archived()), []);
});

test("archived vintage at 1Y: a headline that is not the view's last point fails", () => {
  const ok = archived(); ok[3] = view("1Y", DEC31, false, 72.7, 44.36, 44.36); // headline still Oct 31, line ends Dec 31 (the 2026-11-11 failure)
  assert.match(run(ok).join("\n"), /1Y Air temp: latest reading 44.36 != chip 72.7/);
  const ok2 = archived(); ok2[3] = view("1Y", DEC31, false, 44.36, 44.36, 50.1); // the series' latest reading is not the headline
  assert.match(run(ok2).join("\n"), /1Y Air temp: latest reading 50.1 != chip 44.36/);
});

test("archived vintage at 30D: still must agree with 1D/5D (same window end) and with the overview tile", () => {
  const ok = archived(); ok[2] = view("30D", OCT31, true, 71.0);
  const p = run(ok).join("\n");
  assert.match(p, /chip differs by range \(1D=72.7 5D=72.7 30D=71\)/);
  assert.match(p, /newest point differs by range/);
  assert.match(run(archived(), 60).join("\n"), /overview tile = 60 != chip 72.7/);
});

test("current vintage: every range ends at the as-of; any difference fails, as before", () => {
  const cur = ["1D", "5D", "30D", "1Y"].map((k) => view(k, ASOF, true, 51.2));
  assert.deepEqual(run(cur, 51.2), []);
  cur[3] = view("1Y", ASOF, true, 44.0);
  assert.match(run(cur, 51.2).join("\n"), /chip differs by range \(1D=51.2 5D=51.2 30D=51.2 1Y=44\)/);
  assert.match(run([view("1D", ASOF, true, null)], 51.2).join("\n"), /no latest reading/);
});

// No simulated data (2026-11-18): placeholder panels and "–" tiles are skipped
// explicitly by their marker; data panels are still checked; any other
// non-ok status is a failure, never silently skipped.
test("placeholder panel skipped by its marker; a data panel on the same page still fails on a bad value", () => {
  const ph = classifyRanges("wind 2027", ["1D", "5D", "30D"].map((k) => ({ k, status: "placeholder" })));
  assert.deepEqual([ph.ok.length, ph.placeholder, ph.problems], [0, ["1D", "5D", "30D"], []]);
  assert.deepEqual(latestProblems({ id: "cellart", where: "cellart 2027", ok: ph.ok, hasOv: true, ovPainted: true, ovValue: undefined, ovPlaceholder: true, tol: 0.05 }), []);
  // The data panel beside it: one range disagrees -> still a failure.
  const seen = [{ status: "ok", ...view("1D", ASOF, true, 51.2) }, { status: "ok", ...view("5D", ASOF, true, 49.0) }];
  const data = classifyRanges("airtemp 2027", seen);
  assert.deepEqual(data.problems, []);
  assert.match(latestProblems({ id: "airtemp", where: "airtemp 2027", ok: data.ok, hasOv: true, ovPainted: true, ovValue: 51.2, tol: 0.05 }).join("\n"), /chip differs by range/);
});

test("an error or missing status is a failure, not a skip; data and placeholder mixed is a failure; tile and panel must agree", () => {
  const c = classifyRanges("solar 2026", [{ k: "1D", status: "error" }, { k: "5D", status: undefined }, { k: "30D", status: "placeholder" }]);
  assert.deepEqual(c.problems, ["solar 2026 1D: panel status error", "solar 2026 5D: panel status missing"]);
  const mixed = classifyRanges("irrig 2025", [{ k: "30D", status: "ok", ...view("30D", ASOF, true, 1) }, { k: "1Y", status: "placeholder" }]);
  assert.match(mixed.problems.join("\n"), /data on 30D but a placeholder on 1Y/);
  assert.match(latestProblems({ id: "airtemp", where: "airtemp 2027", ok: [view("1D", ASOF, true, 51.2)], hasOv: true, ovPainted: true, ovValue: null, ovPlaceholder: true, tol: 0.05 }).join("\n"), /tile shows "–" but the panel shows data/);
  assert.match(latestProblems({ id: "airtemp", where: "airtemp 2027", ok: [], hasOv: true, ovPainted: true, ovValue: 50, tol: 0.05 }).join("\n"), /placeholder but the overview tile shows 50/);
});

// Empty view (2026-11-18): solar 2026 has data only Nov 1 - Dec 31, 2025, so
// its 1D/5D/30D views ending Oct 31, 2026 hold no point (P3 run 303).
const SOLAR_COVERAGE = "Data from Nov 1 to Dec 31, 2025.";
const OCT31_26 = Date.parse("2026-11-01T06:59:59Z");
const solarYear = { k: "1Y", status: "ok", endsAt: OCT31_26 + 0.999, atDefault: false, chip: 11.72,
  sets: [{ name: "Solar", newest: 11.72, latest: 11.72 }, { name: "Clear-sky expected", newest: 306.3, latest: null }] };
const solarRun = (seen) => {
  const c = classifyRanges("solar 2026 [B1,B2,B3]", seen);
  return [...c.problems, ...latestProblems({ id: "solar", where: "solar 2026 [B1,B2,B3]", ok: c.ok, hasOv: false, ovPainted: true, tol: 0.001 })];
};

test("run 303 fixed: solar 2026 empty views (chip 'No reading in this view', coverage note) pass; 1Y with data is still checked", () => {
  const empty = (k) => ({ k, status: "empty_view", chip: "No reading in this view", coverage: SOLAR_COVERAGE });
  assert.deepEqual(solarRun([empty("1D"), empty("5D"), empty("30D"), solarYear]), []);
  // Empty everywhere but the coverage note says where the data is: accepted.
  assert.deepEqual(solarRun([empty("1D"), empty("5D"), empty("30D")]), []);
});

test("run 303 regression: the old behaviour (empty chart, chip from ten months earlier) still fails", () => {
  const old = (k) => ({ k, status: "ok", endsAt: OCT31_26, atDefault: true, chip: 0,
    sets: [{ name: "Solar", newest: null, latest: 0 }, { name: "Clear-sky expected", newest: k === "30D" ? 306.3 : 0, latest: null }] });
  const p = solarRun([old("1D"), old("5D"), old("30D"), solarYear]).join("\n");
  assert.match(p, /1D Solar: newest point null != its latest reading 0/);
  assert.match(p, /1D: newest point null != chip 0/);
  assert.doesNotMatch(p, /Clear-sky/, "reference curves are not compared");
});

test("empty view stays strict: a chip with a reading, no coverage anywhere, mixed with a placeholder, or a data view whose chip differs", () => {
  assert.match(solarRun([{ k: "1D", status: "empty_view", chip: "Latest · 0 W/m² · 31 Dec", coverage: SOLAR_COVERAGE }, solarYear]).join("\n"),
    /1D: empty view but the chip says "Latest · 0 W\/m² · 31 Dec"/);
  assert.match(solarRun([{ k: "1D", status: "empty_view", chip: "No reading in this view", coverage: null }]).join("\n"),
    /every view is empty and no coverage note says where the data is/);
  assert.match(solarRun([{ k: "1D", status: "empty_view", chip: "No reading in this view", coverage: SOLAR_COVERAGE }, { k: "5D", status: "placeholder" }]).join("\n"),
    /an empty view on 1D but a placeholder on 5D/);
  assert.match(solarRun([{ ...solarYear, chip: 50 }]).join("\n"), /1Y Solar: latest reading 11.72 != chip 50/);
  assert.match(solarRun([{ k: "1D", status: "rendering" }]).join("\n"), /1D: panel status rendering/);
});

test("both checks are self-contained: they run from their source text alone, as P3 injects them into the page", () => {
  for (const f of [classifyRanges, latestProblems]) {
    const g = new Function(`return (${f.toString().replace(/^export\s+/, "")})`)();
    assert.equal(typeof g, "function");
  }
  const c = new Function(`return (${classifyRanges.toString()})`)()("x", [{ k: "1D", status: "empty_view", chip: "No reading in this view", coverage: "Data from Nov 1 to Dec 31, 2025." }]);
  assert.deepEqual(c.problems, []);
  const l = new Function(`return (${latestProblems.toString()})`)()({ id: "solar", where: "x", ok: [{ k: "1Y", endsAt: 1, atDefault: false, chip: 5, sets: [{ name: "Solar", newest: 5, latest: 5 }, { name: "Clear-sky expected", newest: 300, latest: null }] }], hasOv: false, ovPainted: false, tol: 0.001 });
  assert.deepEqual(l, []);
});

// 2026-11-22 owner rule: the latest point on any timescale equals the latest data available.
// 1Y keeps month aggregates on the line (the running month too) and draws the latest reading
// as the end marker; the headline, the marker and the newest point's tooltip lead must agree.
const T = "2026-11-22T21:15:00.000Z";
const yr = (over = {}) => ({ k: "1Y", status: "ok", endsAt: ASOF, atDefault: true, chip: 47.6, chipT: T, digits: 1,
  sets: [{ name: "2027", newest: 47.013, latest: 47.6 }], markers: [{ name: "2027", v: 47.6, t: T }], lead: "Latest · 22 Nov 13:15 · 47.6 °F", ...over });
const day = (k) => ({ k, status: "ok", endsAt: ASOF, atDefault: true, chip: 47.6, chipT: T, digits: 1,
  sets: [{ name: "2027", newest: 47.6, latest: 47.6 }], markers: [{ name: "2027", v: 47.6, t: T }], lead: "Latest · 22 Nov 13:15 · 47.6 °F" });
const cur = (y) => latestProblems({ id: "airtemp", where: "airtemp 2027", ok: [day("1D"), day("5D"), day("30D"), y], hasOv: true, ovPainted: true, ovValue: 47.6, tol: 0.001 });

test("1Y: month mean on the line, latest reading as the end marker == chip == tooltip lead; passes", () => {
  assert.deepEqual(cur(yr()), []);
});
test("1Y: a missing or wrong end marker, a marker at another instant, or a tooltip lead without the reading fails", () => {
  assert.match(cur(yr({ markers: [] })).join("\n"), /1Y 2027: no end marker for its latest reading 47.6/);
  assert.match(cur(yr({ markers: [{ name: "2027", v: 47.013, t: T }] })).join("\n"), /1Y 2027: end marker 47.013 != its latest reading 47.6/);
  assert.match(cur(yr({ markers: [{ name: "2027", v: 47.6, t: "2026-11-22T20:00:00.000Z" }] })).join("\n"), /end marker at 2026-11-22T20:00:00.000Z but the chip's reading is at/);
  assert.match(cur(yr({ lead: "Nov" })).join("\n"), /1Y: newest point's tooltip lead "Nov" does not show the end marker's 47.6/);
  assert.match(cur(yr({ lead: "Latest · 22 Nov 13:15 · 47.0 °F" })).join("\n"), /tooltip lead/);
  assert.match(cur(yr({ sets: [{ name: "2027", newest: 47.013, latest: null }] })).join("\n"), /1Y: the chip shows 47.6 but no series carries a latest reading/);
});
test("1D/5D/30D unchanged: the newest point must still be the latest reading, and the marker too", () => {
  const d = day("30D"); d.sets = [{ name: "2027", newest: 46.9, latest: 47.6 }];
  const p = latestProblems({ id: "airtemp", where: "airtemp 2027", ok: [day("1D"), day("5D"), d, yr()], hasOv: false, ovPainted: false, tol: 0.001 }).join("\n");
  assert.match(p, /30D 2027: newest point 46.9 != its latest reading 47.6/);
  assert.match(p, /newest point differs by range \(1D=47.6 5D=47.6 30D=46.9\)/);
  assert.doesNotMatch(p, /1Y/, "1Y's newest point is its month's aggregate, not compared with the reading");
  const m = day("5D"); m.markers = [{ name: "2027", v: 40, t: T }];
  assert.match(latestProblems({ id: "airtemp", where: "a", ok: [m], hasOv: false, ovPainted: false, tol: 0.001 }).join("\n"), /5D 2027: end marker 40 != its latest reading 47.6/);
});
test("no Amber chart for the panel (markers null): marker checks skipped, latest reading vs chip still checked on 1Y", () => {
  assert.deepEqual(cur(yr({ markers: null, lead: null })), []);
  assert.match(cur(yr({ markers: null, chip: 47.0 })).join("\n"), /1Y 2027: latest reading 47.6 != chip 47/);
});
