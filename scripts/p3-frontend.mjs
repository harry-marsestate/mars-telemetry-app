#!/usr/bin/env node
// P3: nightly frontend checks (docs/SECURITY.md, "Nightly health checks").
// Run by .github/workflows/nightly-health-p3.yml at 12:17 UTC.
//
// For each synthetic user (operator; HEALTH-CUST, all blocks; HEALTH-CUST-B2,
// B2 only), in a FRESH browser context (no cache, no stored session):
//   - log in through the real sign-in form, load both data tabs, and read what
//     every panel rendered from the dashboard's window.__panelData hook;
//   - check role visibility (operator-only panels) and, in-page as that user,
//     the RLS boundary (which blocks' rows the REST API returns);
//   - operator only: compare what panels show with what the MCP gateway
//     returns for the same query (data fidelity / chat-path tools), using the
//     P3 gateway key (owner: svc-nightly-checks).
// Results go to system_health as health_writer (record_run/record_result only).
//
// Secrets come from the environment only and are never printed:
//   P3_OPERATOR_PASSWORD, P3_CUSTOMER_PASSWORD, P3_CUSTOMER_B2_PASSWORD,
//   P3_MCP_KEY, HEALTH_WRITER_DB_URL.
// Local testing without passwords: --magic-link signs in with an
// admin-generated magic link (needs .env's service key; synthetic users only;
// nothing is emailed) and --dry-run prints results instead of recording them.
//
// --users <keys> runs only those synthetic users (comma-separated: operator,
// customer, customer_b2), e.g. a local check limited to the accounts approved
// for it.
//
//   node scripts/p3-frontend.mjs [--dashboard <url>] [--magic-link] [--dry-run] [--users <keys>] [--chrome <path>] [--detect-only]
// --detect-only prints which UIs would be tested, and for whom, then exits (HTTP only; no browser, no sign-in).
//
// Amber (web/amber/, docs/UI-SWITCH.md): the same checks run against
// --dashboard <origin>/amber/. Amber publishes window.__amberContract
// ({tabSelector, shellSelector, panels}); P3 then uses Amber's navigation and
// shell, and the panel checks cover the panels Amber shows (its engine records
// window.__panelData / __overviewData with the same statuses: ok, placeholder,
// empty_view). Amber has no Insights panel, so insights_scope checks only the
// data scope there. Without the contract (classic) nothing changes.
//
// Which UI (docs/UI-SWITCH.md, "The daily checks"): without --dashboard, P3
// first asks production which UI "/" serves (classic, or Amber after the go
// redirect) and runs every check against it, as before (same check IDs). While
// the other UI still exists (only Amber at /amber/ while classic is the
// default, i.e. after a revert; classic is retired and never looked for), it runs again there with IDs
// prefixed by that UI (frontend.amber.operator.panels, ...). While Amber's
// pre-go operator gate is on (AMBER_REQUIRE_OPERATOR = true in its page),
// customers are sent away from Amber by design, so only the operator runs
// there; customers are added by themselves once the gate is off. Every result
// carries observed.ui. Cheap Amber checks (amberChecks) record the page and
// assets loading, the engine sync (--check), the gate state, Amber's stage
// names, labour figures and soil unit, and classic's "/" bytes while classic
// is the default, and the link preview tags and image (frontend.amber.link_preview).
// With --dashboard <url>, only that URL is tested.
import { classifyRanges, latestProblems } from "./p3-latest-check.mjs";
import { staleRisk } from "./cache-policy.mjs";
import { liveCheck as linkPreviewCheck, IMAGE_PATH as PREVIEW_IMAGE } from "./link-preview.mjs";
import { multiVintageCheck, soilLiveCheck } from "./amber-multi-vintage.mjs";
import { labelSweep } from "./amber-chart-labels.mjs";
import { pmiCheck } from "./amber-pmi.mjs";
import { windCheck } from "./amber-wind.mjs";
import { measure as perfMeasure } from "./amber-perf.mjs";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import pg from "pg";
import { harvestVintage as vintageOfMs } from "../supabase/functions/_shared/vintage.ts";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (name) => process.argv.includes(`--${name}`);
const EXPLICIT = arg("dashboard") ?? process.env.P3_DASHBOARD_URL;
const DASHBOARD = EXPLICIT ?? "https://telemetry.marsestates.com/";
const ORIGIN = new URL(DASHBOARD).origin;
const MCP_URL = "https://wwdpunaefaiazsjamrkc.supabase.co/functions/v1/mcp";
const DRY = flag("dry-run");
const MAGIC = flag("magic-link");

const USERS = [
  { key: "operator", email: "health-operator@example.com", pw: "P3_OPERATOR_PASSWORD", role: "operator", blocks: ["B1", "B2", "B3"] },
  { key: "customer", email: "health-customer@example.com", pw: "P3_CUSTOMER_PASSWORD", role: "customer", blocks: ["B1", "B2", "B3"] },
  { key: "customer_b2", email: "health-customer-b2@example.com", pw: "P3_CUSTOMER_B2_PASSWORD", role: "customer", blocks: ["B2"] },
];
// Panels only an operator may see (PANELS minRole 'operator', both tabs).
const OPERATOR_ONLY_SAMPLE = ["tanks", "fruit"];

