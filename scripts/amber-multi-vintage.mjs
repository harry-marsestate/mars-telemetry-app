// Multi-vintage panel regression (docs/amber-ui-mapping.md, "Empty states with
// several vintages"). For a signed-in Amber page: select each vintage alone,
// every pair, and the largest selection the picker allows, then check every
// Reading and the labour panel against what the database says has data:
//   - a panel is empty only when NONE of the selected vintages has data;
//   - with several vintages, it draws exactly the vintages that have data and
//     notes the rest ("2027: no data yet"), never as a zero-filled series;
//   - one vintage with no data keeps the existing placeholder.
// Truth comes from the database through the user's own RPCs (domain_reality for
// the readings, labour_hours for labour), and the vintage list from the engine's
// VINTAGES, so a new vintage is covered without editing this file. Read only.
// Used by scripts/amber-browser-check.mjs (group multivintage).

// Reading -> domain_reality domain (the server's own per-vintage "has real data").
export const READING_DOMAIN = { airtemp: "air_temp", gdd: "gdd_cumulative_calibrated", soilmoist: "soil_moisture", soiltemp: "soil_temp", rh: "humidity", vpd: "vpd_kpa", dtr: "dtr_f", precip: "precipitation", et0: "et0_in", wind: "wind_speed", solar: "solar" };

export async function dbTruth(page) {
  return page.evaluate(async (domains) => {
    const vintages = [...VINTAGES];
    const { data, error } = await sb.rpc("domain_reality", { p_vintages: vintages });
    if (error) throw new Error(`domain_reality: ${error.message}`);
    const real = {};
    for (const [id, dom] of Object.entries(domains)) real[id] = vintages.filter((v) => data.some((r) => r.domain === dom && r.vintage === v && r.is_real));
    const labour = [];
    for (const v of vintages) { const r = await sb.rpc("labour_hours", { p_vintage: v }); if (r.error) throw new Error(`labour_hours ${v}: ${r.error.message}`); if ((r.data || []).length) labour.push(v); }
    return { vintages, current: CURRENT, cap: VINTAGE_SELECT_CAP, real: { ...real, labhours: labour } };
  }, READING_DOMAIN);
}

export function selections(vintages, cap) {
  const out = vintages.map((v) => [v]);
  for (let i = 0; i < vintages.length; i++) for (let j = i + 1; j < vintages.length; j++) out.push([vintages[i], vintages[j]]);
  if (cap > 2) out.push(vintages.slice(-Math.min(cap, vintages.length))); // as many as the picker allows (the latest)
  return out;
}

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Pure verdict for one panel under one selection (unit-tested in tests/amber-ui.test.mjs).
// got: {empty, status, drawn[], noted[]}  (labour: rows[] as drawn, placeholder as empty)
export function verdict(sel, hasData, got, current = null) {
  const H = sel.filter((v) => hasData.includes(v)), M = sel.filter((v) => !hasData.includes(v));
  if (!H.length) return got.empty ? null : `none of ${sel.join("+")} has data, but the panel is not empty`;
  if (got.empty) return got.status === "empty_view" ? null /* real data, none inside this window (existing rule) */ : `${H.join("+")} has data, but the panel is empty${got.state ? ` ("${got.state.slice(0, 60)}")` : ""}`;
  if (sel.length === 1) return got.noted.length ? `single vintage shows a no-data note` : null;
  const blank = got.blank || [];
  // A vintage with data but no reading in the window is noted, not drawn flat. The current
  // vintage always has recent readings (soil moisture: its live probes), so it must draw.
  if (blank.includes(current)) return `${current} has data but draws nothing in the comparison window`;
  if (!same([...got.drawn, ...blank], H)) return `draws ${got.drawn.join("+") || "nothing"}${blank.length ? ` (+ noted ${blank.join("+")})` : ""}, expected ${H.join("+")}`;
  if (!same(got.noted, M)) return `notes ${got.noted.join("+") || "nothing"} as without data, expected ${M.join("+") || "nothing"}`;
  return null;
}

