// No simulated data on the dashboard (owner decision 2026-11-18;
// docs/SECURITY.md, "No simulated data"). Runs the page's own functions:
// every panel without real data for a vintage gets the one placeholder, the
// current vintage before its season says "No data yet", tiles show "–" with
// the reason, partial vintages carry a coverage note, and no user-visible
// "simulated"/"demonstration"/"season begins April 1" text is left.
//   TZ=America/Los_Angeles node --test tests/no-simulated-panels.test.mjs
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
const constLine = (name) => { const m = HTML.match(new RegExp(`const ${name} = [^\\n]*;`)); assert.ok(m, name); return m[0]; };

// The page at a given date with a given domain_reality() answer.
const load = (now, CURRENT, real) => new Function("realMap", `
  const CURRENT = ${CURRENT};
  ${HTML.match(/const VCHAR = \{\};/)[0]}
  ${constLine("NO_DATA_TEXT")} ${constLine("NO_DATA_YET_TEXT")}
  const VINTAGE_AGNOSTIC_PANELS = new Set(['map','tanks']);
  ${constLine('PANEL_REAL_EXTRA')}
  ${HTML.match(/const PANEL_PLACEHOLDER_NOTE = [^\n]*;/)[0]}
  const GATE_DOMAIN = {et0:'et0_in', labhours:'labour', labcost:'labour', 'anom-v':'air_temp', 'anom-w':null};
  const PANEL_DOMAIN = {airtemp:'air_temp', wind:'wind_speed', solar:'solar', irrig:'irrigation_volume', irrigblk:'irrigation_volume', cellart:'cellar_temp', cellarh:'cellar_rh', fruit:'harvest_receipts', ferm:'lot_analyses'};
  const domainRealCache = realMap;
  const dataMode = 'real_only';
  const appNow = () => new Date('${now}');
  const el = (tag, cls, text) => ({tag, className: cls, textContent: text, dataset: {}, children: [], appendChild(c){ this.children.push(c); }});
  const escapeHtml = (s) => String(s);
  const fmt = (v, d) => v == null ? '—' : Number(v).toFixed(d);
  const pacificWallTime = (s) => new Date(s + 'T00:00:00-07:00');
  ${fn("pacificYearMonth")} ${fn("seasonStarted")} ${fn("isDomainRealStrict")} ${fn("isDomainReal")} ${fn("realOnlyBlocked")}
  ${fn("seasonGate")} ${fn("noDataReason")} ${fn("placeholderState")} ${fn("seasonGateState")} ${fn("realOnlyEmptyState")}
  ${fn("vintageLabel")} ${fn("coverageDate")} ${fn("coverageText")} ${fn("formatVineyardTiles")}
  ${constLine("EMPTY_VIEW_TEXT")} ${HTML.match(/const REFERENCE_SERIES = [^\n]*;/)[0]}
  const FLUX_INTERVAL = {precipitation:'hour'};
  ${fn("viewHasData")} ${fn("emptyViewState")} ${fn("withLatest")}
  return { seasonGate, seasonGateState, noDataReason, realOnlyEmptyState, vintageLabel, coverageText, formatVineyardTiles, NO_DATA_TEXT, NO_DATA_YET_TEXT,
    viewHasData, emptyViewState, withLatest, EMPTY_VIEW_TEXT };
`)(real);

const V = [2022, 2023, 2024, 2025, 2026, 2027];
const REAL = new Map([
  ["air_temp", new Set(V)], ["et0_in", new Set(V)], ["labour", new Set([2022, 2023, 2024, 2025, 2026])],
  ["solar", new Set([2022, 2023, 2024, 2025, 2026])], ["wind_speed", new Set()], ["irrigation_volume", new Set([2023, 2024])],
  ["cellar_temp", new Set()], ["cellar_rh", new Set()], ["harvest_receipts", new Set([2022, 2023, 2024, 2026])], ["lot_analyses", new Set(V)],
]);
const NOV18 = "2026-11-18T10:00:00-08:00";

