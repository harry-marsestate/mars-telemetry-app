#!/usr/bin/env node
// Amber first-load timing (read-only), as a real browser sees it.
//
// For each user (synthetic health users only; magic link, nothing emailed) and
// each scenario (cold cache / warm cache x normal / throttled), opens the
// dashboard with a stored session (a returning visit) and records:
//   - first paint, first contentful paint (Paint Timing)
//   - first_content: the Vineyard page shell visible (the P3 "dashboard shown" rule)
//   - tiles_populated: all six Climate Signals tiles hold the engine's values
//     (a value with its unit, not the "–" placeholder the tile shows before data)
//   - chart_drawn: the Climate Signals chart has a plotted line
//   - the request waterfall (start/end ms from navigation, bytes; RPC names, no query strings)
//   - JS time (CDP ScriptDuration) and long tasks until the tiles are populated
// Also an anonymous cold visit (no session): first paint and the sign-in form.
//
// The in-page probe (PROBE) and the throttle profile (FAST_4G) are shared with
// P3 (scripts/p3-frontend.mjs, frontend.perf.*).
//
//   node scripts/amber-perf.mjs [--dashboard <url>] [--users operator,customer] [--runs 1] [--json out.json] [--only cold,warm,cold_throttled,warm_throttled,anon]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Puppeteer's "Fast 4G" profile (165 ms RTT, 9 Mbps down, 1.5 Mbps up, at 90%) plus a 4x CPU slowdown.
export const FAST_4G = { offline: false, latency: 165, downloadThroughput: (9 * 1000 * 1000) / 8 * 0.9, uploadThroughput: (1.5 * 1000 * 1000) / 8 * 0.9 };
export const CPU_SLOWDOWN = 4;

