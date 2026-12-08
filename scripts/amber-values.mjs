#!/usr/bin/env node
// Values diff: what Amber shows vs what classic shows, for the same user,
// vintage and moment (layouts differ, so values are compared, not text):
// the six tiles, every Reading's series at its default range, labour bars,
// the vintage notice, and (operators) vessel counts and fruit received.
// Also scans Amber's rendered text for the mockup's placeholder strings and,
// for customers, vendor names. Magic-link sign-in, synthetic users only;
// the pre-go gate is lifted in this test browser only.
//
//   node scripts/amber-values.mjs [--base http://127.0.0.1:8765] [--users operator,customer]
//        [--vintages 2022,2025,2026,2027] [--out report.json]
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg("base", "http://127.0.0.1:8765");
const USERS = arg("users", "operator,customer").split(",");
const VINTAGES = arg("vintages", "2022,2025,2026,2027").split(",").map(Number);
const EMAILS = { operator: "health-operator@example.com", customer: "health-customer@example.com" };
const READINGS = ["airtemp", "gdd", "soilmoist", "soiltemp", "rh", "vpd", "dtr", "precip", "et0", "wind", "solar"];
// Strings that exist only in the mockup's sample data, scripted chat and preview chrome.
// The mockup's four Ask Mars start questions are used by Amber (owner, 2026-11-21), so they are not scanned.
const MOCKUP_STRINGS = ["SAMPLE TOTALS", "LOCAL PREVIEW", "SIGN-IN NOT CONNECTED", "SCRIPTED PREVIEW", "NO LIVE CONNECTION", "15 SEP 2027", "TO PROJECTED HARVEST", "InnoVint via Mars Telemetry", "Simulated climate data", "SIMULATED", "14 NOV 2026", "AS OF / 28 JUL 2026", "396 h", "3,490", "Preview startup", "Albion", "assessor", "ARCHIVE 02", "ARCHIVE / 02", "station 1065", "Data from", "sensor units"];
// Silverado Farming is the estate's farming contractor and may be shown (owner, 2026-11-20).
const VENDORS = /Open-Meteo|ECMWF|ERA5|Picovale|InnoVint|Contractor|Albion|Envision/i;

const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n")
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
async function tokenHash(email) {
  if (!/^health-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("synthetic users only");
  const r = await fetch(`${new URL(env.SUPABASE_URL).origin}/auth/v1/admin/generate_link`, { method: "POST", headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "magiclink", email }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !(j.hashed_token ?? j.properties?.hashed_token)) throw new Error(`generate_link failed: HTTP ${r.status}`);
  return j.hashed_token ?? j.properties.hashed_token;
}
async function open(browser, user, path) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => Object.defineProperty(window, "AMBER_REQUIRE_OPERATOR", { get: () => false, set: () => {} }));
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof sb !== "undefined");
  await page.evaluate(async (h) => sb.auth.verifyOtp({ token_hash: h, type: "magiclink" }), await tokenHash(EMAILS[user]));
  await page.waitForFunction(() => typeof dashboardBooted !== "undefined" && dashboardBooted, null, { timeout: 60000 });
  return { ctx, page, errors };
}
const settle = async (page) => { await page.waitForTimeout(500); for (let i = 0; i < 120; i++) { if (!(await page.evaluate(() => Object.values(window.__panelData || {}).some((p) => p.status === "rendering")))) break; await page.waitForTimeout(250); } await page.waitForTimeout(1500); };
// Classic's test hook keeps a panel's earlier series under a later placeholder; start clean.
const render = (page, tab, v) => page.evaluate(async ({ tab, v }) => { state[tab].vintages = [v]; window.__panelData = {}; await renderTab(tab); }, { tab, v });