// Runs every selection; returns [{sel, panel, problem}] (problem null = pass).
// pick(truth): which selections to run (default: every one); P3 runs one pair (current + previous).
export async function multiVintageCheck(page, { readings = Object.keys(READING_DOMAIN), log = () => {}, pick = null } = {}) {
  const truth = await dbTruth(page), scope = await soilTruth(page), out = [];
  // The vintage picker lives on the Vineyard page; Amber defers vineyard redraws while another
  // page is shown (P3 visits other tabs first), so start where a user would be.
  await page.evaluate(() => document.querySelector('[data-p3-tab="vineyard"]')?.click());
  await page.waitForTimeout(1500);
  const settle = async () => {
    await page.waitForTimeout(400);
    for (let i = 0; i < 160; i++) {
      const busy = await page.evaluate(() => Object.values(window.__amberView.model.panels).some((p) => p.status === "rendering") || window.__amberView.labourVintages().loading || window.__amberView.readingVintages("soilmoist").state === "LOADING…");
      if (!busy) break; await page.waitForTimeout(250);
    }
    await page.waitForTimeout(600);
  };
  for (const sel of pick ? pick(truth) : selections(truth.vintages, truth.cap)) {
    await page.evaluate((vs) => window.__amberView.selectVintages(vs), sel);
    await settle();
    const got = await page.evaluate((ids) => ({ r: Object.fromEntries(ids.map((id) => [id, window.__amberView.readingVintages(id)])), l: window.__amberView.labourVintages() }), readings);
    for (const id of readings) out.push({ sel, panel: id, problem: verdict(sel, truth.real[id], got.r[id], truth.current) || scopeLeak(got.r[id].labels || [], scope) });
    // Everything else on the Vineyard page a customer reads (tiles, labour, season, legends).
    out.push({ sel, panel: "page labels", problem: scopeLeak(await page.evaluate(() => (document.querySelector('.amb-page[data-page="vineyard"]')?.innerText || "").split("\n")), scope) });
    const l = got.l;
    out.push({ sel, panel: "labour", problem: l.loading ? "still loading after 40 s" : verdict(sel, truth.real.labhours, { empty: l.placeholder != null && !l.rows.length, status: null, state: l.placeholder, drawn: l.rows, noted: l.noted }) });
    const bad = out.filter((x) => x.sel === sel && x.problem);
    log(`${sel.join("+").padEnd(20)} ${bad.length ? bad.map((b) => `${b.panel}: ${b.problem}`).join("; ") : "ok"}`);
  }
  return { truth: { ...truth, scope: scope.scope }, results: out };
}

// ---- Live soil moisture for the current vintage, as drawn on screen ------------------------
// The checks above read the model; this one reads the rendered page (Climate signals chart,
// SOIL MOISTURE tile, EXPAND card), as a user sees it. For every selection that includes the
// current vintage and every range, the current vintage's live probe readings must be drawn
// (a line, or a dot for a lone reading) whenever the database holds probe rows for this user's
// blocks: never a "no data" state. Truth: the user's own RPCs (accessible_blocks, series_bucketed).
export async function soilTruth(page) {
  return page.evaluate(async () => {
    const mine = (await sb.rpc("accessible_blocks")).data?.map((r) => (typeof r === "string" ? r : r.accessible_blocks)) || [];
    const probe = [];
    for (const b of mine) {
      const { data, error } = await sb.rpc("series_bucketed", { p_metric: "soil_moisture_8in", p_block: b, p_vintage: CURRENT, p_start: new Date(Date.now() - 2 * 864e5).toISOString(), p_end: new Date().toISOString(), p_bucket: "1 hour", p_agg: "avg" });
      if (error) throw new Error(`series_bucketed ${b}: ${error.message}`);
      if ((data || []).some((x) => x.v != null)) probe.push(b);
    }
    return { current: CURRENT, vintages: [...VINTAGES], scope: mine, probeBlocks: probe, labels: Object.fromEntries(mine.map((b) => [b, B(b).label])), allLabels: Object.fromEntries(ALL_IDS.map((b) => [b, B(b).label])) };
  });
}