// Runs in the page before any of its scripts (addInitScript). Timestamps are ms since navigation start.
export const PROBE = () => {
  const P = (window.__perf = { marks: {}, longtasks: [] });
  const mark = (k) => { if (P.marks[k] == null) P.marks[k] = Math.round(performance.now()); };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) mark(e.name === "first-paint" ? "first_paint" : "fcp"); }).observe({ type: "paint", buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.longtasks.length < 400) P.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true });
  } catch { /* no observers */ }
  const visible = (el) => !!el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;
  const tick = () => {
    const c = window.__amberContract;
    if (visible(document.querySelector("#auth-email"))) mark("signin_form");
    if (c) {
      const tab = document.querySelector(c.tabSelector.replace("%s", "vineyard"));
      if (visible(tab) && document.querySelector(c.shellSelector)) mark("first_content");
    }
    const tiles = [...document.querySelectorAll('.amb-page[data-page="vineyard"] #climate-signals .metric-row > div')];
    if (tiles.length) mark("tiles_drawn");
    // A tile holds a value once the engine's tiles arrived: its <b> carries the unit <small>
    // (the "–" placeholder before data has none). A reading the station lacks still shows its own text.
    if (tiles.length === 6 && tiles.every((d) => d.querySelector(".vintage-card-values b small") || d.querySelector("p"))) mark("tiles_populated");
    // The chart holds a plotted series (a line, or a single-point dot), not only its grid.
    if (document.querySelector("#climate-chart svg.vintage-chart [data-series]")) mark("chart_drawn");
    if (P.marks.tiles_populated == null || P.marks.chart_drawn == null || P.marks.first_content == null) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const DASHBOARD = arg("dashboard") ?? "https://telemetry.marsestates.com/";
const USERS = (arg("users") ?? "operator,customer").split(",");
const RUNS = Number(arg("runs") ?? 1);
const ONLY = (arg("only") ?? "anon,cold,warm,cold_throttled,warm_throttled").split(",");

function env() {
  return Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
}
async function tokenHash(who) {
  const e = env();
  const r = await fetch(`${new URL(e.SUPABASE_URL).origin}/auth/v1/admin/generate_link`, { method: "POST", headers: { apikey: e.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${e.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "magiclink", email: `health-${who}@example.com` }) });
  const j = await r.json().catch(() => ({}));
  const h = j.hashed_token ?? j.properties?.hashed_token;
  if (!h) throw new Error(`generate_link ${who}: HTTP ${r.status}`);
  return h;
}

const label = (url, post) => {
  const u = new URL(url);
  let p = u.host.includes("supabase.co") ? u.pathname.replace("/rest/v1/", "rest:").replace("/functions/v1/", "fn:").replace("/auth/v1/", "auth:") : u.host === new URL(DASHBOARD).host ? u.pathname : `${u.host}${u.pathname}`;
  if (/rest:rpc\//.test(p) && post) { try { const a = JSON.parse(post); const keep = ["p_metric", "p_vintage", "p_block", "p_range", "p_field", "p_agg", "p_bucket"].filter((k) => k in a).map((k) => `${k.slice(2)}=${Array.isArray(a[k]) ? a[k].length + "x" : a[k]}`); if (keep.length) p += `(${keep.join(",")})`; } catch { /* not JSON */ } }
  else if (p.startsWith("rest:") && u.searchParams.get("select")) p += `?${[...u.searchParams.keys()].filter((k) => k !== "select").join("&")}`;
  return p;
};

export async function measure(browser, { storageState, throttled, warmFrom, viewport = { width: 1440, height: 1000 }, url = DASHBOARD, timeoutMs = 90_000 }) {
  const context = warmFrom ?? (await browser.newContext({ viewport, storageState }));
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  if (throttled) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", FAST_4G);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  }
  await page.addInitScript(PROBE);
  const reqs = [];
  page.on("requestfinished", async (r) => {
    try {
      const t = r.timing(), s = await r.sizes().catch(() => ({}));
      const resp = await r.response();
      reqs.push({ what: label(r.url(), r.postData()), method: r.method(), type: r.resourceType(), start: t.startTime, // epoch ms
        dur: Math.round(t.responseEnd), bytes: (s.responseBodySize ?? 0) + (s.responseHeadersSize ?? 0), status: resp?.status(), cache: resp ? (resp.fromServiceWorker() ? "sw" : (await resp.headerValue("x-vercel-cache")) ?? "") : "" });
    } catch { /* page closed */ }
  });
  const t0 = Date.now();
  await page.goto(url, { waitUntil: "commit", timeout: 60_000 });
  const navStart = await page.evaluate(() => performance.timeOrigin);
  const want = storageState || warmFrom ? ["first_content", "tiles_populated", "chart_drawn"] : ["signin_form"];
  try {
    await page.waitForFunction((w) => w.every((k) => window.__perf?.marks?.[k] != null), want, { timeout: timeoutMs, polling: 100 });
  } catch { /* report what we have */ }
  const marks = await page.evaluate(() => window.__perf?.marks ?? {});
  const longtasks = await page.evaluate(() => window.__perf?.longtasks ?? []);
  const nav = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return n ? { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : {}; });
  const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  await page.waitForTimeout(500);
  const end = marks.tiles_populated ?? marks.first_content ?? marks.signin_form ?? 0;
  const waterfall = reqs.map((r) => ({ ...r, start: Math.round(r.start - navStart) })).sort((a, b) => a.start - b.start);
  const out = {
    marks, nav, wall_ms: Date.now() - t0,
    script_ms: Math.round((metrics.ScriptDuration ?? 0) * 1000), task_ms: Math.round((metrics.TaskDuration ?? 0) * 1000),
    longtasks_before_tiles: longtasks.filter(([s]) => s <= end).reduce((a, [, d]) => a + d, 0),
    requests: waterfall.length, bytes: waterfall.reduce((a, r) => a + r.bytes, 0), waterfall,
  };
  if (!warmFrom) out.context = context;
  await page.close();
  return out;
}

export async function sessionFor(browser, who, url = DASHBOARD) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction(() => typeof sb !== "undefined", null, { timeout: 30_000 });
  const err = await page.evaluate(async (h) => (await sb.auth.verifyOtp({ token_hash: h, type: "magiclink" })).error?.message ?? null, await tokenHash(who));
  if (err) throw new Error(err);
  await page.waitForFunction(() => { const c = window.__amberContract; const t = c && document.querySelector(c.tabSelector.replace("%s", "vineyard")); return t && t.offsetParent; }, null, { timeout: 90_000 });
  // The tile values this user sees now (LIVE), for the before/after identity check.
  await page.waitForFunction(() => window.__amberDebug?.cards?.().length === 6 || document.querySelectorAll('#climate-signals .metric-row > div b small').length >= 5, null, { timeout: 90_000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelector("#climate-chart svg.vintage-chart [data-series]"), null, { timeout: 60_000 }).catch(() => {});
  // Settled: every Vineyard panel has left "rendering" and nothing changed for 3 s (as P3's settle()).
  let last = "", since = Date.now();
  for (const t0 = Date.now(); Date.now() - t0 < 90_000; await page.waitForTimeout(500)) {
    const snap = await page.evaluate(() => JSON.stringify(Object.entries(window.__panelData || {}).filter(([, v]) => v.tab === "vineyard").map(([k, v]) => [k, v.status, (v.charts || []).length])));
    if (snap !== last) { last = snap; since = Date.now(); }
    if (!snap.includes('"rendering"') && snap !== "[]" && Date.now() - since > 3000) break;
  }
  const tiles = await page.evaluate(capture);
  const state = await ctx.storageState();
  await ctx.close();
  return { state, tiles };
}

// What the user sees on the first screen, for the before/after identity check: the six tiles as
// shown, the engine's raw tile values, and each vineyard chart's series (name, point count, first and
// last point).
export const capture = () => ({
  tiles: [...document.querySelectorAll('#climate-signals .metric-row > div')].map((d) => d.innerText.replace(/\s+/g, " ").trim()),
  overview: window.__overviewData?.vineyard ?? null,
  charts: Object.fromEntries(Object.entries(window.__panelData || {}).filter(([, v]) => v.tab === "vineyard").map(([k, v]) => [k, { status: v.status, sets: (v.charts || []).flatMap((c) => (c.sets || []).map((st) => { const p = (st.pts || []).filter((x) => x.v != null); return [st.name, p.length, p[0] ?? null, p[p.length - 1] ?? null]; })) }])),
  chart_svg_series: [...document.querySelectorAll("#climate-chart svg.vintage-chart [data-series]")].map((e) => e.getAttribute("data-series") + ":" + (e.getAttribute("points") || "").length),
});
const fmt = (m) => ["first_paint", "fcp", "signin_form", "first_content", "tiles_populated", "chart_drawn"].filter((k) => m[k] != null).map((k) => `${k}=${m[k]}`).join(" ");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const all = { dashboard: DASHBOARD, at: new Date().toISOString(), anon: [], users: {} };
  for (let i = 0; i < RUNS; i++) {
    if (ONLY.includes("anon")) for (const throttled of [false, true]) {
      const r = await measure(browser, { throttled }); await r.context.close(); delete r.context;
      all.anon.push({ throttled, ...r }); console.log(`anon ${throttled ? "throttled" : "normal"}: ${fmt(r.marks)} req=${r.requests} bytes=${r.bytes}`);
    }
  }
  for (const who of USERS) {
    const { state, tiles } = await sessionFor(browser, who);
    all.users[who] = { tiles, runs: [] };
    console.log(`${who} tiles: ${JSON.stringify(tiles.tiles)}`);
    for (let i = 0; i < RUNS; i++) for (const throttled of [false, true]) {
      if (!ONLY.includes(throttled ? "cold_throttled" : "cold")) continue;
      const cold = await measure(browser, { storageState: state, throttled });
      const ctx = cold.context; delete cold.context;
      all.users[who].runs.push({ scenario: throttled ? "cold_throttled" : "cold", ...cold });
      console.log(`${who} ${throttled ? "cold throttled" : "cold"}: ${fmt(cold.marks)} script=${cold.script_ms} long=${cold.longtasks_before_tiles} req=${cold.requests} bytes=${cold.bytes}`);
      if (ONLY.includes(throttled ? "warm_throttled" : "warm")) {
        const warm = await measure(browser, { warmFrom: ctx, throttled });
        all.users[who].runs.push({ scenario: throttled ? "warm_throttled" : "warm", ...warm });
        console.log(`${who} ${throttled ? "warm throttled" : "warm"}: ${fmt(warm.marks)} script=${warm.script_ms} long=${warm.longtasks_before_tiles} req=${warm.requests} bytes=${warm.bytes}`);
      }
      await ctx.close();
    }
  }
  await browser.close();
  if (arg("json")) writeFileSync(arg("json"), JSON.stringify(all, null, 1));
}