test("placeholders: every panel without real data, every vintage, for customers and operators alike (no role input)", () => {
  const p = load(NOV18, 2027, REAL);
  const gate = (id, v) => p.seasonGate({ id }, { primary: v });
  // Real data: no gate.
  for (const v of V) assert.equal(gate("airtemp", v), null, `airtemp ${v}`);
  for (const v of [2022, 2025, 2026]) assert.equal(gate("solar", v), null, `solar ${v}`);
  for (const v of [2023, 2024]) assert.equal(gate("irrig", v), null);
  assert.equal(gate("map", 2027), null); assert.equal(gate("tanks", 2025), null);
  // No real data: placeholder, with the right text.
  for (const [id, vs] of [["wind", V], ["cellart", V], ["cellarh", V], ["irrig", [2022, 2025, 2026, 2027]], ["solar", [2027]], ["fruit", [2025, 2027]], ["labhours", [2027]], ["anom-w", V]]) {
    for (const v of vs) {
      const g = gate(id, v);
      assert.ok(g, `${id} ${v} must be a placeholder`);
      assert.equal(p.seasonGateState(g).textContent, v === 2027 ? p.NO_DATA_YET_TEXT : p.NO_DATA_TEXT, `${id} ${v}`);
      assert.equal(p.seasonGateState(g).dataset.placeholder, "1");
    }
  }
  assert.equal(p.NO_DATA_TEXT, "Data not available for this vintage.");
  // 2025 irrigation: real annual totals per block (no time series), so the
  // per-block panel shows them and the chart is a placeholder pointing to them.
  assert.equal(gate("irrigblk", 2025), null);
  for (const v of [2022, 2026, 2027]) assert.ok(gate("irrigblk", v), `irrigblk ${v}`);
  const irr25 = p.seasonGateState(gate("irrig", 2025), "irrig");
  assert.equal(irr25.textContent, p.NO_DATA_TEXT);
  assert.equal(irr25.children[0].textContent, "2025 has annual totals only; see per-block totals.");
  assert.equal(p.seasonGateState(gate("irrig", 2022), "irrig").children.length, 0);
  assert.equal(p.NO_DATA_YET_TEXT, "No data yet. The growing season typically begins in March or April.");
  // Compare mode: one vintage without data makes the panel a placeholder (never a blend).
  assert.ok(p.seasonGate({ id: "irrig" }, { primary: 2024, vintages: [2024, 2025] }));
  // The classification is unavailable: fail closed (placeholder, never simulated).
  assert.ok(load(NOV18, 2027, null).seasonGate({ id: "airtemp" }, { primary: 2024 }));
});

test("the current vintage in season says 'Data not available', not 'No data yet'", () => {
  const p = load("2027-06-01T10:00:00-07:00", 2027, REAL);
  assert.equal(p.noDataReason(2027), p.NO_DATA_TEXT);
  assert.equal(p.noDataReason(2026), p.NO_DATA_TEXT);
});

test("overview tiles: '–' with the reason where blocked; real tiles unchanged; no 'driest block' from simulated probes", () => {
  const p = load(NOV18, 2027, REAL);
  const th = { byKey: new Map() };
  const cur = { t: 55.1, sm: 30.2, g: 0, vp: 0.4, dt: 12.5, rh: 80, norm: null, dry: { id: "B2", v: 9 }, vintage: 2027,
    blocked: new Set(["soil_moisture"]) };
  const tiles = p.formatVineyardTiles(cur, null, null, th);
  const sm = tiles.find((x) => x.key === "sm"), t = tiles.find((x) => x.key === "t");
  assert.deepEqual([sm.v, sm.u, sm.d, sm.na], ["–", "", p.NO_DATA_YET_TEXT, true]);
  assert.equal(t.v, "55.1");
  assert.ok(!tiles.some((x) => /driest/.test(x.d)));
  const arch = p.formatVineyardTiles({ ...cur, vintage: 2024, blocked: new Set(["air_temp"]) }, null, null, th);
  assert.deepEqual([arch[0].v, arch[0].d], ["–", p.NO_DATA_TEXT]);
});

test("partial coverage note: exactly what exists, never filled", () => {
  const p = load(NOV18, 2027, REAL);
  const cov = (v, first, last) => ({ first: new Date(first), last: new Date(last),
    start: new Date(`${v - 1}-11-01T00:00:00-07:00`), end: new Date(`${v}-11-01T00:00:00-07:00`) });
  assert.equal(p.coverageText(cov(2026, "2025-11-01T12:00:00-08:00", "2025-12-31T12:00:00-08:00"), 2026), "Data from Nov 1 to Dec 31, 2025.");
  assert.equal(p.coverageText(cov(2022, "2022-01-01T12:00:00-08:00", "2022-10-31T12:00:00-07:00"), 2022), "Data from Jan 1 to Oct 31, 2022.");
  assert.equal(p.coverageText(cov(2025, "2024-11-01T12:00:00-07:00", "2025-10-31T12:00:00-07:00"), 2025), null, "a full vintage has no note");
  assert.equal(p.coverageText(cov(2027, "2026-11-01T12:00:00-07:00", "2026-11-17T12:00:00-08:00"), 2027), null, "the current vintage is still running");
  assert.equal(p.coverageText(null, 2027), null);
});