// Classic: values as classic draws them (its own hook + its DOM).
async function classicValues(page, v, operator) {
  await render(page, "vineyard", v); await settle(page);
  const out = await page.evaluate((ids) => {
    const series = {};
    for (const id of ids) { const d = window.__panelData?.[id]; const ch = d?.charts?.[d.charts.length - 1]; series[id] = { status: d?.status ?? null, pts: ch ? (ch.kind === "bar" ? [ch.pts.map((p) => p.v)] : ch.sets.map((s) => s.pts.map((p) => p.v))) : null }; }
    const tiles = [...document.querySelectorAll("#ovg-vineyard .stat")].map((s) => s.querySelector(".stat-v")?.childNodes[0]?.textContent?.trim() ?? s.querySelector(".stat-v")?.textContent?.trim());
    const labour = {};
    for (const id of ["labhours", "labcost"]) labour[id] = [...document.querySelectorAll(`.panel[data-panel-id="${id}"] .lab-bar-row`)].map((r) => [r.querySelector(".lab-bar-lbl").textContent.trim(), r.querySelector(".lab-bar-val").textContent.replace(/[^\d.,-]/g, "")]);
    const notice = document.querySelector("#vintage-notice .vn-txt")?.textContent?.replace(/^About the \d{4} vintage:\s*/, "").trim() || null;
    // Cost panel (operators): Operation and Total cost columns of classic's table.
    const cost = [...document.querySelectorAll('.panel[data-panel-id="labcost"] table tbody tr')].map((tr) => [tr.cells[0]?.textContent.trim(), tr.cells[3]?.textContent.replace(/[^\d.-]/g, "")]);
    // Classic's cost strip: Crew hours, Labor cost, Expense cost, Total cost, Blended rate.
    const strip = Object.fromEntries([...document.querySelectorAll('.panel[data-panel-id="labcost"] .strip > *')].map((x) => [x.querySelector(".strip-l")?.textContent.trim(), (x.querySelector(".strip-v")?.childNodes[0]?.textContent ?? "").trim()]));
    return { series, tiles, labour, notice, cost, strip };
  }, READINGS);
  if (operator) {
    await page.evaluate(() => document.querySelector("button.tab[data-tab='winery']").click()); await settle(page);
    await render(page, "winery", v); await settle(page);
    out.winery = await page.evaluate(() => {
      const strip = (id) => Object.fromEntries([...document.querySelectorAll(`.panel[data-panel-id="${id}"] .strip > *`)].map((x) => [x.querySelector(".strip-l")?.textContent.trim(), x.querySelector(".strip-v")?.childNodes[0]?.textContent.trim() ?? x.querySelector(".strip-v")?.textContent.trim()]));
      const t = strip("tanks"), f = strip("fruit");
      return { active: Number(t["Vessels shown"]), filled: Number(t["Currently filled"]), identified: Number(t["Identified"]), capFlags: Number(t["Capacity flagged"]), fruitTons: f["Fruit received"] ? Number(f["Fruit received"].replace(/,/g, "")) : null, fruitLots: f["Lots"] != null ? Number(f["Lots"]) : null };
    });
    await page.evaluate(() => document.querySelector("button.tab[data-tab='vineyard']").click());
  }
  return out;
}
// Amber: what Amber renders (its tiles in the DOM, the series its chart draws, its labour bars, its notice, its winery numbers).
async function amberValues(page, v, operator) {
  await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(300);
  await page.evaluate(async () => { if (typeof tabRenders !== "undefined" && tabRenders.vineyard) await tabRenders.vineyard; });
  await render(page, "vineyard", v); await settle(page);
  const out = await page.evaluate((ids) => {
    const m = window.__amberView.model, series = {};
    for (const id of ids) { const e = m.panels[id]; const ch = e?.charts?.[e.charts.length - 1]; series[id] = { status: e?.status ?? null, pts: ch ? ch.sets.map((s) => s.pts.map((p) => p.v)) : null }; }
    const tiles = [...document.querySelectorAll("#climate-signals .metric-row > div")].map((d) => d.querySelector(".vintage-card-values b")?.childNodes[0]?.textContent.trim());
    const labour = {};
    for (const id of ["labhours", "labcost"]) { const b = m.panels[id]?.bars || {}; const k = Object.keys(b)[0]; labour[id] = k ? b[k].map((x) => [x.label, x.value]) : []; }
    const notice = document.querySelector("#amb-notices p")?.textContent?.trim() || null;
    return { series, tiles, labour, notice, text: document.body.innerText };
  }, READINGS);
  out.follow = await page.evaluate(() => window.__amberView.vintageText());
  for (let i = 0; i < 40; i++) { if (await page.evaluate((v) => window.__amberView.labourStrip()[v] !== undefined, v)) break; await page.waitForTimeout(250); }
  out.strip = await page.evaluate((v) => window.__amberView.labourStrip()[v] ?? null, v);
  if (operator) {
    await page.click('[data-labour-mode="cost"]'); await page.waitForFunction(() => !document.querySelector("#amb-labour").textContent.includes("LOADING"), null, { timeout: 20000 });
    out.cost = await page.evaluate(() => [...document.querySelectorAll("#amb-labour .labour-operation")].map((op) => [op.querySelector("h3").textContent.trim(), op.querySelector("strong").textContent.replace(/[^\d.-]/g, "")]));
    await page.click('[data-labour-mode="hours"]');
  }
  // Every reading as the user would pick it, so its chart actually draws.
  for (const id of ids()) { await page.selectOption("#metric", id); await page.waitForTimeout(80); }
  if (operator) { const w = await page.evaluate(async (v) => window.__amberView.wineryValues(v), v); out.winery = { active: w.summary.active, filled: w.summary.filled, identified: w.summary.identified, capFlags: w.summary.capFlags, fruitTons: w.harvest?.tons ?? null, fruitLots: w.harvest?.receipts ?? null }; }
  await page.evaluate(() => { location.hash = "winery"; }); await page.waitForTimeout(1500);
  out.text += "\n" + (await page.evaluate(() => document.body.innerText));
  await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(800);
  out.text += "\n" + (await page.evaluate(() => document.body.innerText));
  return out;
}
const ids = () => READINGS;
const num = (s) => (s == null ? null : Number(String(s).replace(/,/g, "")));

