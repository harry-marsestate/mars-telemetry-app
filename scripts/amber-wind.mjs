// Wind direction compass check (owner, 2026-11-22). For a signed-in Amber page, on
// the Wind reading, per range: the compass in the dashboard legend and beside the
// EXPAND card's headline must show the direction of the reading the headline shows,
// read here independently from the user's own raw sensor_readings rows (not the
// RPCs or code the page uses):
//   - one needle rotated to that reading's direction ("FROM NW · 315°"), or
//   - "–" and no needle when there is none (calm at 0 mph; a vintage whose wind is
//     not from a real source, per domain_reality);
//   - the compass no larger than its allowance (dashboard 16 px, EXPAND 22 px), on
//     the headline's line, not overlapping it; the EXPAND card as tall as its row
//     neighbours; no horizontal overflow;
//   - the chart tooltip's direction for a bucket = the circular mean (calm readings
//     left out) of that bucket's raw readings, computed here.
// Used by scripts/amber-browser-check.mjs (group wind) and scripts/p3-frontend.mjs
// (frontend.amber.wind_compass). Read only.

export const COMPASS_MAX = { dash: 16, expand: 22 };
const POINTS16 = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const cardinal16 = (d) => POINTS16[Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
// Independent circular mean (unit vectors), calm (0 mph) and unpaired readings left out.
export function meanBearing(pairs) {
  let s = 0, c = 0, n = 0, calm = 0;
  for (const p of pairs) { if (p.spd == null || p.dir == null) continue; if (p.spd === 0) { calm++; continue; } s += Math.sin((p.dir * Math.PI) / 180); c += Math.cos((p.dir * Math.PI) / 180); n++; }
  if (!n) return calm ? "calm" : null;
  if (Math.hypot(s, c) / n < 1e-6) return null;
  return Math.round((((Math.atan2(s, c) * 180) / Math.PI) % 360 + 360) % 360) % 360;
}
// Expected text for a bearing / "calm" / null.
export const expectText = (b) => (typeof b === "number" ? `${cardinal16(b)} · ${b}°` : "–");

// Raw estate readings for vintage v in [from, to), read by the signed-in user.
async function rawPairs(page, v, from, to) {
  return page.evaluate(async ({ v, from, to }) => {
    const rows = [];
    for (let i = 0; ; i += 1000) {
      const { data, error } = await sb.from("sensor_readings").select("metric_key, recorded_at, value").in("metric_key", ["wind_dir", "wind_speed"]).eq("vintage", v).is("block_id", null).gte("recorded_at", from).lt("recorded_at", to).order("recorded_at").order("id").range(i, i + 999);
      if (error) throw new Error(`sensor_readings: ${error.message}`);
      rows.push(...data); if (data.length < 1000) break;
    }
    const spd = new Map(rows.filter((r) => r.metric_key === "wind_speed").map((r) => [+new Date(r.recorded_at), +r.value]));
    return rows.filter((r) => r.metric_key === "wind_dir").map((r) => ({ t: +new Date(r.recorded_at), dir: +r.value, spd: spd.has(+new Date(r.recorded_at)) ? spd.get(+new Date(r.recorded_at)) : null }));
  }, { v, from, to });
}
export async function windTruth(page) {
  return page.evaluate(async () => {
    const vintages = [...VINTAGES];
    const { data, error } = await sb.rpc("domain_reality", { p_vintages: vintages });
    if (error) throw new Error(`domain_reality: ${error.message}`);
    const real = vintages.filter((v) => ["wind_speed", "wind_dir"].every((d) => data.some((r) => r.domain === d && r.vintage === v && r.is_real)));
    const n = await sb.from("sensor_readings").select("recorded_at").eq("metric_key", "wind_speed").eq("vintage", CURRENT).is("block_id", null).order("recorded_at", { ascending: false }).limit(1);
    return { vintages, current: CURRENT, real, newest: n.data?.[0]?.recorded_at ?? null };
  });
}

const settle = async (page) => {
  await page.waitForFunction(() => { const s = window.__amberView.windState(); const e = window.__amberView.model.panels.wind; return e && e.status !== "rendering" && (!s.key || !s.loading); }, null, { timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(400);
};
// One rendered compass: its state, needle rotation, text, size, and its relation to the headline.
const readBadge = (page, root) => page.evaluate((root) => {
  const el = document.querySelector(`${root} .amb-wind`); if (!el) return null;
  const svg = el.querySelector("svg.amb-compass"), needle = svg?.querySelector(".amb-cmp-needle"), r = svg?.getBoundingClientRect();
  const rot = needle ? Number((needle.getAttribute("transform") || "").match(/rotate\(([-\d.]+)/)?.[1]) : null;
  const b = el.closest(".vintage-card-values > div")?.querySelector(":scope > b")?.getBoundingClientRect(), er = el.getBoundingClientRect();
  return { state: el.dataset.windState, vintage: Number(el.dataset.windVintage), text: el.querySelector("b")?.textContent.trim(), needles: svg ? svg.querySelectorAll(".amb-cmp-needle").length : -1, rot, w: r?.width, h: r?.height,
    head: b ? { overlapX: er.left < b.right - 0.5 && er.right > b.left + 0.5, sameLine: Math.abs((er.top + er.bottom) / 2 - (b.top + b.bottom) / 2) <= Math.max(8, b.height / 2) } : null };
}, root);

// Checks one place (root) against the expected bearing; returns problem text or null.
function judge(where, got, expected, max) {
  if (!got) return `${where}: no compass`;
  if (got.state === "loading") return `${where}: still loading`;
  if (!(got.w > 0 && got.w <= max + 0.5 && got.h <= max + 0.5)) return `${where}: compass ${got.w}x${got.h}px, allowance ${max}px`;
  if (typeof expected === "number") {
    if (got.needles !== 1) return `${where}: ${got.needles} needles, expected 1 at ${expected}°`;
    if (Math.round(got.rot) % 360 !== expected) return `${where}: needle at ${got.rot}°, database says ${expected}°`;
    if (got.text !== expectText(expected)) return `${where}: text "${got.text}", expected "${expectText(expected)}"`;
  } else {
    if (got.needles !== 0) return `${where}: a needle (${got.rot}°) although there is no direction (${expected ?? "no reading"})`;
    if (got.text !== "–") return `${where}: text "${got.text}", expected "–"`;
  }
  if (got.head && (got.head.overlapX || !got.head.sameLine)) return `${where}: compass ${got.head.overlapX ? "overlaps" : "is not on the line of"} the headline value`;
  return null;
}

// The expected bearing for what the headline shows now (windState().head), from raw rows.
async function expectedNow(page, truth) {
  const st = await page.evaluate(() => window.__amberView.windState());
  if (!truth.real.includes(st.vintage)) return { st, expected: null, why: "not a real wind vintage" };
  if (st.head?.kind === "reading") {
    const t = +new Date(st.head.t), rows = await rawPairs(page, st.vintage, new Date(t).toISOString(), new Date(t + 1).toISOString());
    const r = rows[0]; if (!r) return { st, expected: null, why: "no direction row at the headline instant" };
    return { st, expected: r.spd === 0 ? "calm" : Math.round(((r.dir % 360) + 360) % 360) % 360, why: `reading ${st.head.t}` };
  }
  if (st.head?.kind === "bucket") {
    const b = await page.evaluate((i) => window.__amberView.windBucketDir(i), st.head.idx);
    if (!b || b.none) return { st, expected: null, why: "no bucket" };
    return { st, expected: meanBearing(await rawPairs(page, st.vintage, b.from, b.to)), why: `bucket ${b.from}` };
  }
  return { st, expected: null, why: "no reading in view" };
}

async function showWind(page) {
  await page.evaluate(() => { location.hash = "vineyard"; const m = document.querySelector("#metric"); if (m && m.value !== "wind") { m.value = "wind"; m.dispatchEvent(new Event("change")); } });
  await page.waitForTimeout(300);
}
const setRange = (page, r) => page.evaluate((r) => document.querySelector(`#climate-signals [data-period="${r}"]`)?.click(), r);

// Tooltip on bucket i: its direction text vs the bucket's raw readings.
// The chart can be redrawn under an open tooltip (a new reading arrives): one retry.
async function tipProblem(page, truth, i) { const p = await tipOnce(page, truth, i); return p && /"null"/.test(p) ? tipOnce(page, truth, i) : p; }
async function tipOnce(page, truth, i) {
  const st = await page.evaluate(() => window.__amberView.windState());
  const where = `tooltip #${i}`;
  await page.evaluate((i) => { const svg = document.querySelector("#climate-chart svg.vintage-chart"); svg?.focus(); svg?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); for (let k = 0; k < i; k++) svg?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); }, i);
  await page.waitForFunction(() => { const t = document.querySelector("#climate-chart .amb-wind-tip"); return t && !t.hasAttribute("aria-busy") && !/…/.test(t.textContent); }, null, { timeout: 20000 }).catch(() => {});
  const shown = await page.evaluate(() => document.querySelector("#climate-chart .amb-wind-tip b")?.textContent.replace(/\s*CALM$/, "").trim() ?? null);
  if (!truth.real.includes(st.vintage)) return shown === "–" || shown == null ? null : `${where}: "${shown}" for a vintage without real wind`;
  const b = await page.evaluate((i) => window.__amberView.windBucketDir(i), i);
  if (!b || b.none) return null;
  const exp = expectText(meanBearing(await rawPairs(page, st.vintage, b.from, b.to)));
  return shown === exp ? null : `${where} (${b.from}): "${shown}", circular mean of the raw readings is "${exp}"`;
}

// EXPAND: the wind card's compass, and the card height vs its row neighbours.
async function expandProblems(page, truth, expected, tag) {
  const out = [];
  await page.evaluate(() => document.querySelector("[data-expand]")?.click());
  await page.waitForFunction(() => !document.querySelector(".amb-expand")?.hidden, null, { timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => { const c = document.querySelector('.amb-x-card[data-x="wind"] .amb-wind'); return !c || c.dataset.windState !== "loading"; }, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(500);
  // The compass sits in the card's legend (no value rows in EXPAND since 2026-11-24), as on the dashboard.
  const got = await readBadge(page, '.amb-x-card[data-x="wind"] .vintage-legend');
  const hasChart = await page.evaluate(() => !!document.querySelector('.amb-x-card[data-x="wind"] svg.vintage-chart'));
  if (hasChart || got) { const p = judge(`EXPAND ${tag}`, got, expected, COMPASS_MAX.expand); if (p) out.push(p); }
  const geo = await page.evaluate(() => {
    const card = document.querySelector('.amb-x-card[data-x="wind"]'), r = card.getBoundingClientRect();
    const row = [...document.querySelectorAll(".amb-x-card")].filter((c) => c !== card && Math.abs(c.getBoundingClientRect().top - r.top) < 2);
    // The headline row, compass and chart (the 1D period controls' 3 px overflow on phone predates this, in every card).
    const parts = [...card.querySelectorAll(".vintage-legend, .amb-wind, svg.vintage-chart")];
    return { h: Math.round(r.height), row: row.map((c) => [c.dataset.x, Math.round(c.getBoundingClientRect().height)]), overflow: Math.max(0, ...parts.map((e) => Math.round(e.getBoundingClientRect().right - innerWidth))), cardOverflow: Math.max(0, ...parts.map((e) => Math.round(e.getBoundingClientRect().right - (r.right - 1)))) };
  });
  for (const [id, h] of geo.row) if (Math.abs(h - geo.h) > 1) out.push(`EXPAND ${tag}: wind card ${geo.h}px tall, ${id} ${h}px in the same row`);
  if (geo.overflow > 0 || geo.cardOverflow > 0) out.push(`EXPAND ${tag}: wind card past the viewport by ${geo.overflow}px or past the card by ${geo.cardOverflow}px`);
  await page.evaluate(() => document.querySelector("[data-close-expand]")?.click());
  await page.waitForTimeout(300);
  return out;
}

// sels(truth): vintage selections; ranges; expand: also check EXPAND; tips: tooltip buckets per range.
export async function windCheck(page, { sels = (t) => [[t.current], [t.current - 1, t.current], ...(t.vintages.filter((v) => !t.real.includes(v)).slice(-1).map((v) => [v]))], ranges = ["1D", "5D", "30D", "1Y"], expand = true, tips = true, shift = true, log = () => {} } = {}) {
  const truth = await windTruth(page), results = [];
  const before = await page.evaluate(() => ({ vs: [...state.vineyard.vintages], reading: document.querySelector("#metric")?.value }));
  await showWind(page);
  try {
    for (const sel of sels(truth)) {
      await page.evaluate((vs) => window.__amberView.selectVintages(vs), sel);
      for (const r of ranges) {
        await setRange(page, r); await page.evaluate(() => document.querySelector('#climate-signals [data-shift="latest"]:not([disabled])')?.click()); await settle(page);
        const tag = `${sel.join("+")} ${r}`, problems = [];
        const { st, expected, why } = await expectedNow(page, truth);
        const drawn = await page.evaluate(() => !!document.querySelector("#climate-chart svg.vintage-chart"));
        const dash = await readBadge(page, "#climate-chart .vintage-legend");
        if (drawn) { const p = judge(`dashboard ${tag}`, dash, expected, COMPASS_MAX.dash); if (p) problems.push(p); }
        else if (dash?.needles) problems.push(`dashboard ${tag}: a needle without a chart`);
        // Freshness: at the latest window the headline's reading is the newest stored one (current vintage).
        if (st.head?.kind === "reading" && st.vintage === truth.current && truth.newest && +new Date(truth.newest) - +new Date(st.head.t) > 3 * 3600e3) problems.push(`dashboard ${tag}: headline reading ${st.head.t} is older than the newest stored ${truth.newest}`);
        // The wind chart, its legend and compass stay inside the viewport and their box (the page's own
        // overflow on phone in comparison mode comes from the tile row and predates this check).
        const ov = await page.evaluate(() => { const els = [document.querySelector("#climate-chart"), ...document.querySelectorAll("#climate-chart .vintage-legend, #climate-chart .amb-wind")].filter(Boolean); return Math.max(0, ...els.map((e) => Math.round(e.getBoundingClientRect().right - innerWidth)), ...els.map((e) => e.scrollWidth - e.clientWidth)); });
        if (ov > 0) problems.push(`dashboard ${tag}: wind chart/compass overflows by ${ov}px`);
        if (tips && drawn) { const n = await page.evaluate(() => window.__amberView.model.panels.wind?.charts?.at(-1)?.sets?.[0]?.pts?.length || 0); for (const i of [...new Set([Math.floor(n / 2), n - 1])].filter((i) => i >= 0)) { const p = await tipProblem(page, truth, i); if (p) problems.push(`${tag} ${p}`); } }
        if (expand) problems.push(...(await expandProblems(page, truth, expected, tag)));
        log(`${tag}: ${typeof expected === "number" ? expectText(expected) : expected ?? "–"} (${why}) ${problems.length ? "FAIL " + problems[0] : "ok"}`);
        results.push({ sel, panel: `wind ${r}`, problem: problems.join(" | ") || null, expected });
      }
      // An earlier window: the headline is its newest bucket; the compass is that bucket's circular mean.
      if (shift && sel.length === 1 && truth.real.includes(sel[0])) {
        await setRange(page, "5D"); await page.evaluate(() => document.querySelector('#climate-signals [data-shift="-1"]:not([disabled])')?.click()); await settle(page);
        const { expected, why } = await expectedNow(page, truth);
        const p = judge(`dashboard ${sel.join("+")} 5D one period back`, await readBadge(page, "#climate-chart .vintage-legend"), expected, COMPASS_MAX.dash);
        log(`${sel.join("+")} 5D back: ${expectText(expected)} (${why}) ${p ? "FAIL " + p : "ok"}`);
        results.push({ sel, panel: "wind 5D back", problem: p, expected });
        await page.evaluate(() => document.querySelector('#climate-signals [data-shift="latest"]:not([disabled])')?.click()); await settle(page);
      }
    }
  } finally {
    await page.evaluate((b) => { window.__amberView.selectVintages(b.vs); const m = document.querySelector("#metric"); if (m && b.reading && m.value !== b.reading) { m.value = b.reading; m.dispatchEvent(new Event("change")); } }, before);
  }
  return { truth, results };
}