const secrets = [process.env.P3_OPERATOR_PASSWORD, process.env.P3_CUSTOMER_PASSWORD, process.env.P3_CUSTOMER_B2_PASSWORD, process.env.P3_MCP_KEY, process.env.HEALTH_WRITER_DB_URL].filter((s) => s && s.length >= 8);
const scrub = (s) => { let t = String(s ?? ""); for (const x of secrets) t = t.split(x).join("[REDACTED]"); return t; };
const log = (...a) => console.log(scrub(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")));

const results = [];
// The UI under test: { ui: "classic" | "amber", tag: null (the UI "/" serves) | its name (the other UI) }.
let UI = { ui: null, tag: null };
const record = (layer, check_id, status, observed = {}, expected = {}, detail = null) => {
  if (UI.tag) {
    if (check_id.startsWith("gateway.")) return; // UI-independent: recorded once, with the default UI
    check_id = check_id.replace(/^frontend\./, `frontend.${UI.tag}.`);
  }
  if (UI.ui && observed && typeof observed === "object" && !Array.isArray(observed)) observed = { ui: UI.ui, ...observed };
  results.push({ layer, check_id, status, observed, expected, detail: detail ? scrub(detail).slice(0, 1900) : null });
  log(`${status.padEnd(5)} ${check_id} ${detail ?? ""}${status === "pass" ? "" : ` ${JSON.stringify(observed).slice(0, 600)}`}`);
};

// ---- gateway (the P3 key; owner svc-nightly-checks) ------------------------
let rpcId = 0;
async function gateway(name, args) {
  const key = process.env.P3_MCP_KEY;
  if (!key) throw new Error("P3_MCP_KEY is not set");
  const r = await fetch(MCP_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok || body?.error) throw new Error(`gateway ${name}: HTTP ${r.status} ${body?.error?.message ?? ""}`);
  if (body.result?.isError) throw new Error(`gateway ${name}: ${String(body.result.content?.[0]?.text ?? "").slice(0, 200)}`);
  return body.result.structuredContent;
}

// ---- browser ------------------------------------------------------------------
async function magicLinkTokenHash(email) {
  const env = Object.fromEntries(readFileSync(new URL("../.env", import.meta.url), "utf8").split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
  if (!/^health-[a-z0-9-]+@example\.com$/.test(email)) throw new Error("magic links are for the synthetic health users only");
  const origin = new URL(env.SUPABASE_URL).origin;
  const r = await fetch(`${origin}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "magiclink", email }),
  });
  const j = await r.json().catch(() => ({}));
  const h = j.hashed_token ?? j.properties?.hashed_token;
  if (!r.ok || !h) throw new Error(`generate_link failed: HTTP ${r.status}`);
  return h;
}

// ---- why the dashboard didn't appear ---------------------------------------
// The dashboard hides its header and tabs until its session gate finishes
// (runSessionGate in archive/classic-ui/index.html). These are the gate's own global
// functions; traceGate wraps them in-page (timing only, arguments and results
// untouched) so a stall shows which step never finished.
const GATE_STEPS = ["runSessionGate", "getCurrentUserRole", "refreshRealClimateVintages", "refreshDataMode",
  "refreshInnovintSyncStatus", "refreshThresholds", "showDashboard", "showAuthOnly", "showPendingOnly", "showFinishProfileOnly"];
function traceGate(steps) {
  const t0 = performance.now();
  const trace = (window.__p3trace = []);
  const note = (ev) => { if (trace.length < 200) trace.push(`${((performance.now() - t0) / 1000).toFixed(1)}s ${ev}`); };
  const why = (e) => String(e?.message ?? e).slice(0, 80);
  for (const name of steps) {
    const f = window[name];
    if (typeof f !== "function") { note(`${name} not found`); continue; }
    window[name] = function (...args) {
      note(`${name} start`);
      let r;
      try { r = f.apply(this, args); } catch (e) { note(`${name} threw ${why(e)}`); throw e; }
      if (r && typeof r.then === "function") r.then(() => note(`${name} done`), (e) => note(`${name} rejected ${why(e)}`));
      else note(`${name} done`);
      return r;
    };
  }
  sb.auth.onAuthStateChange((event) => note(`auth ${event}`)); // synchronous: never awaits the client
}
// The dashboard is up once the gate has run showDashboard(): dashboardBooted
// (archive/classic-ui/index.html) is true and the Vineyard tab is visible. The tab alone is
// not enough: after a reload with a stored session the header is visible
// before the gate has finished.
async function dashboardShown(page, timeout) {
  try {
    await page.waitForFunction(() => {
      // Amber (web/amber/) publishes its contract: its own nav and shell; classic: header tabs.
      const c = window.__amberContract;
      const tab = document.querySelector(c ? c.tabSelector.replace("%s", "vineyard") : "button.tab[data-tab='vineyard']");
      const visible = !!tab && tab.offsetParent !== null && (c ? !!document.querySelector(c.shellSelector) : document.querySelector(".hdr")?.style.display !== "none");
      // eslint-disable-next-line no-undef
      return visible && (typeof dashboardBooted === "undefined" || dashboardBooted === true);
    }, null, { timeout, polling: 250 });
  } catch (err) {
    throw new Error(`dashboard not shown within ${timeout / 1000}s of sign-in${/Timeout/.test(err.message) ? "" : `: ${firstLine(err.message)}`}`);
  }
}
const firstLine = (s) => String(s ?? "").split("\n")[0].slice(0, 200);
// Which screen is up, any sign-in error, whether the page's Supabase client
// still answers (auth session, one REST call), requests still open, the gate
// trace and the last page errors.
async function gateDiagnosis(page, inflight, consoleErrors) {
  const d = await page.evaluate(async () => {
    const within = (p, ms) => Promise.race([Promise.resolve(p).then((v) => ({ v }), (e) => ({ e: String(e?.message ?? e).slice(0, 100) })),
      new Promise((r) => setTimeout(() => r({ hung: true }), ms))]);
    const s = await within(sb.auth.getSession(), 5000);
    const role = await within(sb.rpc("current_role_name"), 10000);
    return {
      screen: ["auth-view", "pending-view", "finish-profile-view", "queue-view"].find((id) => document.getElementById(id)?.classList.contains("on"))
        ?? (document.querySelector(".hdr")?.style.display === "none" ? "none (header hidden)"
          // eslint-disable-next-line no-undef
          : typeof dashboardBooted !== "undefined" && !dashboardBooted ? "header shown, session gate not finished" : "dashboard"),
      auth_error: document.getElementById("auth-err")?.textContent?.trim().slice(0, 200) || null,
      session: s.hung ? "getSession() hung 5s" : s.e ? `getSession() error: ${s.e}` : s.v?.data?.session ? "signed in" : "no session",
      role_probe: role.hung ? "current_role_name hung 10s" : role.e ? `error: ${role.e}`
        : role.v?.error ? `error: ${String(role.v.error.message).slice(0, 100)}` : `ok (${role.v?.data})`,
      visibility: document.visibilityState,
      gate_trace: (window.__p3trace || []).slice(-40),
    };
  }).catch((e) => ({ screen: `unreadable: ${String(e.message).slice(0, 100)}` }));
  const now = Date.now();
  d.pending_requests = [...inflight.values()].map((x) => `${x.what} (${Math.round((now - x.at) / 1000)}s)`).slice(0, 10);
  d.console_errors = consoleErrors.slice(-5).map(scrub);
  return d;
}

// Waits until every panel the hook knows about has left 'rendering' and the
// set has been stable for 3s.
async function settle(page, timeoutMs = 90_000) {
  const t0 = Date.now();
  let last = "", stableSince = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const snap = await page.evaluate(() => JSON.stringify(Object.entries(window.__panelData || {}).map(([k, v]) => [k, v.status])));
    const busy = JSON.parse(snap).some(([, s]) => s === "rendering");
    if (snap !== last) { last = snap; stableSince = Date.now(); }
    if (!busy && JSON.parse(snap).length && Date.now() - stableSince > 3000) return JSON.parse(snap);
    await page.waitForTimeout(500);
  }
  throw new Error("panels did not settle within 90s");
}

async function runUser(browser, u, url = DASHBOARD) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  // Requests still open when the login wait times out: method + path only
  // (no query string, no headers), for the failure record below.
  const inflight = new Map();
  page.on("request", (r) => inflight.set(r, { what: `${r.method()} ${new URL(r.url()).pathname}`, at: Date.now() }));
  page.on("requestfinished", (r) => inflight.delete(r));
  page.on("requestfailed", (r) => inflight.delete(r));
  const snapshot = { panels: {} };
  // Sign in, then wait for the dashboard. If it doesn't appear, record why
  // (gateDiagnosis) and reload once: the session survives a reload, so this
  // tells a stalled page load apart from sign-in itself being broken. Only a
  // second failure is a "fail"; recovering after the reload is a "warn".
  let firstAttempt = null;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForFunction(() => typeof sb !== "undefined", null, { timeout: 30_000 });
    if (MAGIC) {
      await page.evaluate(traceGate, GATE_STEPS);
      const tokenHash = await magicLinkTokenHash(u.email);
      const err = await page.evaluate(async (th) => (await sb.auth.verifyOtp({ token_hash: th, type: "magiclink" })).error?.message ?? null, tokenHash);
      if (err) throw new Error(`verifyOtp: ${err}`);
    } else {
      const pw = process.env[u.pw];
      if (!pw) throw new Error(`${u.pw} is not set`);
      await page.waitForSelector("#auth-email", { state: "visible", timeout: 30_000 });
      await page.evaluate(traceGate, GATE_STEPS);
      await page.fill("#auth-email", u.email);
      await page.fill("#auth-password", pw);
      await page.click("#auth-submit");
    }
    try {
      await dashboardShown(page, 60_000);
    } catch (err) {
      firstAttempt = { error: firstLine(err.message), ...(await gateDiagnosis(page, inflight, consoleErrors)) };
      log(`frontend.${u.key}.login: dashboard not shown 60s after sign-in; reloading once ${JSON.stringify(firstAttempt)}`);
      inflight.clear();
      await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForFunction(() => typeof sb !== "undefined", null, { timeout: 30_000 });
      await page.evaluate(traceGate, GATE_STEPS);
      await dashboardShown(page, 45_000);
    }
    const who = await page.evaluate(async () => (await sb.auth.getUser()).data.user?.email ?? null);
    if (who !== u.email) throw new Error("signed in as a different user");
    // Count only errors from here on: the page's pre-login work runs as anon
    // (e.g. the thresholds prefetch, docs/SECURITY.md) and is not a render fault.
    consoleErrors.length = 0;
    if (firstAttempt) {
      record("frontend", `frontend.${u.key}.login`, "warn", { user: u.key, recovered: "after one reload", first_attempt: firstAttempt }, {},
        "dashboard did not appear within 60s of sign-in; appeared after a reload");
    } else {
      record("frontend", `frontend.${u.key}.login`, "pass", { user: u.key });
    }
  } catch (err) {
    const diag = await gateDiagnosis(page, inflight, consoleErrors);
    log(`frontend.${u.key}.login diagnosis ${JSON.stringify(diag)}`);
    record("frontend", `frontend.${u.key}.login`, "fail", { user: u.key, ...diag, ...(firstAttempt ? { first_attempt: firstAttempt } : {}) }, {},
      `${firstAttempt ? "after a reload: " : ""}${firstLine(err.message)}`);
    await context.close();
    return null;
  }

  // Both data tabs, as the user would open them.
  for (const tab of ["vineyard", "winery"]) {
    try {
      const amber = await page.evaluate(() => window.__amberContract?.tabSelector ?? null);
      const btn = page.locator(amber ? amber.replace("%s", tab) : `button.tab[data-tab='${tab}']`);
      if (!(await btn.isVisible())) { snapshot.panels[tab] = { __hidden: true }; continue; }
      await btn.click();
      const states = await settle(page);
      snapshot.panels[tab] = Object.fromEntries(states);
    } catch (err) {
      snapshot.panels[tab] = { __error: err.message };
    }
  }
  const all = await page.evaluate(() => Object.fromEntries(Object.entries(window.__panelData || {}).map(([k, v]) => [k, { status: v.status, tab: v.tab, error: v.error ?? null }])));
  const byStatus = (s) => Object.entries(all).filter(([, v]) => v.status === s).map(([k]) => k).sort();
  const errored = byStatus("error");
  const settleErrors = Object.entries(snapshot.panels).filter(([, v]) => v.__error).map(([t, v]) => `${t}: ${v.__error}`);
  const observed = { ok: byStatus("ok").length, placeholder: byStatus("placeholder"), error: errored, still_rendering: byStatus("rendering"), console_errors: consoleErrors.length };
  if (errored.length || settleErrors.length || byStatus("rendering").length) {
    record("frontend", `frontend.${u.key}.panels`, "fail", observed, { error: [], still_rendering: [] }, [...errored.map((id) => `${id}: ${all[id].error}`), ...settleErrors].join("; "));
  } else if (consoleErrors.length) {
    record("frontend", `frontend.${u.key}.panels`, "warn", { ...observed, first_console_errors: consoleErrors.slice(0, 5) }, { console_errors: 0 }, "console errors while rendering");
  } else {
    record("frontend", `frontend.${u.key}.panels`, "pass", observed, { error: [], console_errors: 0 });
  }

  // Role visibility: operator-only panels exist for the operator, never for a customer.
  const present = OPERATOR_ONLY_SAMPLE.filter((id) => id in all);
  const roleOk = u.role === "operator" ? present.length === OPERATOR_ONLY_SAMPLE.length : present.length === 0;
  record("frontend", `frontend.${u.key}.role_visibility`, roleOk ? "pass" : "fail",
    { operator_only_panels_present: present }, { operator_only_panels_present: u.role === "operator" ? OPERATOR_ONLY_SAMPLE : [] });

  // RLS boundary, in-page through the user's own REST session.
  try {
    const rls = await page.evaluate(async () => {
      const count = async (q) => { const { count, error } = await q; return error ? `error: ${error.message}` : count; };
      const out = {};
      for (const b of ["B1", "B2", "B3"]) {
        out[`soil_${b}`] = await count(sb.from("sensor_readings").select("id", { count: "exact", head: true }).eq("metric_key", "soil_moisture").eq("block_id", b).eq("vintage", 2026));
      }
      out.vessels = await count(sb.from("vessels").select("vessel_id", { count: "exact", head: true }));
      // Customers read vessels too (owner, 2026-11-22), but only unassigned ones and those of their blocks.
      out.vessel_blocks = await sb.from("vessels").select("block_id").then(({ data, error }) => error ? `error: ${error.message}` : [...new Set((data || []).map((r) => r.block_id).filter(Boolean))].sort());
      out.user_profiles = await count(sb.from("user_profiles").select("id", { count: "exact", head: true }));
      return out;
    });
    const visibleBlocks = ["B1", "B2", "B3"].filter((b) => typeof rls[`soil_${b}`] === "number" && rls[`soil_${b}`] > 0);
    // Winery for customers (20261127120000): every role reads vessels; a vessel's block (if any) must be one of the user's.
    const expectVessels = "> 0, blocks within the user's";
    const ok = JSON.stringify(visibleBlocks) === JSON.stringify(u.blocks)
      && rls.vessels > 0 && Array.isArray(rls.vessel_blocks) && rls.vessel_blocks.every((b) => u.blocks.includes(b))
      && (u.role === "operator" || rls.user_profiles === 1);
    record("frontend", `frontend.${u.key}.rls_boundary`, ok ? "pass" : "fail",
      { blocks_with_rows: visibleBlocks, vessels_rows: rls.vessels, vessel_blocks: rls.vessel_blocks, user_profiles_rows: rls.user_profiles },
      { blocks_with_rows: u.blocks, vessels_rows: expectVessels, user_profiles_rows: u.role === "operator" ? "any" : 1 },
      ok ? null : "the REST API returned rows outside this user's access");
  } catch (err) {
    record("frontend", `frontend.${u.key}.rls_boundary`, "error", {}, {}, err.message);
  }

  // Insights and Anomalies (docs/SECURITY.md, "Insights and Anomalies for
  // customers"): every approved user gets the vineyard panel; a customer's
  // REST view of `insights` holds only surfaced vineyard rows over
  // customer-visible metrics, estate-wide or on one of its own blocks.
  try {
    const ins = await page.evaluate(async () => {
      const { data, error } = await sb.from("insights").select("tab, status, metric_a, metric_b, scope_kind, scope_block_id");
      // Amber has no Insights panel (window.__amberContract.panels): only the data scope is checked there.
      const shows = !window.__amberContract || (window.__amberContract.panels.vineyard || []).includes("anom-v");
      return { error: error?.message ?? null, rows: data ?? [], panel: shows ? "anom-v" in (window.__panelData || {}) : true,
        panelStatus: shows ? window.__panelData?.["anom-v"]?.status ?? null : "ok", amberNoPanel: !shows };
    });
    const CUSTOMER_METRICS = new Set(["air_temp", "humidity", "precipitation", "soil_moisture", "soil_temp", "solar",
      "gdd_day", "dtr", "vpd_kpa", "vpd_peak_kpa", "et0_in"]);
    const outside = u.role === "operator" ? [] : ins.rows.filter((r) => r.tab !== "vineyard" || r.status !== "surfaced"
      || !CUSTOMER_METRICS.has(r.metric_a) || !CUSTOMER_METRICS.has(r.metric_b)
      || (r.scope_kind !== "estate" && !u.blocks.includes(r.scope_block_id)));
    const ok = !ins.error && ins.panel && ins.panelStatus === "ok" && outside.length === 0
      && (u.role !== "operator" || ins.rows.length > 0);
    record("frontend", `frontend.${u.key}.insights_scope`, ok ? "pass" : "fail",
      { panel: ins.panel, panel_status: ins.panelStatus, rows: ins.rows.length, rows_outside_scope: outside.slice(0, 5), error: ins.error },
      { panel: true, panel_status: "ok", rows_outside_scope: [] },
      ok ? null : "the Insights and Anomalies panel is missing, or insights rows outside this user's scope are readable");
  } catch (err) {
    record("frontend", `frontend.${u.key}.insights_scope`, "error", {}, {}, err.message);
  }

  if (u.role === "operator") { await fidelity(page); await currentVintageChecks(page); await latestConsistency(page); await tabCache(page); }
  if (u.role === "operator" && UI.ui === "amber") { await amberStrings(page); await amberMultiVintage(page); }
  if (UI.ui === "amber") await amberWind(page, u);
  if (UI.ui === "amber") await amberControls(page, u);
  if (UI.ui === "amber") await amberPmi(page, u);
  // First-load timing (frontend.perf.*): this user's signed-in session, reopened later in a fresh context.
  if (UI.ui === "amber" && !UI.tag && PERF_USERS.includes(u.key)) perfSessions.set(u.key, { state: await context.storageState(), url });
  await context.close();
  return snapshot;
}

// ---- current vintage: the rule, and what the apps say --------------------------
// The rule itself is imported (_shared/vintage.ts: vintage = Pacific calendar
// year), so P3 checks the dashboard and the gateway against the one definition.
async function currentVintageChecks(page) {
  const rule = vintageOfMs(Date.now());
  try {
    const dash = await page.evaluate(() => ({ current: CURRENT, vintages: VINTAGES }));
    const ok = dash.current === rule && dash.vintages[dash.vintages.length - 1] === rule;
    record("frontend", "frontend.current_vintage", ok ? "pass" : "fail", { dashboard: dash.current, dashboard_vintages: dash.vintages, rule }, { dashboard: rule },
      ok ? null : "the dashboard's current vintage disagrees with the vintage rule");
  } catch (err) { record("frontend", "frontend.current_vintage", "error", {}, {}, err.message); }
  try {
    const g = await gateway("get_anomalies", { as_of: new Date().toISOString() });
    const ok = g.vintage_used === rule;
    record("gateway", "gateway.current_vintage", ok ? "pass" : "fail", { gateway: g.vintage_used, rule }, { gateway: rule },
      ok ? null : "the gateway's default (current) vintage disagrees with the vintage rule");
  } catch (err) { record("gateway", "gateway.current_vintage", "error", {}, {}, err.message); }
}

// ---- operator: panels vs the gateway --------------------------------------------
const r1 = (x) => (x == null ? null : Math.round(Number(x) * 10) / 10);
const r2 = (x) => (x == null ? null : Math.round(Number(x) * 100) / 100);

async function fidelity(page) {
  // GDD panel: its newest non-null day vs get_derived_series for that day.
  try {
    const last = await page.evaluate(() => {
      const pts = window.__panelData?.gdd?.charts?.find((c) => c.kind === "line")?.sets?.[0]?.pts ?? [];
      const p = [...pts].reverse().find((x) => x.v != null);
      return p ? { day: new Date(p.t).toISOString().slice(0, 10), v: p.v, vintage: window.__panelData.gdd.vintage } : null;
    });
    if (!last) throw new Error("gdd panel has no data");
    const g = await gateway("get_derived_series", { vintage: last.vintage, start_date: last.day, end_date: last.day });
    const gv = g.rows[0]?.gdd_cumulative_calibrated ?? null;
    record("frontend", "frontend.fidelity.gdd", r1(last.v) === r1(gv) ? "pass" : "fail",
      { day: last.day, panel: r1(last.v), gateway: r1(gv), gateway_data_status: g.rows[0]?.data_status ?? null }, { panel: "= gateway" },
      r1(last.v) === r1(gv) ? null : "the GDD panel and get_derived_series disagree");
  } catch (err) {
    record("frontend", "frontend.fidelity.gdd", "error", {}, {}, err.message);
  }

  // Air temperature panel: replay the dashboard's own series_bucketed call through get_series.
  try {
    const call = await page.evaluate(() => [...(window.__seriesCalls || [])].reverse().find((c) => c.metric === "air_temp" && c.block === null && c.vintage));
    if (!call) throw new Error("no air_temp series call recorded");
    const hours = { "1 hour": 1, "3 hours": 3, "1 day": 24 }[call.bucket];
    if (!hours) throw new Error(`unsupported bucket ${call.bucket}`);
    const g = await gateway("get_series", { metric: "air_temp", vintage: call.vintage, start: call.start, end: call.end, bucket_hours: hours, agg: call.agg });
    const panel = call.points.map((p) => [p.t, r2(p.v)]);
    const gw = g.rows.map((p) => [p.t, r2(p.v)]);
    const same = JSON.stringify(panel) === JSON.stringify(gw);
    record("frontend", "frontend.fidelity.air_temp_series", same ? "pass" : "fail",
      { buckets_panel: panel.length, buckets_gateway: gw.length, first_diff: same ? null : panel.findIndex((p, i) => JSON.stringify(p) !== JSON.stringify(gw[i])), data_status: [...new Set(g.rows.map((x) => x.data_status))] },
      { series: "identical (2 dp)" }, same ? null : "the air temperature panel and get_series disagree");
  } catch (err) {
    record("frontend", "frontend.fidelity.air_temp_series", "error", {}, {}, err.message);
  }

  // Chat-path tools vs the operator's own REST reads.
  try {
    const inPage = await page.evaluate(async () => {
      const { count } = await sb.from("vessels").select("vessel_id", { count: "exact", head: true }).eq("archived", false);
      const { data } = await sb.rpc("anomalies_eval", { p_vintage: 2024, p_as_of: "2024-07-06T02:00:00Z" });
      return { active_vessels: count, anchor_rules: (data ?? []).map((r) => r.rule_key).sort() };
    });
    const v = await gateway("get_vessels", {});
    record("gateway", "gateway.tools.vessels_vs_rest", v.total_count === inPage.active_vessels ? "pass" : "fail",
      { gateway_total_count: v.total_count, rest_active_vessels: inPage.active_vessels }, { equal: true });
    const a = await gateway("get_anomalies", { vintage: 2024, as_of: "2024-07-06T02:00:00Z" });
    const rules = a.rows.map((r) => r.rule_key).sort();
    const ok = JSON.stringify(rules) === JSON.stringify(inPage.anchor_rules) && rules.length === 3;
    record("gateway", "gateway.tools.anomaly_anchor_vs_rest", ok ? "pass" : "fail",
      { gateway_rules: rules, rest_rules: inPage.anchor_rules }, { hits: 3, equal: true });
  } catch (err) {
    record("gateway", "gateway.tools.vessels_vs_rest", "error", {}, {}, err.message);
  }
}

// ---- operator: one latest value per panel on every range ------------------------
// docs/SECURITY.md, "Latest value: one point-in-time reading on every range".
// For every timescale panel (the dashboard's PANEL_LATEST) and every range it
// offers, re-render it and read __panelData: the latest chip, and each
// series' newest plotted value and latest reading, and (Amber readings) the
// rendered end marker and the newest point's tooltip lead. Fail unless, within
// LATEST_TOL, on every range including 1Y: end marker == the series' latest
// reading == chip (same instant), the tooltip lead shows it; on 1D/5D/30D the
// newest point is that reading too; tile == chip. The rule is
// scripts/p3-latest-check.mjs latestProblems (2026-11-22).
// Runs for the current vintage (all blocks, and B2 only) and the previous
// vintage, then restores the page.
// Scope (2026-12-06): Amber's summary tiles show whole-vintage averages / totals for finished vintages
// and comparisons (web/amber/summary.js, vintage-summary.js); this rule never reads them. It compares the engine's latest
// chip, its overview tile and the chart end markers, which stay latest values in every view.
const LATEST_TOL = 0.001; // chart points are rounded to 3 dp; latest_reading is exact
async function latestConsistency(page) {
  const cur = await page.evaluate(() => CURRENT);
  const configs = [["vineyard", cur, ["B1", "B2", "B3"]], ["vineyard", cur, ["B2"]], ["vineyard", cur - 1, ["B1", "B2", "B3"]], ["winery", cur, ["B1", "B2", "B3"]]];
  const problems = [], covered = [];
  try {
    for (const [tab, vintage, blocks] of configs) {
      const r = await page.evaluate(async ({ tab, vintage, blocks, tol, latestSrc }) => {
        const prevRange = { ...state.range };
        state[tab].vintages = [vintage]; state[tab].blocks = blocks;
        delete window.__overviewData?.[tab]; // so the wait below can't pass on the previous config's tiles
        await renderTab(tab);
        // overview tiles paint asynchronously (pending runs); wait for this config's values
        for (let i = 0; i < 60 && !(window.__overviewData?.[tab]?.vintage === vintage); i++) await new Promise((x) => setTimeout(x, 500));
        const ov = window.__overviewData?.[tab] ?? {};
        const out = { problems: [], covered: [], placeholders: [], empties: [] };
        // Tiles that never appear are a failure, not a skipped comparison.
        const ovPainted = ov.vintage === vintage;
        const ovPanels = Object.entries(PANEL_LATEST).filter(([id, L]) => L.ov && PANELS.find((p) => p.id === id)?.tab === tab && panelRuns[id]).map(([id]) => id);
        if (ovPanels.length && !ovPainted)
          out.problems.push(`${tab} ${vintage} [${blocks}]: overview tile values never appeared within 30 s (panels ${ovPanels.join(",")} not compared)`);
        for (const [id, L] of Object.entries(PANEL_LATEST)) {
          if (PANELS.find((p) => p.id === id)?.tab !== tab || !panelRuns[id]) continue;
          const ranges = PANELS.find((p) => p.id === id).rangeOptions ?? Object.keys(RANGES);
          const seen = [];
          for (const k of ranges) {
            state.range[id] = k;
            await rerenderPanel(id);
            const pd = window.__panelData[id] ?? {};
            if (pd.status !== "ok") { seen.push({ k, status: pd.status, chip: pd.chip ?? null, coverage: pd.coverage ?? null }); continue; }
            const sets = (pd.charts ?? []).flatMap((c) => c.kind === "bar" ? [{ name: "bar", newest: c.newest, latest: c.latest }] : (c.sets ?? []));
            // The view's end (viewAsOf): the headline follows it, so only
            // ranges that end at the same instant must agree with each other.
            const key = L.sim ? null : (() => { const sp = L.spec({ primary: vintage, blocks: state[tab].blocks }); return sp.field || sp.metric; })();
            const endsAt = key ? +viewAsOf(key, vintage, k) : 0, defaultEnd = key ? +latestAsOf(key, vintage) : 0;
            // The Amber chart as rendered: its end marker(s) and the newest point's tooltip lead.
            const am = tab === "vineyard" && window.__amberView?.endMarkers && window.__amberView.readingIds.includes(id) ? window.__amberView.endMarkers(id) : null;
            seen.push({ k, status: "ok", endsAt, atDefault: endsAt === defaultEnd, chip: pd.latest?.v ?? null, chipT: pd.latest?.t ?? null, markers: am?.markers ?? null, lead: am?.lead ?? null, digits: am?.digits ?? null, sets: sets.map((s) => ({ name: s.name, newest: s.newest ?? null, latest: s.latest?.v ?? null })) });
          }
          state.range[id] = prevRange[id]; await rerenderPanel(id);
          const where = `${id} ${vintage} [${blocks}]`;
          const [classifyRanges, latestProblems] = latestSrc.map((src) => new Function(`return (${src})`)());
          const c = classifyRanges(where, seen);
          out.problems.push(...c.problems);
          if (c.ok.length) out.covered.push(id); else if (c.placeholder.length) out.placeholders.push(id);
          if (c.empty.length) out.empties.push(`${id}@${c.empty.map((x) => x.k).join("/")}`);
          const ovPlaceholder = !!(L.ov && (ov.placeholder || (ov.na ?? []).includes(L.ov)));
          out.problems.push(...latestProblems({ id, where, ok: c.ok, hasOv: !!L.ov, ovPainted, ovValue: ov[L.ov], ovPlaceholder, tol }));
        }
        return out;
      }, { tab, vintage, blocks, tol: LATEST_TOL, latestSrc: [classifyRanges, latestProblems].map((f) => f.toString().replace(/^export\s+/, "")) });
      problems.push(...r.problems);
      covered.push(`${tab} ${vintage} [${blocks}]: ${r.covered.join(",")}${r.placeholders.length ? ` (placeholders, skipped: ${r.placeholders.join(",")})` : ""}${r.empties.length ? ` (empty views, accepted: ${r.empties.join(",")})` : ""}`);
    }
    record("frontend", "frontend.latest.consistent", problems.length ? "fail" : "pass",
      { problems: problems.slice(0, 20), problem_count: problems.length, covered }, { problems: [], tolerance: LATEST_TOL },
      problems.length ? `a panel's latest value changes with range, or disagrees with its newest point or the overview: ${problems.slice(0, 3).join("; ")}` : null);
  } catch (err) {
    record("frontend", "frontend.latest.consistent", "error", { covered }, {}, err.message);
  } finally {
    await page.evaluate(async () => {
      state.vineyard.vintages = [CURRENT]; state.vineyard.blocks = [...ALL_IDS];
      state.winery.vintages = [CURRENT]; state.winery.blocks = [...ALL_IDS];
    }).catch(() => {});
  }
}

// ---- operator: tab cache (docs/SECURITY.md, "Dashboard caching") -------------------
// Returning to an already-rendered tab with unchanged inputs must not re-render
// it or send a single series_bucketed request; changing an input (vintage,
// a panel's range) while the tab is hidden must re-render it with new requests
// on the next visit. Counts the page's own series_bucketed requests (resource
// timing), and reads showTab()'s decision log (window.__tabRenderLog).
async function tabCache(page) {
  const steps = [];
  try {
    const step = async (name, fn) => {
      const r = await page.evaluate(async (fn) => {
        const count = () => performance.getEntriesByType("resource").filter((e) => e.name.includes("/rpc/series_bucketed")).length;
        const idle = async () => { // panels settled and no request finished in the last 1 s
          for (let i = 0, last = -1, quietSince = Date.now(); i < 240; i++) {
            const n = performance.getEntriesByType("resource").length;
            const busy = Object.values(window.__panelData || {}).some((p) => p.status === "rendering");
            if (n !== last || busy) { last = n; quietSince = Date.now(); }
            if (Date.now() - quietSince > 1000) return;
            await new Promise((x) => setTimeout(x, 250));
          }
        };
        await idle();
        // The default 250-entry resource buffer is full by now; a full one records nothing.
        performance.setResourceTimingBufferSize(100000); performance.clearResourceTimings();
        const before = count(), logLen = (window.__tabRenderLog || []).length;
        await (0, eval)(`(async () => { ${fn} })()`);
        await idle();
        const decisions = (window.__tabRenderLog || []).slice(logLen);
        return { series_requests: count() - before, decisions: decisions.map((d) => `${d.tab}:${d.rendered ? d.why : "cached"}`) };
      }, fn);
      steps.push({ name, ...r });
      return r;
    };
    const click = (tab) => `document.querySelector("button.tab[data-tab='${tab}']").click();`;
    // One retry: the dashboard's 5-minute soil refresh (POLL_5MIN_PANEL_IDS)
    // can land inside a step (4 series requests, or a "dirty" revisit) by
    // timing alone; a real cache regression fails both attempts.
    let attempt = 0, ok = false, first = null;
    while (attempt < 2 && !ok) {
    attempt++;
    if (attempt === 2) { first = steps.splice(0); await page.evaluate(() => { state.vineyard.vintages = [CURRENT]; delete state.range.airtemp; }); }
    await step("prime vineyard", click("vineyard"));
    await step("prime winery", click("winery"));
    const back = await step("back to vineyard (unchanged)", click("vineyard"));
    const again = await step("winery again (unchanged)", click("winery"));
    // Changed-input steps empty the engine's read cache first (invalidateDataCache: the series
    // memo only; the tab's render decision is kept apart in showTab). Earlier P3 steps have usually
    // read these views already, and since the hidden seasonal-norm reads were dropped (#124) a
    // correct re-render can be served entirely from that cache (0 requests). With it empty, a
    // re-render must fetch, and a missed re-render still shows "cached" with 0 requests.
    const vint = await step("vineyard vintage changed while hidden", `invalidateDataCache(); state.vineyard.vintages = [CURRENT - 1]; ${click("vineyard")}`);
    await step("winery", click("winery"));
    const rng = await step("airtemp range changed while hidden", `invalidateDataCache(); state.range.airtemp = state.range.airtemp === '30D' ? '5D' : '30D'; ${click("vineyard")}`);
    ok = back.series_requests === 0 && back.decisions.join() === "vineyard:cached"
      && again.series_requests === 0 && again.decisions.join() === "winery:cached"
      && vint.series_requests > 0 && vint.decisions.join() === "vineyard:inputs changed"
      && rng.series_requests > 0 && rng.decisions.join() === "vineyard:inputs changed";
    }
    record("frontend", "frontend.tab_cache", ok ? "pass" : "fail", { steps, attempts: attempt, ...(first ? { first_attempt: first } : {}) }, {
      unchanged_revisit: { series_requests: 0, decision: "cached" }, changed_input: { series_requests: "> 0", decision: "inputs changed" } },
      ok ? null : "a tab revisit re-fetched with unchanged inputs, or did not re-fetch after an input changed");
  } catch (err) {
    record("frontend", "frontend.tab_cache", "error", { steps }, {}, err.message);
  } finally {
    await page.evaluate(async () => {
      state.vineyard.vintages = [CURRENT]; delete state.range.airtemp;
      document.querySelector("button.tab[data-tab='vineyard']").click();
    }).catch(() => {});
  }
}

// ---- which UI production serves (docs/UI-SWITCH.md, "The daily checks") --------
// Classic and Amber pages are told apart by Amber's gate flag, which only
// Amber's page sets. "/" is fetched following redirects, so after go (the 307
// to /amber/) it reads Amber. The other UI counts only if its own path answers
// 200 with that UI's page (not a redirect), so a retired classic drops out.
const ALL_USERS = USERS.map((u) => u.key);
const uiOf = (html) => (/AMBER_REQUIRE_OPERATOR/.test(html) ? "amber" : /<html/i.test(html) ? "classic" : null);
const gateOf = (html) => { const m = /AMBER_REQUIRE_OPERATOR\s*=\s*(true|false)/.exec(html); return m ? m[1] === "true" : null; };
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
async function fetchPage(url) {
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000), headers: { "Cache-Control": "no-cache" } });
  const body = Buffer.from(await r.arrayBuffer());
  return { status: r.status, url: r.url, path: new URL(r.url).pathname, body, html: body.toString("utf8"), cacheControl: r.headers.get("cache-control") };
}
async function detectUi() {
  if (EXPLICIT) {
    const p = await fetchPage(DASHBOARD).catch(() => ({ status: 0, url: DASHBOARD, path: new URL(DASHBOARD).pathname, html: "" }));
    const ui = uiOf(p.html) ?? "classic", gate = ui === "amber" ? gateOf(p.html) : null;
    return { explicit: true, defaultUi: ui, root: p, other: null, gate, plan: [{ ui, tag: null, url: DASHBOARD, users: ui === "amber" && gate ? ["operator"] : ALL_USERS }] };
  }
  const root = await fetchPage(ORIGIN + "/");
  if (root.status !== 200 || !uiOf(root.html)) throw new Error(`"/" answered HTTP ${root.status} without a dashboard page`);
  // Classic is retired (archive/classic-ui/, 2026-11-21): with Amber the default, P3 does not
  // look for classic. Only after a revert (classic at "/") is Amber at /amber/ tested as well.
  const defaultUi = uiOf(root.html), otherPath = defaultUi === "amber" ? null : "/amber/";
  const o = otherPath ? await fetchPage(ORIGIN + otherPath).catch(() => null) : null;
  const other = o && o.status === 200 && o.path === otherPath && uiOf(o.html) && uiOf(o.html) !== defaultUi ? { ui: uiOf(o.html), path: otherPath, url: ORIGIN + otherPath, page: o } : null;
  const amber = defaultUi === "amber" ? root : other?.ui === "amber" ? other.page : null;
  const gate = amber ? gateOf(amber.html) : null;
  // While the gate is on, Amber sends customers away by design: operator only there (never a failure).
  const usersFor = (ui) => (ui === "amber" && gate ? ["operator"] : ALL_USERS);
  const plan = [{ ui: defaultUi, tag: null, url: root.url, users: usersFor(defaultUi) }];
  if (other) plan.push({ ui: other.ui, tag: other.ui, url: other.url, users: usersFor(other.ui) });
  return { explicit: false, defaultUi, root, other, amber, gate, plan };
}

