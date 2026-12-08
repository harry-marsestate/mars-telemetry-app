#!/usr/bin/env node
// Amber browser checks as the synthetic users (magic link; nothing emailed):
// startup on fresh sign-in, account menu and profile, "Explain this reading",
// chat Stop, sign-out, an expired session (refresh token revoked), and the
// pre-go gate for a customer. Screenshots go to --out.
//   node scripts/amber-browser-check.mjs [--base http://127.0.0.1:8765] [--out dir] [--only 5,6,9,A4,polish]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { multiVintageCheck, soilLiveCheck, yearBucketCheck } from "./amber-multi-vintage.mjs";
import { labelSweep } from "./amber-chart-labels.mjs";
import { windCheck } from "./amber-wind.mjs";
import { pmiCheck } from "./amber-pmi.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg("base", "http://127.0.0.1:8765"), OUT = arg("out", "/private/tmp/amber-check");
// --only k1,k2: run only those check groups (startup, sign-in and page errors always run).
// Groups: account vintages summarytiles 7 8 5 6 trip A5 9 B6 A4 polish um stop signout gate multivintage labels.
// labels: every chart's axis labels (no overlap, no repeated neighbours), also run inside multivintage.
// multivintage: every Reading + labour, each vintage alone / every pair / the largest selection,
// against the database (scripts/amber-multi-vintage.mjs), as operator, customer and Block 2 customer;
// --mv-users operator,customer,customer-b2 narrows it.
// yearbuckets: 1Y month buckets vs their window aggregate (also run inside multivintage).
// soillive: the current vintage's live soil moisture as drawn on screen (chart, tile, EXPAND),
// alone and with each other vintage, 1D/5D/30D/1Y, as each user type, in a fresh browser and
// after a reload (a returning user: cached assets, saved reading), at desktop and phone width.
// harvestpicker: the Harvest vintage picker is the vintage control (no OS select): keyboard
// (Enter opens, arrows choose, Enter/Escape close to the summary, Tab leaves and closes), focus ring,
// accessible names, 44px touch targets, list inside the viewport, 2022 receipts as drawn, and a
// screenshot of the open list; operator, customer, Block 2 customer at 1440, 390 and 2560 wide.
// wind: the wind direction compass (dashboard legend, EXPAND headline) and tooltip direction vs the
// raw readings in the database (scripts/amber-wind.mjs), every range, the current vintage alone, with
// the previous one, and a vintage without real wind; 1440, 390 and 2560 wide; --wind-users narrows it.
const ONLY = arg("only") ? arg("only").split(",") : null, RUN = (k) => !ONLY || ONLY.includes(k);
mkdirSync(OUT, { recursive: true });
const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
async function tokenHash(who) {
  const r = await fetch(`${new URL(env.SUPABASE_URL).origin}/auth/v1/admin/generate_link`, { method: "POST", headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "magiclink", email: `health-${who}@example.com` }) });
  return (await r.json()).hashed_token;
}
const results = [];
// Startup lines (web/amber/startup.js): every line is "real" (one of these true statements) or
// "decor" (an address/dot pattern that asserts nothing). Anything else is a fabricated line.
const REAL_STARTUP = [/^root@mars:~# (open \/estate\/telemetry|load vineyard dashboard|load vineyard dashboard --remaining|list vintages|open vineyard)$/, /^Mars Estate · Howell Mountain$/, /^\[  OK  \] Signed in( as .+)?\.$/, /^account role: (operator|customer)$/,
  /^vintages on record: \d{4}–\d{4}( \(current \d{4}\))?$/, /^panel .+ \.{2,} (loading|ready|no data for this selection|no reading in this view|unavailable)$/, /^vintage \d{4}( · current)?$/, /^panels loaded: \d+ of \d+$/, /^WELCOME TO THE ESTATE\.$/];
// The mockup's startup rhythm (design/amber-mockup/amber/startup.js; web/amber/startup.js MOCKUP), with
// tolerance: timers only fire late, never early, so lower bounds are tight and upper bounds loose.
// lines: [{ t (ms since the screen opened), cls, kind, text }].
function startupRhythm(lines) {
  const problems = [], stages = [];
  for (const l of lines) { if (l.cls === "cmd") stages.push([]); if (stages.length) stages[stages.length - 1].push(l); }
  const body = lines.filter((l) => l.cls !== "ready");
  if (stages.length !== 5) problems.push(`${stages.length} stages (mockup: 5)`);
  if (body.length < 57) problems.push(`${body.length} lines before the closing line (mockup: 57)`);
  if (!(lines[0]?.t >= 250)) problems.push(`first line at ${lines[0]?.t} ms (mockup: 280)`);
  [12, 10, 11, 14, 10].forEach((n, i) => { if (stages[i] && stages[i].length < n) problems.push(`stage ${i + 1}: ${stages[i].length} lines (mockup: ${n})`); });
  const burstGaps = [], stageGaps = [];
  stages.forEach((s, i) => {
    if (s.length > 1 && s[1].t - s[0].t < 200) problems.push(`stage ${i + 1}: second line ${s[1].t - s[0].t} ms after the first (mockup: 220-420)`);
    const bursts = []; for (const l of s.slice(1)) { const b = bursts[bursts.length - 1]; if (b && l.t - b.t <= 8) b.n++; else bursts.push({ t: l.t, n: 1 }); }
    for (const b of bursts) if (b.n > 4) problems.push(`stage ${i + 1}: ${b.n} lines at once at ${b.t} ms (mockup: 1-4)`);
    for (let k = 1; k < bursts.length; k++) { const g = bursts[k].t - bursts[k - 1].t; burstGaps.push(g); if (g < 30) problems.push(`stage ${i + 1}: bursts ${g} ms apart (mockup: 35-135)`); }
    if (i > 0) { const g = s[0].t - stages[i - 1].at(-1).t; stageGaps.push(g); if (g < 240) problems.push(`stage ${i + 1} started ${g} ms after stage ${i} (mockup: 260-540, 750 after stage 2)`); }
  });
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  if (burstGaps.length && median(burstGaps) > 250) problems.push(`median burst gap ${median(burstGaps)} ms (mockup: 35-135)`);
  if (stageGaps.length && median(stageGaps) > 1200) problems.push(`median stage gap ${median(stageGaps)} ms (mockup: 260-750)`);
  return problems;
}
const startupLineOk = (l) => !/memtest|verified|OFFLINE|SCRIPTED|online|passed|checksum|7\.35 recorded|Albion/i.test(l.text) &&
  (l.kind === "real" ? REAL_STARTUP.some((re) => re.test(l.text)) : l.kind === "decor" && /^0x[0-9A-F]{8}  (· )+0x[0-9A-F]{8}$/.test(l.text));
// Watchdog: a frozen page blocks page.evaluate forever; fail the run instead of hanging.
const WATCHDOG_MIN = Number(arg("watchdog-min", "15"));
setTimeout(() => { console.log(`FAIL  watchdog: the check run exceeded ${WATCHDOG_MIN} minutes (page frozen?)`); process.exit(2); }, WATCHDOG_MIN * 60e3).unref();
const check = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const browser = await chromium.launch({ executablePath: arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") });

async function signIn(page, who, fresh = false) {
  await page.goto(BASE + "/amber/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#auth-email", { state: "visible", timeout: 30000 });
  if (fresh) await page.evaluate(() => sessionStorage.setItem("amber.freshSignIn", "1")); // as the sign-in form does
  // --consent-stub: before the consent migration is applied (local runs ahead of a deploy), answer
  // consent_status as "accepted" in this page so the fail-closed gate lets the test account through.
  if (CONSENT_STUB) await page.route("**/rest/v1/rpc/consent_status", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ current: true, previously: true, documents: [] }) }));
  await page.evaluate(async (h) => sb.auth.verifyOtp({ token_hash: h, type: "magiclink" }), await tokenHash(who));
}
const CONSENT_STUB = process.argv.includes("--consent-stub");

