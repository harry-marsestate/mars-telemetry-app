// Amber UI (web/amber/): the harvest estimate, the vessel register's derived
// counts, and that the generated engine matches classic + its patch list.
//
//   node --test tests/amber-ui.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { projectHarvest, MIN_IN_SEASON_DAYS, typical } from "../web/amber/harvest.js";
import { vesselFacts, registerSummary } from "../web/amber/vessels.js";

const day = (y, i) => new Date(Date.UTC(y, 3, 1) + i * 864e5).toISOString().slice(0, 10) + "T00:00:00.000Z";
const series = (y, n, perDay) => Array.from({ length: n }, (_, i) => ({ t: day(y, i), v: perDay * (i + 1) }));

test("no estimate before 30 in-season days of GDD", () => {
  const hist = new Map([[2025, series(2025, 214, 15)]]);
  assert.equal(projectHarvest(series(2027, MIN_IN_SEASON_DAYS - 1, 15), hist, 3050, 2027), null);
  assert.ok(projectHarvest(series(2027, MIN_IN_SEASON_DAYS, 15), hist, 3050, 2027));
});

test("projects with the historical average daily accrual", () => {
  // History accrues 10/day and 20/day -> average 15/day. Current: 30 days at 15/day = 450.
  const hist = new Map([[2024, series(2024, 214, 10)], [2025, series(2025, 214, 20)]]);
  const r = projectHarvest(series(2027, 30, 15), hist, 3050, 2027);
  // (3050 - 450) / 15 = 173.33 -> 174 more days after day index 29 -> index 203.
  assert.equal(new Date(r.date).toISOString().slice(0, 10), day(2027, 203).slice(0, 10));
  assert.deepEqual(r.basisVintages, [2024, 2025]);
});

test("does not guess: no history for a day, or band not reached by Oct 31 -> null", () => {
  assert.equal(projectHarvest(series(2027, 40, 15), new Map([[2025, series(2025, 60, 15)]]), 3050, 2027), null);
  assert.equal(projectHarvest(series(2027, 40, 1), new Map([[2025, series(2025, 214, 1)]]), 3050, 2027), null);
});

test("already in the band -> the date it was reached", () => {
  const r = projectHarvest(series(2027, 220, 15), new Map([[2025, series(2025, 214, 15)]]), 3050, 2027);
  assert.ok(r.reached);
});

test("typical harvest counts days to Oct 1 on the Pacific calendar", () => {
  // 2026-11-20 08:00 UTC is still Nov 20 in California.
  assert.equal(typical(2027, new Date("2026-11-20T08:00:00Z")).days, 315);
  // 2026-11-21 06:00 UTC is Nov 20, 22:00 Pacific: still 315.
  assert.equal(typical(2027, new Date("2026-11-21T06:00:00Z")).days, 315);
});

test("vessel review flags come only from real fields", () => {
  const v = (o) => ({ vessel_id: 1, vessel_type: "barrel", code: "X", capacity_gal: 59, volume_gal: null, capacity_suspect: false, current_lot_id: null, current_lot_name: null, current_lot_code: null, archived: false, ...o });
  assert.deepEqual(vesselFacts(v({})).review, []);
  assert.deepEqual(vesselFacts(v({ capacity_suspect: true })).review, ["capacity flag"]);
  assert.deepEqual(vesselFacts(v({ current_lot_id: "a", current_lot_name: "L", volume_gal: 70 })).review, ["volume over capacity"]);
  // A suspect capacity is not also counted as a volume mismatch.
  assert.deepEqual(vesselFacts(v({ capacity_suspect: true, current_lot_id: "a", current_lot_name: "L", volume_gal: 119, capacity_gal: 16 })).review, ["capacity flag"]);
  assert.deepEqual(vesselFacts(v({ current_lot_id: "a" })).review, ["unresolved lot reference"]);
  const s = registerSummary([v({}), v({ archived: true }), v({ vessel_type: "keg", current_lot_id: "a", current_lot_name: "L" }), v({ current_lot_id: "b" })]);
  assert.deepEqual([s.active, s.archived, s.filled, s.empty, s.identified, s.unresolved, s.review], [3, 1, 2, 1, 1, 1, 1]);
  assert.deepEqual(s.types, { barrel: 2, keg: 1 });
});

test("web/amber/engine is generated from the current classic page", () => {
  const out = execFileSync("node", ["scripts/amber-sync-engine.mjs", "--check"], { encoding: "utf8" });
  assert.match(out, /up to date/);
  const eng = readFileSync("web/amber/engine/engine.js", "utf8");
  for (const p of ["pre-go-operator-gate", "layout-hook", "boot-after-auth-init", "chat-stop-before-text", "chat-stop-mid-stream", "chat-stopped-text"]) assert.ok(eng.includes("AMBER PATCH " + p), p);
  assert.ok(!eng.includes("current-vintage-amber") && !/font-size="12"/.test(eng), "no classic restyling remains in the engine");
});