// ---- cheap Amber checks (no new heavy runs) ---------------------------------------
async function amberChecks(browser, served) {
  UI = { ui: served.defaultUi, tag: null };
  // Classic's "/" byte-identical to archive/classic-ui/index.html in this checkout, while classic is the default.
  // Only on main (the deployed branch): a branch run would compare against undeployed code.
  const ref = process.env.GITHUB_REF_NAME;
  if (!served.explicit && served.defaultUi === "classic" && (!ref || ref === "main")) {
    const repo = sha256(readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url))), live = sha256(served.root.body);
    record("frontend", "frontend.classic.unchanged", live === repo ? "pass" : "fail", { served_sha256: live.slice(0, 16), repo_sha256: repo.slice(0, 16) },
      { served_equals_repo: true }, live === repo ? null : 'production "/" is not byte-identical to archive/classic-ui/index.html on main');
  }
  const amber = served.explicit ? (served.defaultUi === "amber" ? served.root : null) : served.amber;
  if (!amber) { UI = { ui: null, tag: null }; return; }
  UI = { ui: "amber", tag: null };
  recordWind();
  recordControls();
  recordPmi();
  // Gate state: information only.
  record("frontend", "frontend.amber.gate", "pass", { gate: served.gate ? "on" : "off", amber_path: amber.path,
    customer_checks: served.gate ? "not run on Amber: the pre-go gate sends customers to classic by design" : "run" }, {});
  // The page and every asset it loads (HTML refs, JS imports, CSS urls), same origin, under /amber/.
  const base = new URL(amber.url), seen = new Map(), queue = [], cached = [];
  // Asset URLs carry no version, so every asset (and the page) must be revalidated on each
  // load: a browser allowed to reuse a copy would keep running old code after a deploy.
  if (staleRisk(amber.cacheControl ?? null)) cached.push(`${amber.path} (${amber.cacheControl || "no cache-control"})`);
  const add = (ref, from) => { if (!ref || /^(data:|#|https?:\/\/(?!.*\/amber\/))/.test(ref)) return; const u = new URL(ref, from); if (u.origin === base.origin && u.pathname.startsWith("/amber/")) queue.push(u.origin + u.pathname); };
  for (const m of amber.html.matchAll(/(?:src|href)="([^"]+\.(?:js|css|woff2))(?:\?[^"]*)?"/g)) add(m[1], amber.url);
  while (queue.length && seen.size < 150) {
    const u = queue.shift(); if (seen.has(u)) continue;
    const r = await fetch(u, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    seen.set(u, r?.status ?? 0);
    if (r?.ok && staleRisk(r.headers.get("cache-control"))) cached.push(`${new URL(u).pathname} (${r.headers.get("cache-control") || "no cache-control"})`);
    if (r?.ok && /\.(m?js|css)$/.test(u)) {
      const t = await r.text();
      const re = u.endsWith(".css") ? /url\(\s*["']?([^"')\s]+)["']?\s*\)/g : /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;
      for (const m of t.matchAll(re)) add(m[1], u);
    }
  }
  const failing = [...seen].filter(([, st]) => st !== 200).map(([u, st]) => `${new URL(u).pathname} ${st}`);
  record("frontend", "frontend.amber.assets", amber.status === 200 && seen.size > 0 && !failing.length && !cached.length ? "pass" : "fail",
    { page_status: amber.status, assets_checked: seen.size, failing: failing.slice(0, 10), cacheable_without_revalidation: cached.slice(0, 10) }, { page_status: 200, failing: [], cacheable_without_revalidation: [] },
    failing.length ? `Amber assets not loading: ${failing.slice(0, 5).join(", ")}` : cached.length ? `Amber assets a browser may reuse after a deploy without asking (stale code): ${cached.slice(0, 5).join(", ")}` : null);
  // Signed out: the page renders its sign-in screen with no console errors.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await ctx.newPage(), errs = [];
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => errs.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  let shown = false, title = null, amberText = null;
  try {
    await page.goto(amber.url, { waitUntil: "load", timeout: 60_000 });
    await page.waitForSelector("#auth-email", { state: "visible", timeout: 30_000 }); shown = true;
    await page.waitForTimeout(1500);
    title = await page.title();
    // Same rule for the signed-out page's visible text and description, and the Atlas page.
    amberText = await page.evaluate(() => [document.body.innerText, document.querySelector("meta[name=description]")?.content || ""].join("\n").match(/\bamber\b|archive\s*0?2/i)?.[0] ?? null);
    const atlas = await fetch(new URL("/amber/atlas/index.html", amber.url), { signal: AbortSignal.timeout(20_000) }).then((r) => r.text()).catch(() => "");
    const atlasText = atlas.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, " ").replace(/<(?!meta|title)[^>]+>/g, " ");
    amberText ??= atlasText.match(/>[^<]*\b(amber|archive\s*0?2)\b[^<]*<|content="[^"]*\bamber\b[^"]*"|\bAMBER ARCHIVE\b|\bAMBER FIELD ATLAS\b/i)?.[0] ?? null;
  } catch (err) { errs.push(`load: ${firstLine(err.message)}`); }
  await ctx.close();
  // The browser tab reads exactly "Mars Telemetry" (owner, 2026-11-22).
  const titleOk = title === "Mars Telemetry" && !amberText;
  record("frontend", "frontend.amber.load", shown && titleOk && !errs.length ? "pass" : shown && titleOk ? "warn" : "fail", { sign_in_shown: shown, title, amber_text: amberText, console_errors: errs.slice(0, 5) },
    { sign_in_shown: true, title: "Mars Telemetry", amber_text: null, console_errors: [] }, shown && titleOk && !errs.length ? null : !shown ? "Amber did not show its sign-in screen" : !titleOk ? (amberText ? `user-visible "${amberText}" text on Amber or the Atlas` : `the tab title reads "${title}", not "Mars Telemetry"`) : "console errors while loading Amber");
  // Terms of Use / Privacy Policy (docs/SECURITY.md "Terms and Privacy consent"): both pages public (200,
  // their title, revalidated on every load like the app), the sign-up box unchecked with the exact label
  // and holding Create account until ticked, and the acceptance step for an account without consent
  // (driven in the signed-out page with consent_status answering "not accepted": every test account is
  // seeded, and the server side is scripts/verify-winery-consent-rls.mjs).
  {
    const out = { pages: {}, signup: null, step: null }, problems = [];
    for (const [path, want] of [["/terms", "Mars Telemetry Terms of Use"], ["/privacy", "Mars Telemetry Privacy Policy"]]) {
      const r = await fetch(new URL(path, amber.url), { signal: AbortSignal.timeout(20_000) }).catch(() => null);
      const html = r?.ok ? await r.text() : "", cc = r?.headers.get("cache-control") ?? null;
      out.pages[path] = { status: r?.status ?? 0, title_text: html.includes(`<h1>${want}</h1>`), cache_control: cc };
      if (r?.status !== 200 || !html.includes(`<h1>${want}</h1>`)) problems.push(`${path}: ${r?.status ?? "no response"}${html ? "" : " (empty)"}`);
      if (staleRisk(cc)) problems.push(`${path}: cacheable without revalidation (${cc || "no cache-control"})`);
    }
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await c.newPage();
    try {
      await p.goto(amber.url, { waitUntil: "load", timeout: 60_000 }); await p.waitForSelector("#auth-email", { state: "visible", timeout: 30_000 });
      await p.click("#amb-create"); await p.waitForTimeout(300);
      out.signup = await p.evaluate(() => { const b = document.querySelector("#auth-consent"); return { present: !!b, checked: b?.checked ?? null, label: b?.closest("label")?.innerText.trim() ?? null, disabled: document.querySelector("#auth-submit").disabled }; });
      await p.check("#auth-consent"); out.signup.enabled_when_ticked = !(await p.evaluate(() => document.querySelector("#auth-submit").disabled));
      if (!(out.signup.present && out.signup.checked === false && out.signup.label === "I agree to the Terms of Use and the Privacy Policy." && out.signup.disabled && out.signup.enabled_when_ticked)) problems.push(`sign-up box: ${JSON.stringify(out.signup)}`);
      await p.evaluate(() => { const rpc = sb.rpc.bind(sb); sb.rpc = (fn, a) => fn === "consent_status" ? Promise.resolve({ data: { current: false, previously: false, documents: [] }, error: null }) : rpc(fn, a); window.__p3Gate = window.AMBER_CONSENT_GATE({ user: { app_metadata: { provider: "email" } } }); });
      await p.waitForSelector(".amb-consent-step", { timeout: 10_000 });
      out.step = await p.evaluate(() => ({ shown: !!document.querySelector(".amb-consent-step"), unchecked: !document.querySelector("#amb-gate-consent").checked, label: document.querySelector(".amb-consent-step .amb-consent-box").innerText.trim(), continue_disabled: document.querySelector("#amb-gate-accept").disabled }));
      if (!(out.step.shown && out.step.unchecked && out.step.label === "I agree to the Terms of Use and the Privacy Policy." && out.step.continue_disabled)) problems.push(`acceptance step: ${JSON.stringify(out.step)}`);
      // Fail closed: when consent_status errors, a "couldn't check, please retry" step with Retry, never the app.
      // A fresh page: the step above is still open (one step at a time per page).
      await p.reload({ waitUntil: "load" }); await p.waitForSelector("#auth-email", { state: "visible", timeout: 30_000 });
      await p.evaluate(() => { const rpc = sb.rpc.bind(sb); sb.rpc = (fn, a) => fn === "consent_status" ? Promise.resolve({ data: null, error: { message: "simulated failure" } }) : rpc(fn, a); window.AMBER_CONSENT_GATE({ user: { app_metadata: { provider: "email" } } }); });
      await p.waitForSelector(".amb-consent-retry", { timeout: 10_000 }).catch(() => {});
      out.fail_closed = await p.evaluate(() => ({ shown: !!document.querySelector(".amb-consent-retry"), message: document.querySelector("#amb-retry-msg")?.innerText ?? null, retry: !!document.querySelector("#amb-gate-retry") }));
      if (!(out.fail_closed.shown && /couldn.t check/i.test(out.fail_closed.message || "") && out.fail_closed.retry)) problems.push(`fail closed: ${JSON.stringify(out.fail_closed)}`);
    } catch (err) { problems.push(`page: ${firstLine(err.message)}`); }
    await c.close();
    record("frontend", "frontend.amber.consent", problems.length ? "fail" : "pass", out, { pages: "200 + title + revalidated", signup: "unchecked, exact label, disabled until ticked", step: "shown for no consent", fail_closed: "retry step on error" },
      problems.length ? `Terms/Privacy consent: ${problems.slice(0, 3).join("; ")}` : null);
  }
  // Link preview (docs/SECURITY.md "Link preview"): "/", /terms and /privacy fetched as a crawler
  // (no JavaScript) carry every Open Graph / Twitter tag with the absolute image URL on the live
  // host; the image answers 200 image/png at the size the tags state, versioned and immutable.
  try {
    const lp = await linkPreviewCheck(new URL(amber.url).origin, { repoPng: readFileSync(new URL("../web" + PREVIEW_IMAGE, import.meta.url)) });
    record("frontend", "frontend.amber.link_preview", lp.ok ? "pass" : "fail", lp.out, { pages: "200 + all tags, absolute image URL", image: "200 image/png, size as tagged, immutable" },
      lp.ok ? null : `Link preview: ${lp.problems.slice(0, 4).join("; ")}`);
  } catch (err) { record("frontend", "frontend.amber.link_preview", "error", {}, {}, err.message); }
  // The generated engine still matches classic (the existing sync check, verify mode).
  // Once classic's source is gone from the repo (retired), there is nothing to compare.
  if (!existsSync(new URL("../archive/classic-ui/index.html", import.meta.url))) { UI = { ui: null, tag: null }; return; }
  const sync = spawnSync(process.execPath, [fileURLToPath(new URL("./amber-sync-engine.mjs", import.meta.url)), "--check"], { encoding: "utf8", timeout: 120_000 });
  record("frontend", "frontend.amber.engine_sync", sync.status === 0 ? "pass" : "fail", { exit: sync.status, output: scrub(`${sync.stdout ?? ""}${sync.stderr ?? ""}`.trim()).slice(-300) },
    { exit: 0 }, sync.status === 0 ? null : "web/amber/engine is stale or a patch no longer matches classic: run node scripts/amber-sync-engine.mjs and review the diff");
  UI = { ui: null, tag: null };
}

// Amber's exact stage names, labour summary figures and soil unit label (a few
// string checks from scripts/amber-values.mjs, not a full diff), as the operator.
const AMBER_STAGES = ["Dormancy", "Budburst", "Growth", "Flowering", "Veraison", "Harvest"];
const AMBER_LABOUR_TILES = [["CREW HOURS", "hours"], ["LABOR COST", "labour"], ["EXPENSE COST", "expense"], ["TOTAL COST", "total"], ["BLENDED RATE", "rate"]];
async function amberStrings(page) {
  const saved = UI; UI = { ui: "amber", tag: null }; // one ID whichever UI is the default
  try {
    await page.waitForFunction(() => document.querySelectorAll(".amb-labour-tiles b").length && ![...document.querySelectorAll(".amb-labour-tiles b")].some((b) => b.textContent.includes("…")), null, { timeout: 30_000 }).catch(() => {});
    const s = await page.evaluate(() => {
      const v = Number(document.querySelector("#vintage-selection")?.textContent.match(/\d{4}/)?.[0]);
      const soil = [...document.querySelectorAll("#climate-signals .metric-row > div")].find((d) => /SOIL MOISTURE/i.test(d.querySelector(":scope > span")?.textContent || ""));
      return { vintage: v, stages: [...document.querySelectorAll(".season-cycle li > span")].map((e) => e.textContent.trim()), strip: window.__amberView?.labourStrip?.()[v] ?? null,
        tiles: [...document.querySelectorAll(".amb-labour-tiles > div")].map((d) => [d.querySelector(":scope > span")?.textContent.trim(), d.querySelector(".vintage-card-values b")?.childNodes[0]?.textContent.trim() ?? null]),
        soilUnit: soil?.querySelector(".vintage-card-values small")?.textContent.trim() ?? null };
    });
    const num = (t) => (t && /\d/.test(t) ? Number(t.replace(/[^\d.-]/g, "")) : null);
    const labourBad = AMBER_LABOUR_TILES.filter(([label, key], i) => { const [l, shown] = s.tiles[i] || []; const want = s.strip?.[key]; return l !== label || (want == null ? num(shown) !== null : num(shown) !== Math.round(want)); });
    const ok = JSON.stringify(s.stages) === JSON.stringify(AMBER_STAGES) && !labourBad.length && s.soilUnit === "%VWC";
    record("frontend", "frontend.amber.strings", ok ? "pass" : "fail", { vintage: s.vintage, stages: s.stages, labour_tiles: s.tiles, soil_unit: s.soilUnit, labour_mismatch: labourBad.map(([l]) => l) },
      { stages: AMBER_STAGES, labour_tiles: "labels and figures as the labour summary", soil_unit: "%VWC" }, ok ? null : "Amber's stage names, labour summary or soil unit differ from the approved values");
  } catch (err) {
    record("frontend", "frontend.amber.strings", "error", {}, {}, err.message);
  } finally { UI = saved; }
}

// Several vintages selected (docs/amber-ui-mapping.md, "Empty states with several
// vintages"): the current vintage + the one before, every Reading and labour,
// against domain_reality / labour_hours. One selection (~15 s), as the operator;
// the full matrix is scripts/amber-browser-check.mjs --only multivintage.
// Wind direction compass (frontend.amber.wind_compass), every user, cheaply: the current vintage at
// its shown range (dashboard legend + EXPAND headline) and the newest vintage without real wind, against
// the user's own raw sensor_readings (scripts/amber-wind.mjs; full matrix: amber-browser-check --only wind).
// Recorded once, in amberChecks, over all users.
const windRuns = [];
async function amberWind(page, u) {
  try {
    if (!(await page.evaluate(() => typeof window.__amberView?.windState === "function"))) { windRuns.push({ user: u.key, error: "Amber's test hook (__amberView.windState) is missing" }); return; }
    const range = await page.evaluate(() => { const b = document.querySelector('#climate-signals [data-period][aria-pressed="true"]'); return document.querySelector("#metric")?.value === "wind" && b ? b.dataset.period : "5D"; });
    const { truth, results } = await windCheck(page, { sels: (t) => [[t.current], ...t.vintages.filter((v) => !t.real.includes(v)).slice(-1).map((v) => [v])], ranges: [range], tips: false, shift: false });
    windRuns.push({ user: u.key, real: truth.real, cases: results.map((r) => ({ sel: r.sel.join("+"), panel: r.panel, expected: typeof r.expected === "number" ? r.expected : r.expected ?? null, problem: r.problem })) });
  } catch (err) { windRuns.push({ user: u.key, error: firstLine(err.message) }); }
}
function recordWind() {
  if (!windRuns.length) return;
  const errs = windRuns.filter((r) => r.error), probs = windRuns.flatMap((r) => (r.cases || []).filter((c) => c.problem).map((c) => `${r.user} ${c.sel} ${c.panel}: ${c.problem}`));
  record("frontend", "frontend.amber.wind_compass", probs.length ? "fail" : errs.length ? "error" : "pass",
    { users: windRuns.map((r) => r.user), real_wind_vintages: windRuns.find((r) => r.real)?.real ?? null, cases: windRuns.flatMap((r) => (r.cases || []).map((c) => `${r.user} ${c.sel} ${c.panel}: ${c.expected ?? "–"}`)).slice(0, 12), problems: probs.slice(0, 8), errors: errs.map((r) => `${r.user}: ${r.error}`) },
    { problems: [], errors: [] }, probs.length ? "the wind compass does not show the direction of the reading the headline shows (or shows one where there is none), or does not fit its tile" : errs.length ? errs[0].error : null);
}

// Climate Signals controls (frontend.amber.climate_controls; Operator B's QA notes 2026-11-23), every user:
// "View climate signals" opens the expanded view (item 1), the dashboard's chosen range stays put
// while switching through every Reading (item 7), and the labour summary never says NOW. Restores the reading and range it found.
const controlRuns = [];
async function amberControls(page, u) {
  const run = { user: u.key, problems: [] };
  try {
    await page.evaluate(() => { location.hash = "vineyard"; }); await page.waitForTimeout(400);
    const jump = page.locator("[data-climate-jump]").first();
    if (!(await jump.count())) run.problems.push("no 'View climate signals' link");
    else {
      await jump.click(); await page.waitForTimeout(600);
      const open = await page.evaluate(() => { const x = document.querySelector(".amb-expand"); return !!x && !x.hidden && x.getBoundingClientRect().height > 0; });
      if (!open) run.problems.push("'View climate signals' did not open the expanded view");
      await page.evaluate(() => document.querySelector("[data-close-expand]")?.click());
    }
    // The vintage picker's label follows the selection while it is open and after it closes (2026-11-24).
    { const lab = () => page.evaluate(() => ({ label: document.querySelector("#vintage-selection")?.textContent, want: [...state.vineyard.vintages].sort((a, b) => a - b).join(" + ") }));
      const cur = await page.evaluate(() => CURRENT);
      await page.evaluate(() => scrollTo(0, 0)); await page.click("#vintage-picker summary");
      await page.check(`#vintage-picker input[value="${cur - 1}"]`); await page.waitForTimeout(300);
      const open = await lab(); if (open.label !== open.want) run.problems.push(`vintage picker (open) shows "${open.label}", selection is ${open.want}`);
      await page.click("#vintage-picker summary"); await page.waitForTimeout(300);
      const closed = await lab(); if (closed.label !== closed.want) run.problems.push(`vintage picker (closed) shows "${closed.label}", selection is ${closed.want}`);
      await page.click("#vintage-picker summary"); await page.uncheck(`#vintage-picker input[value="${cur - 1}"]`); await page.click("#vintage-picker summary");
      await page.waitForFunction(() => !Object.values(window.__panelData || {}).some((p) => p.status === "rendering"), null, { timeout: 15000 }).catch(() => {}); }
    // Labour has no live reading: its summary rows are labelled by vintage, never NOW or the live marker (owner, 2026-11-24).
    const lab = await page.evaluate(() => { const t = document.querySelector("#amb-labour .amb-labour-tiles"); return t ? { now: /\bNOW\b/.test(t.innerText), marker: !!t.querySelector(".amb-now-swatch") } : null; });
    if (!lab) run.problems.push("no labour summary"); else if (lab.now || lab.marker) run.problems.push("the labour summary shows NOW / the live-reading marker");
    const pressed = () => page.evaluate(() => document.querySelector('#climate-signals .chart-controls [data-period][aria-pressed="true"]')?.dataset.period ?? null);
    const idle = () => page.waitForFunction(() => !Object.values(window.__panelData || {}).some((p) => p.status === "rendering"), null, { timeout: 15000 }).catch(() => {});
    const startReading = await page.evaluate(() => document.querySelector("#metric")?.value), startRange = await pressed();
    run.default_range = startRange;
    const pick = startRange === "1D" ? "30D" : "1D";
    await page.click(`#climate-signals .chart-controls [data-period="${pick}"]`); await idle();
    const ids = await page.evaluate(() => [...document.querySelectorAll("#metric option")].map((o) => o.value));
    const seen = [];
    for (const id of [...ids.filter((x) => x !== startReading), startReading]) {
      await page.selectOption("#metric", id); await idle(); await page.waitForTimeout(150);
      // A Reading that does not offer the chosen range keeps its own (app.js selectReading: "when it
      // offers it"; the Powdery Mildew Index offers 30D/1Y only); every other Reading must show it.
      const offered = await page.evaluate((p) => { const b = document.querySelector(`#climate-signals .chart-controls [data-period="${p}"]`); return !!b && !b.disabled; }, pick);
      const r = await pressed(); seen.push(`${id}:${r}${offered ? "" : ` (no ${pick})`}`);
      if (offered ? r !== pick : r == null) run.problems.push(offered ? `${id} showed ${r} after ${pick} was chosen` : `${id} shows no range`);
    }
    run.readings = seen.length;
    if (startRange && startRange !== pick) { await page.click(`#climate-signals .chart-controls [data-period="${startRange}"]`); await idle(); }
  } catch (err) { run.error = firstLine(err.message); }
  controlRuns.push(run);
}
function recordControls() {
  if (!controlRuns.length) return;
  const probs = controlRuns.flatMap((r) => r.problems.map((p) => `${r.user}: ${p}`)), errs = controlRuns.filter((r) => r.error);
  record("frontend", "frontend.amber.climate_controls", probs.length ? "fail" : errs.length ? "error" : "pass",
    { users: controlRuns.map((r) => r.user), default_ranges: controlRuns.map((r) => `${r.user}:${r.default_range ?? "–"}`), readings_checked: controlRuns.map((r) => r.readings ?? 0), problems: probs.slice(0, 8), errors: errs.map((r) => `${r.user}: ${r.error}`) },
    { problems: [], errors: [] }, probs.length ? "'View climate signals' does not open the expanded view, switching Readings changes the chosen range, the labour summary says NOW, or the vintage picker's label does not follow the selection" : errs.length ? errs[0].error : null);
}

// Powdery Mildew Index (frontend.amber.pmi_panel; docs/POWDERY-MILDEW-INDEX.md), every user: for the
// current vintage and the one before, the panel's headline (latest chip) and the Amber chart's end
// marker equal the newest PMI the database gives THIS user (pmi_daily under their RLS) at or before
// the view's as-of; with none (before the estimated season), no headline, no line, and the engine's
// note says when it starts. Operators and customers must both get rows (same visibility as GDD).
const pmiRuns = [];
async function amberPmi(page, u) {
  const run = { user: u.key, cases: [], problems: [] };
  try {
    const r = await pmiCheck(page);
    run.cases = r.cases; run.rows = r.rows; run.problems = r.problems;
    if (u.role === "operator" || u.role === "customer") for (const [v, n] of Object.entries(r.rows)) if (!(n > 0)) run.problems.push(`${v}: no pmi_daily rows for this ${u.role}`);
  } catch (err) { run.error = firstLine(err.message); }
  pmiRuns.push(run);
}
function recordPmi() {
  if (!pmiRuns.length) return;
  const probs = pmiRuns.flatMap((r) => r.problems.map((p) => `${r.user}: ${p}`)), errs = pmiRuns.filter((r) => r.error);
  record("frontend", "frontend.amber.pmi_panel", probs.length ? "fail" : errs.length ? "error" : "pass",
    { users: pmiRuns.map((r) => r.user), rows: pmiRuns.map((r) => `${r.user}:${JSON.stringify(r.rows ?? {})}`),
      cases: pmiRuns.flatMap((r) => (r.cases || []).map((c) => `${r.user} ${c.v} ${c.k}: db ${c.db ?? "–"} chip ${c.chip ?? "–"}`)).slice(0, 12),
      problems: probs.slice(0, 8), errors: errs.map((r) => `${r.user}: ${r.error}`) },
    { problems: [], errors: [] }, probs.length ? "the Powdery Mildew Index headline or end marker differs from the database's latest value, or shows a value before the season" : errs.length ? errs[0].error : null);
}

async function amberMultiVintage(page) {
  const saved = UI; UI = { ui: "amber", tag: null };
  try {
    if (!(await page.evaluate(() => !!window.__amberView?.selectVintages))) { record("frontend", "frontend.amber.multi_vintage_panels", "error", {}, {}, "Amber's test hook (__amberView.selectVintages) is missing"); return; }
    const before = await page.evaluate(() => [...state.vineyard.vintages]);
    const { truth, results: r } = await multiVintageCheck(page, { pick: (t) => [[t.current - 1, t.current]] });
    // The current vintage's live soil moisture as drawn (chart, tile, EXPAND): alone and with
    // the previous vintage, shortest and longest range (8 cases; the full matrix is
    // scripts/amber-browser-check.mjs --only soillive).
    const saveReading = await page.evaluate(() => document.querySelector("#metric")?.value);
    const soil = await soilLiveCheck(page, { pick: (t) => [[t.current], [t.current - 1, t.current]], ranges: ["1D", "1Y"] });
    await page.evaluate((id) => { const m = document.querySelector("#metric"); if (m && id && m.value !== id) { m.value = id; m.dispatchEvent(new Event("change")); } }, saveReading);
    await page.evaluate((vs) => window.__amberView.selectVintages(vs), before);
    const sbad = soil.results.filter((x) => x.problem);
    record("frontend", "frontend.amber.soil_live", sbad.length ? "fail" : "pass",
      { current: soil.truth.current, probe_blocks: soil.truth.probeBlocks, cases: soil.results.length, problems: sbad.map((b) => `${b.sel.join("+")} ${b.panel}: ${b.problem}`).slice(0, 8) },
      { problems: [] }, sbad.length ? "live soil moisture for the current vintage is in the database but not drawn on the dashboard" : null);
    // Axis labels on every reading x range, current vintage alone and with the previous one, at
    // this viewport (dashboard chart only; EXPAND, phone and every selection: amber-browser-check).
    try {
      const lab = await labelSweep(page, { sels: (vs, cur) => [[cur], [cur - 1, cur]], expand: false, atlas: false });
      const lbad = lab.filter((x) => x.problem);
      record("frontend", "frontend.amber.chart_labels", lbad.length ? "fail" : "pass",
        { charts: lab.length, problems: lbad.map((b) => `${b.case} ${b.where}: ${b.problem}`).slice(0, 8) },
        { problems: [] }, lbad.length ? "chart axis labels overlap or repeat" : null);
    } catch (err) { record("frontend", "frontend.amber.chart_labels", "error", {}, {}, err.message); }
    await page.evaluate((vs) => window.__amberView.selectVintages(vs), before);
    const bad = r.filter((x) => x.problem);
    record("frontend", "frontend.amber.multi_vintage_panels", bad.length ? "fail" : "pass",
      { selection: [truth.current - 1, truth.current], panels: r.length, problems: bad.map((b) => `${b.panel}: ${b.problem}`).slice(0, 8), labour_data: truth.real.labhours },
      { problems: [] }, bad.length ? "with several vintages selected, a panel is empty or wrong although a selected vintage has data (or a vintage without data is not noted)" : null);
  } catch (err) {
    record("frontend", "frontend.amber.multi_vintage_panels", "error", {}, {}, err.message);
  } finally { UI = saved; }
}

// ---- first-load speed (frontend.perf.*) ------------------------------------------
// A returning visit as each user, measured the way scripts/amber-perf.mjs measures (the same
// in-page probe): the signed-in session from that user's run above, in a FRESH browser context
// (cold cache, new connections), normal connection, 1440 px. Timed from navigation start:
//   first_content   -- the Vineyard page shell is on screen (the P3 "dashboard shown" rule);
//   tiles_populated -- all six Climate Signals tiles hold the engine's values.
// Warning (MEDIUM in the daily report, never RED) above about twice the after-fix production
// numbers (2026-12-07, docs/DAILY-CHECKS.md): a slow day is noted, a real regression shows.
// One measurement per user, the slower user counts; about 5-10 s per user.
const PERF_USERS = ["operator", "customer"];
const PERF_LIMITS_MS = { first_content: 4000, tiles_populated: 6000 };
const perfSessions = new Map();
async function perfChecks(browser) {
  if (!perfSessions.size) return;
  const per = {};
  for (const [key, { state, url }] of perfSessions) {
    try {
      const r = await perfMeasure(browser, { storageState: state, url, timeoutMs: 45_000 });
      await r.context.close();
      per[key] = { first_paint: r.marks.first_paint ?? null, fcp: r.marks.fcp ?? null, first_content: r.marks.first_content ?? null,
        tiles_populated: r.marks.tiles_populated ?? null, chart_drawn: r.marks.chart_drawn ?? null, requests: r.requests };
    } catch (err) { per[key] = { error: firstLine(err.message) }; }
  }
  for (const k of ["first_content", "tiles_populated"]) {
    const limit = PERF_LIMITS_MS[k];
    const vals = Object.entries(per).map(([u, m]) => [u, m[k]]);
    const errs = Object.entries(per).filter(([, m]) => m.error).map(([u, m]) => `${u}: ${m.error}`);
    const missing = vals.filter(([, v]) => v == null).map(([u]) => u);
    const worst = Math.max(...vals.map(([, v]) => v ?? 0));
    const observed = { ms: Object.fromEntries(vals), worst_ms: missing.length ? null : worst, users: per };
    const label = k === "first_content" ? "the Vineyard page" : "all six Climate Signals tiles";
    if (errs.length) record("frontend", `frontend.perf.${k}`, "error", observed, { max_ms: limit }, errs.join("; "));
    else if (missing.length) record("frontend", `frontend.perf.${k}`, "warn", observed, { max_ms: limit }, `${label} not shown within 45 s of opening the page (${missing.join(", ")})`);
    else if (worst > limit) record("frontend", `frontend.perf.${k}`, "warn", observed, { max_ms: limit }, `${label} took ${(worst / 1000).toFixed(1)} s to appear (limit ${limit / 1000} s)`);
    else record("frontend", `frontend.perf.${k}`, "pass", observed, { max_ms: limit });
  }
}

// ---- main ------------------------------------------------------------------------
const startedAt = new Date();
const served = await detectUi();
log(`UI: "/" serves ${served.defaultUi}${served.other ? `; ${served.other.ui} also at ${served.other.path}` : ""}; Amber gate ${served.gate == null ? "n/a" : served.gate ? "on (operator only on Amber)" : "off"}`);
log(`plan: ${served.plan.map((p) => `${p.ui}${p.tag ? ` (IDs frontend.${p.tag}.*)` : ""} at ${new URL(p.url).pathname}: ${p.users.join(", ")}`).join(" | ")}`);
if (flag("detect-only")) process.exit(0);
const executablePath = arg("chrome") ?? process.env.CHROME_PATH;
const browser = await chromium.launch(executablePath ? { executablePath, headless: true } : { channel: "chrome", headless: true });
try {
  const only = arg("users")?.split(",").map((k) => k.trim());
  if (only?.some((k) => !USERS.some((u) => u.key === k))) throw new Error(`--users: unknown key in ${only.join(",")}`);
  for (const step of served.plan) {
    UI = { ui: step.ui, tag: step.tag };
    for (const u of USERS.filter((u) => (!only || only.includes(u.key)) && step.users.includes(u.key))) await runUser(browser, u, step.url);
  }
  UI = { ui: null, tag: null };
  await perfChecks(browser);
  await amberChecks(browser, served);
} finally {
  await browser.close();
}

if (DRY) {
  log(`dry run: ${results.length} results, not recorded`);
} else {
  const url = process.env.HEALTH_WRITER_DB_URL;
  if (!url) throw new Error("HEALTH_WRITER_DB_URL is not set");
  const db = new pg.Client({ connectionString: url, statement_timeout: 15_000 });
  await db.connect();
  try {
    const { rows: [{ id }] } = await db.query("select system_health.record_run('p3_frontend', $1) as id", [startedAt.toISOString()]);
    for (const r of results) {
      await db.query("select system_health.record_result($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)",
        [id, r.layer, r.check_id, r.status, JSON.stringify(r.observed), JSON.stringify(r.expected), r.detail]);
    }
    log(`recorded run ${id}: ${results.length} results`);
  } finally {
    await db.end();
  }
}
// Check results, failures included, are recorded above and reported by the
// health tools and the daily systems check. This run itself fails (and GitHub
// emails about it) only when it could not run or record: a thrown error.
const bad = results.filter((r) => r.status !== "pass").length;
log(`${results.length} results, ${bad} not passing${bad && !DRY ? " (recorded; see the health report)" : ""}`);
