#!/usr/bin/env node
// Side-by-side screenshots: Operator B's mockup reference (design/amber-mockup-screens)
// on the left, Amber (real data) on the right, view by view at 1440 and 390.
// Signs in as the synthetic operator (magic link). Output: --out/<width>/<view>.png
//   node scripts/amber-compare-shots.mjs [--base https://telemetry.marsestates.com] [--out dir]
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg("base", "http://127.0.0.1:8765"), OUT = arg("out", "/private/tmp/amber-compare");
const REF = new URL("../design/amber-mockup-screens/", import.meta.url).pathname;
const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const link = async () => (await (await fetch(`${new URL(env.SUPABASE_URL).origin}/auth/v1/admin/generate_link`, { method: "POST", headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "magiclink", email: "health-operator@example.com" }) })).json()).hashed_token;
// [name, reference file, how to reach the state]
const VIEWS = [
  ["signin", "01-signin.png", null],
  ["vineyard", "09-vineyard.png", async (p) => { await go(p, "vineyard"); }],
  ["vintage-dropdown", "10-vineyard-vintage-dropdown.png", async (p) => { await go(p, "vineyard"); await p.click("#vintage-picker summary"); }],
  ["account-menu", "17-account-menu.png", async (p) => { await go(p, "vineyard"); await p.click(".account-trigger"); }],
  ["winery-cellar", "21-winery-cellar-grid.png", async (p) => { await go(p, "winery"); await p.waitForSelector(".vessel-grid", { timeout: 20000 }); }],
  ["winery-harvest", "28-winery-harvest.png", async (p) => { await go(p, "winery"); await p.click("#winery-tab-harvest"); await p.waitForSelector(".harvest-summary, .harvest-empty", { timeout: 20000 }); }],
  ["winery-environment", "29-winery-environment.png", async (p) => { await go(p, "winery"); await p.click("#winery-tab-environment"); }],
  ["chat", "30-chat.png", async (p) => { await go(p, "chat"); }],
  ["atlas", "32-atlas.png", async (p) => { await go(p, "atlas"); await p.waitForTimeout(5000); }],
];
async function go(p, hash) {
  await p.evaluate((h) => { location.hash = h; }, hash);
  await p.waitForTimeout(600);
  for (let i = 0; i < 80; i++) { if (!(await p.evaluate(() => Object.values(window.__panelData || {}).some((x) => x.status === "rendering")))) break; await p.waitForTimeout(250); }
  await p.waitForTimeout(1500);
}
const browser = await chromium.launch({ executablePath: arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") });
for (const width of [1440, 390]) {
  const dir = join(OUT, String(width)); mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600 });
  const page = await ctx.newPage();
  await page.goto(BASE + "/amber/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#auth-email", { state: "visible" }); await page.waitForTimeout(800);
  const shots = {};
  shots.signin = await page.screenshot({ fullPage: true });
  await page.evaluate(async (h) => sb.auth.verifyOtp({ token_hash: h, type: "magiclink" }), await link());
  await page.waitForSelector(".telemetry-section", { timeout: 60000 });
  for (const [name, , reach] of VIEWS.slice(1)) { await reach(page); shots[name] = await page.screenshot({ fullPage: true }); await page.keyboard.press("Escape"); }
  // Compose: mockup reference | Amber, in a page so no image library is needed.
  for (const [name, ref] of VIEWS) {
    const refB64 = readFileSync(join(REF, String(width), ref)).toString("base64"), amb = shots[name].toString("base64");
    const comp = await ctx.newPage();
    await comp.setViewportSize({ width: width * 2 + 24, height: 400 });
    await comp.setContent(`<body style="margin:0;background:#000;display:flex;gap:24px;align-items:flex-start;font:12px monospace;color:#bd9367"><div><div style="padding:6px">MOCKUP</div><img src="data:image/png;base64,${refB64}" style="width:${width}px;display:block"></div><div><div style="padding:6px">AMBER (real data, production)</div><img src="data:image/png;base64,${amb}" style="width:${width}px;display:block"></div></body>`);
    await comp.waitForTimeout(300);
    await comp.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
    await comp.close();
  }
  await ctx.close();
}
await browser.close();
console.log("written to", OUT);