test("the mockup's stylesheets are used unchanged (fonts self-hosted)", () => {
  for (const f of ["archive", "startup", "atlas-layout", "winery", "account", "signin"]) {
    const mock = readFileSync(`design/amber-mockup/amber/${f}.css`, "utf8").replace(/@import url\('https:\/\/fonts\.googleapis\.com[^']*'\);/, "");
    assert.equal(readFileSync(`web/amber/css/${f}.css`, "utf8"), mock, f);
  }
});

test("Amber ships no mockup placeholder data or demo handlers", () => {
  const files = ["index.html", "app.js", "vintages.js", "season.js", "winery.js", "signin.js", "startup.js", "harvest.js", "readings.js", "capture.js"];
  const src = files.map((f) => readFileSync("web/amber/" + f, "utf8")).join("\n");
  for (const s of ["SAMPLE TOTALS", "LOCAL PREVIEW", "SCRIPTED PREVIEW", "15 SEP 2027", "InnoVint via Mars Telemetry", "Asia/Singapore", "labourSamples", "from './winery-data", "from './environment-charts", "Simulated climate data", "memtest", "OFFLINE / sample archive"]) assert.ok(!src.includes(s), s);
  for (const f of ["winery-data.js", "environment-charts.js", "command", "style.css"]) assert.ok(!existsSync("web/amber/" + f), f);
});

test("atlas: our block data wins, durable ids, no survey/assessor/parcel text", async () => {
  const { ATLAS_BLOCKS, blockForAtlasId } = await import("../web/amber/atlas/blocks-config.js");
  const html = readFileSync("archive/classic-ui/index.html", "utf8");
  for (const b of ATLAS_BLOCKS) {
    const m = html.match(new RegExp(`\\{id:'${b.id}', label:'([^']+)', sub:'[^']*', acres:([\\d.]+), rows:(\\d+),\\s*planted:'([^']+)'`));
    assert.ok(m, b.id);
    assert.deepEqual([b.block, b.ours.acres, b.ours.rows, b.ours.planted], [m[1], Number(m[2]), Number(m[3]), m[4]]);
  }
  assert.equal(ATLAS_BLOCKS[0].plantedShown, "2024");
  assert.equal(blockForAtlasId("mrs1c").id, "B1"); assert.equal(blockForAtlasId("mrs3").id, "B3");
  const { blockRecords } = await import("../web/amber/atlas/records.js");
  const { features } = await import("../web/amber/atlas/geometry.js");
  for (const r of blockRecords) {
    const f = Object.fromEntries(features[r.id].facts), b = blockForAtlasId(r.id);
    assert.equal(f["Rows in record"], `${b.ours.rows} (${b.block})`);
    assert.equal(f["Planting year"], `${b.plantedShown} (${b.block})`);
    assert.equal(r.history, "");
  }
  const atlas = ["index.html", "records.js", "field.js", "geometry.js"].map((f) => readFileSync("web/amber/atlas/" + f, "utf8")).join("\n");
  for (const s of ["Albion", "assessor", "2145.55", "Zinfandel", "../command/", "County GIS", "Napa County"]) assert.ok(!atlas.includes(s), s);
});

test("season: every stage of our calendar has one of Operator B's stage names", async () => {
  const html = readFileSync("archive/classic-ui/index.html", "utf8");
  const ours = [...html.slice(html.indexOf("const VINEYARD_STAGES"), html.indexOf("];", html.indexOf("const VINEYARD_STAGES"))).matchAll(/name:'([^']+)'/g)].map((m) => m[1]);
  const mock = [...readFileSync("design/amber-mockup/amber/season.js", "utf8").matchAll(/\{name:'([^']+)',label:/g)].map((m) => m[1]);
  const src = readFileSync("web/amber/season.js", "utf8");
  const map = Object.fromEntries([...src.slice(src.indexOf("STAGE_NAMES"), src.indexOf("};", src.indexOf("STAGE_NAMES"))).matchAll(/'([^']+)': '([^']+)'/g)].map((m) => [m[1], m[2]]));
  assert.equal(ours.length, 6);
  for (const s of ours) assert.ok(mock.includes(map[s]), `${s} -> ${map[s]}`);
  assert.deepEqual(ours.map((s) => map[s]), mock);
});

test("no source, station, depth or coverage text and no ARCHIVE labels in Amber's own markup", () => {
  const src = ["index.html", "app.js", "vintages.js", "expand.js", "season.js", "winery.js", "charts.js"].map((f) => readFileSync("web/amber/" + f, "utf8")).join("\n");
  for (const s of ["ARCHIVE 02", "ARCHIVE / 02", "amb-source", "e.coverage", "noteText"]) assert.ok(!src.includes(s), s);
  const winery = readFileSync("web/amber/winery.js", "utf8");
  assert.ok(winery.includes("Cellar temperature and humidity monitoring are coming soon.") && !winery.includes("NO DATA SOURCE"));
});

test("soil moisture by depth: one chart per depth, blocks distinct and styled the same on every depth", async () => {
  const { soilStyle, byDepth, BLOCK_STYLE } = await import("../web/amber/soil.js");
  const blocks = Object.keys(BLOCK_STYLE);
  const styles = blocks.map((b) => soilStyle(b));
  assert.equal(new Set(styles.map((s) => s.color)).size, blocks.length);   // distinct hue per block
  assert.equal(new Set(styles.map((s) => s.dash)).size, blocks.length);    // distinct line style per block
  const series = [8, 16, 24].flatMap((depth) => blocks.map((block) => ({ block, depth, ...soilStyle(block), pts: [] })));
  const charts = byDepth({ depths: [8, 16, 24], series });
  assert.deepEqual(charts.map((c) => c.depth), [8, 16, 24]);              // one chart per depth, shallow first
  for (const c of charts) {
    assert.deepEqual(c.series.map((s) => s.block), blocks);               // the three blocks on each
    c.series.forEach((s) => assert.deepEqual({ color: s.color, dash: s.dash }, soilStyle(s.block))); // same style on every depth
  }
  assert.deepEqual(byDepth(null), []);
});

test("labour summary: classic's rules (blended rate labour only; labour-only vintages)", async () => {
  const { labourSummary } = await import("../web/amber/labour.js");
  const rows = [{ labor_hours: 1000, labor_cost: 60000, expense_cost: 10000 }, { labor_hours: 340.4, labor_cost: 19339, expense_cost: 4510 }, { labor_hours: 0, labor_cost: 0, expense_cost: 0 }];
  const s = labourSummary(rows);
  assert.deepEqual([Math.round(s.hours), s.labour, s.expense, s.total, Math.round(s.rate)], [1340, 79339, 14510, 93849, 59]); // the 2026 operator figures
  const lo = labourSummary([{ labor_hours: 10, labor_cost: 500, expense_cost: 0 }], true);
  assert.deepEqual([lo.expense, lo.total, lo.rate], [null, 500, 50]);
  assert.equal(labourSummary([{ labor_hours: 0, labor_cost: 0 }]).rate, null, "no rate without hours");
  assert.equal(labourSummary([{ labor_hours: 12 }]).labour, null, "customers: hours only");
  assert.equal(labourSummary([]), null);
});

test("period shifting: one period per step, clamped to the data's bounds; 1Y does not shift", async () => {
  const { shiftOffset, shiftable, PERIOD_DAYS } = await import("../web/amber/period.js");
  assert.deepEqual(PERIOD_DAYS, { "1D": 1, "5D": 5, "30D": 30 });
  assert.equal(shiftOffset(0, "5D", -1), 5);            // back one period
  assert.equal(shiftOffset(10, "5D", 1), 5);            // forward one period
  assert.equal(shiftOffset(0, "30D", -1, { maxBack: 20 }), 20); // clamped at the earliest data
  assert.equal(shiftOffset(2, "1D", 1, { minFwd: 0 }), 1);
  assert.equal(shiftOffset(0, "1D", 1, { minFwd: 0 }), 0);      // never past the latest
  assert.equal(shiftOffset(0, "5D", 1, { minFwd: -3 }), -3);    // archived vintage: up to its end
  assert.equal(shiftable("1Y"), false);
  assert.equal(shiftOffset(7, "1Y", -1), 7);
});

test("EXPAND: classic's layout (all 12 readings, 12-column rows) and the dashboard's control state", async () => {
  const { EXPAND_LAYOUT, controlState } = await import("../web/amber/expand-layout.js");
  const ids = EXPAND_LAYOUT.flatMap((s) => s.cards.map(([id]) => id));
  assert.equal(ids.length, 12); // 11 + the Powdery Mildew Index (2026-12-05)
  assert.equal(new Set(ids).size, 12);
  const { READINGS } = await import("../web/amber/readings.js");
  assert.deepEqual([...ids].sort(), READINGS.map((r) => r.id).sort()); // every reading has a card
  for (const s of EXPAND_LAYOUT) assert.equal(s.cards.reduce((n, [, span]) => n + span, 0) % 12, 0); // rows fill the grid
  const w = { canBack: true, canFwd: false, latest: true, label: "15 Nov – 20 Nov 2026" };
  const c = controlState(["1D", "5D", "30D"], "5D", w);
  assert.deepEqual(c.ranges.map((b) => [b.p, b.pressed, b.disabled]), [["1D", false, false], ["5D", true, false], ["30D", false, false], ["1Y", false, true]]);
  assert.deepEqual(c.nav, { backDisabled: false, fwdDisabled: true, latestDisabled: true, label: w.label });
  assert.equal(controlState(["1Y"], "1Y", null).nav, null); // no arrows where the window does not shift
});

// Several vintages selected, some without data (scripts/amber-multi-vintage.mjs verdict).
import { verdict, selections } from "../scripts/amber-multi-vintage.mjs";
test("multi-vintage verdict: empty only when no selected vintage has data", () => {
  const got = (o) => ({ empty: false, status: "ok", drawn: [], noted: [], blank: [], blankText: [], ...o });
  // The reported bug: labour 2026 + 2027, 2027 has no data, panel shown as "no data yet".
  assert.match(verdict([2026, 2027], [2026], got({ empty: true, status: "placeholder", state: "No data yet." }), 2027), /has data, but the panel is empty/);
  assert.equal(verdict([2026, 2027], [2026], got({ drawn: [2026], noted: [2027] }), 2027), null);
  // Zero-filled / unnoted missing vintage is caught.
  assert.match(verdict([2026, 2027], [2026], got({ drawn: [2026, 2027] }), 2027), /draws/);
  assert.match(verdict([2026, 2027], [2026], got({ drawn: [2026] }), 2027), /notes nothing/);
  // None has data: the placeholder is right; one vintage: unchanged placeholder, no note.
  assert.equal(verdict([2025, 2026], [2027], got({ empty: true, status: "placeholder" }), 2027), null);
  assert.equal(verdict([2027], [2026], got({ empty: true, status: "placeholder" }), 2027), null);
  assert.match(verdict([2026], [2026], got({ drawn: [2026], noted: [2027] }), 2027), /single vintage/);
  // The current vintage drawing nothing on the comparison axis is a failure (soil included: live probes).
  assert.match(verdict([2026, 2027], [2026, 2027], got({ drawn: [2026], blank: [2027] }), 2027), /draws nothing in the comparison window/);
  // A past vintage with data but nothing in this window is noted, not drawn flat.
  assert.equal(verdict([2025, 2026, 2027], [2025, 2026, 2027], got({ drawn: [2026, 2027], blank: [2025] }), 2027), null);
  assert.equal(selections([2025, 2026, 2027], 4).length, 3 + 3 + 1);
});

// ---- live soil moisture as drawn, customer label scope, asset caching, deploy notice ----
{
  const { soilVerdict, scopeLeak } = await import("../scripts/amber-multi-vintage.mjs");
  const { staleRisk } = await import("../scripts/cache-policy.mjs");
  const { changedFiles, shouldShow } = await import("../web/amber/update-check.js");
  const truth = { current: 2027, probeBlocks: ["B2"], scope: ["B2"], allLabels: { B1: "Block 1", B2: "Block 2", B3: "Block 3" } };
  test("soil live: a no-data state while the database has probe rows fails", () => {
    assert.match(soilVerdict([2027], truth, { state: "NO DATA Data not available for this vintage." }), /database has 2027 probe readings/);
  });
  test("soil live: single vintage needs per-depth charts that draw each probe block", () => {
    assert.equal(soilVerdict([2027], truth, { state: null, depth: true, blockMarks: { B2: 6 }, legend: ["Block 2"] }), null);
    assert.match(soilVerdict([2027], truth, { state: null, depth: true, blockMarks: { B2: 0 } }), /draw nothing for B2/);
    assert.match(soilVerdict([2027], truth, { state: null, depth: false, blockMarks: {} }), /per-depth/);
  });
  test("soil live: a comparison must draw the current vintage (a lone dot counts)", () => {
    assert.equal(soilVerdict([2026, 2027], truth, { state: null, curMarks: 1 }), null);
    assert.match(soilVerdict([2026, 2027], truth, { state: null, curMarks: 0 }), /nothing is drawn/);
  });
  test("soil live: nothing is required when the user has no probe rows", () => {
    assert.equal(soilVerdict([2027], { ...truth, probeBlocks: [] }, { state: "NO DATA" }), null);
  });
  test("scope: a Block 2 customer's labels may not name Block 1 or B3", () => {
    assert.equal(scopeLeak(["Block 2", "B2 · 8 in", "2027 · probes 8 in"], truth), null);
    assert.match(scopeLeak(["Block 2", "Block 1"], truth), /outside this user's scope/);
    assert.match(scopeLeak(["B3 · 16 in"], truth), /B3/);
    assert.equal(scopeLeak(["Block 1", "Block 3"], { ...truth, scope: ["B1", "B2", "B3"] }), null);
  });
  test("asset caching: only revalidated responses are safe without versioned URLs", () => {
    assert.equal(staleRisk("public, max-age=0, must-revalidate"), false);
    assert.equal(staleRisk("no-cache"), false);
    assert.equal(staleRisk("public, max-age=3600"), true);
    assert.equal(staleRisk("public, max-age=31536000, immutable"), true);
    assert.equal(staleRisk(null), true);
  });
  test("deploy notice: a changed ETag of a known file counts, a new or missing file does not", () => {
    assert.deepEqual(changedFiles({ "/a.js": '"1"', "/b.js": '"2"' }, { "/a.js": '"1"', "/b.js": '"3"', "/c.js": '"9"' }), ["/b.js"]);
    assert.deepEqual(changedFiles({ "/a.js": '"1"' }, {}), []);
  });
  test("deploy notice: never on the sign-in screen or a hidden tab", () => {
    assert.equal(shouldShow({ changed: ["/amber/app.js"], signInShown: false, hidden: false }), true);
    assert.equal(shouldShow({ changed: ["/amber/app.js"], signInShown: true, hidden: false }), false);
    assert.equal(shouldShow({ changed: ["/amber/app.js"], signInShown: false, hidden: true }), false);
    assert.equal(shouldShow({ changed: [], signInShown: false, hidden: false }), false);
  });
  test("deploy notice: never reloads by itself (only the Reload button does)", () => {
    const src = readFileSync(new URL("../web/amber/update-check.js", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    const reloads = [...src.matchAll(/location\.(reload|replace|assign)\s*\(|location\.href\s*=/g)];
    assert.equal(reloads.length, 1);
    assert.match(src, /querySelector\('button'\)\.onclick = \(\) => location\.reload\(\)/);
  });
}

// ---- 1Y newest bucket keeps its month's aggregate (engine patch 1y-newest-bucket-mean) ----
{
  const engine = readFileSync(new URL("../web/amber/engine/engine.js", import.meta.url), "utf8");
  const src = engine.slice(engine.indexOf("function withLatest("), engine.indexOf("\n}\n", engine.indexOf("function withLatest(")) + 2);
  const withLatest = new Function("FLUX_INTERVAL", `${src}; return withLatest;`)({ precipitation: "hour" });
  const pts = () => [{ t: new Date("2026-09-01T07:00:00Z"), v: 232 }, { t: new Date("2026-10-01T07:00:00Z"), v: 181.086 }];
  const latest = { t: new Date("2026-11-01T06:00:00Z"), v: 0 };
  test("1Y: the newest month keeps its mean, not the latest (night-time) reading", () => {
    const p = withLatest(pts(), latest, "solar", 2026, "1Y");
    assert.equal(p[1].v, 181.086);
    assert.equal(p.latest.v, 0); // still known to the chip/tooltip lead
  });
  test("1D/5D/30D keep the latest-reading rule", () => {
    assert.equal(withLatest(pts(), latest, "solar", 2026, "30D")[1].v, 0);
  });
  test("the probe depths use calendar months on 1Y", () => {
    assert.match(engine, /CLIMATE_KEYS\.has\(key\) \|\| \/\^soil_moisture_\\d\+in\$\/\.test\(key\)/);
  });
}

// ---- chart axis labels and the latest-reading marker (2026-11-22) ----------------------------
import { xTicks, yTicks, latestOf, plotHtml, geometry } from "../web/amber/charts.js";
import { axisProblems } from "../scripts/amber-chart-labels.mjs";
const xAt = (n, width) => (i) => 48 + (i / Math.max(1, n - 1)) * (width - 70);

test("x labels: a one-point series (2027 on 1Y, one month) gets one label, never 'Nov Nov Nov'", () => {
  for (const w of [300, 1000]) assert.deepEqual(xTicks(["Nov"], w, xAt(1, w)).map((t) => t.text), ["Nov"]);
});
test("x labels: points shared by several fractions are labelled once; neighbours never repeat text", () => {
  assert.deepEqual(xTicks(["Nov", "Dec"], 1000, xAt(2, 1000)).map((t) => t.text), ["Nov", "Dec"]);
  assert.deepEqual(xTicks(["Nov", "Dec", "Jan"], 1000, xAt(3, 1000)).map((t) => t.text), ["Nov", "Dec", "Jan"]);
  assert.deepEqual(xTicks(["Mon", "Mon", "Mon", "Tue", "Tue"], 1000, xAt(5, 1000)).map((t) => t.text), ["Mon", "Tue"]);
});
test("x labels: thinned so neighbours keep a gap at narrow widths, first always kept, last when it fits", () => {
  const labels = Array.from({ length: 31 }, (_, i) => `${i + 1} Nov 2026`);
  for (const w of [250, 300, 390, 500, 800, 1200]) {
    const t = xTicks(labels, w, xAt(31, w)), ext = t.map((x) => { const len = x.text.length * 8.4; return x.anchor === "start" ? [x.x, x.x + len] : x.anchor === "end" ? [x.x - len, x.x] : [x.x - len / 2, x.x + len / 2]; });
    assert.equal(t[0].text, "1 Nov 2026");
    for (let i = 1; i < ext.length; i++) assert.ok(ext[i][0] >= ext[i - 1][1] + 8, `${w}: ${t[i - 1].text} / ${t[i].text}`);
    if (w >= 300) assert.equal(t[t.length - 1].text, "31 Nov 2026");
  }
});
test("y labels: neighbours always differ (a flat series gets one more decimal, never '49 49 50')", () => {
  const t = yTicks(48.5, 51.5, 5, 0).map((x) => x.text);
  assert.equal(new Set(t).size, t.length);
  assert.deepEqual(yTicks(0, 100, 5, 0).map((x) => x.text), ["0", "25", "50", "75", "100"]);
});
test("axisProblems: overlap and repeats on either axis are found; clean axes pass", () => {
  const L = (text, l, r, t = 0, b = 10) => ({ text, l, r, t, b });
  assert.deepEqual(axisProblems([{ axis: "x", labels: [L("Nov", 0, 20), L("Nov", 0, 20), L("Nov", 0, 20)] }]).length > 0, true);
  assert.match(axisProblems([{ axis: "x", labels: [L("Nov", 0, 30), L("Dec", 25, 55)] }]).join(), /overlap/);
  assert.match(axisProblems([{ axis: "x", labels: [L("Nov", 0, 20), L("Nov", 50, 70)] }]).join(), /repeat/);
  assert.match(axisProblems([{ axis: "y", labels: [L("1", 0, 5, 0, 12), L("2", 0, 5, 8, 20)] }]).join(), /y labels overlap/);
  assert.deepEqual(axisProblems([{ axis: "x", labels: [L("Nov", 0, 20), L("Dec", 30, 50)] }, { axis: "y", labels: [L("1", 0, 5, 0, 10), L("2", 0, 5, 20, 30)] }]), []);
});
test("latest marker: a single-vintage series' latest reading is drawn as a ring with its value and time; none without one", () => {
  const pts = [{ v: 40 }, { v: 47.013 }]; pts.latest = { t: new Date("2026-11-22T21:15:00Z"), v: 47.6, idx: 1, interval: null };
  const l = latestOf(pts);
  assert.deepEqual([l.v, l.idx, l.iso], [47.6, 1, "2026-11-22T21:15:00.000Z"]);
  assert.equal(latestOf([{ v: 1 }]), null);
  const bad = [{ v: 1 }]; bad.latest = { t: new Date(), v: 2, idx: -1 }; assert.equal(latestOf(bad), null);
  const data = [{ key: "0", year: "2027", color: "#ffad66", dash: "", latest: l, points: [{ value: 40, label: "Oct" }, { value: 47.013, label: "Nov", note: "month to date" }] }];
  const html = plotHtml({ data, width: 800, g: geometry(data, 800), digits: 1, label: "Air temperature" });
  assert.match(html, /class="amb-latest" data-latest-series="0" data-latest-v="47.6" data-latest-t="2026-11-22T21:15:00.000Z"/);
  const g = geometry(data, 800); assert.ok(g.hi >= 47.6, "the marker is inside the scale");
  assert.doesNotMatch(plotHtml({ data: [{ ...data[0], latest: null }], width: 800, g, digits: 1, label: "x" }), /amb-latest/);
});

// ---- wind direction (web/amber/wind.js; owner, 2026-11-22) --------------------------------
import { circularMean, cardinal, compassSvg, directionText, pairReadings } from "../web/amber/wind.js";
import { meanBearing, expectText } from "../scripts/amber-wind.mjs";

test("wind: circular mean, never an arithmetic mean of degrees", () => {
  assert.deepEqual(circularMean([{ dir: 350, spd: 3 }, { dir: 10, spd: 3 }]), { deg: 0, n: 2 }); // arithmetic: 180
  assert.deepEqual(circularMean([{ dir: 300, spd: 1 }, { dir: 330, spd: 2 }]), { deg: 315, n: 2 });
  assert.equal(circularMean([{ dir: 90, spd: 1 }, { dir: 270, spd: 1 }]), null); // cancels out: no direction
  assert.equal(circularMean([]), null);
});
test("wind: calm and unpaired readings carry no direction (the vane rests at 45° when still)", () => {
  assert.deepEqual(circularMean([{ dir: 45, spd: 0 }, { dir: 45, spd: 0 }]), { calm: true });
  assert.deepEqual(circularMean([{ dir: 45, spd: 0 }, { dir: 200, spd: 4 }, { dir: 45, spd: null }]), { deg: 200, n: 1 });
  assert.deepEqual(pairReadings([{ t: "2026-11-22T10:00:00Z", v: 45 }, { t: "2026-11-22T10:15:00Z", v: 90 }], [{ t: "2026-11-22T10:00:00Z", v: 0 }]),
    [{ t: Date.parse("2026-11-22T10:00:00Z"), dir: 45, spd: 0 }, { t: Date.parse("2026-11-22T10:15:00Z"), dir: 90, spd: null }]);
});
test("wind: the check's independent mean agrees with the page's", () => {
  const rows = [{ dir: 350, spd: 2 }, { dir: 20, spd: 5 }, { dir: 45, spd: 0 }, { dir: 340, spd: 1 }];
  assert.equal(meanBearing(rows), circularMean(rows).deg);
  assert.equal(meanBearing([{ dir: 45, spd: 0 }]), "calm");
  assert.equal(expectText(315), "NW · 315°"); assert.equal(expectText("calm"), "–"); assert.equal(expectText(null), "–");
});
test("wind: labels, and one needle only when there is a direction", () => {
  assert.equal(cardinal(0), "N"); assert.equal(cardinal(359), "N"); assert.equal(cardinal(315), "NW"); assert.equal(cardinal(-45), "NW");
  assert.deepEqual(directionText({ deg: 315 }), { main: "NW · 315°", note: "FROM" });
  assert.deepEqual(directionText({ calm: true }), { main: "–", note: "CALM" });
  assert.deepEqual(directionText(null), { main: "–", note: "" });
  const svg = compassSvg(315);
  assert.equal((svg.match(/amb-cmp-needle/g) || []).length, 1);
  assert.match(svg, /rotate\(315 12 12\)/);
  assert.equal((compassSvg(null).match(/amb-cmp-needle/g) || []).length, 0);
  assert.match(compassSvg(null), /data-has-needle="false"/);
  assert.doesNotMatch(svg, /#[0-9a-f]{3,6}/i); // colours come from the stylesheet tokens
});

// ---- Operator B's QA notes, 2026-11-23 (items 1-9) -------------------------------------------------
// Item 4: comparing on 30D, a closed vintage spans the whole window (engine patch compare-30d-vintage-start).
{
  const engine = readFileSync(new URL("../web/amber/engine/engine.js", import.meta.url), "utf8");
  const fn = (name) => { const i = engine.indexOf(`function ${name}(`); return engine.slice(i, engine.indexOf("\n}\n", i) + 2); };
  const make = (asOf) => new Function("CURRENT", "realClimateAsOfCurrentTs", "state", "currentRealAnchor",
    `${fn("pacificWallTime")}\n${fn("seriesEndReal")}\n${fn("ambCompare30dFloor")}\nreturn { seriesEndReal, ambCompare30dFloor, pacificWallTime };`)(2027, asOf, { vineyard: { vintages: [2026, 2027] } }, () => asOf);
  const DAY = 864e5, asOf = new Date("2026-11-23T19:00:00Z"); // 2027's latest reading: day 23 of its first month
  const { seriesEndReal, ambCompare30dFloor, pacificWallTime } = make(asOf);
  // A daily series: 2026 (closed) has readings every day of its vintage year (longer); 2027 only up to its latest reading.
  const has = { 2026: (t) => t >= +pacificWallTime("2025-11-01", 0, 0) && t < +pacificWallTime("2026-11-01", 0, 0), 2027: (t) => t >= +pacificWallTime("2026-11-01", 0, 0) && t <= +asOf };
  const buckets = (v, floor) => { const raw = seriesEndReal(v, true), end = floor ? ambCompare30dFloor(raw, v, "30D", true) : raw; return Array.from({ length: 30 }, (_, i) => +end - (30 - i) * DAY).map((t) => (has[v](t) ? 1 : null)); };
  const filled = (b) => b.filter((x) => x != null).length, first = (b) => b.findIndex((x) => x != null);
  test("30D comparison: the window starts on the vintage year's first day, never before Nov 1", () => {
    const end27 = ambCompare30dFloor(seriesEndReal(2027, true), 2027, "30D", true), end26 = ambCompare30dFloor(seriesEndReal(2026, true), 2026, "30D", true);
    assert.equal(end27.toISOString(), "2026-12-01T08:00:00.000Z"); // Nov 1 - 30, Pacific
    assert.equal(end26.toISOString(), "2025-12-01T08:00:00.000Z"); // the same calendar dates a year earlier
  });
  test("30D comparison: 2026 (longer than 2027) spans the full window; 2027 runs from the first bucket to its latest reading", () => {
    const b26 = buckets(2026, true), b27 = buckets(2027, true);
    assert.deepEqual([first(b26), filled(b26)], [0, 30]);
    assert.equal(first(b27), 0);
    assert.ok(filled(b27) >= 22 && filled(b27) <= 23, String(filled(b27)));
    // The bug: the window ended at 2027's latest reading, so both lines began part-way in and 2026 stopped there.
    const old26 = buckets(2026, false); assert.ok(first(old26) > 0 && filled(old26) < 30);
  });
  test("30D comparison floor leaves other ranges, single vintages and later windows alone", () => {
    const late = new Date("2027-02-10T20:00:00Z");
    assert.equal(ambCompare30dFloor(late, 2027, "30D", true), late);
    assert.equal(ambCompare30dFloor(asOf, 2027, "5D", true), asOf);
    assert.equal(ambCompare30dFloor(asOf, 2027, "1Y", true), asOf);
    assert.equal(ambCompare30dFloor(asOf, 2027, "30D", false), asOf);
  });
}
test("item 1: 'View climate signals' opens the expanded view (not a scroll); the EXPAND page's own picker has no such link", () => {
  const v = readFileSync("web/amber/vintages.js", "utf8"), app = readFileSync("web/amber/app.js", "utf8");
  assert.match(v, /jump\.onclick = \(e\) => \{ e\.preventDefault\(\); picker\.open = false; document\.dispatchEvent\(new Event\('amber-open-expand'\)\); \}/);
  assert.match(app, /document\.addEventListener\('amber-open-expand', \(\) => openExpand\(\)\);/);
  assert.match(v, /\$\{prefix \? '' : `<a class="comparison-jump"/);
});
test("item 2 (all cards, 2026-11-24): no value rows above any EXPAND chart, any vintage; the wind compass is in the legend", () => {
  const x = readFileSync("web/amber/expand.js", "utf8"), v = readFileSync("web/amber/vintages.js", "utf8");
  assert.doesNotMatch(x, /vintage-card-values|function values\(/);
  assert.match(x, /body\.innerHTML = `\$\{controls\(id\)\}<div class="amb-x-chart"/);
  assert.match(v, /\$\{id === 'wind' \? windCaption\(\) : ''\}/);
});
test("item 3: the NOW sample is the latest-reading marker (dot in a ring), never a line", async () => {
  const { nowSwatch, swatch } = await import("../web/amber/charts.js");
  const s = nowSwatch("#ffad66");
  assert.match(s, /<circle[^>]*r="5\.6"[^>]*stroke="#ffad66"/); assert.match(s, /<circle[^>]*r="2\.6" fill="#ffad66"/); assert.doesNotMatch(s, /<path/);
  assert.match(swatch("#ffad66", ""), /<path/);
  assert.doesNotMatch(readFileSync("web/amber/vintages.js", "utf8"), /\$\{swatch\([^)]*\)\}<span>\$\{[^}]*'NOW'/);
});
test("item 5: EXPAND header says Climate Signals once; the season header has no NOW/COMPLETE tag on any vintage", async () => {
  const x = readFileSync("web/amber/expand.js", "utf8");
  assert.match(x, /<div class="eyebrow">ALL READINGS<\/div><h1>Climate Signals<\/h1>/);
  const stages = [{ name: "Winter dormancy", start: [11, 1] }, { name: "Budburst", start: [3, 15] }, { name: "Shoot and leaf growth", start: [4, 15] }, { name: "Flowering and fruitset", start: [5, 20] }, { name: "Veraison and berry ripening", start: [7, 20] }, { name: "Harvest", start: [9, 15] }];
  Object.assign(globalThis, { VINEYARD_STAGES: stages, CURRENT: 2027, appNow: () => new Date("2026-11-24T20:00:00Z"), stageForDate: () => 0 });
  const { seasonMarkup } = await import("../web/amber/season.js");
  for (const v of [2022, 2023, 2024, 2025, 2026, 2027]) {
    const h = seasonMarkup([v]);
    assert.doesNotMatch(h, /season-now|>COMPLETE<|>NOW</, String(v));
    assert.match(h, v === 2027 ? /<h2>Dormancy<\/h2>/ : /<h2>Cycle complete<\/h2>/, String(v));
  }
});
test("item 6: the clear-sky line is labelled and explained as the potential (display only; the engine name is unchanged)", async () => {
  const v = readFileSync("web/amber/vintages.js", "utf8");
  assert.match(v, /CLEAR_SKY_LABEL = 'Clear-sky potential'/);
  assert.match(v, /const DISPLAY_NAMES = \{ 'Clear-sky expected': CLEAR_SKY_LABEL \};/);
  assert.match(v, /most sunlight this site could receive with no clouds\. The gap down to the Solar line is sunlight lost to cloud, haze or smoke\./);
  const { READING_INFO_DRAFTS } = await import("../web/amber/content.js");
  assert.match(READING_INFO_DRAFTS.solar, /clear-sky potential line is the most sunlight this site could receive with no clouds/);
  assert.ok(readFileSync("web/amber/engine/engine.js", "utf8").includes("name:'Clear-sky expected'"), "engine series name unchanged");
});
test("item 7: one dashboard range for the visit (5D default), applied to each Reading as it is picked; never stored", () => {
  const app = readFileSync("web/amber/app.js", "utf8");
  assert.match(app, /export const DEFAULT_RANGE = '5D';/);
  assert.match(app, /metric\.onchange = \(e\) => selectReading\(e\.target\.value\);/);
  assert.match(app, /if \(rangesFor\(id\)\.includes\(state_\.range\) && rangeOf\(id\) !== state_\.range\) \{ state\.range\[id\] = state_\.range; rerenderReading\(id\); \}/);
  assert.doesNotMatch(app, /safeSet\('amber\.range'|localStorage\.setItem\('amber\.range'|sessionStorage\.setItem\('amber\.range'/);
});
test("item 8a: the 2025 harvest view says why there is no Estate Cabernet, in the owner's exact words", async () => {
  const { HARVEST_GAP_NOTES } = await import("../web/amber/content.js");
  assert.equal(HARVEST_GAP_NOTES[2025], "We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire.");
  assert.deepEqual(Object.keys(HARVEST_GAP_NOTES), ["2025"]);
  const w = readFileSync("web/amber/winery.js", "utf8");
  assert.match(w, /<h3>\$\{esc\(note\('harvest', \{ primary: year \}\)\)\}<\/h3>\$\{productionNoteHtml\(\[year\], 'amb-harvest-gap'\)\}/, "empty branch");
  assert.match(w, /return `\$\{header\}\$\{productionNoteHtml\(\[year\], 'amb-harvest-gap amb-harvest-gap-top'\)\}<div class="harvest-summary">/, "with receipts (e.g. a Chardonnay)");
});
test("item 9: no disclaimer under the sign-in buttons; the Terms/Privacy links and the sign-up consent box stay", () => {
  const html = readFileSync("web/amber/index.html", "utf8");
  assert.ok(!html.includes("amb-google-note") && !html.includes("Continuing with Google"));
  assert.ok(html.includes('id="auth-consent"') && /class="amb-legal-links"/.test(html));
});

// ---- 2026-11-24 follow-up: Pickett Fire note from the database, labour strip without NOW ------------
test("production notes: built-in sentence until (or unless) the database answers; the database text once read; one note per vintage in view", async () => {
  const SENT = "We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire.";
  const m = await import("../web/amber/production-notes.js?t=" + Date.now());
  assert.deepEqual(m.productionNotes([2027]), []);
  assert.deepEqual(m.productionNotes([2025]), [{ vintage: 2025, text: SENT, source: "builtin" }]);
  assert.deepEqual(m.productionNotes([2026, 2025, 2027]).map((n) => n.vintage), [2025]); // comparing: shown when 2025 is part of it
  // A failed read keeps the built-in sentence.
  globalThis.sb = { from: () => ({ select: () => ({ eq: () => ({ order: () => ({ order: () => Promise.resolve({ data: null, error: { message: "denied" } }) }) }) }) }) };
  const warn = console.warn; console.warn = () => {}; m.loadProductionNotes(); await new Promise((r) => setTimeout(r, 10)); console.warn = warn;
  assert.equal(m.productionNotes([2025])[0].source, "builtin");
  // A successful read uses the table's text (the same sentence, seeded by the migration).
  const DB = "Note text from the table.";
  let filter = null;
  globalThis.sb = { from: (t) => ({ select: (c) => ({ eq: (k, v) => { filter = [t, c, k, v]; return { order: () => ({ order: () => Promise.resolve({ data: [{ vintage: 2025, varietal: "Estate Cabernet Sauvignon", produced: false, note: DB }], error: null }) }) }; } }) }) };
  let painted = 0; m.loadProductionNotes(() => painted++); await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(filter, ["vintage_production_notes", "vintage,varietal,produced,note", "produced", false]);
  assert.equal(painted, 1);
  assert.deepEqual(m.productionNotes([2025]), [{ vintage: 2025, text: DB, source: "db" }]);
  assert.match(m.productionNoteHtml([2025], "amb-vintage-gap"), /^<p class="amb-vintage-gap" role="note" data-vintage-gap="2025" data-note-source="db">Note text from the table\.<\/p>$/);
  delete globalThis.sb;
  const migration = readFileSync("supabase/migrations/20261130120000_vintage_production_notes.sql", "utf8");
  assert.ok(migration.includes(`'${SENT}'`), "the seeded row says the built-in sentence");
});
test("season timeline panel: the note sits on top whenever 2025 is in view (alone or compared), never otherwise", async () => {
  const stages = [{ name: "Winter dormancy", start: [11, 1] }, { name: "Budburst", start: [3, 15] }, { name: "Shoot and leaf growth", start: [4, 15] }, { name: "Flowering and fruitset", start: [5, 20] }, { name: "Veraison and berry ripening", start: [7, 20] }, { name: "Harvest", start: [9, 15] }];
  Object.assign(globalThis, { VINEYARD_STAGES: stages, CURRENT: 2027, appNow: () => new Date("2026-11-24T20:00:00Z"), stageForDate: () => 0 });
  const { seasonMarkup } = await import("../web/amber/season.js");
  for (const sel of [[2025], [2025, 2027], [2024, 2025]]) assert.match(seasonMarkup(sel), /^<section class="season-overview"[^>]*><p class="amb-vintage-gap" role="note" data-vintage-gap="2025"[^>]*>We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire\.<\/p><div class="season-summary">/, sel.join("+"));
  for (const sel of [[2027], [2026, 2027], [2022]]) assert.doesNotMatch(seasonMarkup(sel), /amb-vintage-gap/, sel.join("+"));
});
test("labour summary: every row is labelled by its vintage with its line, never NOW or the live-reading marker (every mode, both roles)", async () => {
  const rows = [{ job_category: "Canopy", labor_hours: 100, labor_cost: 5000, expense_cost: 200, total_cost: 5200 }];
  for (const role of ["operator", "customer"]) {
    Object.assign(globalThis, { CURRENT: 2027, chatRole: role, state: { vineyard: { vintages: [2027] } }, REAL_LABOUR_VINTAGES: new Set([2026, 2027]), LABOUR_ONLY_VINTAGES: new Set(),
      fmt: (v, d) => Number(v).toFixed(d), getLabourByCategory: async () => rows, getLabourHours: async () => ({ rows: rows.map(({ job_category, labor_hours }) => ({ job_category, labor_hours })) }) });
    const v = await import(`../web/amber/vintages.js?labour=${role}`);
    for (const sel of [[2027], [2026, 2027]]) {
      state.vineyard.vintages = sel;
      await v.loadLabourCost();
      const html = v.labourStrip();
      assert.doesNotMatch(html, />NOW</, `${role} ${sel}`);
      assert.doesNotMatch(html, /amb-now-swatch|<circle/, `${role} ${sel}`);
      for (const y of sel) assert.match(html, new RegExp(`<svg class="vintage-swatch"[^>]*><path[^>]*/></svg><span>${y}</span>`), `${role} ${sel} ${y}`);
      assert.equal((html.match(/<span>LABOR COST<\/span>/g) || []).length, role === "operator" ? 1 : 0, "customers: hours only");
      assert.doesNotMatch(role === "customer" ? html : "", /\$/, "customers: no dollars");
    }
  }
  // The climate tiles keep NOW for their live readings.
  assert.match(readFileSync("web/amber/vintages.js", "utf8"), /\$\{mode === 'LIVE' \? nowSwatch\(c\) : swatch\(c, d\)\}<span>\$\{mode === 'LIVE' \? 'NOW' : y\}/);
});

// ---- vintage picker label follows the selection while open (2026-11-24) ---------------------
test("vintage picker: syncSelector updates the label, ticks, cap-disabled boxes and link text in place", async () => {
  const el = (attrs = {}) => ({ textContent: "", checked: false, disabled: false, ...attrs });
  const label = el({ textContent: "2027" }), jump = el({ textContent: "VIEW CLIMATE SIGNALS ↗" });
  const boxes = [2027, 2026, 2025, 2024, 2023, 2022].map((y) => el({ value: String(y), checked: y === 2027 }));
  const control = { querySelector: (s) => (s === "summary span:first-child" ? label : s === "[data-climate-jump]" ? jump : null), querySelectorAll: (s) => (s === 'fieldset input[type="checkbox"]' ? boxes : []) };
  Object.assign(globalThis, { CURRENT: 2027, VINTAGE_SELECT_CAP: 4, state: { vineyard: { vintages: [2027, 2026] } } });
  const { syncSelector } = await import("../web/amber/vintages.js?picker");
  syncSelector(control);
  assert.equal(label.textContent, "2026 + 2027");
  assert.deepEqual(boxes.filter((b) => b.checked).map((b) => b.value), ["2027", "2026"]);
  assert.equal(jump.textContent, "VIEW COMPARISON ↗");
  state.vineyard.vintages = [2027, 2026, 2025, 2024]; syncSelector(control);
  assert.equal(label.textContent, "2024 + 2025 + 2026 + 2027");
  assert.deepEqual(boxes.filter((b) => b.disabled).map((b) => b.value), ["2023", "2022"]); // at the cap
  state.vineyard.vintages = [2026]; syncSelector(control);
  assert.deepEqual([label.textContent, jump.textContent, boxes.filter((b) => b.disabled).length], ["2026", "VIEW CLIMATE SIGNALS ↗", 0]);
  const v = readFileSync("web/amber/vintages.js", "utf8"), app = readFileSync("web/amber/app.js", "utf8"), x = readFileSync("web/amber/expand.js", "utf8");
  assert.match(v, /state\.vineyard\.vintages = v;\n    syncSelector\(control\);/, "on every change");
  assert.match(v, /picker\.addEventListener\('toggle', \(\) => syncSelector\(control\)\);/, "on open/close");
  assert.match(app, /else syncSelector\(\$\('#vintage-picker'\)\.closest\('\.vintage-control'\)\);/, "dashboard refresh while open");
  assert.match(x, /else syncSelector\(pick\.querySelector\('\.vintage-control'\)\);/, "EXPAND refresh while open");
  assert.match(x, /bindSelector\(\(\) => \{ act\.onVintageChange\(\); schedule\(\); \}, pick\)/, "EXPAND subtitle repaints on a change");
});

// ---- Daily check RED 2026-11-28: each reading ends at its own newest reading (engine patch per-reading-latest) ----
// marssm1 (Block 3 soil) went silent at 05:12 UTC; real_climate_as_of_ts (the oldest series' newest) pinned the
// wind headline and compass there although wind had readings up to 19:12.
{
  const engine = readFileSync(new URL("../web/amber/engine/engine.js", import.meta.url), "utf8");
  const fn = (name) => { const i = engine.indexOf(`function ${name}(`); return engine.slice(engine.lastIndexOf("\n", i) + 1, engine.indexOf("\n}\n", i) + 2); };
  const SHARED = new Date("2026-11-28T05:12:00Z");
  const NEWEST = { air_temp: "2026-11-28T19:12:00+00:00", wind_speed: "2026-11-28T19:12:00+00:00", wind_dir: "2026-11-28T19:12:00+00:00",
    soil_moisture_8in: "2026-11-28T19:20:00+00:00", soil_moisture_16in: "2026-11-28T19:20:00+00:00" };
  const calls = [];
  const sb = { rpc: async (name, a) => { calls.push([name, a]); if (a.p_metric === "solar") return { data: null, error: { message: "boom" } }; return { data: NEWEST[a.p_metric] ? [{ t: NEWEST[a.p_metric], v: 1 }] : [], error: null }; } };
  const make = (map, vintages = [2027], blocks = new Map(), rpc = sb) => new Function("CURRENT", "REAL_CLIMATE_RAW_METRICS", "sb", "realClimateAsOfCurrentTs", "realClimateAsOfCurrent", "REAL_METRIC_NEWEST", "isRealClimateVintage", "seriesEndReal", "pacificWallTime", "state", "ALL_IDS", "REAL_BLOCK_NEWEST",
    `${fn("ambMetricNewest")}\n${fn("realClimateSeriesEnd")}\nreturn { ambMetricNewest, realClimateSeriesEnd, blocks: () => REAL_BLOCK_NEWEST };`)(
    2027, ["air_temp", "humidity", "solar", "soil_moisture", "wind_speed", "wind_dir", "soil_moisture_8in", "soil_moisture_16in"], rpc, SHARED, "2026-11-27", map,
    (m, v) => v >= 2027, (v, align) => (align ? new Date("2026-11-01T00:00:00Z") : new Date(`${v}-10-31T23:59:59Z`)), () => SHARED, { vineyard: { vintages } }, ["B1", "B2", "B3"], blocks);
  test("per-reading latest: one RPC per raw reading, the viewer's rows (no block), current vintage", async () => {
    const map = await make(new Map()).ambMetricNewest();
    assert.ok(calls.every(([n, a]) => n === "latest_reading" && a.p_vintage === 2027));
    assert.ok(calls.filter(([, a]) => a.p_block !== null).every(([, a]) => /^soil_moisture_\d+in$/.test(a.p_metric)), "only probe depths are asked per block");
    assert.ok(!calls.some(([, a]) => a.p_metric === "soil_moisture"), "the ended estate model series is not asked");
    assert.equal(map.get("wind_speed").toISOString(), "2026-11-28T19:12:00.000Z");
    assert.equal(map.get("soil_moisture").toISOString(), "2026-11-28T19:20:00.000Z", "soil reading = its probes' newest");
    assert.ok(!map.has("humidity") && !map.has("solar"), "no answer / an error: not in the map");
  });
  test("per-reading latest: a stale station no longer pins other readings; fallbacks unchanged", async () => {
    const { ambMetricNewest } = make(new Map()), map = await ambMetricNewest();
    const { realClimateSeriesEnd } = make(map);
    assert.equal(realClimateSeriesEnd("wind_speed", 2027).toISOString(), "2026-11-28T19:12:00.000Z"); // was 05:12
    assert.equal(realClimateSeriesEnd("soil_moisture_8in", 2027).toISOString(), "2026-11-28T19:20:00.000Z");
    assert.equal(+realClimateSeriesEnd("humidity", 2027), +SHARED, "no own answer: the shared as-of, as before");
    assert.equal(realClimateSeriesEnd("humidity", 2027, true).toISOString(), "2026-11-01T00:00:00.000Z", "comparison without an own answer: unchanged");
    assert.equal(realClimateSeriesEnd("wind_speed", 2026).toISOString(), "2026-10-31T23:59:59.000Z", "archived vintage unchanged");
  });
  test("per-reading latest: comparing with the current vintage, the axis ends at this reading's own newest, same calendar date each vintage", async () => {
    const map = await make(new Map()).ambMetricNewest();
    const cmp = make(map, [2026, 2027]).realClimateSeriesEnd, old = make(map, [2025, 2026]).realClimateSeriesEnd;
    assert.equal(cmp("wind_speed", 2027, true).toISOString(), "2026-11-28T19:12:00.000Z"); // was 05:12
    assert.equal(cmp("wind_speed", 2026, true).toISOString(), "2025-11-28T19:12:00.000Z");
    assert.equal(old("wind_speed", 2026, true).toISOString(), "2026-11-01T00:00:00.000Z", "finished vintages only: unchanged");
  });
  test("per-reading latest: a failing lookup leaves the shared as-of in place", async () => {
    const bad = new Function("CURRENT", "REAL_CLIMATE_RAW_METRICS", "sb", "ALL_IDS", "REAL_BLOCK_NEWEST", `${fn("ambMetricNewest")}\nreturn ambMetricNewest;`)(2027, ["wind_speed"], { rpc: () => { throw new Error("offline"); } }, ["B1"], new Map());
    const orig = console.error; console.error = () => {}; try { assert.equal((await bad()).size, 0); } finally { console.error = orig; }
  });
}
test("harvest vintage picker: the vintage control (details/summary/fieldset), never an OS select; keyboard, labels, touch target", () => {
  const w = readFileSync("web/amber/winery.js", "utf8"), css = readFileSync("web/amber/css/real.css", "utf8");
  assert.doesNotMatch(w, /<select id="harvest-vintage"/, "no native select for the harvest vintage");
  assert.match(w, /const header = `<div class="winery-section-header harvest-header"><h2>Harvest \/ \$\{year\}<\/h2>\$\{harvestPicker\(year\)\}<\/div>`;/);
  // same markup as vintages.js selector(): .vintage-control > details > summary(aria-labelledby) + fieldset/legend
  assert.match(w, /<div class="vintage-control harvest-vintage-control"><span class="eyebrow" id="harvest-vintage-label">VINTAGE<\/span><details id="harvest-vintage-picker"><summary aria-labelledby="harvest-vintage-label harvest-vintage-selection">/);
  assert.match(w, /<fieldset><legend>Select a harvest vintage<\/legend>/);
  assert.match(w, /<input type="radio" name="harvest-vintage" value="\$\{y\}" aria-label="Harvest vintage \$\{y\}/);
  // keyboard: Escape and Enter close to the summary; arrows/Enter/Space open onto the chosen vintage; Tab out closes
  assert.match(w, /if \(e\.key === 'Escape' && p\.open\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); closePicker\(p\); return; \}/);
  assert.match(w, /if \(e\.key === 'Enter' && e\.target\.matches\('input\[type="radio"\]'\)\) \{ e\.preventDefault\(\); closePicker\(p\); return; \}/);
  assert.match(w, /\['ArrowDown', 'ArrowUp'\]\.includes\(e\.key\) \|\| \(!p\.open && \['Enter', ' '\]\.includes\(e\.key\)\)/);
  assert.match(w, /root\.addEventListener\('focusout'/);
  // a rebuild keeps the picker open and focused where it was
  assert.match(w, /const was = pickerState\(\);[\s\S]*restorePicker\(was\); \}/);
  // Amber CSS only in real.css: 44px rows, focus ring on the radios, full width on a phone
  assert.match(css, /\.harvest-vintage-control fieldset label \{ min-height: 44px; padding: 0; \}/);
  assert.match(css, /\.harvest-vintage-control input\[type="radio"\]:focus-visible \{ outline: 2px solid var\(--amber\); outline-offset: 3px; \}/);
  assert.match(css, /@media \(max-width: 520px\) \{\n  \.harvest-header \.harvest-vintage-control, \.harvest-vintage-control fieldset \{ width: 100%; \}/);
});
test("harvest footnote names every source of the receipts shown (InnoVint; Joseph Cellars invoice for 2022 Cabernet)", () => {
  const w = readFileSync("web/amber/winery.js", "utf8");
  assert.match(w, /select\('block_id,lot_code,lot_name,varietal_name,weight_tons,receipt_date,source_system'\)/);
  assert.match(w, /const SOURCE_LABEL = \{ innovint: 'InnoVint grower receipts', joseph_cellars_invoice: 'Joseph Cellars crush invoice' \};/);
  assert.match(w, /<p class="winery-footnote">\$\{esc\(sourceNote\(h, year\)\)\} · Receipt lots/);
  assert.match(w, /return src\.length === 1 && src\[0\] === 'innovint' \? note\('harvest', \{ primary: year \}\) : src\.map\(\(x\) => SOURCE_LABEL\[x\] \|\| x\)\.join\(' and '\);/);
});

// ---- Daily check RED 2026-11-30: a block's view ends at THAT block's newest (engine patch per-block-latest) ----
// Fixture of 2026-11-30: marssm1 (Block 3) silent since 05:12 UTC 11-28; B1 and B2 live to 14:33 UTC 11-30.
// Before the fix every block's window ended at the newest of ANY block, so Block 3's 1D window held none of
// its points (1D null, 5D/30D 72.63) and frontend.latest.consistent failed.
{
  const engine = readFileSync(new URL("../web/amber/engine/engine.js", import.meta.url), "utf8");
  const fn = (name) => { const i = engine.indexOf(`function ${name}(`); return engine.slice(engine.lastIndexOf("\n", i) + 1, engine.indexOf("\n}\n", i) + 2); };
  const LIVE = "2026-11-30T14:33:00+00:00", DEAD = "2026-11-28T05:12:00+00:00";
  const PROBES = ["soil_moisture_8in", "soil_moisture_16in"];
  // latest_reading under RLS: p_block null = the newest of the viewer's blocks.
  const rpcFor = (mine) => ({ rpc: async (_, a) => {
    if (!PROBES.includes(a.p_metric)) return { data: [], error: null };
    const t = (b) => (b === "B3" ? DEAD : LIVE);
    const bs = a.p_block ? (mine.includes(a.p_block) ? [a.p_block] : []) : mine;
    const newest = bs.map(t).sort().at(-1);
    return { data: newest ? [{ t: newest, v: 72.63 }] : [], error: null };
  } });
  const make = async (mine) => {
    const build = (map, blocks) => new Function("CURRENT", "REAL_CLIMATE_RAW_METRICS", "sb", "realClimateAsOfCurrentTs", "realClimateAsOfCurrent", "REAL_METRIC_NEWEST", "isRealClimateVintage", "seriesEndReal", "pacificWallTime", "state", "ALL_IDS", "REAL_BLOCK_NEWEST",
      `${fn("ambMetricNewest")}\n${fn("realClimateSeriesEnd")}\nreturn { ambMetricNewest, realClimateSeriesEnd, blocks: () => REAL_BLOCK_NEWEST };`)(
      2027, ["soil_moisture", ...PROBES], rpcFor(mine), new Date(DEAD), "2026-11-28", map, () => true, () => new Date("2026-10-31T23:59:59Z"), () => new Date(DEAD), { vineyard: { vintages: [2027] } }, ["B1", "B2", "B3"], blocks);
    const first = build(new Map(), new Map()), map = await first.ambMetricNewest();
    return build(map, first.blocks()).realClimateSeriesEnd;
  };
  const SPAN = { "1D": 864e5, "5D": 5 * 864e5, "30D": 30 * 864e5 };
  const window = (end, range) => [+end - SPAN[range], +end];
  test("per-block latest: Block 3 (silent > 24 h) ends at its own 05:12 reading on 1D, 5D and 30D: same latest on every range", async () => {
    const end = await make(["B1", "B2", "B3"]);
    for (const m of PROBES) {
      const e3 = end(m, 2027, false, "B3");
      assert.equal(e3.toISOString(), "2026-11-28T05:12:00.000Z", `${m} B3`);
      const seen = Object.keys(SPAN).map((r) => { const [a, b] = window(e3, r), t = +new Date(DEAD); return t > a && t <= b ? 72.63 : null; });
      assert.deepEqual(seen, [72.63, 72.63, 72.63], "Block 3's newest point is in every range's window");
    }
  });
  test("per-block latest: live blocks still end at their own newest; the all-blocks axis is the newest of the viewer's blocks", async () => {
    const end = await make(["B1", "B2", "B3"]);
    assert.equal(end("soil_moisture_8in", 2027, false, "B1").toISOString(), "2026-11-30T14:33:00.000Z");
    assert.equal(end("soil_moisture_8in", 2027, false, "B2").toISOString(), "2026-11-30T14:33:00.000Z");
    assert.equal(end("soil_moisture_8in", 2027, false).toISOString(), "2026-11-30T14:33:00.000Z", "no block: the shared axis (unchanged)");
    assert.equal(end("soil_moisture_8in", 2027, false, "estate").toISOString(), "2026-11-30T14:33:00.000Z", "a non-block scope: unchanged");
    assert.equal(end("soil_moisture_8in", 2027, true, "B3").toISOString(), "2026-11-30T14:33:00.000Z", "compare mode: unchanged");
  });
  test("per-block latest: the Block 2-only account (RLS) sees only Block 2, ending at its own newest", async () => {
    const end = await make(["B2"]);
    assert.equal(end("soil_moisture_8in", 2027, false, "B2").toISOString(), "2026-11-30T14:33:00.000Z");
    assert.equal(end("soil_moisture_8in", 2027, false).toISOString(), "2026-11-30T14:33:00.000Z");
    assert.equal(end("soil_moisture_8in", 2027, false, "B3").toISOString(), "2026-11-30T14:33:00.000Z", "a block it cannot read has no own answer: the axis");
  });
  test("per-block latest: buildSeriesReal passes the block to the window end, the 1Y end and the attached latest", () => {
    const b = fn("buildSeriesReal");
    assert.match(b, /yearWindowEnd\(yr, metric, v, \{ \.\.\.opts, scope \}\)/);
    assert.match(b, /realClimateSeriesEnd\(metric, v, opts\.align, scope\)/);
    assert.match(b, /latestFor\(\{ metric, scope \}, v, viewAsOf\(metric, v, range, scope\)\)/);
    assert.match(fn("viewAsOf"), /latestAsOf\(key, v, scope\)/);
  });
  test("depth charts: a silent block's points stay at their own times on the shared axis (never shifted to now); its true last reading is named", async () => {
    const { alignBlocks, staleBlocks } = await import("../web/amber/soil.js?pbl");
    const H = 3600e3, liveEnd = +new Date(LIVE), deadEnd = +new Date(DEAD);
    const mk = (block, end, n = 24) => { const pts = Array.from({ length: n }, (_, i) => ({ t: new Date(end - (n - 1 - i) * H), v: 70 + i / 10, lbl: String(i) })); pts.latest = { t: new Date(end), v: pts.at(-1).v, idx: n - 1 }; return { block, depth: 8, pts }; };
    // 1D: B3's window (ending 05:12 11-28) does not overlap the axis (ending 14:33 11-30): no B3 point drawn.
    const raw1 = [mk("B1", liveEnd), mk("B2", liveEnd), mk("B3", deadEnd)], oneDay = alignBlocks(raw1);
    assert.equal(oneDay.find((s) => s.block === "B3").pts.filter((p) => p.v != null).length, 0);
    assert.deepEqual(staleBlocks(raw1).map((x) => [x.block, x.t.toISOString()]), [["B3", "2026-11-28T05:12:00.000Z"]]);
    // 5D (hourly here for the test): B3's points land at their own times; its last one at 05:12, not at the axis end.
    const five = alignBlocks([mk("B1", liveEnd, 120), mk("B3", deadEnd, 120)]);
    const b3 = five.find((s) => s.block === "B3").pts, lastI = b3.findLastIndex((p) => p.v != null);
    assert.equal(+b3[lastI].t, deadEnd);
    assert.ok(lastI < 120 - 24, "ends well before the axis end");
    assert.equal(b3.latest.idx, lastI);
    // All blocks live: unchanged, nothing named stale.
    const live = [mk("B1", liveEnd), mk("B2", liveEnd)];
    assert.deepEqual(alignBlocks(live), live);
    assert.deepEqual(staleBlocks(live), []);
  });
}

// ---- Powdery Mildew Index (owner brief 2026-12-05; docs/POWDERY-MILDEW-INDEX.md) ----------------
test("PMI reading: registered, 30D/1Y, hover text says only what the page says (estimates, minimum, no heat/sulfur advice)", async () => {
  const { READINGS } = await import("../web/amber/readings.js");
  const { READING_INFO_DRAFTS } = await import("../web/amber/content.js");
  assert.ok(READINGS.some((r) => r.id === "pmi" && r.label === "Powdery Mildew Index"));
  const t = READING_INFO_DRAFTS.pmi;
  for (const s of ["Snyder et al. (UC Cooperative Extension Leaflet 21342, 1983)", "(0.043 to 0.167)", "twelve days after leaf appearance or 6-inch shoot growth",
    "12–15% sugar", "estimates", "minimum", "weather model until 13 Nov 2026"]) assert.ok(t.includes(s), s);
  assert.ok(!/no unit/i.test(t), "no 'no unit' text (owner, 2026-12-05)");
  assert.ok(!READINGS.find((r) => r.id === "pmi").unit.includes("no unit"));
  for (const s of [/sulfur/i, /heat/i, /spray/i, /risk/i, /dust/i]) assert.ok(!s.test(t), String(s));
  const engine = readFileSync("web/amber/engine/engine.js", "utf8");
  assert.match(engine, /\{id:'pmi', tab:'vineyard'[^\n]*\n[^\n]*\n range:'1Y', rangeOptions:\['30D','1Y'\],/);
  assert.ok(!/band:/.test(engine.slice(engine.indexOf("{id:'pmi'"), engine.indexOf("{id:'precip'"))), "no band on the PMI panel");
});

test("PMI points: the tooltip carries the day's DMI, or 'Outside the model's table' with a hollow marker", async () => {
  const { pmiPoint } = await import("../web/amber/vintages.js");
  assert.deepEqual(pmiPoint({ v: 6.209, x: { dmi: 0.1 } }), { dmi: 0.1, note: "DMI 0.100" });
  assert.deepEqual(pmiPoint({ v: 0.083, x: { dmi: null, note: "Outside the model's table" } }), { dmi: null, hollow: true, note: "Outside the model's table" });
  assert.deepEqual(pmiPoint({ v: 5 }), {}); // other readings, and days outside the season: nothing added
});

test("PMI chart extras: DMI bars only when asked (30D), hollow markers on no-DMI days, nothing outside the season", async () => {
  const { pmiExtrasSvg, geometry, DMI_BAR_MAX } = await import("../web/amber/charts.js");
  const data = [{ key: "0", color: "#A9BF73", points: [{ value: null, label: "a" }, { value: 1, dmi: 0.1, label: "b" }, { value: 1, dmi: null, hollow: true, label: "c" }, { value: 1.167, dmi: 0.167, label: "d" }] }];
  const g = geometry(data, 400, { H: 250 });
  const both = pmiExtrasSvg(data, g, 400, { bars: true, hollow: true });
  assert.equal((both.bars.match(/class="amb-dmi-bar"/g) || []).length, 2); // no bar for the no-DMI day or the out-of-season day
  assert.equal((both.hollow.match(/class="amb-no-dmi"/g) || []).length, 1);
  const h = Number(both.bars.match(/data-dmi="0.167"[^>]*height="([\d.]+)"/)[1]);
  assert.ok(Math.abs(h - (0.167 / DMI_BAR_MAX) * (210 - 30) * 0.25) < 0.01); // own 0-0.2 scale, at most a quarter of the plot
  assert.equal(pmiExtrasSvg(data, g, 400, { bars: false, hollow: true }).bars, "");
  assert.deepEqual(pmiExtrasSvg(data, g, 400, null), { bars: "", hollow: "" });
});

// ---- summary tiles: averages away from the live view (2026-12-06) ------------------------------
test("summary tiles: per-reading kind, average/end/total over daily values, '–' (null) with no data", async () => {
  const { SUMMARY_KIND, summaryKind, summarise, summaryLabel, openVintageNote } = await import("../web/amber/summary.js");
  const { READINGS } = await import("../web/amber/readings.js");
  // Every reading has a decided summary; running totals are never averaged; rain is a total.
  for (const r of READINGS) assert.ok(SUMMARY_KIND[r.id], r.id);
  assert.equal(summaryKind("gdd"), "end"); assert.equal(summaryKind("pmi"), "end"); assert.equal(summaryKind("precip"), "total");
  for (const id of ["airtemp", "soilmoist", "soiltemp", "rh", "vpd", "dtr", "et0", "wind", "solar"]) assert.equal(summaryKind(id), "avg", id);
  // Gaps are ignored, never counted as zero.
  assert.equal(summarise("avg", [10, null, 20, undefined, 30]), 20);
  assert.equal(summarise("end", [100, 140, null, null]), 140);
  assert.equal(summarise("total", [0.25, null, 0.5]), 0.75);
  for (const k of ["avg", "end", "total"]) { assert.equal(summarise(k, []), null); assert.equal(summarise(k, [null, null]), null); }
  assert.equal(summarise("total", [0, 0]), 0); // a real dry window is 0.00, not "–"
  // Labelled so it is never mistaken for a latest value: whole vintage, or to date for the open one.
  assert.equal(summaryLabel("avg"), "VINTAGE AVG"); assert.equal(summaryLabel("end"), "VINTAGE TOTAL"); assert.equal(summaryLabel("total"), "VINTAGE TOTAL");
  assert.equal(summaryLabel("avg", true), "AVG TO DATE"); assert.equal(summaryLabel("end", true), "TOTAL TO DATE");
  assert.match(openVintageNote(2027), /^The 2027 vintage is still under way, so its figures here cover only part of the season and may be skewed when compared with finished vintages\.$/);
});

test("summary tiles: LIVE keeps the latest (NOW) path; other views summarise every selected vintage; note only with the open vintage compared", () => {
  const src = readFileSync("web/amber/vintages.js", "utf8"), app = readFileSync("web/amber/app.js", "utf8");
  assert.match(src, /if \(mode !== 'LIVE'\) return summaryCards\(sel\);/);
  assert.match(src, /\[\.\.\.sel\]\.sort\(\(a, b\) => b - a\)\.map\(\(y\) => \[y, vintageSummary\(id, y, blocks\)\]\)/);
  assert.match(src, /<span>\$\{y\} · \$\{summaryLabel\(kind, y === CURRENT\)\}<\/span><b>\$\{r \? fmtV\(v, digits\) : '…'\}/);
  assert.match(src, /sel\.length > 1 && sel\.includes\(CURRENT\) \? `<p class="amb-vintage-gap" role="note" data-open-vintage-note/);
  assert.match(app, /<div id="amb-tile-note" class="amb-tile-note">\$\{tileNote\(\)\}<\/div><div class="metric-row">/);
  assert.match(app, /\$\('#amb-tile-note'\)\.innerHTML = tileNote\(\);/);
});

test("Ask Mars clear confirmation: its own row below the MODEL selector and NEW CONVERSATION (real.css only)", () => {
  const css = readFileSync("web/amber/css/real.css", "utf8");
  assert.match(css, /\.chat-mode \.conversation > \.amb-confirm \{ margin-top: 62px; flex-wrap: wrap;/);
  assert.match(css, /@media \(max-width: 800px\) \{ \.chat-mode \.conversation > \.amb-confirm \{ margin-top: 56px;/);
  // Behaviour is the engine's (confirm, CANCEL cancels): the markup keeps both buttons.
  assert.match(readFileSync("web/amber/index.html", "utf8"), /<div class="amb-confirm" id="chatConfirm" hidden><span>Clear this conversation\?<\/span> <button type="button" data-confirm="yes">CLEAR<\/button> <button type="button" data-confirm="no">CANCEL<\/button><\/div>/);
});

test("whole-vintage summaries: 1 Nov - 31 Oct (open vintage to date), daily buckets, the charts' sources, real-only gate", async () => {
  const src = readFileSync("web/amber/vintage-summary.js", "utf8");
  assert.match(src, /pacificWallTime\(`\$\{v - 1\}-11-01`, 0, 0\)/);
  assert.match(src, /pacificWallTime\(`\$\{v\}-11-01`, 0, 0\)/);
  assert.match(src, /getSeries\(\{ metric, scope, vintage: v, range: '30D', start, end, agg: 'avg' \}\)/); // '30D' = 1-day buckets
  assert.match(src, /if \(realOnlyBlocked\(SOURCE\[id\]\.dom, \[v\]\)\) return \{ v: null, blocked: true \};/);
  assert.doesNotMatch(src, /globalThis|depthKey\(/); // engine consts (CURRENT, depthKey) are not on window
  const g = globalThis, saved = { ...g };
  const calls = [];
  Object.assign(g, { CURRENT: 2027, pacificWallTime: (d) => new Date(d + "T08:00:00Z"), realClimateSeriesEnd: () => new Date("2026-12-06T10:00:00Z"), realOnlyBlocked: (dom, [v]) => dom === "humidity" && v === 2022,
    hasDepthSoil: () => false, isRealClimateVintage: () => true,
    getSeries: async (a) => { calls.push(a); return { points: [{ v: 40 }, { v: null }, { v: 50 }] }; },
    getDerivedSeries: async (a) => { calls.push(a); return { points: [{ v: 10 }, { v: 300 }, { v: null }] }; } });
  try {
    const m = await import("../web/amber/vintage-summary.js");
    await new Promise((res) => { let n = 0; m.loadVintageSummaries(["airtemp", "gdd", "rh"], [2022, 2027], ["B1"], () => { if (++n === 6) res(); }); });
    assert.deepEqual(m.vintageSummary("airtemp", 2022, ["B1"]), { v: 45, blocked: false });
    assert.deepEqual(m.vintageSummary("gdd", 2027, ["B1"]), { v: 300, blocked: false }); // running total: last value, never averaged
    assert.deepEqual(m.vintageSummary("rh", 2022, ["B1"]), { v: null, blocked: true });
    const a22 = calls.find((c) => c.metric === "air_temp" && c.vintage === 2022), a27 = calls.find((c) => c.metric === "air_temp" && c.vintage === 2027);
    assert.equal(a22.start.toISOString(), "2021-11-01T08:00:00.000Z"); assert.equal(a22.end.toISOString(), "2022-11-01T08:00:00.000Z");
    assert.equal(a27.start.toISOString(), "2026-11-01T08:00:00.000Z"); assert.equal(a27.end.toISOString(), "2026-12-06T11:00:00.000Z"); // to date
    assert.equal(calls.find((c) => c.field === "gdd_cumulative_calibrated" && c.vintage === 2022).end.toISOString(), "2022-10-31T08:00:00.000Z");
  } finally { for (const k of ["CURRENT", "pacificWallTime", "realClimateSeriesEnd", "realOnlyBlocked", "hasDepthSoil", "isRealClimateVintage", "getSeries", "getDerivedSeries"]) if (k in saved) g[k] = saved[k]; else delete g[k]; }
});