// What one rendered chart shows (root: '#climate-chart' or the EXPAND soil card).
const drawnIn = (page, rootSel, current) => page.evaluate(({ rootSel, current }) => {
  const root = document.querySelector(rootSel); if (!root) return { missing: true };
  const keys = [...root.querySelectorAll(".vintage-legend [data-series-key]")].map((s) => ({ key: s.dataset.seriesKey, text: s.textContent.trim() }));
  const marks = (k) => root.querySelectorAll(`svg [data-series="${CSS.escape(k)}"]`).length;
  const state = root.querySelector(".amb-chart-state")?.textContent.replace(/\s+/g, " ").trim() || null;
  const cur = keys.filter((k) => k.text.startsWith(String(current)));
  return { state, depth: !!root.querySelector(".amb-plot.amb-depth"), legend: keys.map((k) => k.text), curMarks: cur.reduce((n, k) => n + marks(k.key), 0), blockMarks: Object.fromEntries(keys.filter((k) => /^B\d/.test(k.key)).map((k) => [k.key, marks(k.key)])) };
}, { rootSel, current });

export function soilVerdict(sel, truth, got) {
  if (!truth.probeBlocks.length) return null; // no probe rows for this user: nothing to require
  if (got.missing) return "chart not on the page";
  if (got.state) return `shows "${got.state.slice(0, 70)}" although the database has ${truth.current} probe readings for ${truth.probeBlocks.join(", ")}`;
  if (sel.length === 1) {
    if (!got.depth) return "single vintage: per-depth probe charts not shown";
    const dark = truth.probeBlocks.filter((b) => !got.blockMarks[b]);
    return dark.length ? `per-depth charts draw nothing for ${dark.join(", ")}` : null;
  }
  return got.curMarks ? null : `${truth.current} is in the legend but nothing is drawn for it`;
}

// Labels a customer sees must name only blocks in their scope (legends, series labels, tiles).
export function scopeLeak(texts, truth) {
  const out = Object.entries(truth.allLabels).filter(([id]) => !truth.scope.includes(id));
  if (!out.length) return null;
  const re = new RegExp(`\\b(${out.flatMap(([id, label]) => [id, label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")]).join("|")})\\b`);
  const hit = texts.find((t) => re.test(t));
  return hit ? `names a block outside this user's scope: "${hit.slice(0, 80)}"` : null;
}

export async function soilLiveCheck(page, { ranges = ["1D", "5D", "30D", "1Y"], pick = null, log = () => {}, tag = "" } = {}) {
  const truth = await soilTruth(page), out = [];
  await page.evaluate(() => document.querySelector('[data-p3-tab="vineyard"]')?.click());
  await page.waitForTimeout(1000);
  const settle = async () => {
    await page.waitForTimeout(400);
    for (let i = 0; i < 160; i++) {
      const busy = await page.evaluate(() => window.__amberView.model.panels.soilmoist?.status === "rendering" || !!document.querySelector('#climate-chart [aria-busy="true"], .amb-x-card[data-x="soilmoist"] [aria-busy="true"]'));
      if (!busy) break; await page.waitForTimeout(250);
    }
    await page.waitForTimeout(1200); // the per-depth probe series load after the panel
  };
  const sels = pick ? pick(truth) : [[truth.current], ...truth.vintages.filter((v) => v !== truth.current).map((v) => [v, truth.current])];
  await page.evaluate(() => { const m = document.querySelector("#metric"); if (m.value !== "soilmoist") { m.value = "soilmoist"; m.dispatchEvent(new Event("change")); } });
  for (const sel of sels) {
    await page.evaluate((vs) => window.__amberView.selectVintages(vs), sel);
    await settle();
    for (const r of ranges) {
      await page.evaluate((r) => document.querySelector(`#climate-signals .periods [data-period="${r}"]`)?.click(), r);
      await settle();
      const chart = await drawnIn(page, "#climate-chart", truth.current);
      const tile = await page.evaluate(() => window.__amberView.cards().find((c) => /SOIL MOISTURE/.test(c.label || ""))?.values?.[0] ?? null);
      const where = `${sel.join("+")} ${r}${tag ? ` ${tag}` : ""}`;
      out.push({ sel, panel: `soil chart ${r}`, problem: soilVerdict(sel, truth, chart) });
      out.push({ sel, panel: `soil tile ${r}`, problem: truth.probeBlocks.length && !/\d/.test(tile || "") ? `SOIL MOISTURE tile shows "${tile}"` : null });
      // EXPAND: the same reading, its own range buttons.
      await page.evaluate(() => document.querySelector("[data-expand]")?.click());
      await page.evaluate((r) => document.querySelector(`.amb-x-card[data-x="soilmoist"] [data-x-period="${r}"]`)?.click(), r);
      await settle();
      const x = await drawnIn(page, '.amb-x-card[data-x="soilmoist"]', truth.current);
      out.push({ sel, panel: `soil EXPAND ${r}`, problem: soilVerdict(sel, truth, x) });
      out.push({ sel, panel: `soil labels ${r}`, problem: scopeLeak([...chart.legend || [], ...x.legend || []], truth) });
      await page.evaluate(() => document.querySelector("[data-close-expand]")?.click());
      const bad = out.filter((o) => o.sel === sel && o.panel.endsWith(` ${r}`) && o.problem);
      log(`${where.padEnd(24)} ${bad.length ? bad.map((b) => `${b.panel}: ${b.problem}`).join("; ") : "ok"}`);
    }
  }
  return { truth, results: out };
}