const browser = await chromium.launch({ executablePath: arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") });
const report = { when: new Date().toISOString(), compared: 0, diffs: [], mockup: [], vendors: [], errors: [] };
const diff = (ctx, field, a, b) => { report.compared++; if (JSON.stringify(a) !== JSON.stringify(b)) report.diffs.push({ ...ctx, field, classic: JSON.stringify(a).slice(0, 240), amber: JSON.stringify(b).slice(0, 240) }); };
for (const user of USERS) for (const v of VINTAGES) {
  const op = user === "operator";
  const classic = await open(browser, user, "/"); const amber = await open(browser, user, "/amber/");
  const [a, b] = await Promise.all([classicValues(classic.page, v, op), amberValues(amber.page, v, op)]);
  const ctx = { user, vintage: v };
  for (const id of READINGS) { diff({ ...ctx, reading: id }, "status", a.series[id].status, b.series[id].status); diff({ ...ctx, reading: id }, "series", a.series[id].pts, b.series[id].pts); }
  diff(ctx, "tiles", a.tiles, b.tiles);
  diff(ctx, "labour hours", a.labour.labhours.map(([l, x]) => [l, num(x)]), b.labour.labhours.map(([l, x]) => [l, Math.round(x)]));
  if (op) diff(ctx, "labour cost", a.labour.labcost.map(([l, x]) => [l, num(x)]), b.labour.labcost.map(([l, x]) => [l, Math.round(x)]));
  diff(ctx, "notice", a.notice, b.notice);
  if (op) {
    const n = (s) => (s && /\d/.test(s) ? Math.round(Number(s.replace(/[^\d.-]/g, ""))) : null), sm = b.strip;
    diff(ctx, "labour summary", [n(a.strip["Crew hours"]), n(a.strip["Labor cost"]), n(a.strip["Expense cost"]), n(a.strip["Blended rate"])], sm ? [Math.round(sm.hours), sm.labour == null ? null : Math.round(sm.labour), sm.expense == null ? null : Math.round(sm.expense), sm.rate == null ? null : Math.round(sm.rate)] : [null, null, null, null]);
    if (v === 2026) diff(ctx, "labour summary 2026 (owner's figures)", [1340, 79339, 14510, 93849, 59], sm ? [Math.round(sm.hours), Math.round(sm.labour), Math.round(sm.expense), Math.round(sm.total), Math.round(sm.rate)] : null);
  }
  if (op) diff(ctx, "labour cost", a.cost.map(([l, x]) => [l, Math.round(num(x))]), b.cost.map(([l, x]) => [l, Math.round(num(x))]));
  // Everything vintage-dependent follows the selection (item 5).
  report.compared++;
  const f = b.follow, stuck = Object.entries({ picker: f.picker, season: f.season, foot: f.foot, labour: f.labour }).filter(([, t]) => !String(t || "").includes(String(v)));
  if (stuck.length) report.diffs.push({ ...ctx, field: "follows vintage", classic: String(v), amber: JSON.stringify(Object.fromEntries(stuck)).slice(0, 240) });
  if (op) { for (const k of ["active", "filled", "identified", "capFlags", "fruitTons", "fruitLots"]) diff(ctx, "winery " + k, a.winery[k] ?? null, b.winery[k] ?? null); }
  for (const s of MOCKUP_STRINGS) if (b.text.includes(s)) report.mockup.push({ ...ctx, string: s });
  if (!op) { const m = b.text.match(VENDORS); if (m) report.vendors.push({ ...ctx, match: m[0], context: b.text.slice(Math.max(0, m.index - 80), m.index + 80) }); }
  report.errors.push({ ...ctx, classic: classic.errors, amber: amber.errors });
  await classic.ctx.close(); await amber.ctx.close();
}
await browser.close();
writeFileSync(arg("out", "/private/tmp/amber-values.json"), JSON.stringify(report, null, 2));
console.log(`compared ${report.compared} values: ${report.diffs.length} differences, ${report.mockup.length} mockup strings, ${report.vendors.length} vendor names for customers`);
for (const d of report.diffs.slice(0, 30)) console.log("DIFF", JSON.stringify(d));
for (const m of [...report.mockup, ...report.vendors]) console.log("FOUND", JSON.stringify(m));
console.log("page errors:", JSON.stringify(report.errors.filter((e) => e.classic.length || e.amber.length)));
process.exit(report.diffs.length || report.mockup.length || report.vendors.length ? 1 : 0);