// ---- operator --------------------------------------------------------------------
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signIn(page, "operator", true);
  const t0 = Date.now();
  await page.waitForSelector(".amb-startup-overlay", { timeout: 15000 }).then(() => page.screenshot({ path: join(OUT, "startup.png") })).catch(() => {});
  const startupSeen = await page.evaluate(() => !!document.querySelector(".amb-startup-overlay"));
  await page.waitForSelector('.amb-startup-overlay[data-ready="true"]', { timeout: 20000 }).catch(() => {});
  const startupLog = await page.evaluate(() => [...document.querySelectorAll(".amb-startup-overlay .computer-logline")].map((l) => ({ kind: l.dataset.kind, text: l.lastChild.textContent })));
  await page.waitForFunction(() => !document.querySelector(".amb-startup-overlay"), null, { timeout: 20000 });
  check("startup console on fresh sign-in, gone by itself", startupSeen, `closed after ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const text = await page.evaluate(() => document.body.innerText);
  check("startup shows no fabricated lines", !/memtest|verified|OFFLINE|SCRIPTED|7\.35 recorded|Albion/.test(text) && startupLog.every(startupLineOk), startupLog.filter((l) => !startupLineOk(l)).slice(0, 3).map((l) => l.text).join(" | "));
  await page.waitForSelector(".telemetry-section", { timeout: 30000 });
  // The tab title is exactly "Mars Telemetry" signed in, on every page (and was signed out).
  { const titles = [];
    for (const p of ["vineyard", "winery", "chat", "atlas", "vineyard"]) { await page.evaluate((p) => { location.hash = p; }, p); await page.waitForTimeout(600); titles.push(await page.title()); }
    check('tab title "Mars Telemetry" on every page', titles.every((t) => t === "Mars Telemetry"), [...new Set(titles)].join(" | "));
    // No "Amber" / "Archive 02" on the page or in the Atlas (embedded and full page): text,
    // alt, aria-label, title and the meta description (owner, 2026-11-22).
    await page.evaluate(() => { location.hash = "atlas"; }); await page.waitForTimeout(2500);
    const AMBER_TEXT = /\bamber\b|archive\s*0?2/i;
    const amberText = (where) => page.evaluate(({ where, src }) => { const re = new RegExp(src, "i"), hits = [];
      const docs = [document, ...[...document.querySelectorAll("iframe")].map((f) => { try { return f.contentDocument; } catch { return null; } }).filter(Boolean)];
      for (const d of docs) { if (!d?.body) continue; if (re.test(d.body.innerText) || re.test(d.title)) hits.push(`${where}: ${(d.body.innerText.match(re) || [d.title])[0]}`);
        d.querySelectorAll("[alt],[aria-label],[title],meta[name=description]").forEach((e) => ["alt", "aria-label", "title", "content"].forEach((a) => { const v = e.getAttribute(a); if (v && re.test(v)) hits.push(`${where} @${a}: ${v.slice(0, 60)}`); })); }
      return hits; }, { where, src: AMBER_TEXT.source });
    const amberHits = [...await amberText("dashboard + embedded atlas")];
    const atlasPage = await page.context().newPage();
    await atlasPage.goto(BASE + "/amber/atlas/index.html?view=full", { waitUntil: "load" }); await atlasPage.waitForTimeout(1500);
    const full = await atlasPage.evaluate((src) => { const re = new RegExp(src, "i"); return [document.body.innerText, document.title, document.querySelector("meta[name=description]")?.content || ""].filter((t) => re.test(t)).map((t) => t.match(re)[0]); }, AMBER_TEXT.source);
    // The "Save image" caption is drawn on a canvas: check the code that draws it.
    const fieldSrc = await atlasPage.evaluate(() => fetch("/amber/atlas/field.js").then((r) => r.text()));
    await atlasPage.close();
    full.forEach((h) => amberHits.push(`atlas page: ${h}`));
    (fieldSrc.match(/fillText\('[^']*(?:amber|archive\s*0?2)[^']*'/gi) || []).forEach((h) => amberHits.push(`atlas image caption: ${h}`));
    check('no "Amber" / "Archive 02" text on the dashboard or the Atlas', !amberHits.length, amberHits.slice(0, 5).join(" | "));
    // Back to the dashboard: the groups after this one use the vintage picker and the chart (they timed out on the Atlas page).
    await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(800); }
  if (RUN("account")) {
  // Account menu + profile
  await page.click(".account-trigger");
  const items = await page.$$eval("#account-options [data-account]", (b) => b.map((x) => x.textContent.trim()));
  await page.screenshot({ path: join(OUT, "account-menu.png") });
  check("account menu: profile, password (if offered), user management for admins, sign out", items.includes("Profile") && items.includes("Sign out"), items.join(" | "));
  await page.click("[data-account='profile']");
  await page.waitForTimeout(500);
  const prof = await page.$eval("#account-message", (e) => e.textContent);
  await page.screenshot({ path: join(OUT, "account-profile.png") });
  check("profile shows the real account", /health-operator/.test(prof));
  await page.click("[data-close-account]");
  }
  // Vintage selection through the picker: every vintage-dependent element follows it.
  const settle = async () => { await page.waitForTimeout(400); for (let i = 0; i < 120; i++) { if (!(await page.evaluate(() => Object.values(window.__amberView.model.panels).some((p) => p.status === "rendering")))) break; await page.waitForTimeout(250); } await page.waitForTimeout(800); };
  if (RUN("vintages")) {
  const stuck = [];
  for (const v of [2022, 2023, 2024, 2025, 2026, 2027]) {
    await page.click("#vintage-picker summary");
    await page.check(`#vintage-picker input[value="${v}"]`);
    for (const other of await page.$$eval("#vintage-picker input:checked", (i) => i.map((x) => x.value))) if (Number(other) !== v) await page.uncheck(`#vintage-picker input[value="${other}"]`);
    await page.evaluate(() => { document.querySelector("#vintage-picker").open = false; });
    await settle();
    const t = await page.evaluate(() => window.__amberView.vintageText());
    // The overview tiles arrive after the panels (about 5 s on production): wait for them.
    let tiles = false;
    for (let i = 0; i < 40 && !tiles; i++) { tiles = await page.evaluate((v) => !!window.__amberView.model.tilesByVintage[v], v); if (!tiles) await page.waitForTimeout(500); }
    const bad = Object.entries({ picker: t.picker, season: t.season, foot: t.foot, labour: t.labour, legend: t.legend }).filter(([, x]) => !String(x || "").includes(String(v))).map(([k]) => k);
    if (!tiles) bad.push("tiles");
    if (bad.length) stuck.push(`${v}: ${bad.join(",")}`);
    if (v === 2024) await page.screenshot({ path: join(OUT, "vintage-2024.png"), fullPage: true });
  }
  check("choosing each vintage 2022-2027 updates picker, season, tiles, chart and labour", !stuck.length, stuck.join(" | "));
  }
  if (RUN("summarytiles")) {
  // Summary tiles (web/amber/summary.js, docs/amber-ui-mapping.md "Summary tiles"): a finished vintage
  // alone shows each reading's AVG / END OF / TOTAL over its range; the current vintage alone keeps the
  // live NOW values; comparing summarises every selected vintage, with the open-vintage note only when
  // the current vintage is in the comparison. Then Ask Mars: the clear confirmation is never covered.
  const cur = await page.evaluate(() => CURRENT);
  const tilesNow = () => page.evaluate(() => ({ note: document.querySelector("#amb-tile-note [data-open-vintage-note]")?.textContent ?? null,
    tiles: [...document.querySelectorAll("#climate-signals .metric-row > div")].map((d) => ({ label: d.querySelector(":scope > span")?.textContent, rows: [...d.querySelectorAll(".vintage-card-values > div")].map((r) => ({ tag: r.querySelector("span")?.textContent ?? null, v: r.querySelector("b")?.childNodes[0]?.textContent.trim() ?? null })) })) }));
  const pickSet = async (vs) => { await page.evaluate((vs) => window.__amberView.selectVintages(vs), vs); await settle(); await page.waitForFunction(() => ![...document.querySelectorAll("#climate-signals .metric-row b")].some((b) => b.textContent.includes("…")), null, { timeout: 30000 }).catch(() => {}); await page.waitForTimeout(400); return tilesNow(); };
  // A figure does not change with the chart range (whole vintage).
  const rangeFree = async () => { const a = await tilesNow(); await page.evaluate(() => document.querySelector('#climate-signals [data-period="1D"]')?.click()); await settle(); await page.waitForTimeout(600); const b = await tilesNow(); await page.evaluate(() => document.querySelector('#climate-signals [data-period="5D"]')?.click()); await settle(); return JSON.stringify(a.tiles) === JSON.stringify(b.tiles); };
  const NOTE = `The ${cur} vintage is still under way, so its figures here cover only part of the season and may be skewed when compared with finished vintages.`;
  // Whole vintage: "2026 · VINTAGE AVG" (GDD: VINTAGE TOTAL); the open vintage "AVG TO DATE" / "TOTAL TO DATE".
  const kindOk = (t, y) => t.rows.some((r) => r.tag?.startsWith(`${y} · `)) && t.rows.every((r) => { const ry = Number(r.tag?.slice(0, 4)), w = /^GDD/.test(t.label) ? "TOTAL" : "AVG"; return r.tag === (ry === cur ? `${ry} · ${w} TO DATE` : `${ry} · VINTAGE ${w}`) && (/^[\d,.-]+$/.test(r.v || "") || r.v === "–"); });
  const closed = await pickSet([cur - 1]);
  await page.locator("#climate-signals").screenshot({ path: join(OUT, "summary-tiles-closed.png") });
  const closedSame = await rangeFree();
  check("summary tiles: a finished vintage alone shows VINTAGE AVG (GDD: VINTAGE TOTAL), same on every range, no NOW, no note", closed.tiles.length === 6 && closed.tiles.every((t) => t.rows.length === 1 && kindOk(t, cur - 1)) && closed.tiles.some((t) => /\d/.test(t.rows[0].v)) && closedSame && !closed.note, JSON.stringify({ closedSame, ...closed }).slice(0, 400));
  const live = await pickSet([cur]);
  await page.locator("#climate-signals").screenshot({ path: join(OUT, "summary-tiles-live.png") });
  check("summary tiles: the current vintage alone keeps the live NOW values, no note", live.tiles.length === 6 && live.tiles.every((t) => t.rows.length === 1 && t.rows[0].tag === "NOW") && !live.note, JSON.stringify(live).slice(0, 400));
  const both = await pickSet([cur, cur - 1]);
  await page.locator("#climate-signals").screenshot({ path: join(OUT, "summary-tiles-compare.png") });
  check("summary tiles: comparing with the current vintage summarises every vintage, with the open-vintage note", both.tiles.length === 6 && both.tiles.every((t) => t.rows.length === 2 && kindOk(t, cur) && kindOk(t, cur - 1)) && both.note === NOTE, JSON.stringify(both).slice(0, 400));
  const old = await pickSet([cur - 1, cur - 2]);
  check("summary tiles: comparing finished vintages only: averages, no note", old.tiles.every((t) => t.rows.length === 2 && kindOk(t, cur - 2)) && !old.note, JSON.stringify(old).slice(0, 300));
  await pickSet([cur]);
  // Ask Mars: open the confirmation as the clear button does (engine chatWireConfirm: bar.hidden = false), at desktop and phone width.
  const confirmAt = async (w, h) => {
    await page.setViewportSize({ width: w, height: h }); await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(1000);
    await page.evaluate(() => { document.querySelector("#chatConfirm").hidden = false; });
    const r = await page.evaluate(() => {
      const box = (e) => { if (!e || !e.getClientRects().length || getComputedStyle(e).visibility === "hidden") return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
      const hit = (a, b) => a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
      const bar = document.querySelector("#chatConfirm"), parts = [bar.querySelector("span"), ...bar.querySelectorAll("button")];
      const covers = [document.querySelector("#chatModelRow"), document.querySelector("#chatNew")].map(box);
      const overlap = parts.some((p) => covers.some((c) => hit(box(p), c)));
      // Each part is what the browser hits at its centre (nothing on top), and the text is not clipped.
      const onTop = parts.every((p) => { const b = p.getBoundingClientRect(), e = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2); return e === p || p.contains(e); });
      const text = parts[0].textContent, clipped = parts[0].scrollWidth > parts[0].clientWidth + 1 || box(parts[0]).r > bar.getBoundingClientRect().right + 1;
      const sel = document.querySelector("#chatModelSelect"), sb = sel?.getBoundingClientRect();
      const modelUsable = !sel || !sel.getClientRects().length || (!sel.disabled && document.elementFromPoint(sb.left + sb.width / 2, sb.top + sb.height / 2) === sel);
      return { overlap, onTop, clipped, text, modelUsable, modelShown: !!box(document.querySelector("#chatModelRow")) };
    });
    await page.screenshot({ path: join(OUT, `ask-mars-clear-confirm-${w}.png`) });
    await page.click('#chatConfirm [data-confirm="no"]'); // CANCEL cancels (engine behaviour)
    r.cancelled = await page.evaluate(() => document.querySelector("#chatConfirm").hidden);
    return r;
  };
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const r = await confirmAt(w, h);
    check(`Ask Mars clear confirmation at ${w}px: text, CLEAR and CANCEL fully visible, never under MODEL or NEW CONVERSATION; CANCEL still cancels`, !r.overlap && r.onTop && !r.clipped && r.text === "Clear this conversation?" && r.modelUsable && r.cancelled, JSON.stringify(r));
  }
  await page.setViewportSize({ width: 1440, height: 900 }); await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(800);
  }
  if (RUN("7")) {
  // Item 7: no info icons on the season stages; one line for the current stage.
  const st7 = await page.evaluate(() => ({ icons: document.querySelectorAll(".season-cycle .amb-info").length, note: document.querySelector(".amb-stage-note")?.textContent || "" }));
  check("7 season timeline: no stage icons; the current stage's one-line explanation stays", st7.icons === 0 && st7.note.length > 20, JSON.stringify(st7).slice(0, 160));
  }
  if (RUN("8")) {
  // Item 8: soil moisture (2027, the vintage with on-site probes): one chart per depth, the three blocks as lines, one shared scale.
  await page.selectOption("#metric", "soilmoist");
  await page.waitForFunction(() => document.querySelectorAll("#climate-chart .amb-depth").length > 0, null, { timeout: 30000 }).catch(() => {});
  const soil = await page.evaluate(() => { const plots = [...document.querySelectorAll("#climate-chart .amb-depth")]; return { depths: plots.map((p) => p.querySelector(".amb-depth-label")?.textContent), lines: plots.map((p) => new Set([...p.querySelectorAll("polyline")].map((l) => l.dataset.series)).size), scales: new Set(plots.map((p) => [...p.querySelectorAll("text")].filter((t) => t.getAttribute("text-anchor") === "end" && +t.getAttribute("x") === 40).map((t) => t.textContent).join("|"))).size, unit: document.querySelector("#climate-chart .comparison-caption")?.textContent }; });
  await page.locator("#climate-signals").screenshot({ path: join(OUT, "soil-dashboard-1440.png") });
  check("8 soil by depth: one chart per depth, three blocks each, shared %VWC scale", soil.depths.length >= 2 && soil.lines.every((n) => n >= 1 && n <= 3) && soil.lines.some((n) => n === 3) && soil.scales === 1 && /%VWC/.test(soil.unit), JSON.stringify(soil));
  // Item 10: two vintages selected: the atlas preview keeps its size and its camera zoom.
  await page.locator("#atlas-preview").scrollIntoViewIfNeeded(); await page.waitForTimeout(3000);
  const camOf = async () => { const f = page.frames().find((x) => /preview=1/.test(x.url())); return f ? f.evaluate(() => window.__atlasCamera?.() ?? null) : null; };
  const at1 = { size: await page.evaluate(() => { const f = document.querySelector("#atlas-preview"); return [f.clientWidth, f.clientHeight]; }), cam: await camOf() };
  await page.evaluate(() => window.scrollTo(0, 0)); await page.click("#vintage-picker summary"); await page.check('#vintage-picker input[value="2026"]'); await page.evaluate(() => { document.querySelector("#vintage-picker").open = false; }); await settle(); await page.waitForTimeout(2000);
  await page.locator("#atlas-preview").scrollIntoViewIfNeeded(); await page.waitForTimeout(1000);
  await page.locator("#atlas-preview").screenshot({ path: join(OUT, "atlas-two-vintages-1440.png") });
  const at2 = { size: await page.evaluate(() => { const f = document.querySelector("#atlas-preview"); return [f.clientWidth, f.clientHeight]; }), cam: await camOf(), vintages: await page.evaluate(() => state.vineyard.vintages.length) };
  check("10 two vintages selected: atlas preview size and camera zoom unchanged", at2.vintages === 2 && at1.cam && at2.cam && at1.cam.zoom === at2.cam.zoom && at1.size.join() === at2.size.join(), JSON.stringify({ at1, at2 }));
  // Item 8 (comparing): two vintages show the estate line per vintage, not depths.
  const cmp = await page.evaluate(() => ({ depthCharts: document.querySelectorAll("#climate-chart .amb-depth").length, legend: document.querySelector("#climate-chart .vintage-legend")?.textContent }));
  check("8 comparing vintages: soil stays one estate line per vintage", cmp.depthCharts === 0 && /2026/.test(cmp.legend) && /2027/.test(cmp.legend), JSON.stringify(cmp));
  await page.click("#vintage-picker summary"); await page.uncheck('#vintage-picker input[value="2026"]'); await page.evaluate(() => { document.querySelector("#vintage-picker").open = false; }); await settle();
  await page.selectOption("#metric", "airtemp"); await page.waitForTimeout(800);
  }
  if (RUN("5")) {
  // Item 5: Ask Mars start, before any message: MARS eyebrow, title, 2x2 suggestion cards, no ARCHIVE label.
  await page.click("[data-p3-tab='chat']"); await page.waitForTimeout(1200);
  const s5 = await page.evaluate(() => { const a = document.querySelector("#amb-chat-start"), g = a?.querySelector(".chat-suggestions"); return { shown: a && !a.hidden && a.offsetHeight > 0, eyebrow: a?.querySelector(".speaker")?.textContent.trim(), title: a?.querySelector("h2")?.textContent.trim(), cards: g?.querySelectorAll("button").length, cols: g ? getComputedStyle(g).gridTemplateColumns.split(" ").length : 0, arrows: [...(g?.querySelectorAll("button span") || [])].every((x) => x.textContent === "↗"), texts: [...(g?.querySelectorAll("button") || [])].map((b) => b.dataset.suggest), archive: /ARCHIVE/.test(document.querySelector("#amb-chat-page")?.innerText || ""), logMsgs: document.querySelectorAll("#chatlog .msg").length }; });
  await page.screenshot({ path: join(OUT, "ask-mars-start-1440.png") });
  check("5 Ask Mars start: MARS eyebrow, 'Ask Mars', four suggestions in a 2x2 grid (the approved start questions), no greeting, no ARCHIVE", s5.shown && s5.eyebrow === "MARS" && s5.title === "Ask Mars" && s5.cards === 4 && s5.cols === 2 && s5.arrows && s5.texts.join("|") === "Summarize the vineyard blocks|How much rain has fallen this vintage?|Explain the soil moisture reading|What does the winery show?" && !s5.archive && s5.logMsgs === 0, JSON.stringify(s5));
  }
  if (RUN("6")) {
  // Item 6: Winery cellar conditions: a calm "coming soon" state, no numbers, no badge.
  await page.click("[data-p3-tab='winery']"); await page.waitForTimeout(800);
  await page.click('[data-winery-tab="environment"]').catch(() => {}); await page.waitForTimeout(500);
  const s6 = await page.evaluate(() => { const c = document.querySelector("#winery-content"); return { text: c?.innerText.replace(/\s+/g, " ").trim(), badge: /NO DATA SOURCE/.test(c?.innerText || ""), digits: /\d/.test(c?.innerText || "") }; });
  await page.locator("#winery-content").screenshot({ path: join(OUT, "cellar-1440.png") }).catch(() => {});
  check("6 Cellar conditions: 'coming soon', no numbers or data-source badge", /Cellar conditions/i.test(s6.text) && /coming soon/i.test(s6.text) && !s6.badge && !s6.digits, JSON.stringify(s6));
  await page.click("[data-p3-tab='vineyard']"); await page.waitForTimeout(800);
  }
  if (RUN("trip")) {
  // Page round trip: no data requests, nothing re-rendered (mounted pages).
  await page.click("[data-p3-tab='winery']"); await settle(); await page.click("[data-p3-tab='vineyard']"); await settle();
  const before = await page.evaluate(() => { performance.setResourceTimingBufferSize(100000); performance.clearResourceTimings(); return { log: (window.__tabRenderLog || []).length, chart: document.querySelector("#climate-chart svg") }; });
  await page.evaluate(async () => { await Promise.all(Object.values(typeof tabRenders !== "undefined" ? tabRenders : {})); });
  await page.waitForTimeout(1500);
  await page.evaluate(() => { window.__chartNode = document.querySelector("#climate-chart svg"); window.__logLen = (window.__tabRenderLog || []).length; performance.clearResourceTimings(); });
  for (const t of ["winery", "chat", "vineyard", "winery", "vineyard"]) { await page.click(`[data-p3-tab='${t}']`); await page.waitForTimeout(700); }
  await page.waitForTimeout(1500);
  const trip = await page.evaluate(() => ({ requests: performance.getEntriesByType("resource").filter((e) => /supabase\.co\/(rest|functions)/.test(e.name)).length, rendered: (window.__tabRenderLog || []).slice(window.__logLen).filter((d) => d.rendered).length, log: (window.__tabRenderLog || []).slice(window.__logLen).map((d) => `${d.tab}:${d.rendered ? d.why : "cached"}`), sameChart: document.querySelector("#climate-chart svg") === window.__chartNode }));
  check("Vineyard → Winery → Ask Mars → Vineyard → Winery → Vineyard: no data requests, no re-render", trip.requests === 0 && trip.rendered === 0 && trip.sameChart, JSON.stringify(trip));
  }
  if (RUN("A5")) {
  // A5: changing vintage updates in place; the page does not jump. (Open the picker first: the
  // click itself scrolls the picker into view; then scroll and change the vintage.)
  await page.evaluate(() => window.scrollTo(0, 0)); await page.click("#vintage-picker summary"); await page.evaluate(() => window.scrollTo(0, 120)); await page.waitForTimeout(300);
  const y0 = await page.evaluate(() => scrollY);
  await page.evaluate(() => { window.__ys = []; window.__ysOn = true; addEventListener("scroll", () => window.__ysOn && window.__ys.push(scrollY)); });
  await page.evaluate(() => { document.querySelector('#vintage-picker input[value="2026"]').click(); document.querySelector('#vintage-picker input[value="2027"]').click(); });
  await page.waitForTimeout(6000);
  const jump = await page.evaluate(() => { window.__ysOn = false; document.querySelector("#vintage-picker").open = false; return { y: scrollY, moves: window.__ys.length }; });
  check("A5 vintage change keeps the scroll position (no jump)", Math.abs(jump.y - y0) < 4 && jump.moves === 0, JSON.stringify({ y0, ...jump }));
  await page.click("#vintage-picker summary"); await page.check('#vintage-picker input[value="2027"]'); await page.uncheck('#vintage-picker input[value="2026"]'); await page.evaluate(() => { document.querySelector("#vintage-picker").open = false; }); await page.waitForTimeout(4000);
  await page.evaluate(() => window.scrollTo(0, 0));
  }
  if (RUN("9")) {
  // B7 + item 9: EXPAND, classic's layout, every chart with its own range and period controls on the
  // same state as the dashboard, the vintage picker; no requests on open except the soil-by-depth and
  // wind-direction series; a chart returns to the dashboard with its reading selected.
  // Reading requests made while EXPAND opens (metric from the RPC body); soil-by-depth and wind direction are allowed.
  const xreq = []; const onReq = (r) => { if (!/\/rpc\/(series_bucketed|latest_reading)/.test(r.url())) return; let m = ""; try { m = JSON.stringify(JSON.parse(r.postData() || "{}")); } catch {} if (!/soil_moisture_\d+in|wind_dir|"p_metric":"wind_speed"/.test(m)) xreq.push(r.url().split("/rpc/")[1] + " " + m.slice(0, 80)); };
  page.on("request", onReq);
  await page.click("[data-expand]"); await page.waitForTimeout(2500);
  page.off("request", onReq);
  const ex = await page.evaluate(() => ({ shown: !document.querySelector(".amb-expand").hidden, cards: document.querySelectorAll(".amb-x-card").length, sections: [...document.querySelectorAll(".amb-x-title")].map((h) => h.textContent), spans: [...document.querySelectorAll(".amb-x-card")].map((c) => c.dataset.span).join(""), controls: document.querySelectorAll(".amb-x-card [data-x-period]").length, picker: !!document.querySelector(".amb-expand .vintage-control details"), info: document.querySelectorAll(".amb-x-card .amb-info").length, requests: 0 }));
  await page.screenshot({ path: join(OUT, "expand-1440.png") });
  await page.locator('.amb-x-card[data-x="soilmoist"]').screenshot({ path: join(OUT, "soil-expand-1440.png") }).catch(() => {});
  // Change 5D → 1D on air temperature inside EXPAND, then one period back: the dashboard must agree.
  const r0 = await page.evaluate(() => state.range.airtemp || "5D");
  const pick = r0 === "1D" ? "5D" : "1D";
  await page.click(`.amb-x-card[data-x="airtemp"] [data-x-period="${pick}"]`); await settle(); await page.waitForTimeout(1200);
  const w0 = await page.evaluate(() => document.querySelector('.amb-x-card[data-x="airtemp"] .amb-window')?.textContent);
  await page.click('.amb-x-card[data-x="airtemp"] [data-x-shift="-1"]'); await settle(); await page.waitForTimeout(1200);
  ex.after = await page.evaluate(() => ({ range: state.range.airtemp, sd: state.scrollDays.airtemp || 0, pressed: document.querySelector('.amb-x-card[data-x="airtemp"] [aria-pressed="true"]')?.dataset.xPeriod, window: document.querySelector('.amb-x-card[data-x="airtemp"] .amb-window')?.textContent }));
  ex.w0 = w0;
  await page.click('.amb-x-card[data-x="airtemp"] [data-x-pick]'); await page.waitForTimeout(1200);
  ex.picked = await page.evaluate(() => ({ reading: document.querySelector("#metric")?.value, page: window.__amberView.page(), overlay: !document.querySelector(".amb-expand").hidden, pressed: document.querySelector('.chart-controls [aria-pressed="true"]')?.dataset.period, window: document.querySelector(".chart-controls .amb-window")?.textContent }));
  check("9 EXPAND: 11 charts in classic's two sections, own range/period controls, picker, info; no extra requests on open", ex.shown && ex.cards === 11 && ex.sections.join() === "CLIMATE,SOIL & WATER" && ex.controls === 44 && ex.picker && ex.info >= 10 && ex.requests === 0 && xreq.length === 0, JSON.stringify({ ...ex, extraRequests: xreq.slice(0, 3), after: undefined, picked: undefined }));
  check("9 EXPAND range and period change the same state as the dashboard; back with the reading selected", ex.after.range === pick && ex.after.pressed === pick && ex.after.sd > 0 && ex.after.window !== ex.w0 && ex.picked.reading === "airtemp" && ex.picked.page === "vineyard" && !ex.picked.overlay && ex.picked.pressed === pick && ex.picked.window === ex.after.window, JSON.stringify({ after: ex.after, w0: ex.w0, picked: ex.picked }));
  await page.click('.chart-controls [data-shift="latest"]').catch(() => {}); await page.click(`.chart-controls [data-period="${r0}"]`).catch(() => {}); await settle();
  }
  if (RUN("B6")) {
  // B6: Explain opens the side panel on the dashboard and sends once; one conversation with Ask Mars.
  const asked = await page.evaluate(() => chatMsgs.filter((m) => m.who === "u").length);
  await page.click("[data-explain]");
  await page.waitForFunction((n) => chatMsgs.filter((m) => m.who === "u").length > n, asked, { timeout: 10000 });
  await page.waitForTimeout(4000);
  const side = await page.evaluate(() => ({ page: window.__amberView.page(), open: document.querySelector("#cw-win")?.classList.contains("open"), w: Math.round(document.querySelector("#cw-win").getBoundingClientRect().width), sent: chatMsgs.filter((m) => m.who === "u").length, log: document.querySelector("#cw-win .cw-log"), }));
  const follow = await page.evaluate(() => { const l = document.querySelector("#cw-win .cw-log"); return l.scrollHeight <= l.clientHeight + 2 || l.scrollHeight - l.scrollTop - l.clientHeight < 40; });
  await page.screenshot({ path: join(OUT, "side-panel-1440.png") });
  check("B6 Explain opens the side panel on the dashboard and sends its question once; log follows the answer", side.page === "vineyard" && side.open && side.sent === asked + 1 && follow, JSON.stringify({ ...side, log: undefined, follow }));
  if (await page.evaluate(() => !!chatBusy)) { await page.click("#cw-win .amb-cw-stop"); await page.waitForFunction(() => !chatBusy, null, { timeout: 10000 }); }
  const n1 = await page.evaluate(() => document.querySelectorAll("#cw-win .cw-log .msg").length);
  await page.click("[data-p3-tab='winery']"); await page.waitForTimeout(600); await page.click("[data-p3-tab='vineyard']"); await page.waitForTimeout(600);
  await page.click('#cw-win [data-cw="min"]'); await page.waitForTimeout(400); await page.evaluate(() => cwOpenWin({ focus: false })); await page.waitForTimeout(400);
  const kept = await page.evaluate(() => ({ open: document.querySelector("#cw-win").classList.contains("open"), msgs: document.querySelectorAll("#cw-win .cw-log .msg").length }));
  await page.click("[data-p3-tab='chat']"); await page.waitForTimeout(800);
  const shared = await page.evaluate(() => ({ panelHidden: getComputedStyle(document.querySelector("#cw-win")).display === "none", pageMsgs: document.querySelectorAll("#chatlog .msg").length }));
  check("B6 panel stays across tabs, close/reopen keeps the thread, Ask Mars shows the same conversation", kept.open && kept.msgs === n1 && n1 >= 2 && shared.panelHidden && shared.pageMsgs >= n1, JSON.stringify({ n1, kept, shared }));
  // A3: no intro article; suggestions hidden once there is a message; the page log is the scroller.
  const a3 = await page.evaluate(() => ({ intro: !document.querySelector("#amb-chat-start").hidden, suggest: getComputedStyle(document.querySelector("#amb-chat-start")).display, scroller: getComputedStyle(document.querySelector("#chatlog")).overflowY, atBottom: (() => { const l = document.querySelector("#chatlog"); return l.scrollHeight - l.scrollTop - l.clientHeight < 40; })() }));
  check("A3 Ask Mars: no intro message, suggestions hidden with a conversation, log scrolls and sits at the newest answer", !a3.intro && a3.suggest === "none" && a3.scroller === "auto" && a3.atBottom, JSON.stringify(a3));
  }
  if (RUN("A4")) {
  // A4: the atlas keeps its camera across hide/show, and the expanded atlas fills the viewport.
  await page.click("[data-p3-tab='vineyard']"); await page.waitForTimeout(600);
  // A4: the zoom-out came from the atlas frame collapsing to 0×0 while hidden (the atlas then
  // re-fits its camera). The frames must keep their size while hidden; the preview orbits slowly
  // by design, so pixels are not compared.
  const fsize = (sel) => page.evaluate((s) => { const f = document.querySelector(s); return f ? [f.clientWidth, f.clientHeight] : null; }, sel);
  await page.locator("#atlas-preview").scrollIntoViewIfNeeded(); await page.waitForTimeout(3000);
  await page.locator("#atlas-preview").screenshot({ path: join(OUT, "atlas-inline-1440.png") });
  const i1 = await fsize("#atlas-preview");
  await page.click("[data-p3-tab='winery']"); await page.waitForTimeout(800); const iHidden = await fsize("#atlas-preview");
  await page.click("[data-p3-tab='vineyard']"); await page.waitForTimeout(1500); const i2 = await fsize("#atlas-preview");
  await page.evaluate(() => { location.hash = "atlas"; }); await page.waitForTimeout(5000);
  await page.locator("#estate-atlas").screenshot({ path: join(OUT, "atlas-expanded-1440.png") });
  const size = await page.evaluate(() => { const f = document.querySelector("#estate-atlas").getBoundingClientRect(); return { w: Math.round(f.width), h: Math.round(f.height), vw: innerWidth, vh: innerHeight }; });
  const f1 = await fsize("#estate-atlas");
  await page.click("[data-p3-tab='winery']"); await page.waitForTimeout(800); const fHidden = await fsize("#estate-atlas");
  const same = (a, b) => a && b && a[0] > 0 && a[1] > 0 && a[0] === b[0] && a[1] === b[1];
  check("A4 atlas frames keep their size while hidden (no camera re-fit); expanded atlas fills the viewport", same(i1, iHidden) && same(i1, i2) && same(f1, fHidden) && size.h > size.vh * 0.8 && size.w > size.vw * 0.6, JSON.stringify({ i1, iHidden, i2, f1, fHidden, ...size }));
  await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(500);
  }
  // ---- 2026-11-21 polish: cellar text, EXPAND soil text and back button, Ask Mars column, font step, atlas panel ----
  if (RUN("polish")) {
    await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(800);
    // P1 Cellar text, exact sentence (the same for every role).
    await page.click("[data-p3-tab='winery']"); await page.waitForTimeout(800);
    await page.click('[data-winery-tab="environment"]').catch(() => {}); await page.waitForTimeout(500);
    const cellar = await page.evaluate(() => document.querySelector("#winery-content .amb-coming p")?.textContent.trim());
    check("P1 Cellar: 'Cellar temperature and humidity monitoring are coming soon.'", cellar === "Cellar temperature and humidity monitoring are coming soon.", cellar);
    await page.click("[data-p3-tab='vineyard']"); await page.waitForTimeout(800);
    // P2 EXPAND: every chart's text at the same on-screen size, soil depths included, from the first paint on.
    // (Before: until the per-depth series arrived, soil drew a column-width chart stretched across the card, text about 3x.)
    const xText = () => page.evaluate(() => {
      const eff = (t) => { const svg = t.closest("svg"); return +(parseFloat(getComputedStyle(t).fontSize) * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width).toFixed(1); };
      const per = {}; for (const c of document.querySelectorAll(".amb-x-card")) { const fs = (sel) => [...new Set([...c.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => e.closest("svg") ? eff(e) : parseFloat(getComputedStyle(e).fontSize)))].join("/");
        per[c.dataset.x] = { axis: fs("svg.vintage-chart text"), legend: fs(".vintage-legend > span"), value: fs(".vintage-card-values > div > b"), /* the headline value, not the wind compass's FROM text */ label: fs(".vintage-card-values > div > span") }; }
      return per; });
    await page.click("[data-expand]"); await page.waitForTimeout(250);
    const xFirst = await xText(); await settle(); await page.waitForTimeout(2500);
    const xNow = await xText();
    const uniform = (per, k) => new Set(Object.values(per).map((v) => v[k]).filter(Boolean)).size === 1;
    // No value rows above EXPAND charts since 2026-11-24 (owner): value/label must be empty on every card.
    const noRows = Object.values(xNow).every((v) => !v.value && !v.label);
    check("P2 EXPAND soil moisture: axis/tick and legend sizes equal every other chart (first paint and loaded); no value rows on any card", ["axis", "legend"].every((k) => uniform(xNow, k)) && uniform(xFirst, "axis") && noRows, JSON.stringify({ now: xNow, firstAxis: Object.fromEntries(Object.entries(xFirst).map(([k, v]) => [k, v.axis])) }));
    // P3 the back button on the vintage box's row: same top, bottom (so baseline) and the content's right edge.
    const bt = await page.evaluate(() => { const r = (e) => e.getBoundingClientRect(), x = document.querySelector(".amb-expand"), b = r(x.querySelector("[data-close-expand]")), s = r(x.querySelector(".amb-x-picker summary")), h = r(x.querySelector(".page-heading")), c = r(x.querySelector(".amb-x-grid"));
      return { top: +(b.top - s.top).toFixed(1), bottom: +(b.bottom - s.bottom).toFixed(1), right: +(b.right - h.right).toFixed(1), gridRight: +(b.right - c.right).toFixed(1), cls: x.querySelector("[data-close-expand]").className }; });
    await page.screenshot({ path: join(OUT, "expand-top-right-1440.png"), clip: { x: 720, y: 0, width: 720, height: 260 } });
    await page.locator('.amb-x-card[data-x="soilmoist"]').screenshot({ path: join(OUT, "expand-soil-1440.png") }).catch(() => {});
    check("P3 EXPAND '← DASHBOARD' on the vintage box's row, right edge = content edge, atlas back-button style", Math.abs(bt.top) <= 1 && Math.abs(bt.bottom) <= 1 && Math.abs(bt.right) <= 1 && Math.abs(bt.gridRight) <= 1 && /back-dashboard/.test(bt.cls), JSON.stringify(bt));
    await page.click("[data-close-expand]"); await page.waitForTimeout(500);
    // P6 font step applied (+1px): sizes on screen.
    const fsz = await page.evaluate(() => { const f = (s) => { const e = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length); return e ? +parseFloat(getComputedStyle(e).fontSize).toFixed(2) : null; };
      return { body: parseFloat(getComputedStyle(document.documentElement).fontSize), axis: f("#climate-chart svg.vintage-chart text"), legend: f("#climate-chart .vintage-legend > span"), tileLabel: f("#climate-signals .metric-row > div > span"), tileYear: f("#climate-signals .vintage-card-values span"), tileUnit: f("#climate-signals .metric-row small"), tileValue: f("#climate-signals .vintage-card-values b"), stage: f(".season-cycle li span"), month: f(".season-cycle li small"), stageNote: f(".amb-stage-note"), section: f(".section-header h2"), title: f(".season-identity h2") }; });
    const want = { body: 13, axis: 11, legend: 11, tileLabel: 10, tileYear: 10, tileUnit: 10, stage: 12.33, month: 9.33, stageNote: 12, section: 10 };
    check("P6 font step: small text +1px (body 13, axis 11, legend 11); label step: tile label 10, stage 12.33, month 9.33 (capped at the 10px section headers); units, values, headings unchanged", Object.entries(want).every(([k, v]) => fsz[k] === v) && fsz.tileValue > 30 && fsz.title === 34, JSON.stringify(fsz));
    // P7 expanded atlas: details panel wider, every feature's text fits (no clipping or inner scroll), in the viewport.
    await page.evaluate(() => { location.hash = "atlas"; }); await page.waitForTimeout(5000);
    const af = page.frames().find((f) => /\/amber\/atlas\//.test(f.url()) && !/preview=1/.test(f.url()));
    const ap = af ? await af.evaluate(async () => { const d = document.querySelector(".atlas-inspector"); d.open = true; const sel = document.querySelector("#feature"), bad = [], sizes = {};
      for (const o of [...sel.options]) { sel.value = o.value; sel.dispatchEvent(new Event("change")); await new Promise((r) => setTimeout(r, 200));
        const a = d.querySelector("aside"), b = d.getBoundingClientRect(); const out = [...a.querySelectorAll("*")].some((e) => e.getClientRects().length && !e.closest(".sr-only") && e.getBoundingClientRect().right > b.right + 0.5);
        if (a.scrollHeight > a.clientHeight + 1 || b.bottom > innerHeight || out) bad.push(`${o.value}: ${a.scrollHeight}/${a.clientHeight} bottom ${Math.round(b.bottom)}/${innerHeight}${out ? " x-overflow" : ""}`); }
      // Sizes on a block (the last feature in the menu has no facts list).
      sel.value = [...sel.options].find((o) => o.value === "mrs3") ? "mrs3" : sel.options[1].value; sel.dispatchEvent(new Event("change")); await new Promise((r) => setTimeout(r, 300));
      const f = (s) => { const e = document.querySelector(s); return e ? parseFloat(getComputedStyle(e).fontSize) : null; };
      Object.assign(sizes, { width: Math.round(d.getBoundingClientRect().width), dt: f(".facts dt"), dd: f(".facts dd"), note: f("#feature-info p"), title: f("#feature-info h1"), control: f(".view-presets button") });
      return { bad, sizes }; }) : null;
    await page.waitForTimeout(600); await page.screenshot({ path: join(OUT, "atlas-expanded-panel-1440.png") });
    check("P7 expanded atlas: details panel 340px, text +1px (labels 9, values 11, note 11, title 23, controls 10), every feature fits without clipping", ap && !ap.bad.length && ap.sizes.width === 340 && ap.sizes.dt === 9 && ap.sizes.dd === 11 && ap.sizes.note === 11 && ap.sizes.title === 23 && ap.sizes.control === 10, JSON.stringify(ap));
    // P4 Ask Mars: one centred column (the mockup's 1100px message column) at 1440 and 390: start, suggestions, log, input bar, footer.
    const col = async (w, h) => { await page.setViewportSize({ width: w, height: h }); await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(1200);
      const m = await page.evaluate(() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(), main = r("#main-content"), st = r("#amb-chat-start"), sg = r("#amb-suggestions"), log = r("#chatlog"), form = document.querySelector("#chat-form");
        const fl = [...form.children].filter((e) => e.getClientRects().length && !e.classList.contains("sr-only")), first = fl[0].getBoundingClientRect(), last = fl[fl.length - 1].getBoundingClientRect(), foot = document.querySelector("#amb-chat-page .chat-foot"), fp = parseFloat(getComputedStyle(foot).paddingLeft);
        return { mainL: main.left, mainW: main.width, colL: st.left - main.left, colR: main.right - st.right, colW: st.width, sugL: sg.left - st.left, logC: (log.left + log.right) / 2 - (main.left + main.right) / 2, inL: first.left - st.left, inR: st.right - last.right, footL: foot.getBoundingClientRect().left + fp - st.left, pageH: r("#amb-chat-page").height, mainH: main.height }; });
      await page.screenshot({ path: join(OUT, `ask-mars-${w}.png`) }); return m; };
    const c1440 = await col(1440, 900), c390 = await col(390, 844);
    await page.setViewportSize({ width: 1440, height: 900 }); await page.waitForTimeout(500);
    const ok = (c, colW) => Math.abs(c.colL - c.colR) <= 1 && Math.abs(c.colW - colW) <= 1 && Math.abs(c.sugL) <= 1 && Math.abs(c.logC) <= 1 && Math.abs(c.inL) <= 1 && Math.abs(c.inR) <= 1 && Math.abs(c.footL) <= 1 && Math.abs(c.pageH - c.mainH) <= 1;
    check("P4 Ask Mars column centred in main, 1100px at 1440 (main 1268), main - 40px at 390; header, suggestions, log, input bar and footer in it", ok(c1440, Math.min(1100, c1440.mainW - 2 * Math.min(90, Math.max(24, 0.05 * 1440)))) && ok(c390, c390.mainW - 40), JSON.stringify({ c1440, c390 }));
    await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(800);
  }
  if (RUN("um")) {
  // User management screen (the operator is not an admin, so the data is RLS-limited; the screen must open, list a result, and stay).
  await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(500);
  const um = await page.evaluate(async () => {
    const errs = []; const onErr = (e) => errs.push(String(e.message || e)); window.addEventListener("error", onErr);
    try { showQueueOnly(); switchQueueTab("pending"); await loadApprovalQueue(); switchQueueTab("accounts"); await new Promise((r) => setTimeout(r, 2500)); switchQueueTab("keys"); await new Promise((r) => setTimeout(r, 2500)); } catch (e) { errs.push(String(e.message || e)); }
    window.removeEventListener("error", onErr);
    return { errs, pending: document.querySelector("#queue-list").textContent.trim().slice(0, 80), accounts: document.querySelector("#accounts-list").textContent.trim().slice(0, 80), keys: document.querySelector("#keys-table").textContent.trim().slice(0, 80) };
  });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(OUT, "user-management.png") });
  const umOn = await page.evaluate(() => document.querySelector("#queue-view").classList.contains("on") && getComputedStyle(document.querySelector("#queue-view")).position === "fixed");
  check("User management opens, each sub-tab loads its list, and stays on screen", !um.errs.length && umOn && um.pending && um.accounts, JSON.stringify(um).slice(0, 260));
  await page.click("#queue-close"); await page.waitForTimeout(800);
  check("Back from User management returns to the dashboard", await page.isVisible(".telemetry-section"));
  }
  if (RUN("stop")) {
  // Stop a streaming answer
  await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(500);
  await page.fill("#chatin", "Summarize soil moisture across all blocks over the last 30 days, block by block, with the main changes.");
  await page.click("#send");
  await page.waitForFunction(() => typeof chatBusy !== "undefined" && chatBusy && !document.querySelector("#amb-stop").hidden, null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(OUT, "chat-streaming-stop.png") });
  await page.click("#amb-stop");
  await page.waitForFunction(() => !chatBusy, null, { timeout: 10000 });
  const after = await page.evaluate(() => ({ send: !document.querySelector("#send").hidden, stop: !document.querySelector("#amb-stop").hidden, last: chatMsgs[chatMsgs.length - 1]?.state, text: document.querySelector("#chatlog .msg:last-child")?.innerText.slice(0, 200) }));
  await page.screenshot({ path: join(OUT, "chat-stopped.png") });
  check("Stop aborts the stream and SEND returns", after.send && !after.stop && ["partial", "error"].includes(after.last), JSON.stringify(after).slice(0, 220));
  }
  if (RUN("signout")) {
  // Sign out
  await page.goto(BASE + "/amber/#vineyard"); await page.waitForSelector(".telemetry-section", { timeout: 30000 });
  await page.click(".account-trigger"); await page.click("[data-account='signout']");
  // As in classic: sign-out (sb.auth.signOut) returns to the sign-in screen.
  await page.waitForSelector("#auth-view.on #auth-email", { state: "visible", timeout: 15000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, "signed-out.png") });
  const leftovers = await page.evaluate(() => ({ app: document.querySelector("#app").innerHTML.length, chat: document.querySelector("#chatlog").innerHTML.length, engine: document.querySelector("#body-vineyard").innerHTML.length, shell: document.querySelector(".wrap").style.display }));
  check("sign-out returns to sign-in and clears the dashboard and chat", leftovers.app === 0 && leftovers.chat === 0 && leftovers.engine === 0 && leftovers.shell === "none", JSON.stringify(leftovers));
  // Expired session: revoke the refresh token, expire the access token, reload.
  await page.evaluate(async (h) => sb.auth.verifyOtp({ token_hash: h, type: "magiclink" }), await tokenHash("operator"));
  await page.waitForSelector(".telemetry-section", { timeout: 30000 });
  await page.evaluate(async () => {
    const { data: { session } } = await sb.auth.getSession();
    await fetch(SUPABASE_URL + "/auth/v1/logout?scope=global", { method: "POST", headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + session.access_token } });
    const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x));
    const s = JSON.parse(localStorage.getItem(k)); s.expires_at = Math.floor(Date.now() / 1000) - 60; localStorage.setItem(k, JSON.stringify(s));
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const expired = await page.waitForSelector("#auth-email", { state: "visible", timeout: 30000 }).then(() => true).catch(() => false);
  await page.screenshot({ path: join(OUT, "expired-session.png") });
  check("expired session lands on the sign-in screen, no dashboard", expired && (await page.evaluate(() => document.querySelector(".wrap").style.display === "none")));
  }
  check("operator: no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
}
// ---- customer: the pre-go gate (before go) or Amber for customers (after go) ------------------
if (RUN("gate")) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage();
  await signIn(page, "customer");
  const gateOn = await page.evaluate(() => window.AMBER_REQUIRE_OPERATOR === true);
  if (gateOn) {
    await page.waitForURL((u) => !u.pathname.startsWith("/amber"), { timeout: 30000 }).catch(() => {});
    const where = new URL(page.url()).pathname;
    const amberRendered = await page.evaluate(() => document.documentElement.dataset.ui === "amber");
    check("customer at /amber/ is sent to classic before Amber renders (pre-go gate)", where === "/" && !amberRendered, where);
  } else {
    const shown = await page.waitForSelector(".telemetry-section", { timeout: 60000 }).then(() => true).catch(() => false);
    const where = new URL(page.url()).pathname;
    check("customer (gate off, after go): stays on Amber and sees the dashboard", shown && await page.evaluate(() => !!window.__amberContract), where);
  }
  await ctx.close();
}
// ---- chart axis labels (scripts/amber-chart-labels.mjs) ------------------------------------
function labelCheck(who, vp, rows) {
  const bad = rows.filter((x) => x.problem);
  writeFileSync(join(OUT, `labels-${who}-${vp}.json`), JSON.stringify(rows, null, 1));
  check(`axis labels (${who}, ${vp}): ${rows.length} charts, none overlapping or repeated`, !bad.length, bad.slice(0, 8).map((b) => `${b.case} ${b.where}: ${b.problem}`).join(" | "));
}
// Phone: the current vintage, the previous one, and the two compared (every reading and range, EXPAND, Atlas).
async function phoneLabels(who) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage();
  await signIn(page, who);
  await page.waitForSelector(".telemetry-section", { timeout: 60000 });
  await page.waitForFunction(() => window.__amberView?.selectVintages, null, { timeout: 30000 });
  labelCheck(who, "phone", await labelSweep(page, { sels: (vs, cur) => [[cur], [cur - 1], [cur - 1, cur]], log: (l) => console.log(`      ${who.padEnd(12)} phone ${l}`) }));
  await ctx.close();
}
// ---- several vintages selected, some without data (all three user types) -----------------
if (ONLY?.includes("multivintage")) {
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await signIn(page, who);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.waitForFunction(() => window.__amberView?.selectVintages, null, { timeout: 30000 });
    const { truth, results: r } = await multiVintageCheck(page, { log: (l) => console.log(`      ${who.padEnd(12)} ${l}`) });
    const bad = r.filter((x) => x.problem);
    check(`multi-vintage panels (${who}): ${r.length} panel x selection cases vs database`, !bad.length, bad.length ? bad.slice(0, 8).map((b) => `${b.sel.join("+")} ${b.panel}: ${b.problem}`).join(" | ") : `vintages ${truth.vintages.join(",")}; labour data ${truth.real.labhours.join(",")}; wind data ${truth.real.wind.join(",")}`);
    // 1Y: every month bucket equals its window's aggregate (current, previous, both).
    const yb = await yearBucketCheck(page, { log: (l) => console.log(`      ${who.padEnd(12)} ${l}`) });
    const ybad = yb.results.filter((x) => x.problem);
    check(`1Y buckets equal their window aggregate (${who}): ${yb.results.length} reading x selection cases`, !ybad.length, ybad.slice(0, 6).map((b) => `${b.sel.join("+")} ${b.panel}: ${b.problem}`).join(" | "));
    // Axis labels: no overlap, no repeated neighbours, on every chart (desktop here; phone below).
    labelCheck(who, "desktop", await labelSweep(page, { log: (l) => console.log(`      ${who.padEnd(12)} ${l}`) }));
    check(`multi-vintage panels (${who}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
    await phoneLabels(who);
  }
}
// labels: only the axis-label sweep (also part of multivintage), desktop and phone, e.g. against production for a before/after.
if (ONLY?.includes("labels")) {
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage();
    await signIn(page, who);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.waitForFunction(() => window.__amberView?.selectVintages, null, { timeout: 30000 });
    labelCheck(who, "desktop", await labelSweep(page, { log: (l) => console.log(`      ${who.padEnd(12)} ${l}`) }));
    await ctx.close();
    await phoneLabels(who);
  }
}
// yearbuckets: only the 1Y bucket check (also part of multivintage), e.g. against production for a before/after.
if (ONLY?.includes("yearbuckets")) {
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage();
    await signIn(page, who);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.waitForFunction(() => window.__amberView?.selectVintages, null, { timeout: 30000 });
    const yb = await yearBucketCheck(page, { log: (l) => console.log(`      ${who.padEnd(12)} ${l}`) });
    const ybad = yb.results.filter((x) => x.problem);
    check(`1Y buckets equal their window aggregate (${who}): ${yb.results.length} reading x selection cases`, !ybad.length, ybad.slice(0, 6).map((b) => `${b.sel.join("+")} ${b.panel}: ${b.problem}`).join(" | "));
    await ctx.close();
  }
}
if (ONLY?.includes("soillive")) {
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) {
    for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }]) {
      const ctx = await browser.newContext({ viewport: vp }), page = await ctx.newPage(), errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await signIn(page, who);
      await page.waitForSelector(".telemetry-section", { timeout: 60000 });
      await page.waitForFunction(() => window.__amberView?.selectVintages, null, { timeout: 30000 });
      for (const visit of ["fresh", "returning"]) {
        if (visit === "returning") { // the same browser comes back: HTTP cache warm, session and saved reading kept
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForSelector(".telemetry-section", { timeout: 60000 });
          await page.waitForFunction(() => window.__amberView?.selectVintages, null, { timeout: 30000 });
        }
        const tag = `${vp.name} ${visit}`;
        const { truth, results: r } = await soilLiveCheck(page, { tag, log: (l) => console.log(`      ${who.padEnd(12)} ${l}`) });
        const bad = r.filter((x) => x.problem);
        check(`live ${truth.current} soil moisture drawn (${who}, ${tag}): ${r.length} place x range x selection cases`, !bad.length, bad.length ? bad.slice(0, 6).map((b) => `${b.sel.join("+")} ${b.panel}: ${b.problem}`).join(" | ") : `probe blocks ${truth.probeBlocks.join(",") || "none"} of ${truth.scope.join(",")}`);
      }
      check(`live soil moisture (${who}, ${vp.name}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
      await ctx.close();
    }
  }
}
// ---- wind direction compass (all three user types, three widths) ------------------------------
if (ONLY?.includes("wind")) {
  for (const who of arg("wind-users", "operator,customer,customer-b2").split(",")) {
    for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }, { width: 2560, height: 1440, name: "2560" }]) {
      const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 2 }), page = await ctx.newPage(), errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await signIn(page, who);
      await page.waitForSelector(".telemetry-section", { timeout: 60000 });
      await page.waitForFunction(() => window.__amberView?.windState, null, { timeout: 30000 });
      const { truth, results: r } = await windCheck(page, { tips: vp.name === "desktop", log: (l) => console.log(`      ${who.padEnd(12)} ${vp.name.padEnd(7)} ${l}`) });
      const bad = r.filter((x) => x.problem);
      check(`wind compass (${who}, ${vp.name}): ${r.length} selection x range cases vs database`, !bad.length, bad.length ? bad.slice(0, 6).map((b) => `${b.sel.join("+")} ${b.panel}: ${b.problem}`).join(" | ") : `real wind vintages ${truth.real.join(",") || "none"}`);
      await page.evaluate(() => { location.hash = "vineyard"; document.querySelector("#metric").value = "wind"; document.querySelector("#metric").dispatchEvent(new Event("change")); });
      await page.waitForTimeout(1500);
      await page.locator("#climate-signals").screenshot({ path: join(OUT, `wind-${who}-${vp.name}.png`) });
      check(`wind compass (${who}, ${vp.name}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
      await ctx.close();
    }
  }
}
// ---- Powdery Mildew Index (all three user types; docs/POWDERY-MILDEW-INDEX.md) -----------------------
// The headline and end marker equal the database's latest PMI for this user (30D, 1Y; current and
// previous vintage), "Starts about ... (estimated)" before the season, every user reads the rows; the
// PMI reading drawn on the dashboard and in EXPAND with no page error, a screenshot of each.
if (ONLY?.includes("pmi")) {
  for (const who of arg("pmi-users", "operator,customer,customer-b2").split(",")) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await signIn(page, who);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.waitForFunction(() => window.__amberView?.endMarkers, null, { timeout: 30000 });
    const r = await pmiCheck(page);
    check(`PMI headline = database (${who}): ${r.cases.length} vintage x range cases`, !r.problems.length, r.problems.slice(0, 6).join(" | ") || r.cases.map((c) => `${c.v} ${c.k}: ${c.db ?? "–"}`).join(", "));
    check(`PMI rows readable (${who})`, Object.values(r.rows).every((n) => n > 0), JSON.stringify(r.rows));
    await page.evaluate(() => { location.hash = "vineyard"; const m = document.querySelector("#metric"); m.value = "pmi"; m.dispatchEvent(new Event("change")); });
    await page.waitForTimeout(1500);
    const shown = await page.evaluate(() => ({ info: document.querySelector("#climate-signals .amb-info")?.dataset.info ?? "", text: document.querySelector("#climate-chart")?.innerText ?? "" }));
    check(`PMI reading shows its hover text and no source/coverage text (${who})`, /estimates/.test(shown.info) && /minimum/.test(shown.info) && !/estimated \(not recorded\)|Starts about/.test(shown.text), shown.text.slice(0, 160));
    await page.locator("#climate-signals").screenshot({ path: join(OUT, `pmi-${who}.png`) });
    check(`PMI (${who}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
}
// ---- winery sub-tabs: the same list for every role; customers see no operator-only content ----------
// thumbs: the Ask Mars rating buttons have a visible size and icon (page and side panel, desktop and
// phone); as the operator, one real answer is rated and its chat_events row is read back.
// startuplines: every startup line is real or decorative (classified), and the log reaches the bottom.
// Winery (owner, 2026-11-22): every role sees the same page. Structure = which of these parts each tab shows.
const WINERY_PARTS = [".winery-snapshot", ".winery-nav", ".cellar-totals", ".vessel-legend", ".winery-toolbar", "#winery-search", "#winery-filter", "#winery-type", "[data-vessel-view]", "#winery-results", "[data-vessel]", ".harvest-summary", "#harvest-vintage-picker", ".winery-table", ".winery-footnote", ".environment-instrument", ".harvest-empty"];
async function ready(who, vp = { width: 1440, height: 900 }, fresh = false) {
  const ctx = await browser.newContext({ viewport: vp }), page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signIn(page, who, fresh);
  return { ctx, page, errors };
}
if (ONLY?.includes("winery")) {
  const got = {};
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) {
    const { ctx, page, errors } = await ready(who);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.evaluate(() => { location.hash = "winery"; }); await page.waitForTimeout(3000);
    const w = await page.evaluate(async (parts) => {
      const tabs = [...document.querySelectorAll("[data-winery-tab]")].map((t) => t.textContent.replace(/^\d+/, "").trim()), per = {};
      for (const t of document.querySelectorAll("[data-winery-tab]")) {
        t.click(); await new Promise((r) => setTimeout(r, 1500));
        const page = document.querySelector(".winery-page"), c = document.querySelector("#winery-content");
        per[t.dataset.wineryTab] = { parts: parts.filter((sel) => page.querySelector(sel)), soon: /coming soon/i.test(c.innerText) && t.dataset.wineryTab !== "environment",
          writes: [...page.querySelectorAll("button, a, input, select")].map((x) => (x.textContent + " " + (x.getAttribute("aria-label") || "")).trim()).filter((x) => /\b(edit|delete|remove|save|archive|update|add vessel|new receipt)\b/i.test(x)),
          year: document.querySelector('#harvest-vintage-picker input[name="harvest-vintage"]:checked')?.value || null, empty: !!c.querySelector(".harvest-empty") };
      }
      // Harvest rows this account can read for the selected year (RLS), to tell a data difference from a layout one.
      const y = Number(per.harvest?.year) || null;
      const { count } = y ? await sb.from("harvest_receipts_current").select("*", { count: "exact", head: true }).eq("vintage", y) : { count: null };
      return { tabs, per, harvestRows: count };
    }, WINERY_PARTS);
    got[who] = w;
    check(`winery (${who}): sub-tabs ${w.tabs.join(", ")}; no "coming soon" on Cellar or Harvest; no write controls`, w.tabs.length === 3 && !Object.values(w.per).some((x) => x.soon || x.writes.length), JSON.stringify(Object.fromEntries(Object.entries(w.per).map(([k, v]) => [k, { soon: v.soon, writes: v.writes }]))));
    check(`winery (${who}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
  const op = got.operator;
  if (op) for (const [who, w] of Object.entries(got)) if (who !== "operator") {
    check(`winery: ${who} sees the operator's sub-tabs`, w.tabs.join("|") === op.tabs.join("|"), `${w.tabs} vs ${op.tabs}`);
    for (const tab of ["cellar", "environment"]) check(`winery: ${who} ${tab} has the operator's structure`, w.per[tab].parts.join() === op.per[tab].parts.join(), `${w.per[tab].parts} vs ${op.per[tab].parts}`);
    const same = w.per.harvest.parts.join() === op.per.harvest.parts.join(), emptyYear = w.per.harvest.empty && w.harvestRows === 0;
    check(`winery: ${who} harvest has the operator's structure (or its account has no receipts that year)`, same || emptyYear, `${w.per.harvest.parts} vs ${op.per.harvest.parts}; rows ${w.harvestRows}`);
  }
}
if (ONLY?.includes("harvestpicker")) {
  const users = arg("mv-users", "operator,customer,customer-b2").split(",");
  const vps = [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }, { width: 2560, height: 1440, name: "2560" }];
  for (const who of users) for (const vp of vps) {
    const { ctx, page, errors } = await ready(who, vp);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.evaluate(() => { location.hash = "winery"; }); await page.waitForTimeout(2000);
    await page.evaluate(() => document.querySelector('[data-winery-tab="harvest"]').click());
    await page.waitForSelector("#harvest-vintage-picker", { timeout: 20000 }); await page.waitForTimeout(2500);
    const tag = `${who}, ${vp.name}`;
    const st = () => page.evaluate(() => {
      const p = document.querySelector("#harvest-vintage-picker"), s = p?.querySelector("summary"), a = document.activeElement;
      const name = (s?.getAttribute("aria-labelledby") || "").split(" ").map((id) => document.getElementById(id)?.textContent.trim()).join(" ");
      return { open: !!p?.open, focus: a === s ? "summary" : a?.name === "harvest-vintage" ? "radio:" + a.value : a?.tagName, checked: p?.querySelector("input:checked")?.value,
        heading: document.querySelector(".harvest-header h2")?.textContent, name, ring: s && a === s ? getComputedStyle(s).outlineStyle + " " + getComputedStyle(s).outlineWidth : null };
    });
    const base = await page.evaluate(() => {
      const h = document.querySelector(".harvest-header"), p = document.querySelector("#harvest-vintage-picker"), s = p.querySelector("summary").getBoundingClientRect();
      return { selects: h.querySelectorAll("select").length, control: !!p.closest(".vintage-control"), summaryH: Math.round(s.height), summaryW: Math.round(s.width), within: s.left >= 0 && s.right <= innerWidth };
    });
    check(`harvest picker (${tag}): the vintage control, no OS select; summary ${base.summaryW}x${base.summaryH}px (>= 44 high), inside the viewport`, base.selects === 0 && base.control && base.summaryH >= 44 && base.within, JSON.stringify(base));
    // keyboard: Tab focus ring, Enter opens on the chosen vintage, ArrowDown chooses the next, Enter closes to the summary
    await page.evaluate(() => document.querySelector('[data-winery-tab="harvest"]').focus());
    let focusedSummary = false; for (let i = 0; i < 8 && !focusedSummary; i++) { await page.keyboard.press("Tab"); focusedSummary = (await st()).focus === "summary"; }
    const s0 = await st();
    await page.keyboard.press("Enter"); await page.waitForTimeout(150);
    const s1 = await st();
    await page.keyboard.press("ArrowDown"); await page.waitForTimeout(1500);
    const s2 = await st();
    await page.keyboard.press("Enter"); await page.waitForTimeout(200);
    const s3 = await st();
    check(`harvest picker (${tag}): Tab reaches it with a focus ring; Enter opens on the chosen vintage; ArrowDown shows the next vintage, list kept open; Enter closes back to the summary`,
      focusedSummary && /solid 2px/.test(s0.ring || "") && /^VINTAGE \d{4}/.test(s0.name) && s1.open && s1.focus === "radio:" + s0.checked && s2.open && s2.checked !== s0.checked && s2.focus === "radio:" + s2.checked && s2.heading === "Harvest / " + s2.checked && !s3.open && s3.focus === "summary",
      JSON.stringify({ s0, s1, s2, s3 }));
    // Escape closes to the summary; Tab out of the open list closes it
    await page.keyboard.press("Enter"); await page.waitForTimeout(150); const e1 = await st();
    await page.keyboard.press("Escape"); await page.waitForTimeout(150); const e2 = await st();
    await page.keyboard.press("Enter"); await page.waitForTimeout(150);
    await page.keyboard.press("Tab"); await page.waitForTimeout(150); await page.keyboard.press("Tab"); await page.waitForTimeout(200); const e3 = await st();
    check(`harvest picker (${tag}): Escape closes back to the summary; Tab out of the list closes it`, e1.open && !e2.open && e2.focus === "summary" && !e3.open && e3.focus !== "summary" && !String(e3.focus).startsWith("radio"), JSON.stringify({ e1, e2, e3 }));
    // choose 2022 with the pointer; rows and screen-reader names in the open list
    await page.click("#harvest-vintage-picker summary"); await page.waitForTimeout(200);
    const list = await page.evaluate(() => [...document.querySelectorAll('#harvest-vintage-picker fieldset label')].map((l) => { const r = l.getBoundingClientRect(); return { h: Math.round(r.height), in: r.left >= 0 && r.right <= innerWidth + 0.5, name: l.querySelector("input").getAttribute("aria-label") }; }));
    await page.click('#harvest-vintage-picker label:has(input[value="2022"])'); await page.waitForTimeout(2500);
    const picked = await st();
    await page.click("#harvest-vintage-picker summary"); await page.waitForTimeout(300);
    await page.screenshot({ path: join(OUT, `harvest-picker-open-${who}-${vp.name}.png`) });
    const shot = await page.evaluate(() => { const f = document.querySelector("#harvest-vintage-picker fieldset").getBoundingClientRect(); const top = document.elementFromPoint(f.left + f.width / 2, f.top + 30); return { visible: f.height > 0 && f.right <= innerWidth + 0.5 && f.left >= 0, onTop: !!top?.closest("#harvest-vintage-picker") }; });
    check(`harvest picker (${tag}): every vintage row >= 44px, inside the viewport, named "Harvest vintage <year>"; a tap chooses 2022 and closes the list to the summary; open list drawn on top (screenshot harvest-picker-open-${who}-${vp.name}.png)`,
      list.length >= 5 && list.every((l) => l.h >= 44 && l.in && /^Harvest vintage \d{4}/.test(l.name)) && picked.checked === "2022" && !picked.open && picked.focus === "summary" && shot.visible && shot.onTop, JSON.stringify({ list, picked, shot }));
    await page.keyboard.press("Escape"); await page.waitForTimeout(200);
    const r22 = await page.evaluate(() => ({ heading: document.querySelector(".harvest-header h2")?.textContent, total: document.querySelector(".harvest-summary strong")?.textContent, sub: document.querySelector(".harvest-summary p")?.textContent,
      items: [...document.querySelectorAll(".harvest-summary li")].map((li) => li.textContent), register: [...document.querySelectorAll(".winery-table tbody tr")].map((tr) => [...tr.cells].map((c) => c.textContent).join(" | ")), foot: document.querySelector(".winery-footnote")?.textContent }));
    writeFileSync(join(OUT, `harvest-2022-${who}-${vp.name}.json`), JSON.stringify(r22, null, 1));
    const dbRows = await page.evaluate(async () => (await sb.from("harvest_receipts_current").select("block_id,weight_tons").eq("vintage", 2022)).data || []);
    const mine = dbRows.filter((r) => r.block_id), want = mine.reduce((s, r) => s + +r.weight_tons, 0).toFixed(3);
    check(`harvest 2022 (${tag}): total ${r22.total} = the rows this account can read (${want}), one line per weigh tag, sources named`, r22.heading === "Harvest / 2022" && (r22.total || "").startsWith(want) && r22.register.length === mine.length && /Joseph Cellars crush invoice/.test(r22.foot || "") === mine.some((r) => r.block_id !== "B1"), JSON.stringify(r22));
    check(`harvest picker (${tag}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
}
if (ONLY?.includes("thumbs")) {
  const measure = (page, where) => page.evaluate((where) => {
    const host = where === "page" ? document.querySelector("#chatlog") : document.querySelector("#cw-win .cw-log");
    if (!host) return { missing: where };
    const d = document.createElement("div"); d.className = "msg a amb-check-fb"; d.innerHTML = chatFeedbackHtml({ who: "a", state: "done", turn: 0 }); host.append(d);
    const r = [...d.querySelectorAll('.fb-b[data-act="up"], .fb-b[data-act="down"]')].map((b) => { const br = b.getBoundingClientRect(), sr = b.querySelector("svg")?.getBoundingClientRect(), cs = getComputedStyle(b), ps = b.querySelector("path") && getComputedStyle(b.querySelector("svg")); return { label: b.getAttribute("aria-label"), w: br.width, h: br.height, sw: sr?.width ?? 0, sh: sr?.height ?? 0, color: cs.color, bg: getComputedStyle(document.body).backgroundColor, stroke: ps?.stroke }; });
    d.remove(); return { r };
  }, where);
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }]) {
    const { ctx, page, errors } = await ready(who, vp);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    const results = [];
    await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(1500);
    results.push(["page", await measure(page, "page")]);
    await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(800);
    await page.evaluate(() => cwOpenWin({ focus: false })); await page.waitForTimeout(800);
    results.push(["side panel", await measure(page, "panel")]);
    const ok = results.every(([, m]) => m.r && m.r.length === 2 && m.r.every((b) => b.w >= 24 && b.h >= 24 && b.sw >= 10 && b.sh >= 10 && b.label && b.color !== b.bg));
    check(`thumbs (${who}, ${vp.name}): both rating buttons have a visible size, icon and label, on the page and in the side panel`, ok, JSON.stringify(results));
    check(`thumbs (${who}, ${vp.name}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
  // One real rating, as the operator: ask, wait for the answer, click thumbs up, read chat_events back.
  if (arg("thumbs-write", "1") === "1") {
    const { ctx, page } = await ready("operator");
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(1500);
    const since = new Date().toISOString();
    // The page's own send path (app.js askNow): the draft, then SEND.
    await page.evaluate(() => { chatDraft = "How much rain has fallen this vintage?"; chatSyncAllInputs(); document.querySelector("#send").click(); });
    const up = await page.waitForSelector('#chatlog .fb-b[data-act="up"]', { timeout: 120000 }).catch(() => null);
    let row = null;
    if (up) {
      await up.click(); await page.waitForTimeout(2500);
      // Read back as the operator (chat_events_operator_read); service_role has no SELECT on chat_events by design.
      row = await page.evaluate(async (since) => { const uid = (await sb.auth.getUser()).data.user.id; const { data, error } = await sb.from("chat_events").select("event,surface,turn_index,created_at").eq("user_id", uid).eq("event", "thumb_up").gte("created_at", since); return error ? { error: error.message } : data[0] ?? null; }, since);
      if (row?.error) row = null;
    }
    const pressed = up ? await page.evaluate(() => document.querySelector('#chatlog .fb-b[data-act="up"]')?.getAttribute("aria-pressed")) : null;
    check("thumbs (operator): clicking thumbs up on a real answer records chat_events thumb_up and shows it selected", !!row && pressed === "true", JSON.stringify({ answer: !!up, row, pressed }));
    await ctx.close();
  }
}
if (ONLY?.includes("startuplines")) {
  for (const [who, vp] of [["operator", { width: 1440, height: 900 }], ["customer", { width: 390, height: 844 }], ["customer-b2", { width: 2560, height: 1440 }]]) {
    const { ctx, page } = await ready(who, vp, true);
    await page.waitForSelector(".amb-startup-overlay", { timeout: 30000 });
    await page.waitForSelector('.amb-startup-overlay[data-ready="true"]', { timeout: 20000 });
    const st = await page.evaluate(() => { const log = document.querySelector("[data-boot-log]"), lines = [...log.querySelectorAll(".computer-logline")], last = lines.at(-1).getBoundingClientRect(); const ids = PANELS.filter((p) => p.tab === "vineyard").map((p) => p.id).filter((id) => window.__amberView.model.panels[id]); return { lines: lines.map((l) => ({ t: Number(l.dataset.t), cls: [...l.classList].find((c) => c !== "computer-logline"), kind: l.dataset.kind, text: l.lastChild.textContent })), gap: log.getBoundingClientRect().bottom - last.bottom, lineH: last.height, loadingAtReady: ids.filter((id) => window.__amberView.model.panels[id].status === "rendering") }; });
    const bad = st.lines.filter((l) => !startupLineOk(l)), rhythm = startupRhythm(st.lines);
    const tag = `${who}, ${vp.width}x${vp.height}`;
    check(`startup lines (${tag}): ${st.lines.length} lines, each real or decorative, none fabricated`, !bad.length, bad.slice(0, 4).map((l) => `${l.kind}: ${l.text}`).join(" | "));
    check(`startup lines (${tag}): the mockup's per-line rhythm (5 stages, 57 lines, burst cadence)`, !rhythm.length, rhythm.slice(0, 5).join(" | ") || `${st.lines.length} lines over ${st.lines.at(-1).t} ms`);
    check(`startup lines (${tag}): the closing line comes after the dashboard has loaded`, st.lines.at(-1).cls === "ready" && !st.loadingAtReady.length, JSON.stringify(st.loadingAtReady));
    check(`startup lines (${tag}): the last line reaches the bottom of the screen`, st.gap <= 2 * st.lineH, `gap ${Math.round(st.gap)} px`);
    await ctx.close();
  }
  // Reduced motion: every line at once.
  { const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" }), page = await ctx.newPage();
    await signIn(page, "operator", true);
    await page.waitForSelector(".amb-startup-overlay .computer-logline", { timeout: 30000 });
    const t = await page.evaluate(() => [...document.querySelectorAll(".amb-startup-overlay .computer-logline:not(.ready)")].map((l) => Number(l.dataset.t)));
    check("startup lines (reduced motion): every line at once", t.length >= 57 && Math.max(...t) - Math.min(...t) <= 50, `${t.length} lines within ${Math.max(...t) - Math.min(...t)} ms`);
    await ctx.close(); }
}
// dropdowns: every select's arrow is inset from the right edge at least as far as the Climate Signals
// Reading dropdown's (#metric). A native arrow (appearance not none) counts as no inset. The vintage
// pickers (details/summary with a ▾) are measured on screen. Every page, every user, desktop and phone.
const measureDropdowns = (frame, where) => frame.evaluate((where) => {
  const out = [];
  for (const s of document.querySelectorAll("select")) {
    const cs = getComputedStyle(s), pos = cs.backgroundPositionX, img = /url\(/.test(cs.backgroundImage) && cs.appearance === "none";
    const m = pos.match(/right\s+([\d.]+)px/) || pos.match(/calc\(100% - ([\d.]+)px\)/);
    out.push({ where, id: s.id || s.className || s.name || "select", inset: img && m ? Number(m[1]) : 0, native: cs.appearance !== "none", visible: !!s.getClientRects().length });
  }
  for (const sum of document.querySelectorAll("details > summary")) {
    const arrow = [...sum.querySelectorAll("span")].find((x) => x.textContent.trim() === "▾"); if (!arrow || !sum.getClientRects().length) continue;
    out.push({ where, id: (sum.parentElement.id || "picker") + " summary", inset: Math.round(sum.getBoundingClientRect().right - arrow.getBoundingClientRect().right), visible: true });
  }
  return out;
}, where);
if (ONLY?.includes("dropdowns")) {
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }]) {
    const { ctx, page, errors } = await ready(who, vp);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 }); await page.waitForTimeout(1500);
    const all = [...await measureDropdowns(page, "vineyard")];
    const ref = all.find((x) => x.id === "metric")?.inset ?? 12;
    await page.evaluate(() => document.querySelector("[data-expand]")?.click()); await page.waitForTimeout(1500);
    all.push(...await measureDropdowns(page, "expand"));
    await page.evaluate(() => document.querySelector("[data-close-expand]")?.click()); await page.waitForTimeout(400);
    await page.evaluate(() => { location.hash = "winery"; }); await page.waitForTimeout(2500);
    for (const tab of ["cellar", "harvest", "environment"]) { await page.evaluate((t) => document.querySelector(`[data-winery-tab="${t}"]`)?.click(), tab); await page.waitForTimeout(1500); all.push(...await measureDropdowns(page, `winery ${tab}`)); }
    await page.evaluate(() => { location.hash = "chat"; }); await page.waitForTimeout(1500);
    all.push(...await measureDropdowns(page, "chat"));
    // The full-page Atlas (its own document and stylesheets).
    const atlas = await ctx.newPage(); await atlas.goto(BASE + "/amber/atlas/index.html", { waitUntil: "domcontentloaded" }); await atlas.waitForTimeout(2500);
    all.push(...await measureDropdowns(atlas, "atlas"));
    const seen = new Map(); for (const d of all) seen.set(`${d.where}:${d.id}`, d);
    const list = [...seen.values()], bad = list.filter((d) => d.inset < ref);
    writeFileSync(join(OUT, `dropdowns-${who}-${vp.name}.json`), JSON.stringify(list, null, 1));
    check(`dropdowns (${who}, ${vp.name}): ${list.length} dropdowns, every arrow inset >= the Reading dropdown's ${ref}px`, list.length > 3 && !bad.length, bad.slice(0, 6).map((d) => `${d.where} ${d.id}: ${d.inset}px${d.native ? " (native arrow)" : ""}`).join(" | ") || [...new Set(list.map((d) => d.id))].join(", "));
    check(`dropdowns (${who}, ${vp.name}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
}
// consent: Terms/Privacy pages are public; the sign-up box is unchecked with the exact label and holds the
// button until ticked; Google sign-in says the step comes; the acceptance step for an account without
// consent (the step is driven with consent_status answering "not accepted", since every test account
// is seeded; the server side is scripts/verify-winery-consent-rls.mjs), and decline signs out.
if (ONLY?.includes("consent")) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage();
  for (const [path, title] of [["/terms", "Mars Telemetry Terms of Use"], ["/privacy", "Mars Telemetry Privacy Policy"]]) {
    const r = await page.goto(BASE + path + (BASE.includes("127.0.0.1") ? "/" : ""), { waitUntil: "domcontentloaded" });
    const h1 = await page.textContent("h1").catch(() => null);
    check(`consent: ${path} is public (200, no sign-in) and shows "${title}"`, r?.status() === 200 && h1 === title, `${r?.status()} ${h1}`);
  }
  await page.goto(BASE + "/amber/", { waitUntil: "domcontentloaded" }); await page.waitForSelector("#auth-email", { state: "visible", timeout: 30000 });
  // No caption under the Google / Mailing list buttons (Operator B's QA notes 2026-11-23, item 9); the consent step after
  // a Google sign-in is unchanged (checked below and by P3 frontend.amber.consent).
  const signin = await page.evaluate(() => ({ caption: !!document.querySelector("#amb-google-note") || /Continuing with Google/.test(document.body.innerText), links: [...document.querySelectorAll(".amb-legal-links a")].map((a) => a.getAttribute("href")) }));
  check("consent: the sign-in screen links both documents and has no caption under the sign-in buttons", !signin.caption && signin.links.join() === "/terms,/privacy", JSON.stringify(signin));
  await page.click("#amb-create"); await page.waitForTimeout(300);
  const before = await page.evaluate(() => { const b = document.querySelector("#auth-consent"), l = b.closest("label"), r = (e) => e.getBoundingClientRect(); return { visible: !!b.getClientRects().length, checked: b.checked, label: l.innerText.trim(), newTab: [...l.querySelectorAll("a")].every((a) => a.target === "_blank"), disabled: document.querySelector("#auth-submit").disabled, order: r(document.querySelector("#amb-pw2")).bottom <= r(l).top && r(l).bottom <= r(document.querySelector("#auth-submit")).top }; });
  await page.check("#auth-consent"); await page.waitForTimeout(100);
  const ticked = await page.evaluate(() => document.querySelector("#auth-submit").disabled);
  await page.uncheck("#auth-consent"); await page.waitForTimeout(100);
  const unticked = await page.evaluate(() => document.querySelector("#auth-submit").disabled);
  check("consent: sign-up box unchecked by default, exact label, links in a new tab, below Confirm password and above Create account; button disabled until ticked",
    before.visible && !before.checked && before.label === "I agree to the Terms of Use and the Privacy Policy." && before.newTab && before.order && before.disabled && !ticked && unticked, JSON.stringify({ ...before, ticked, unticked }));
  // Signed out, the form takes the current versions from /legal/current.json (anon holds no table
  // privilege; migration 20261128120000) and sends them in the sign-up metadata. The sign-up request is
  // answered here with an error, so no account is created; the server-side match against
  // public.legal_documents is scripts/verify-winery-consent-rls.mjs and tests/legal-consent-sql.test.mjs.
  {
    const file = JSON.parse(readFileSync(new URL("../web/legal/current.json", import.meta.url), "utf8"));
    const served = await (await ctx.request.get(BASE + "/legal/current.json")).json().catch(() => null);
    let sent = null; const tableReads = [];
    page.on("request", (q) => { if (/\/rest\/v1\/legal_documents/.test(q.url())) tableReads.push(q.url()); });
    await page.route("**/auth/v1/signup**", (r) => { sent = r.request().postDataJSON(); return r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: 400, error_code: "test_only", msg: "browser check: not created" }) }); });
    await page.fill("#auth-first-name", "Consent"); await page.fill("#auth-last-name", "Check");
    await page.fill("#auth-email", "consent-check@example.invalid");
    await page.fill("#auth-password", "Consent-check-0nly!"); await page.fill("#auth-password2", "Consent-check-0nly!");
    await page.check("#auth-consent"); await page.click("#auth-submit");
    for (let i = 0; i < 50 && !sent; i++) await page.waitForTimeout(100);
    await page.unroute("**/auth/v1/signup**");
    const want = Object.fromEntries(file.flatMap((d) => [[`consent_${d.document}_version`, d.version], [`consent_${d.document}_sha256`, d.sha256]]));
    const got = Object.fromEntries(Object.entries(sent?.data || {}).filter(([k]) => k.startsWith("consent_")));
    check("consent: signed out, sign-up sends the current versions and hashes from /legal/current.json (served file = repo file), with no legal_documents table read",
      JSON.stringify(served) === JSON.stringify(file) && JSON.stringify(got) === JSON.stringify(want) && tableReads.length === 0, JSON.stringify({ served: !!served, got, tableReads }));
  }
  await ctx.close();
  // Form spacing (owner, 2026-11-22): the submit button never touches what is above it, and the gaps above
  // and below the consent block match the form's field gap (Email input bottom -> Password label top).
  for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }]) {
    const c4 = await browser.newContext({ viewport: vp }), p4 = await c4.newPage();
    await p4.goto(BASE + "/amber/", { waitUntil: "domcontentloaded" }); await p4.waitForSelector("#auth-email", { state: "visible", timeout: 30000 });
    const gaps = async (mode) => p4.evaluate((mode) => {
      const r = (q) => document.querySelector(q)?.getBoundingClientRect(), field = (q) => document.querySelector(q)?.closest(".access-field")?.getBoundingClientRect();
      const ref = Math.round(field("#auth-password").top - r("#auth-email").bottom);
      if (mode === "signup") return { ref, confirmToConsent: Math.round(r("#amb-consent").top - r("#auth-password2").bottom), consentToButton: Math.round(r("#auth-submit").top - r("#amb-consent").bottom) };
      if (mode === "signin") return { ref, inputToButton: Math.round(r("#auth-submit").top - r("#auth-password").bottom) };
      return { ref, inputToButton: Math.round(r("#amb-reset-form .access-submit").top - r("#amb-reset-email").bottom) };
    }, mode);
    const signin = await gaps("signin");
    await p4.click("#amb-create"); await p4.waitForTimeout(300);
    const signup = await gaps("signup");
    await p4.click("#amb-access-back"); await p4.waitForTimeout(200); await p4.click("#amb-forgot"); await p4.waitForTimeout(300);
    const reset = { ...(await gaps("reset")), ref: signin.ref };
    const ok = signup.confirmToConsent >= signup.ref - 1 && signup.consentToButton >= signup.ref - 1 && signin.inputToButton >= signin.ref && reset.inputToButton >= signin.ref;
    check(`consent: form spacing (${vp.name}): Confirm password -> consent -> Create account each at least the field gap; sign-in and reset buttons clear of the input above`, ok, JSON.stringify({ signup, signin, reset }));
    await c4.close();
  }
  // The acceptance step, driven at the network (consent_status / record_consent answered by the test,
  // since every test account is already seeded): (a) sign in -> step -> Continue -> dashboard;
  // (b) a reload with a session (the auth client's initial-session path) -> step -> Decline -> signed out;
  // (c) consent_status failing -> fail closed with Retry -> Retry once it answers -> dashboard.
  const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
  const consentRoutes = async (pg, state) => {
    await pg.route("**/rest/v1/rpc/consent_status", (r) => r.fulfill(state.mode === "error" ? json({ message: "simulated failure", code: "XX000" }, 500) : json({ current: state.mode === "accepted", previously: false, documents: [{ document: "privacy", version: "2026-11-22", accepted: false }, { document: "terms", version: "2026-11-22", accepted: false }] })));
    await pg.route("**/rest/v1/rpc/record_consent", (r) => { state.recorded = (state.recorded || 0) + 1; state.mode = "accepted"; return r.fulfill(json({ ok: true, method: "reacceptance", current: true })); });
  };
  const fireSignIn = async (pg, who) => { const h = await tokenHash(who); await pg.evaluate((h) => { sb.auth.verifyOtp({ token_hash: h, type: "magiclink" }); }, h); }; // not awaited: sign-in waits for the step
  { const c2 = await browser.newContext({ viewport: { width: 390, height: 844 } }), p2 = await c2.newPage(), state = { mode: "none" };
    await consentRoutes(p2, state);
    await p2.goto(BASE + "/amber/", { waitUntil: "domcontentloaded" }); await p2.waitForSelector("#auth-email", { state: "visible", timeout: 30000 });
    await fireSignIn(p2, "customer");
    const step = await p2.waitForSelector(".amb-consent-step:not(.amb-consent-retry)", { timeout: 30000 }).then(() => true).catch(() => false);
    const st = step ? await p2.evaluate(() => ({ unchecked: !document.querySelector("#amb-gate-consent").checked, label: document.querySelector(".amb-consent-step .amb-consent-box").innerText.trim(), disabled: document.querySelector("#amb-gate-accept").disabled, dashboard: !!document.querySelector(".telemetry-section"), panels: Object.keys(window.__amberView?.model?.panels || {}).length })) : null;
    check("consent: an account without consent gets the full-screen step first (unchecked, exact label, Continue disabled, no dashboard, no data)", step && st.unchecked && st.label === "I agree to the Terms of Use and the Privacy Policy." && st.disabled && !st.dashboard && st.panels === 0, JSON.stringify(st));
    if (step) { await p2.check("#amb-gate-consent"); await p2.click("#amb-gate-accept"); }
    const opened = await p2.waitForSelector(".telemetry-section", { timeout: 60000 }).then(() => true).catch(() => false);
    check("consent: Continue records acceptance (record_consent called) and the dashboard opens", opened && state.recorded === 1, JSON.stringify({ opened, recorded: state.recorded }));
    // (b) the reload path, then Decline.
    state.mode = "none";
    await p2.reload({ waitUntil: "domcontentloaded" });
    const step2 = await p2.waitForSelector(".amb-consent-step:not(.amb-consent-retry)", { timeout: 30000 }).then(() => true).catch(() => false);
    if (step2) await p2.click("#amb-gate-decline");
    const out = step2 && await p2.waitForSelector("#auth-email", { state: "visible", timeout: 20000 }).then(() => true).catch(() => false);
    const noSession = await p2.evaluate(async () => !(await sb.auth.getSession()).data.session).catch(() => false);
    check("consent: after a reload the step shows again, and declining signs the account out", step2 && out && noSession, JSON.stringify({ step2, out, noSession }));
    await c2.close(); }
  { const c3 = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p3 = await c3.newPage(), state = { mode: "error" };
    await consentRoutes(p3, state);
    await p3.goto(BASE + "/amber/", { waitUntil: "domcontentloaded" }); await p3.waitForSelector("#auth-email", { state: "visible", timeout: 30000 });
    await fireSignIn(p3, "customer");
    const shown = await p3.waitForSelector(".amb-consent-retry", { timeout: 30000 }).then(() => true).catch(() => false);
    await p3.waitForTimeout(3000);
    const st = await p3.evaluate(() => ({ msg: document.querySelector("#amb-retry-msg")?.innerText || null, retry: !!document.querySelector("#amb-gate-retry"), dashboard: !!document.querySelector(".telemetry-section"), panels: Object.keys(window.__amberView?.model?.panels || {}).length }));
    check("consent: when the acceptance state can't be read, a full-screen \"couldn't check, please retry\" with Retry; no dashboard, no data", shown && /couldn.t check/i.test(st.msg || "") && st.retry && !st.dashboard && st.panels === 0, JSON.stringify(st));
    await p3.click("#amb-gate-retry"); await p3.waitForTimeout(800);
    const still = await p3.evaluate(() => ({ retry: !!document.querySelector(".amb-consent-retry"), dashboard: !!document.querySelector(".telemetry-section") }));
    state.mode = "accepted"; await p3.click("#amb-gate-retry");
    const back = await p3.waitForSelector(".telemetry-section", { timeout: 60000 }).then(() => true).catch(() => false);
    check("consent: Retry stays closed while it still fails, and continues once the state can be read", still.retry && !still.dashboard && back, JSON.stringify({ still, back }));
    await c3.close(); }
}
// feedback: "Send feedback" sits below Profile and its dialog works (counter, cap, empty-send error),
// desktop and phone, for every user type. Nothing is sent (the one real send is a documented manual test).
if (ONLY?.includes("feedback")) {
  for (const who of arg("mv-users", "operator,customer,customer-b2").split(",")) for (const vp of [{ width: 1440, height: 900, name: "desktop" }, { width: 390, height: 844, name: "phone" }]) {
    const { ctx, page, errors } = await ready(who, vp);
    await page.waitForSelector(".telemetry-section", { timeout: 60000 });
    if (vp.width < 800) await page.evaluate(() => document.querySelector(".rail-toggle")?.click());
    await page.evaluate(() => document.querySelector(".account-trigger").click()); await page.waitForTimeout(300);
    const menu = await page.evaluate(() => [...document.querySelectorAll("#account-options [data-account]")].map((b) => b.dataset.account));
    await page.evaluate(() => document.querySelector('[data-account="feedback"]')?.click()); await page.waitForTimeout(400);
    const d = await page.evaluate(() => { const dl = document.querySelector("#feedback-dialog"), r = dl?.getBoundingClientRect(); return { open: !!dl?.open, fits: r ? r.left >= 0 && r.right <= innerWidth : false }; });
    await page.click("#feedback-send"); await page.waitForTimeout(200);
    const empty = await page.textContent("#feedback-status");
    await page.fill("#feedback-text", "<b>x</b>".repeat(400)); const len = (await page.inputValue("#feedback-text")).length, count = await page.textContent("#feedback-count");
    const noHtml = await page.evaluate(() => !document.querySelector("#feedback-dialog b"));
    await page.click("[data-close-feedback].amb-feedback-cancel"); const closed = await page.evaluate(() => !document.querySelector("#feedback-dialog").open);
    const ok = menu[0] === "profile" && menu[1] === "feedback" && d.open && d.fits && /Write a message first/.test(empty) && len === 2000 && count === "2,000 / 2,000" && noHtml && closed;
    check(`feedback (${who}, ${vp.name}): "Send feedback" below Profile; dialog, counter, 2,000 cap, empty-send error, text never rendered`, ok, JSON.stringify({ menu, ...d, empty, len, count, noHtml, closed }));
    check(`feedback (${who}, ${vp.name}): no page errors`, !errors.length, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
}
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