test("vintage labels name the vintage year; no 'season begins April 1' or simulated profile text", () => {
  const p = load(NOV18, 2027, REAL);
  assert.equal(p.vintageLabel(2025), "Nov 2024 – Oct 2025");
  assert.equal(p.vintageLabel(2027), "off-season");
});

test("no user-visible simulated, demonstration or 'season begins April 1' text is left in the page", () => {
  // Strip comments, then look at string literals and markup.
  const code = HTML.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1").replace(/<!--[\s\S]*?-->/g, "");
  for (const re of [/Simulated/, /simulated (data|building|soil|flow|weather|pyranometer|weigh)/i, /Demonstration/, /demo clock/i, /season begins April 1/i, /real-only mode/i, /Real-only data mode/]) {
    const m = code.match(re);
    assert.ok(!m, `found ${re}: ...${m ? code.slice(Math.max(0, m.index - 80), m.index + 60) : ""}...`);
  }
  // The GDD note that it only counts Apr 1 - Oct 31 stays.
  assert.match(HTML, /counts Apr 1 – Oct 31 only/);
  // Everyone is real-only; the stored setting is no longer edited from the page.
  assert.match(HTML, /dataMode = 'real_only';/);
  assert.ok(!/data_mode: realOnlyCheck/.test(HTML));
});

test("empty view: a window with no data point (reference curves aside) shows 'No reading in this view' and the coverage note; never a reading from outside", () => {
  const p = load(NOV18, 2027, REAL);
  const pts = (vals) => vals.map((v, i) => ({ t: new Date(Date.parse("2026-10-30T07:00:00Z") + i * 3600_000), v }));
  // solar 2026 at 1D: the Solar line is all null; the clear-sky line is not data.
  globalThis.window = { __panelData: { solar: { charts: [{ kind: "line", sets: [{ name: "Solar", pts: pts([null, null, null]) }, { name: "Clear-sky expected", pts: pts([0, 12, 40]) }] }] } } };
  assert.equal(p.viewHasData("solar"), false);
  window.__panelData.airtemp = { charts: [{ kind: "line", sets: [{ name: "Air temp", pts: pts([null, 51.2, null]) }] }] };
  assert.equal(p.viewHasData("airtemp"), true);
  window.__panelData.precip = { charts: [{ kind: "bar", pts: pts([null, null]) }] };
  assert.equal(p.viewHasData("precip"), false);
  window.__panelData.irrigblk = { charts: [{ kind: "table", rows: [] }] };
  assert.equal(p.viewHasData("irrigblk"), true, "tables are not a time window");
  const e = p.emptyViewState("Data from Nov 1 to Dec 31, 2025.");
  assert.equal(e.textContent, "No reading in this view.");
  assert.equal(e.dataset.emptyView, "1");
  assert.equal(e.children[0].textContent, "Data from Nov 1 to Dec 31, 2025.");
  // The Dec 31, 2025 reading is older than the Oct 30, 2026 window: never attached.
  const w = pts([null, null, null]);
  p.withLatest(w, { t: new Date("2026-01-01T07:00:00Z"), v: 0 }, "solar", 2026);
  assert.equal(w.latest, undefined);
  assert.ok(w.every((x) => x.v === null));
  // A reading inside the window still is (unchanged behaviour).
  const w2 = pts([null, 50, null]);
  p.withLatest(w2, { t: new Date("2026-10-30T09:30:00Z"), v: 51 }, "air_temp", 2026);
  assert.equal(w2.latest.v, 51);
  assert.equal(w2[2].v, 51);
  delete globalThis.window;
});

test("overview tiles follow the same rule: a value older than the view it summarises is '–' with 'No reading in this view'", () => {
  const p = load(NOV18, 2027, REAL);
  const cur = { t: null, sm: 30.2, g: 0, vp: 0.4, dt: 12.5, rh: 80, norm: null, vintage: 2026, blocked: new Set(), emptyView: new Set(["air_temp"]) };
  const tiles = p.formatVineyardTiles(cur, null, null, { byKey: new Map() });
  const t = tiles.find((x) => x.key === "t");
  assert.deepEqual([t.v, t.d, t.na, t.emptyView], ["–", "No reading in this view", true, true]);
  assert.equal(tiles.find((x) => x.key === "rh").v, "80");
});
