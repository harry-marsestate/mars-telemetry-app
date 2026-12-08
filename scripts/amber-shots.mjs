#!/usr/bin/env node
// Screenshots of the Amber UI (and optionally classic) as the synthetic users,
// for phase reports and the classic-vs-Amber comparison. Signs in with an
// admin-generated magic link for the synthetic health users only (as
// p3-frontend.mjs --magic-link does); nothing is emailed or recorded.
//
//   node scripts/amber-shots.mjs [--base http://127.0.0.1:8765] [--path /amber/]
//        [--users operator,customer] [--widths 1440,1280,390] [--views vineyard,winery,chat,atlas]
//        [--vintages 2027] [--out <dir>] [--signed-out] [--no-gate]
//
// --no-gate lifts the pre-go operator-only gate inside this test browser only
// (so customer views can be checked locally); it changes nothing served.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const BASE = arg("base", "http://127.0.0.1:8765");
const PATH = arg("path", "/amber/");
const OUT = resolve(arg("out", "/private/tmp/amber-shots"));
const USERS = arg("users", "operator").split(",");
const WIDTHS = arg("widths", "1440,390").split(",").map(Number);
const VIEWS = arg("views", "vineyard,winery,chat,atlas").split(",");
const VINTAGES = arg("vintages", "").split(",").filter(Boolean).map(Number);
const EMAILS = { operator: "health-operator@example.com", customer: "health-customer@example.com", customer_b2: "health-customer-b2@example.com" };

const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n")
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
async function tokenHash(email) {
  if (!/^health-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("synthetic users only");
  const r = await fetch(`${new URL(env.SUPABASE_URL).origin}/auth/v1/admin/generate_link`, {
    method: "POST", headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "magiclink", email }),
  });
  const j = await r.json().catch(() => ({}));
  const h = j.hashed_token ?? j.properties?.hashed_token;
  if (!r.ok || !h) throw new Error(`generate_link failed: HTTP ${r.status}`);
  return h;
}

const browser = await chromium.launch({ executablePath: arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") });
const report = [];
const settle = async (page) => {
  for (let i = 0; i < 80; i++) {
    const busy = await page.evaluate(() => Object.values(window.__panelData || {}).some((p) => p.status === "rendering")).catch(() => false);
    if (!busy) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(900);
};

for (const user of USERS) for (const width of WIDTHS) {
  const dir = join(OUT, `${user}-${width}`);
  mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600 });
  if (flag("no-gate")) await ctx.addInitScript(() => Object.defineProperty(window, "AMBER_REQUIRE_OPERATOR", { get: () => false, set: () => {} }));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 200)); });
  await page.goto(BASE + PATH, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof sb !== "undefined");
  if (flag("signed-out")) {
    await page.waitForSelector("#auth-email", { state: "visible", timeout: 30000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(dir, "auth-signin.png"), fullPage: true });
    for (const [btn, name] of [["#auth-tab-signup", "auth-signup"], ["#auth-forgot", "auth-forgot"], ["#auth-ml-open", "auth-mailing-list"]]) {
      await page.goto(BASE + PATH, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#auth-email", { state: "visible" });
      if (await page.locator(btn).isVisible()) { await page.click(btn); await page.waitForTimeout(600); await page.screenshot({ path: join(dir, name + ".png"), fullPage: true }); }
    }
    report.push({ user: "signed-out", width, errors });
    await ctx.close();
    continue;
  }
  const th = await tokenHash(EMAILS[user]);
  const err = await page.evaluate(async (h) => (await sb.auth.verifyOtp({ token_hash: h, type: "magiclink" })).error?.message ?? null, th);
  if (err) throw new Error("verifyOtp: " + err);
  await page.waitForFunction(() => typeof dashboardBooted !== "undefined" && dashboardBooted, null, { timeout: 60000 }).catch(() => errors.push("dashboard did not boot (gate?) at " + page.url()));
  if (!page.url().includes(PATH)) { report.push({ user, width, redirectedTo: page.url(), errors }); await ctx.close(); continue; }
  const t0 = Date.now();
  await settle(page);
  report.push({ user, width, firstSettleMs: Date.now() - t0 });
  for (const vintage of VINTAGES.length ? VINTAGES : [null]) {
    if (vintage) { await page.evaluate((v) => { state.vineyard.vintages = [v]; state.winery.vintages = [v]; }, vintage); }
    for (const view of VIEWS) {
      await page.evaluate((v) => { location.hash = v; }, view);
      if (vintage && view !== "atlas" && view !== "chat") await page.evaluate((v) => renderTab(v), view).catch(() => {});
      await page.waitForTimeout(view === "atlas" ? 4000 : 500);
      await settle(page);
      await page.screenshot({ path: join(dir, `${vintage ?? "default"}-${view}.png`), fullPage: true });
    }
  }
  const statuses = await page.evaluate(() => Object.fromEntries(Object.entries(window.__panelData || {}).map(([k, v]) => [k, v.status])));
  report.push({ user, width, statuses, errors: [...new Set(errors)] });
  await ctx.close();
}
await browser.close();
writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
