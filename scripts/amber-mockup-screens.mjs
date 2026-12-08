#!/usr/bin/env node
// Full-page reference screenshots of the Amber Archive mockup, every view and
// every state we can trigger, at desktop (1440) and phone (390) widths.
// Output: design/amber-mockup-screens/<width>/<nn>-<state>.png plus INDEX.md.
//
//   node scripts/amber-mockup-screens.mjs [--base <url>] [--chrome <path>]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg("base", "https://mars-telemetry-amber-design.vercel.app/");
const OUT = resolve(arg("out", "design/amber-mockup-screens"));
const executablePath = arg("chrome", process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");

const index = [];
const browser = await chromium.launch({ executablePath });

async function run(width, height, isPhone) {
  const dir = join(OUT, String(width));
  mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: isPhone, hasTouch: isPhone });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let n = 0;
  const shot = async (name, note = "") => {
    await page.waitForTimeout(700);
    const file = `${String(++n).padStart(2, "0")}-${name}.png`;
    await page.screenshot({ path: join(dir, file), fullPage: true, animations: "disabled" });
    index.push({ width, file, hash: await page.evaluate(() => location.hash), note });
  };
  const tryDo = async (label, fn) => { try { await fn(); return true; } catch (e) { index.push({ width, file: "(skipped)", hash: "", note: `${label}: ${e.message.split("\n")[0]}` }); return false; } };
  const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(1200); };
  const fresh = async () => { await page.goto(BASE, { waitUntil: "networkidle" }); await page.waitForTimeout(800); };

  // ---- sign-in states
  await fresh();
  await shot("signin", "sign-in screen");
  await tryDo("show password", async () => { await page.fill("input[type=password]", "example"); await page.click("button[aria-label='Show password']", { timeout: 3000 }); await shot("signin-show-password"); });
  for (const [btn, name] of [["Forgot password?", "signin-forgot"], ["Mailing list", "signin-mailing-list"], ["Create account", "signin-create-account"], ["Google", "signin-google"]]) {
    await fresh();
    await tryDo(name, async () => { await page.getByRole("button", { name: new RegExp(btn.replace("?", "\\?")) }).first().click({ timeout: 3000 }); await shot(name, `after clicking "${btn}"`); });
  }
  await fresh();
  await tryDo("startup preview", async () => { await page.getByText("Preview startup").click({ timeout: 3000 }); await page.waitForTimeout(1500); await shot("startup-preview-early"); await page.waitForTimeout(5000); await shot("startup-preview-late"); });

  // ---- signed-in views
  await fresh();
  await page.getByRole("button", { name: /^Sign in/ }).click();
  await page.waitForTimeout(1500);
  await go("#vineyard");
  await shot("vineyard");
  await tryDo("vintage dropdown", async () => { await page.getByText("VINTAGES / COMPARE", { exact: false }).first().click({ timeout: 3000 }); await shot("vineyard-vintage-dropdown"); await page.keyboard.press("Escape"); });
  for (const r of ["1D", "30D", "1Y"]) await tryDo(`range ${r}`, async () => { await page.getByRole("button", { name: r, exact: true }).click({ timeout: 3000 }); await shot(`vineyard-range-${r}`); });
  await tryDo("reading GDD", async () => { await page.selectOption("select", { label: "Growing degree days" }); await shot("vineyard-reading-gdd"); });
  await tryDo("reading wind", async () => { await page.selectOption("select", { label: "Wind speed" }); await shot("vineyard-reading-wind"); });
  await tryDo("stage hover", async () => { await page.getByText("Veraison", { exact: true }).first().hover({ timeout: 3000 }); await shot("vineyard-stage-hover"); });
  await tryDo("account menu", async () => { await page.getByRole("button", { name: "Account options" }).click({ timeout: 3000 }); await shot("account-menu"); await page.keyboard.press("Escape"); });
  for (const item of ["Profile", "Change password"]) await tryDo(`account ${item}`, async () => { await go("#vineyard"); await page.getByRole("button", { name: "Account options" }).click({ timeout: 3000 }); await page.getByText(item, { exact: true }).first().click({ timeout: 3000 }); await shot(`account-${item.toLowerCase().replace(/ /g, "-")}`); await page.keyboard.press("Escape"); const done = page.getByRole("button", { name: /^(Done|Close account settings)$/ }).first(); if (await done.isVisible()) await done.click(); });
  await go("#vineyard");
  await tryDo("collapsed sidebar", async () => { await page.getByRole("button", { name: /Collapse sidebar/ }).click({ timeout: 3000 }); await shot("sidebar-collapsed"); await page.getByRole("button", { name: /(Expand|Collapse) sidebar/ }).click({ timeout: 3000 }); });

  await go("#winery");
  await shot("winery-cellar-grid");
  await tryDo("list", async () => { await page.getByRole("button", { name: "LIST", exact: true }).click({ timeout: 3000 }); await shot("winery-cellar-list"); await page.getByRole("button", { name: "GRID", exact: true }).click(); });
  await tryDo("filter filled", async () => { await page.getByRole("button", { name: "Show filled" }).click({ timeout: 3000 }); await shot("winery-filter-filled"); });
  await tryDo("filter review", async () => { await page.getByRole("button", { name: "Show to review" }).click({ timeout: 3000 }); await shot("winery-filter-review"); });
  await tryDo("type kegs", async () => { await page.selectOption("select >> nth=1", { label: "Kegs" }); await shot("winery-type-kegs"); await page.selectOption("select >> nth=1", { label: "All types" }); });
  await tryDo("search", async () => { await page.fill("input[type=search], input[placeholder^=Search]", "MA24"); await shot("winery-search"); await page.fill("input[type=search], input[placeholder^=Search]", ""); });
  await tryDo("vessel drawer", async () => { await page.locator("button[aria-label^='View ']").first().click({ timeout: 3000 }); await shot("winery-vessel-drawer"); await page.keyboard.press("Escape"); });
  await tryDo("harvest", async () => { await page.goto(BASE + "#winery", { waitUntil: "networkidle" }); if (await page.getByRole("button", { name: /^Sign in/ }).isVisible().catch(() => false)) { await page.getByRole("button", { name: /^Sign in/ }).click(); await go("#winery"); } await page.waitForTimeout(800); await page.locator("#winery-tab-harvest").click({ timeout: 3000 }); await shot("winery-harvest"); });
  await tryDo("environment", async () => { await page.locator("#winery-tab-environment").click({ timeout: 3000 }); await shot("winery-environment"); });

  await go("#chat");
  await shot("chat");
  await tryDo("chat ask", async () => { await page.getByRole("button", { name: /Summarize the vineyard blocks/ }).click({ timeout: 3000 }); await page.waitForTimeout(2500); await shot("chat-answer"); });

  await go("#atlas");
  await page.waitForTimeout(3000);
  await shot("atlas");
  if (isPhone) {
    await go("#vineyard");
    await tryDo("phone nav", async () => { await page.getByRole("button", { name: /(Collapse|Open|Menu|sidebar)/i }).first().click({ timeout: 3000 }); await shot("phone-nav"); });
  }
  await ctx.close();
  if (errors.length) index.push({ width, file: "(page errors)", hash: "", note: [...new Set(errors)].join("; ").slice(0, 400) });
}

await run(1440, 900, false);
await run(390, 844, true);
await browser.close();

writeFileSync(join(OUT, "INDEX.md"), [
  "# Amber mockup reference screenshots",
  "",
  `Source: ${BASE}  `,
  `Captured: ${new Date().toISOString()} (scripts/amber-mockup-screens.mjs)`,
  "",
  "| Width | File | Hash | Note |",
  "|---|---|---|---|",
  ...index.map((r) => `| ${r.width} | ${r.file} | ${r.hash} | ${r.note} |`),
  "",
].join("\n"));
console.log(index.map((r) => `${r.width} ${r.file} ${r.note}`).join("\n"));
