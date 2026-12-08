// Climate panels over the full calendar year (docs/SECURITY.md, "Climate:
// full calendar year"): for each synthetic user and vintage, read what every
// real-climate panel renders on its default range, on 1Y (Jan - Dec) and on
// 30D scrolled to January and to December; then the page on a fake clock
// (1 Jan of the next year: real panels before Apr 1). Reads only
// window.__panelData (counts, first/last non-empty point, labels) -- no rows.
//
//   (cd web && python3 -m http.server 8765 --bind 127.0.0.1)
//   node scripts/climate-panels-check.mjs --dashboard http://127.0.0.1:8765/ [--vintages 2022,2025,2026] [--fake-now 2027-01-01T10:00:00-08:00]
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const DASHBOARD = arg("dashboard", "http://127.0.0.1:8765/");
const VINTAGES = arg("vintages", "2022,2025,2026").split(",").map(Number);
const FAKE_NOW = arg("fake-now", "2027-01-01T10:00:00-08:00");
const CHROME = arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
const USERS = [["operator", "health-operator@example.com"], ["customer", "health-customer@example.com"]];
const PANELS = ["airtemp", "rh", "precip", "soilmoist", "soiltemp", "gdd", "dtr", "vpd", "et0"];

async function tokenHash(email) {
  const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
  if (!/^health-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("synthetic health users only");
  const r = await fetch(`${new URL(env.SUPABASE_URL).origin}/auth/v1/admin/generate_link`, {
    method: "POST", body: JSON.stringify({ type: "magiclink", email }),
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
  });
  const j = await r.json().catch(() => ({}));
  const h = j.hashed_token ?? j.properties?.hashed_token;
  if (!r.ok || !h) throw new Error(`generate_link failed: HTTP ${r.status}`);
  return h;
}

async function signIn(browser, email, url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction(() => typeof sb !== "undefined", null, { timeout: 30_000 });
  const th = await tokenHash(email);
  const err = await page.evaluate(async (t) => (await sb.auth.verifyOtp({ token_hash: t, type: "magiclink" })).error?.message ?? null, th);
  if (err) throw new Error(`verifyOtp: ${err}`);
  await page.waitForFunction(() => typeof dashboardBooted !== "undefined" && dashboardBooted === true, null, { timeout: 90_000, polling: 250 });
  return { ctx, page, errors };
}

// One panel on one setting: what it drew, summarised.
const read = (page, vintage, id, range, scrollDays) => page.evaluate(async ({ vintage, id, range, scrollDays }) => {
  state.vineyard.vintages = [vintage];
  state.range[id] = range; state.scrollDays[id] = scrollDays;
  await rerenderPanel(id);
  for (let i = 0; i < 120 && window.__panelData[id]?.status === "rendering"; i++) await new Promise((r) => setTimeout(r, 250));
  const pd = window.__panelData[id] ?? {};
  const el = document.querySelector(`[data-panel-id='${id}']`);
  const pts = (pd.charts ?? []).flatMap((c) => c.sets ?? (c.pts ? [{ pts: c.pts }] : [])).flatMap((s) => s.pts ?? []);
  const vals = pts.filter((p) => p.v != null);
  const day = (p) => p && new Date(p.t).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  return {
    status: pd.status, points: pts.length, with_data: vals.length, first: day(vals[0]), last: day(vals[vals.length - 1]),
    labels: [...new Set(pts.map((p) => p.lbl))].slice(0, 2).concat(pts.length ? [pts[pts.length - 1].lbl] : []),
    scroll: el?.querySelector(".pscroll-lbl")?.textContent ?? null,
    empty: el?.querySelector(".empty")?.textContent?.slice(0, 90) ?? null,
    sub: id === "gdd" ? el?.querySelector(".p-sub, .sub")?.textContent?.slice(-40) ?? null : undefined,
  };
}, { vintage, id, range, scrollDays });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const out = [];
try {
  for (const [who, email] of USERS) {
    const { ctx, page, errors } = await signIn(browser, email, DASHBOARD);
    const visible = await page.evaluate((ids) => ids.filter((id) => PANELS.some((p) => p.id === id) && panelRuns[id]), PANELS);
    for (const v of VINTAGES) {
      // The panels read the tab's context, so re-render the tab for each vintage.
      await page.evaluate(async (v) => {
        state.vineyard.vintages = [v]; await renderTab("vineyard");
        for (let i = 0; i < 120 && Object.values(window.__panelData).some((p) => p.status === "rendering"); i++) await new Promise((r) => setTimeout(r, 250));
      }, v);
      for (const id of PANELS) {
        if (!(await page.evaluate((id) => !!PANELS.find((p) => p.id === id), id))) continue;
        const def = await page.evaluate((id) => PANELS.find((p) => p.id === id).range, id);
        const cur = await page.evaluate(() => CURRENT);
        out.push({ who, v, id, view: `default ${def}`, ...(await read(page, v, id, def, 0)) });
        out.push({ who, v, id, view: "1Y (Jan-Dec)", ...(await read(page, v, id, "1Y", 0)) });
        const toJan = v === cur ? 400 : 300; // 30D scrolled back to January
        out.push({ who, v, id, view: "30D back to Jan", ...(await read(page, v, id, "30D", toJan)) });
        if (v !== cur) out.push({ who, v, id, view: "30D fwd to Dec", ...(await read(page, v, id, "30D", -90)) });
        await page.evaluate((id) => { delete state.range[id]; state.scrollDays[id] = 0; }, id);
      }
    }
    out.push({ who, visible_climate_panels: visible.length, page_errors: errors });
    await ctx.close();
    // Fake clock: 1 Jan of the next vintage, before its season.
    const fake = await signIn(browser, email, `${DASHBOARD}?test_now=${encodeURIComponent(FAKE_NOW)}`);
    const f = await fake.page.evaluate(async () => {
      await renderTab("vineyard");
      for (let i = 0; i < 120 && Object.values(window.__panelData).some((p) => p.status === "rendering"); i++) await new Promise((r) => setTimeout(r, 250));
      const ids = ["airtemp", "gdd", "soilmoist"];
      return { CURRENT, appNow: appNow().toISOString(), overview: document.querySelector("#ovg-vineyard")?.textContent?.replace(/\s+/g, " ").slice(0, 120),
        panels: Object.fromEntries(ids.map((id) => [id, { status: window.__panelData[id]?.status ?? null, empty: document.querySelector(`[data-panel-id='${id}'] .empty`)?.textContent?.slice(0, 80) ?? null }])) };
    });
    out.push({ who, fake_now: FAKE_NOW, ...f, page_errors: fake.errors });
    await fake.ctx.close();
  }
} finally { await browser.close(); }
for (const r of out) console.log(JSON.stringify(r));