// ---- 1Y: every bucket equals its window's aggregate ------------------------------------------
// On 1Y each month bucket (the newest and a partial current month included) must show the same
// aggregate every other month uses: the mean of the stored rows in that bucket's window (the sum
// for precipitation), recomputed here as ONE bucket over exactly that window through the user's
// own series_bucketed. Per-block lines (soil probes) are the mean of the blocks' window means, as
// drawn. Derived readings (GDD, DTR, VPD, ET0) draw one point per day from daily_derived: the
// newest drawn day must equal its daily_derived row. Windows come from the engine's own requests
// (window.__seriesCalls), so the check follows whatever window the chart asked for.
export const YEAR_READINGS = ["airtemp", "rh", "precip", "soilmoist", "soiltemp", "solar", "wind", "gdd", "dtr", "vpd", "et0"];
export async function yearBucketCheck(page, { readings = YEAR_READINGS, sels, log = () => {} } = {}) {
  const out = [];
  await page.evaluate(() => document.querySelector('[data-p3-tab="vineyard"]')?.click());
  const current = await page.evaluate(() => CURRENT);
  const settle = async () => {
    await page.waitForTimeout(500);
    for (let i = 0; i < 160; i++) {
      if (!(await page.evaluate(() => Object.values(window.__amberView.model.panels).some((p) => p.status === "rendering") || window.__amberView.readingVintages("soilmoist").state === "LOADING…"))) break;
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(1200);
  };
  for (const sel of sels || [[current], [current - 1], [current - 1, current]]) {
    await page.evaluate((vs) => window.__amberView.selectVintages(vs), sel);
    await settle();
    for (const id of readings) {
      await page.evaluate((id) => { const m = document.querySelector("#metric"); if (m.value !== id) { m.value = id; m.dispatchEvent(new Event("change")); } }, id);
      await page.evaluate(() => document.querySelector('#climate-signals .periods [data-period="1Y"]')?.click());
      await settle();
      const problems = await page.evaluate(async ({ id, sel }) => {
        const bad = [], base = CLIMATE_PANEL_METRIC[id] || (id === "wind" ? "wind_speed" : null);
        const series = window.__amberView.readingVintages(id).empty ? [] : (await import("/amber/vintages.js")).seriesFor(id);
        const primary = Math.max(...sel), cmp = sel.length > 1;
        const r3 = (x) => (x == null ? null : +(+x).toFixed(3));
        const near = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= 0.0015 + Math.abs(b) * 1e-9);
        const fmtd = (x) => (x == null ? "–" : String(+x.toFixed(3)));
        // The 1Y request this line was drawn from, for (metric, block, vintage): of the engine's
        // requests, the newest whose returned buckets match the drawn values (all but the newest
        // bucket, the one under test); several can exist (tiles, EXPAND, an earlier window).
        let drawnPts = null;
        const callOf = (metric, block, v) => {
          const cs = [...window.__seriesCalls].reverse().filter((c) => c.metric === metric && (c.block ?? null) === block && c.vintage === v && c.bucket === "1 month");
          if (!drawnPts || cs.length < 2) return cs[0];
          const score = (c) => c.points.slice(0, -1).filter((p, i) => near(r3(p.v), drawnPts[i]?.value)).length;
          return cs.reduce((best, c) => (score(c) > score(best) ? c : best), cs[0]);
        };
        // One bucket of exactly one month from the bucket's start: the same window the chart's
        // bucket covers (a month bucket holds every reading of its month, so far for the current one).
        const windowAgg = async (c, k) => {
          const t = new Date(Date.parse(c.points[k].t)).toISOString();
          const { data, error } = await sb.rpc("series_bucketed", { p_metric: c.metric, p_block: c.block, p_vintage: c.vintage, p_start: t, p_end: t, p_bucket: "1 month", p_agg: c.agg || "avg" });
          if (error) throw new Error(error.message);
          return data?.[0]?.v == null ? null : r3(data[0].v);
        };
        for (const s of series) {
          const year = /^\d{4}/.test(s.year) ? Number(s.year.slice(0, 4)) : (s.key === "0" || /^B\d/.test(s.year) ? primary : null);
          if (year == null) continue; // a computed companion line (clear-sky expected), not stored data
          if (["gdd", "dtr", "vpd", "et0"].includes(id)) {
            let last = -1; s.points.forEach((p, i) => { if (p.value != null) last = i; });
            if (last < 0) continue;
            const field = CLIMATE_PANEL_METRIC[id];
            const { data } = await sb.from("daily_derived").select(`day, ${field}`).eq("vintage", year).not(field, "is", null).order("day", { ascending: false }).limit(400);
            const want = (data || []).map((r) => r3(r[field]));
            // The newest drawn value must be one of that vintage's stored daily values, and (single
            // vintage, ending at the as-of) the newest stored day.
            if (!cmp && want.length && !near(s.points[last].value, want[0])) bad.push(`${s.year}: newest day ${fmtd(s.points[last].value)}, daily_derived newest ${fmtd(want[0])}`);
            continue;
          }
          drawnPts = s.points;
          const probe = /probes (\d+) in/.exec(s.year), depth = /^B(\d) · (\d+) in$/.exec(s.year);
          let calls;
          if (depth) calls = [callOf(`soil_moisture_${depth[2]}in`, `B${depth[1]}`, year)];
          else if (probe) calls = ["B1", "B2", "B3"].map((b) => callOf(`soil_moisture_${probe[1]}in`, b, year)).filter(Boolean);
          else { const est = callOf(base, null, year); calls = est ? [est] : ["B1", "B2", "B3"].map((b) => callOf(base, b, year)).filter(Boolean); }
          calls = calls.filter(Boolean);
          if (!calls.length) { if (s.points.some((p) => p.value != null)) bad.push(`${s.year}: drawn but no 1Y request found to check against`); continue; }
          const n = Math.min(s.points.length, calls[0].points.length);
          for (let k = 0; k < n; k++) {
            const per = await Promise.all(calls.map((c) => windowAgg(c, k)));
            const vals = per.filter((x) => x != null);
            const want = !vals.length ? null : calls.length === 1 ? vals[0] : r3(vals.reduce((a, b) => a + b, 0) / vals.length);
            const got = s.points[k].value;
            // The current vintage's running month keeps receiving readings: between the draw and
            // this query it may move a little (at most 0.5 %); the bug this guards against was off
            // by 10-100 % (one night-time reading in place of the month).
            const live = year === CURRENT && k === n - 1 && got != null && want != null && Math.abs(got - want) <= Math.max(0.02, Math.abs(want) * 0.005);
            if (!live && !near(got, want)) bad.push(`${s.year} ${s.points[k].label}: drawn ${fmtd(got)}, window ${calls[0].agg === "sum" ? "sum" : "mean"} ${fmtd(want)}`);
          }
        }
        return bad;
      }, { id, sel });
      out.push({ sel, panel: `${id} 1Y`, problem: problems.length ? problems.slice(0, 4).join("; ") : null });
      log(`${sel.join("+").padEnd(10)} ${id.padEnd(9)} 1Y ${problems.length ? problems.slice(0, 3).join("; ") : "ok"}`);
    }
  }
  return { current, results: out };
}
