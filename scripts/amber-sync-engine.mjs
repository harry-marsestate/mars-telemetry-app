#!/usr/bin/env node
// Builds the Amber UI's engine from the classic dashboard, so both apps run
// the same data rules (docs/amber-ui-mapping.md, "How Amber is built").
//
//   node scripts/amber-sync-engine.mjs          # write web/amber/engine/*
//   node scripts/amber-sync-engine.mjs --check  # exit 1 if the files are stale
//
// Input:  archive/classic-ui/index.html (classic; never modified here)
// Output: web/amber/engine/engine.js (classic's inline <script> blocks, in order, + PATCHES)
//
// Every patch must match exactly `count` times or the sync fails: if classic
// changes under a patch, the build stops instead of silently diverging.
// Patches are hooks (layout, colour, readability, the pre-go operator gate);
// none changes a data rule, a query or an auth call's behaviour.
import { createHash } from "node:crypto";
import { SOIL_UNIT_FIXES } from "./soil-unit-fixes.mjs";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "archive/classic-ui/index.html");
const OUT = join(ROOT, "web/amber/engine");
const CHECK = process.argv.includes("--check");

const html = readFileSync(SRC, "utf8");
const srcSha = createHash("sha256").update(html).digest("hex");

// ---- extract -------------------------------------------------------------
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (blocks.length !== 7) throw new Error(`expected 7 inline <script> blocks in classic, found ${blocks.length}`);
let js = blocks.map((b, i) => `/* ---- classic <script> block ${i + 1} of ${blocks.length} ---- */\n${b}`).join("\n;\n");


// ---- patches --------------------------------------------------------------
const WHY_PBL = "Daily check RED 2026-11-30 (frontend.latest.consistent): per-reading-latest ended every block's probe series at the newest reading of ANY of the viewer's blocks (latest_reading with no block). Once one block's station went silent for more than a day (marssm1, Block 3, last reading 05:12 UTC 2026-11-28), that block's 1D window (ending at the other blocks' newest) held none of its points while 5D/30D still reached them: its latest changed with the range (1D null, 5D/30D 72.63). A per-block probe series (soil_moisture_<d>in, the only readings stored per block) now ends at THAT block's own newest stored reading (latest_reading with p_block, the viewer's rows under RLS), the same on every range; blocks with live data still end at their own newest. Station-wide readings, compare mode, archived vintages and the shared as-of (LIVE/DELAYED badge) are unchanged; no value is invented or filled.";
const PATCHES = [
  {
    name: "google-redirect-root",
    why: "Google sign-in returns to the site root, exactly as classic's call does from '/'. '/amber/' is not on the auth redirect allow-list; with Amber the default, '/' redirects to Amber (docs/UI-SWITCH.md).",
    find: "redirectTo: window.location.origin + window.location.pathname",
    replace: "redirectTo: window.location.origin + '/'",
    count: 2,
  },
  {
    name: "pre-go-operator-gate",
    why: "Until the owner says go, /amber/ is for operators (incl. admins) only; anyone else is sent to '/' before any panel renders. Front end only; RLS is unchanged. Removed at go by setting window.AMBER_REQUIRE_OPERATOR = false in web/amber/index.html.",
    find: "function showDashboard(){",
    replace: `function showDashboard(){
  /* AMBER PATCH pre-go-operator-gate */
  if(window.AMBER_REQUIRE_OPERATOR && showDashboard._roleFor !== _userRolePromise){
    const pr = getCurrentUserRole();
    pr.then(r=>{ if(r==='operator'){ showDashboard._roleFor = pr; showDashboard(); } else { location.replace('/'); } });
    return;
  }`,
    count: 1,
  },
  {
    name: "layout-hook",
    why: "Lets Amber arrange the panels renderTab built (sections, Reading selector, sub-tabs) before they render, so chart widths are measured in the Amber layout. Waits for the Amber modules (window.AMBER_READY, 3 s fallback) so the first render always gets the layout.",
    find: "  await nextFrame();\n  await Promise.allSettled(pending.map(f=>f()));",
    replace: "  /* AMBER PATCH layout-hook */\n  if(window.AMBER_READY) await window.AMBER_READY;\n  try{ window.AMBER_LAYOUT?.(tab, host, c, isOperator, pending); }catch(e){ console.error('AMBER_LAYOUT', e); }\n  await nextFrame();\n  await Promise.allSettled(pending.map(f=>f()));\n  try{ window.AMBER_AFTER_RENDER?.(tab, host, c, isOperator); }catch(e){ console.error('AMBER_AFTER_RENDER', e); }",
    count: 1,
  },
  {
    name: "boot-after-auth-init",
    why: "Registers the auth listener only after supabase-js has restored the stored session, as happens in classic by timing (its large inline script). Without it the separately loaded engine also caught the restore's SIGNED_IN and ran the whole session gate twice (13 duplicate reads per load).",
    find: "consumeEmailLink().catch(err=>{ console.error('consumeEmailLink failed', err); }).finally(()=>{",
    replace: "/* AMBER PATCH boot-after-auth-init */\nsb.auth.getSession().catch(()=>{}).then(()=>consumeEmailLink()).catch(err=>{ console.error('consumeEmailLink failed', err); }).finally(()=>{",
    count: 1,
  },
  {
    name: "chat-stop-before-text",
    why: "Stop (Amber's Send/Stop button aborts the request): an abort before any answer text arrived shows 'Stopped.' instead of a connection error. Classic has no Stop control.",
    find: "  if(error){\n    const err = await chatClassifyError(error);",
    replace: "  if(error && ac.signal.aborted){ am.state='error'; am.err={kind:'stopped'}; chatChanged(am); chatAnnounce(am); return; } /* AMBER PATCH chat-stop-before-text */\n  if(error){\n    const err = await chatClassifyError(error);",
    count: 1,
  },
  {
    name: "chat-stop-mid-stream",
    why: "Stop during streaming: text already shown stays as a partial answer (classic's existing 'partial' state); with no text yet it reads 'Stopped.'.",
    find: "    am.err = navigator.onLine===false ? {kind:'offline'} : {kind:'server', detail:failed||'no response'};",
    replace: "    am.err = ac.signal.aborted ? {kind:'stopped'} : navigator.onLine===false ? {kind:'offline'} : {kind:'server', detail:failed||'no response'}; /* AMBER PATCH chat-stop-mid-stream */",
    count: 1,
  },
  {
    name: "chat-stopped-text",
    why: "The message for a stopped answer.",
    find: "  server:  'Something went wrong reaching the assistant.'\n};",
    replace: "  server:  'Something went wrong reaching the assistant.',\n  stopped: 'Stopped. Ask again, or edit your question.' /* AMBER PATCH chat-stopped-text */\n};",
    count: 1,
  },
  {
    name: "scroll-all-ranges",
    why: "Period shifting (B4): Amber's previous/next arrows move 1D and 5D views too (classic scrolled only 30D/1Y). Same offset (state.scrollDays) and clamping (scrollLimits); classic's own controls never set an offset on 1D/5D, so classic behaviour is unchanged.",
    find: "  if(!scrollDays || (range!=='30D' && range!=='1Y')) return anchor;\n  const d=new Date(anchor); d.setDate(d.getDate()-scrollDays);\n  const {lo, hi}=scrollLimits(anchor, v, o);",
    replace: "  if(!scrollDays) return anchor; /* AMBER PATCH scroll-all-ranges */\n  const d=new Date(anchor); d.setDate(d.getDate()-scrollDays);\n  const {lo, hi}=ambScrollLimits(anchor, v, range, o);",
    count: 1,
  },
  {
    name: "scroll-limits-by-range",
    why: "Period shifting (B4): classic's earliest window end is sized for 30D (Dec 1 / Jan 31). For 1D/5D the earliest end is the vintage's first day plus that range's own span; 30D/1Y keep classic's limits.",
    find: "function scrollLimits(anchor, v, o){",
    replace: "function ambScrollLimits(anchor, v, range, o){ /* AMBER PATCH scroll-limits-by-range */\n  const L=scrollLimits(anchor, v, o), R=RANGES[range];\n  if(range!=='1D' && range!=='5D') return L;\n  const full=!!(o && o.fullYear);\n  const first=full ? +pacificWallTime(v===FIRST_VINTAGE ? `${v}-01-01` : `${v-1}-11-01`,0,0) : +new Date(v,3,1);\n  return {lo:new Date(Math.min(first + R.n*R.stepH*3600e3, +anchor)), hi:L.hi};\n}\nfunction scrollLimits(anchor, v, o){",
    count: 1,
  },
  {
    name: "chat-tab-no-greeting",
    why: "Ask Mars start (A3/item 5): the page opens on the mockup's start (MARS, Ask Mars, four suggestions), with no default assistant greeting. Uses the engine's own skipGreeting option, as classic's floating window does.",
    find: "chatMakeView({surface:'tab', log:LOG, input:$('#chatin'), send:$('#send'),\n  visible:()=> typeof state!=='undefined' && state.tab==='chat'});",
    replace: "chatMakeView({surface:'tab', log:LOG, input:$('#chatin'), send:$('#send'),\n  visible:()=> typeof state!=='undefined' && state.tab==='chat', skipGreeting:true}); /* AMBER PATCH chat-tab-no-greeting */",
    count: 1,
  },
  ...SOIL_UNIT_FIXES.map((f) => ({ ...f, why: "Soil probes are %VWC (vendor-confirmed 2026-11-20); classic still says sensor units (scripts/soil-unit-fixes.mjs)." })),
  {
    name: "multi-vintage-panel-vintages",
    why: "Several vintages selected: a panel shows every selected vintage that has data and is a placeholder only when none has (classic blocked the whole panel when any one vintage had no data, e.g. labour for 2026 + 2027). Per vintage it applies classic's own two gates (seasonGate, realOnlyBlocked) unchanged; the vintages without data are left out of the render and reported as panelStatus `missing`. One vintage, or none with data: exactly classic's behaviour. No query, data rule or visibility changes.",
    find: "function seasonGate(p, c){",
    replace: "/* AMBER PATCH multi-vintage-panel-vintages: the selected vintages a panel has data for, by classic's own gates. */\nfunction ambPanelCtx(p, c){\n  const vs=c.vintages && c.vintages.length ? c.vintages : [c.primary];\n  if(vs.length<2) return {ctx:c, missing:[]};\n  const domain=PANEL_DOMAIN[p.id];\n  const has=v => !seasonGate(p, {...c, vintages:[v], primary:v}) && !(domain && realOnlyBlocked(domain, PANEL_REAL_EXTRA[p.id]?.has(v) ? [] : [v]));\n  const kept=vs.filter(has), missing=vs.filter(v => !kept.includes(v));\n  if(!kept.length || !missing.length) return {ctx:c, missing:[]};\n  return {ctx:{...c, vintages:kept, primary:kept.includes(c.primary) ? c.primary : Math.max(...kept)}, missing};\n}\nfunction seasonGate(p, c){",
    count: 1,
  },
  {
    name: "multi-vintage-panel-run",
    why: "Uses multi-vintage-panel-vintages in both panel run closures (makePanel, refreshPanelRun): the gates and the render get the vintages with data; status 'rendering' carries `missing` for Amber's quiet note.",
    find: "    paintPanelLatest(p, hd, c, undefined);\n    const gate = seasonGate(p, c);\n    if(gate){\n      body.innerHTML='';\n      body.appendChild(seasonGateState(gate, p.id));\n      panelStatus(p.id, 'placeholder', {vintage: gate.v, reason: noDataReason(gate.v)});\n      return;\n    }\n    const domain = PANEL_DOMAIN[p.id];\n    if(domain && realOnlyBlocked(domain, c.vintages.filter(v => !PANEL_REAL_EXTRA[p.id]?.has(v)))){\n      body.innerHTML='';\n      body.appendChild(realOnlyEmptyState(p.title, c.vintages.find(v => !isDomainReal(domain, v)) ?? c.primary));\n      panelStatus(p.id, 'placeholder', {vintage: c.primary, reason: NO_DATA_TEXT});\n      return;\n    }\n    panelStatus(p.id, 'rendering', {tab:c.tab, vintage:c.primary, range:state.range[p.id]||'5D'});\n    await renderPanelBody(p, body, hd, c, unitEl);",
    replace: "    paintPanelLatest(p, hd, c, undefined);\n    const {ctx:cv, missing:ambMissing} = ambPanelCtx(p, c); /* AMBER PATCH multi-vintage-panel-run */\n    const gate = seasonGate(p, cv);\n    if(gate){\n      body.innerHTML='';\n      body.appendChild(seasonGateState(gate, p.id));\n      panelStatus(p.id, 'placeholder', {vintage: gate.v, reason: noDataReason(gate.v)});\n      return;\n    }\n    const domain = PANEL_DOMAIN[p.id];\n    if(domain && realOnlyBlocked(domain, cv.vintages.filter(v => !PANEL_REAL_EXTRA[p.id]?.has(v)))){\n      body.innerHTML='';\n      body.appendChild(realOnlyEmptyState(p.title, cv.vintages.find(v => !isDomainReal(domain, v)) ?? cv.primary));\n      panelStatus(p.id, 'placeholder', {vintage: cv.primary, reason: NO_DATA_TEXT});\n      return;\n    }\n    panelStatus(p.id, 'rendering', {tab:cv.tab, vintage:cv.primary, range:state.range[p.id]||'5D', missing:ambMissing});\n    await renderPanelBody(p, body, hd, cv, unitEl);",
    count: 2,
  },
  {
    name: "compare-bars-no-zero-fill",
    why: "Several vintages, precipitation and irrigation (grouped bars): a missing reading stays missing (null, drawn as no bar) instead of classic's `v||0`, so a vintage or day without data is never shown as 0 in. Real zeros are unchanged.",
    find: "const groups=series[0].s.map((p,i)=>({lbl:p.lbl, v:series.map(x=>x.s[i].v||0)}));",
    replace: "const groups=series[0].s.map((p,i)=>({lbl:p.lbl, v:series.map(x=>x.s[i]?.v ?? null)})); /* AMBER PATCH compare-bars-no-zero-fill */",
    count: 2,
  },
  {
    name: "compare-axis-current-vintage",
    why: "Comparing vintages with the current one selected: the shared axis (1D/5D/30D) ends at the current vintage's latest reading, mapped to the same calendar date in each compared vintage (same calendar dates, as the caption says). Classic ended it on Oct 31, which for a vintage that started Nov 1 is next October, so the current vintage drew nothing on every reading. Comparisons of finished vintages keep Oct 31; 1Y keeps its full-vintage-year window. No query or data rule changes.",
    find: "function seriesEndReal(v, align){\n  if(!align && v===CURRENT) return currentRealAnchor();\n  return new Date(v, 9, 31, 23, 59, 59, 999);\n}",
    replace: "function seriesEndReal(v, align){\n  if(!align && v===CURRENT) return currentRealAnchor();\n  if(align && typeof state!=='undefined' && state.vineyard?.vintages?.includes(CURRENT)){ /* AMBER PATCH compare-axis-current-vintage */\n    const a = realClimateAsOfCurrentTs ? new Date(realClimateAsOfCurrentTs) : currentRealAnchor();\n    const d = new Date(a); d.setFullYear(a.getFullYear() - (CURRENT - v));\n    return d;\n  }\n  return new Date(v, 9, 31, 23, 59, 59, 999);\n}",
    count: 1,
  },
  {
    name: "compare-30d-vintage-start",
    why: "Operator B QA 2026-11-23 (item 4): comparing vintages on 30D with the current vintage selected, the shared window ended at the current vintage's latest reading, so in a vintage's first month it began before Nov 1 (e.g. 25 Oct - 23 Nov): every line started part-way in and a closed vintage (2026) stopped at the current one's date. The window now never starts before the vintage year's first day: it ends no earlier than Dec 1 (Nov 1 - 30, classic's own earliest 30-day window, scrollLimits), on the same calendar dates for every compared vintage. A closed vintage then spans the whole window; the current one draws up to its latest reading. 1D/5D/1Y, single-vintage views and later windows are unchanged. No query or data rule changes.",
    find: "function applyScroll(anchor, v, range, scrollDays, o){",
    replace: "function ambCompare30dFloor(end, v, range, align){ /* AMBER PATCH compare-30d-vintage-start */\n  if(range!=='30D' || !align) return end;\n  const first=+pacificWallTime(`${v-1}-12-01`,0,0); // same calendar date for every compared vintage (2022 included)\n  return +end<first ? new Date(first) : end;\n}\nfunction applyScroll(anchor, v, range, scrollDays, o){",
    count: 1,
  },
  {
    name: "compare-30d-vintage-start-series",
    why: "Uses compare-30d-vintage-start in the climate series builders (sensor readings and the derived daily series), the windows every compared line is read with.",
    find: "applyScroll(realClimateSeriesEnd(metric, v, opts.align), v, range, opts.scrollDays, climateScroll(metric, opts))",
    replace: "ambCompare30dFloor(applyScroll(realClimateSeriesEnd(metric, v, opts.align), v, range, opts.scrollDays, climateScroll(metric, opts)), v, range, opts.align)",
    count: 1,
  },
  {
    name: "compare-30d-vintage-start-derived",
    why: "Part of compare-30d-vintage-start (see that patch): the derived daily series (GDD, diurnal range, VPD, ET0).",
    find: "applyScroll(realClimateSeriesEnd(field, v, opts.align), v, range, opts.scrollDays, climateScroll(field, opts))",
    replace: "ambCompare30dFloor(applyScroll(realClimateSeriesEnd(field, v, opts.align), v, range, opts.scrollDays, climateScroll(field, opts)), v, range, opts.align)",
    count: 1,
  },
  {
    name: "soil-compare-probe-line",
    why: "Owner decision 2026-11-21: comparing vintages, a vintage with on-site soil probes (2027 on; the estate 0-7 cm series ended at the Nov 13 cutover) draws its live probe average at the selected depth over the viewer's own blocks, named '<year> · probes <d> in'; the other vintages are named '<year> · 0–7 cm model'. Different measurements, so the legend says which is which and Amber hides the 0-7 cm target band while a probe line is shown. Same reads the single-vintage probe view makes; visibility unchanged.",
    find: "  if(c.compare){\n    return Promise.all(c.vintages.map(async v => ({\n      name: String(v), color: VCOLOR[v],\n      pts: isRealClimateVintage(metric, v)\n        ? await buildSeriesReal(metric, 'estate', v, c.range, {align:c.align, scrollDays:c.scrollDays})\n        : await meanSeriesReal(metric, c.blocks, v, c.range, {align:c.align, scrollDays:c.scrollDays})\n    })));\n  }",
    replace: "  if(c.compare){\n    /* AMBER PATCH soil-compare-probe-line: a vintage with on-site probes (2027 on) has no estate\n       0-7 cm series after the Nov 13 cutover; it draws its live probe average at the selected depth\n       over the viewer's blocks, labelled as probes, and the model vintages are labelled as such. */\n    const probe = v => metric==='soil_moisture' && hasDepthSoil(v);\n    const anyProbe = c.vintages.some(probe), depth = soilDepth();\n    return Promise.all(c.vintages.map(async v => ({\n      name: probe(v) ? `${v} · probes ${depth} in` : anyProbe ? `${v} · 0–7 cm model` : String(v), color: VCOLOR[v],\n      pts: probe(v)\n        ? await meanSeriesReal(depthKey(depth), c.blocks, v, c.range, {align:c.align, scrollDays:c.scrollDays, ...(c.range==='1Y' ? {end:pacificWallTime(`${v}-11-01`,0,0)} : {})}) /* 1Y: the vintage year, as the other climate series */\n        : isRealClimateVintage(metric, v)\n        ? await buildSeriesReal(metric, 'estate', v, c.range, {align:c.align, scrollDays:c.scrollDays})\n        : await meanSeriesReal(metric, c.blocks, v, c.range, {align:c.align, scrollDays:c.scrollDays})\n    })));\n  }",
    count: 1,
  },
  {
    name: "1y-newest-bucket-mean",
    why: "Owner, 2026-11-22: on 1Y every month bucket, the newest (and a partial current month) included, shows the same aggregate as every other month (the monthly mean, or the sum for flux readings). withLatest() put the latest single reading on the newest bucket on every range, so 1Y's last month read a point-in-time value (solar 2026 Oct: 0 at night; 2027 Nov: 11). 1D/5D/30D keep the latest-reading rule. pts.latest (chip, tooltip lead) is unchanged.",
    find: "function withLatest(pts, latest, key, v){",
    replace: "function withLatest(pts, latest, key, v, range){ /* AMBER PATCH 1y-newest-bucket-mean: range */",
    count: 1,
  },
  {
    name: "1y-newest-bucket-mean-keep",
    why: "Part of 1y-newest-bucket-mean (see that patch): passes the range to withLatest().",
    find: "  if(!FLUX_INTERVAL[key] && idx>=0) pts[idx].v = latest.v;",
    replace: "  // AMBER PATCH 1y-newest-bucket-mean: 1Y buckets are months; the newest keeps its month's aggregate.\n  if(!FLUX_INTERVAL[key] && idx>=0 && range!=='1Y') pts[idx].v = latest.v;",
    count: 1,
  },
  {
    name: "1y-newest-bucket-mean-series",
    why: "Part of 1y-newest-bucket-mean (see that patch): passes the range to withLatest().",
    find: "  return withLatest(pts, latest, metric, v);",
    replace: "  return withLatest(pts, latest, metric, v, range);",
    count: 1,
  },
  {
    name: "1y-newest-bucket-mean-derived",
    why: "Part of 1y-newest-bucket-mean (see that patch): passes the range to withLatest().",
    find: "  }), latest, field, v);",
    replace: "  }), latest, field, v, range);",
    count: 1,
  },
  {
    name: "1y-newest-bucket-mean-blocks",
    why: "Part of 1y-newest-bucket-mean (see that patch): passes the range to withLatest().",
    find: "  }), latest, metric, v);",
    replace: "  }), latest, metric, v, range);",
    count: 2,
  },
  {
    name: "1y-probe-calendar-months",
    why: "Owner, 2026-11-22: 1Y buckets are the vintage's calendar months (Nov-Oct, Pacific). The probe depth keys were not in CLIMATE_KEYS, so the per-depth soil charts used a rolling 12 x 30-day window whose newest bucket was labelled 'Oct' while holding November readings.",
    find: "  return (range==='1Y' && CLIMATE_KEYS.has(key)) ? { start:pacificWallTime(`${v-1}-11-01`,0,0), end:pacificWallTime(`${v}-11-01`,0,0) } : null;",
    replace: "  /* AMBER PATCH 1y-probe-calendar-months: the on-site probe depths (soil_moisture_<d>in) use the vintage's calendar months on 1Y too. */\n  return (range==='1Y' && (CLIMATE_KEYS.has(key) || /^soil_moisture_\\d+in$/.test(key))) ? { start:pacificWallTime(`${v-1}-11-01`,0,0), end:pacificWallTime(`${v}-11-01`,0,0) } : null;",
    count: 1,
  },
  {
    name: "consent-gate",
    why: "Terms/Privacy consent (owner, 2026-11-22): after any sign-in, before the profile, role or any data is read, Amber's acceptance step (web/amber/consent.js) runs; a user without consent to the current documents accepts or is signed out. The server enforces it too (current_role_name() is 'pending' without consent), so this only decides what the user sees.",
    find: "  _userRolePromise=null; /* always re-check fresh, not a stale cached role from a prior session */",
    replace: "  /* AMBER PATCH consent-gate: the Terms/Privacy acceptance step comes first. */\n  if(window.AMBER_READY) await window.AMBER_READY;\n  if(typeof window.AMBER_CONSENT_GATE==='function' && !(await window.AMBER_CONSENT_GATE(session))) return;\n  _userRolePromise=null; /* always re-check fresh, not a stale cached role from a prior session */",
    count: 1,
  },
  {
    name: "per-reading-latest",
    why: "Daily check RED 2026-11-28: every current-vintage reading's view ended at real_climate_as_of_ts, the OLDEST newest-reading over the required series, so one silent station (marssm1, Block 3 soil, battery down since 05:12 UTC) pinned the wind headline, its compass and every other reading to 05:12 although wind, air, humidity, rain, solar and the other blocks' probes were current. Each raw sensor reading of the current vintage now ends at its OWN newest stored reading: latest_reading() (the RPC the headlines already use; in force, real sources, the viewer's own rows under RLS) with no block, so a block reading ends at the newest of the viewer's blocks and a silent block's line simply stops. The current vintage's soil reading is its probes (as in real_climate_as_of_ts), so 'soil_moisture' takes the probes' newest. A reading without its own answer keeps the shared as-of; derived daily readings, comparisons, archived vintages, anomalies and the LIVE/DELAYED badge are unchanged. No data rule, query result or visibility changes.",
    find: "let realClimateAsOfCurrentTs = null;",
    replace: "let realClimateAsOfCurrentTs = null;\n/* AMBER PATCH per-reading-latest: metric -> its own newest stored reading in the CURRENT vintage (latest_reading, the viewer's rows). */\nlet REAL_METRIC_NEWEST = new Map();\nasync function ambMetricNewest(){\n  try{\n    const asOf = new Date(Date.now() + 5*60e3).toISOString(); // ingest rejects rows more than 5 min ahead\n    const keys = REAL_CLIMATE_RAW_METRICS.filter(m => m !== 'soil_moisture');\n    const got = await Promise.all(keys.map(m => sb.rpc('latest_reading', { p_metric:m, p_block:null, p_vintage:CURRENT, p_as_of:asOf, p_agg:'avg' })\n      .then(r => [m, r.error ? null : (r.data?.[0]?.t ?? null)], () => [m, null])));\n    const map = new Map(got.filter(([, t]) => t).map(([m, t]) => [m, new Date(t)]));\n    const probes = [...map].filter(([m]) => /^soil_moisture_\\d+in$/.test(m)).map(([, t]) => +t);\n    if(probes.length) map.set('soil_moisture', new Date(Math.max(...probes)));\n    return map;\n  }catch(e){ console.error('per-reading latest', e); return new Map(); }\n}",
    count: 1,
  },
  {
    name: "per-reading-latest-fetch",
    why: "Part of per-reading-latest (see that patch): the per-reading newest instants are read alongside the shared as-of, in parallel, once per session like it.",
    find: "async function refreshRealClimateVintages(){\n  try{",
    replace: "async function refreshRealClimateVintages(){\n  const ambNewestP = ambMetricNewest(); /* AMBER PATCH per-reading-latest */\n  try{",
    count: 1,
  },
  {
    name: "per-reading-latest-store",
    why: "Part of per-reading-latest (see that patch).",
    find: "    if(!asOfTs.error && asOfTs.data) realClimateAsOfCurrentTs = new Date(asOfTs.data);",
    replace: "    if(!asOfTs.error && asOfTs.data) realClimateAsOfCurrentTs = new Date(asOfTs.data);\n    REAL_METRIC_NEWEST = await ambNewestP; /* AMBER PATCH per-reading-latest */",
    count: 1,
  },
  {
    name: "per-reading-latest-end",
    why: "Part of per-reading-latest (see that patch): realClimateSeriesEnd() returns the reading's own newest instant (same gates as before: single view, current vintage, real for that metric).",
    find: "  if(realClimateAsOfCurrentTs) return new Date(realClimateAsOfCurrentTs);",
    replace: "  if(REAL_METRIC_NEWEST.has(metricKey)) return new Date(REAL_METRIC_NEWEST.get(metricKey)); /* AMBER PATCH per-reading-latest */\n  if(realClimateAsOfCurrentTs) return new Date(realClimateAsOfCurrentTs);",
    count: 1,
  },
  {
    name: "per-reading-latest-compare",
    why: "Part of per-reading-latest (see that patch): comparing vintages with the current one selected, the shared axis (compare-axis-current-vintage) ends at THIS reading's own newest current-vintage instant, mapped to the same calendar date in each compared vintage, instead of the oldest series' newest. A reading without its own answer keeps the shared as-of.",
    find: "function realClimateSeriesEnd(metricKey, v, align){",
    replace: "function realClimateSeriesEnd(metricKey, v, align){\n  if(align && REAL_METRIC_NEWEST.has(metricKey) && typeof state!=='undefined' && state.vineyard?.vintages?.includes(CURRENT)){ /* AMBER PATCH per-reading-latest-compare */\n    const d = new Date(REAL_METRIC_NEWEST.get(metricKey)); d.setFullYear(d.getFullYear() - (CURRENT - v));\n    return d;\n  }",
    count: 1,
  },
  {
    name: "per-block-latest",
    why: WHY_PBL,
    find: "let REAL_METRIC_NEWEST = new Map();",
    replace: "let REAL_METRIC_NEWEST = new Map();\n/* AMBER PATCH per-block-latest: '<probe metric>|<block>' -> that block's own newest stored reading (current vintage, the viewer's rows). */\nlet REAL_BLOCK_NEWEST = new Map();",
    count: 1,
  },
  {
    name: "per-block-latest-fetch",
    why: "Part of per-block-latest (see that patch): read each block's own newest probe reading alongside the per-reading ones, once per session.",
    find: "    if(probes.length) map.set('soil_moisture', new Date(Math.max(...probes)));\n    return map;",
    replace: "    if(probes.length) map.set('soil_moisture', new Date(Math.max(...probes)));\n    /* AMBER PATCH per-block-latest */\n    const probeKeys = [...map.keys()].filter(m => /^soil_moisture_\\d+in$/.test(m));\n    const blk = await Promise.all(probeKeys.flatMap(m => ALL_IDS.map(b => sb.rpc('latest_reading', { p_metric:m, p_block:b, p_vintage:CURRENT, p_as_of:asOf, p_agg:'avg' })\n      .then(r => [m+'|'+b, r.error ? null : (r.data?.[0]?.t ?? null)], () => [m+'|'+b, null]))));\n    REAL_BLOCK_NEWEST = new Map(blk.filter(([, t]) => t).map(([k, t]) => [k, new Date(t)]));\n    return map;",
    count: 1,
  },
  {
    name: "per-block-latest-end",
    why: "Part of per-block-latest (see that patch): realClimateSeriesEnd() takes an optional block (scope); a single current-vintage view of a block with its own newest ends there. Compare mode (align) and every other case are unchanged.",
    find: "function realClimateSeriesEnd(metricKey, v, align){\n  if(align && REAL_METRIC_NEWEST.has(metricKey)",
    replace: "function realClimateSeriesEnd(metricKey, v, align, scope){ /* AMBER PATCH per-block-latest-end: scope */\n  if(align && REAL_METRIC_NEWEST.has(metricKey)",
    count: 1,
  },
  {
    name: "per-block-latest-end-rule",
    why: "Part of per-block-latest (see that patch).",
    find: "  if(REAL_METRIC_NEWEST.has(metricKey)) return new Date(REAL_METRIC_NEWEST.get(metricKey)); /* AMBER PATCH per-reading-latest */",
    replace: "  if(scope && REAL_BLOCK_NEWEST.has(metricKey+'|'+scope)) return new Date(REAL_BLOCK_NEWEST.get(metricKey+'|'+scope)); /* AMBER PATCH per-block-latest */\n  if(REAL_METRIC_NEWEST.has(metricKey)) return new Date(REAL_METRIC_NEWEST.get(metricKey)); /* AMBER PATCH per-reading-latest */",
    count: 1,
  },
  {
    name: "per-block-latest-asof",
    why: "Part of per-block-latest (see that patch): the latest reading attached to a block's series is read at that block's own as-of (latestAsOf/viewAsOf take the same optional block).",
    find: "function latestAsOf(key, v){ return realClimateSeriesEnd(key, v); }",
    replace: "function latestAsOf(key, v, scope){ return realClimateSeriesEnd(key, v, undefined, scope); } /* AMBER PATCH per-block-latest-asof: scope */",
    count: 1,
  },
  {
    name: "per-block-latest-view",
    why: "Part of per-block-latest (see that patch).",
    find: "function viewAsOf(key, v, range){\n  const yr = calendarYearWindow(key, v, range);\n  return (yr && v!==CURRENT) ? new Date(+yr.end - 1) : latestAsOf(key, v);",
    replace: "function viewAsOf(key, v, range, scope){ /* AMBER PATCH per-block-latest-view: scope */\n  const yr = calendarYearWindow(key, v, range);\n  return (yr && v!==CURRENT) ? new Date(+yr.end - 1) : latestAsOf(key, v, scope);",
    count: 1,
  },
  {
    name: "per-block-latest-year",
    why: "Part of per-block-latest (see that patch): the current vintage's 1Y window also runs to the block's own newest.",
    find: "  const asOf=realClimateSeriesEnd(key, v, false);",
    replace: "  const asOf=realClimateSeriesEnd(key, v, false, opts.scope); /* AMBER PATCH per-block-latest-year */",
    count: 1,
  },
  {
    name: "per-block-latest-series",
    why: "Part of per-block-latest (see that patch): buildSeriesReal passes its scope (a block id, or 'estate') to the window end, the 1Y end and the attached latest reading.",
    find: "  const end = opts.end || (yr ? yearWindowEnd(yr, metric, v, opts) : ambCompare30dFloor(applyScroll(realClimateSeriesEnd(metric, v, opts.align), v, range",
    replace: "  const end = opts.end || (yr ? yearWindowEnd(yr, metric, v, { ...opts, scope }) : ambCompare30dFloor(applyScroll(realClimateSeriesEnd(metric, v, opts.align, scope), v, range",
    count: 1,
  },
  {
    name: "per-block-latest-series-latest",
    why: "Part of per-block-latest (see that patch).",
    find: "    endsAtAsOf(opts) ? latestFor({ metric, scope }, v, viewAsOf(metric, v, range)) : null",
    replace: "    endsAtAsOf(opts) ? latestFor({ metric, scope }, v, viewAsOf(metric, v, range, scope)) : null /* AMBER PATCH per-block-latest */",
    count: 1,
  },
  {
    name: "pmi-reading-keys",
    why: "Powdery Mildew Index (docs/POWDERY-MILDEW-INDEX.md, owner brief 2026-12-05): a derived reading computed on read by pmi_daily() (UC IPM Model 2, Table 1, estimated season dates). Real per vintage where its input (air_temp) is, via metric_derivation and domain_reality, like GDD.",
    find: "const DERIVED_METRIC_KEY_MAP = { gdd_cumulative_calibrated: 'gdd_day', dtr_f: 'dtr', vpd_kpa: 'vpd_kpa', et0_in: 'et0_in' };",
    replace: "const DERIVED_METRIC_KEY_MAP = { gdd_cumulative_calibrated: 'gdd_day', dtr_f: 'dtr', vpd_kpa: 'vpd_kpa', et0_in: 'et0_in', pmi: 'pmi', dmi: 'dmi' }; /* AMBER PATCH pmi-reading */",
    count: 1,
  },
  {
    name: "pmi-reading-maps",
    why: "Part of pmi-reading: the panel is a real-climate panel (CLIMATE_PANEL_METRIC: 1Y is the vintage year, scroll label) gated on domain_reality's pmi domain (PANEL_DOMAIN).",
    find: "gdd:'gdd_cumulative_calibrated', dtr:'dtr_f', vpd:'vpd_kpa', et0:'et0_in',",
    replace: "gdd:'gdd_cumulative_calibrated', dtr:'dtr_f', vpd:'vpd_kpa', et0:'et0_in', pmi:'pmi', /* AMBER PATCH pmi-reading */",
    count: 2,
  },
  {
    name: "pmi-reading-fetch",
    why: "Part of pmi-reading: pmi/dmi series read pmi_daily() (one call per vintage, cached), with the same one-row-per-day gap fill as daily_derived; each point carries the day's DMI or 'Outside the model's table'.",
    find: "async function fetchDerivedSeries(field, vintage, startDate, endDate){",
    replace: "/* AMBER PATCH pmi-reading: the Powdery Mildew Index (pmi) and daily mildew index (dmi) come from\n   pmi_daily() (one call per vintage, cached like every chart read), not daily_derived; the same\n   one-row-per-day gap fill, each point carrying the day's DMI, or why it has none. */\nconst PMI_FIELDS = new Set(['pmi','dmi']);\nconst PMI_NO_DMI_TEXT = \"Outside the model's table\";\nfunction ambPmiRows(v){\n  return memoized('pmi_daily' + JSON.stringify([v]), 'pmi', async () => {\n    const { data, error } = await sb.rpc('pmi_daily', { p_vintage: v });\n    if(error){ console.error('pmi_daily error:', error); return { rows: [], stale: true }; }\n    return { rows: data || [], stale: false };\n  }, r => !r.stale);\n}\nfunction ambPmiExtra(r){\n  if(!r || !r.in_season) return null;\n  if(r.dmi != null) return { dmi: +r.dmi };\n  return { dmi: null, note: r.no_dmi_reason === 'no_data' ? 'No temperature data' : PMI_NO_DMI_TEXT };\n}\nasync function ambPmiSeries(field, vintage, startDate, endDate){\n  const { rows, stale } = await ambPmiRows(vintage);\n  if(stale) return { points: [], stale: true };\n  const byDay = new Map(rows.map(r => [String(r.day).slice(0, 10), r]));\n  const points = [], pad = (x) => String(x).padStart(2, '0');\n  for(let d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate()); d <= endDate; d.setDate(d.getDate() + 1)){\n    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, r = byDay.get(key);\n    points.push({ t: key + 'T00:00:00.000Z', v: r?.[field] ?? null, x: ambPmiExtra(r) });\n  }\n  return { points, stale: false };\n}\n// The newest day with a value at or before the as-of, as latestFetch reads daily_derived.\nasync function ambPmiLatest(field, vintage, asOf){\n  const { rows } = await ambPmiRows(vintage);\n  let best = null;\n  for(const r of rows) if(r[field] != null && Date.parse(r.day) <= +asOf && (!best || String(r.day) > String(best.day))) best = r;\n  return best ? { t: new Date(String(best.day).slice(0, 10) + 'T00:00:00'), v: +best[field] } : null;\n}\n// The chart's note: the season dates are estimates, never recorded; before the season, when it starts.\nasync function ambPmiCoverage(c){\n  if(c.compare) return null;\n  const { rows } = await ambPmiRows(c.primary);\n  const r = rows.find(x => x.season_start), day = (s) => new Date(String(s).slice(0, 10) + 'T12:00:00Z');\n  if(r) return `Season ${coverageDate(day(r.season_start))} \u2013 ${coverageDate(day(r.season_stop), true)}, estimated (not recorded).`;\n  const e = rows.find(x => x.season_expected_start)?.season_expected_start;\n  return e ? `Starts about ${coverageDate(day(e), true)} (estimated).` : null;\n}\nasync function fetchDerivedSeries(field, vintage, startDate, endDate){\n  if(PMI_FIELDS.has(field)) return ambPmiSeries(field, vintage, startDate, endDate); /* AMBER PATCH pmi-reading */",
    count: 1,
  },
  {
    name: "pmi-reading-points",
    why: "Part of pmi-reading: a derived point keeps its extra fields (the day's DMI) for the tooltip and the daily bars.",
    find: "    const d = new Date(String(p.t).slice(0,10)+'T00:00:00');\n    return { t: d, v: p.v==null ? null : +(+p.v).toFixed(3), lbl: r.fmt(d,v) };",
    replace: "    const d = new Date(String(p.t).slice(0,10)+'T00:00:00');\n    return { t: d, v: p.v==null ? null : +(+p.v).toFixed(3), lbl: r.fmt(d,v), ...(p.x ? {x:p.x} : {}) }; /* AMBER PATCH pmi-reading */",
    count: 1,
  },
  {
    name: "pmi-reading-latest",
    why: "Part of pmi-reading: the headline (latestFor) reads the newest PMI at or before the view's as-of from the same pmi_daily() rows the chart draws, so it is identical on every range.",
    find: "async function latestFetch(spec, vintage, asOf){",
    replace: "async function latestFetch(spec, vintage, asOf){\n  if(spec.field && PMI_FIELDS.has(spec.field)) return ambPmiLatest(spec.field, vintage, asOf); /* AMBER PATCH pmi-reading */",
    count: 1,
  },
  {
    name: "pmi-reading-latest-spec",
    why: "Part of pmi-reading: the panel's headline spec (P3 frontend.latest.consistent covers it like every PANEL_LATEST panel).",
    find: "  et0:      { spec:()=>({field:'et0_in'}),                     unit:'in',    dec:3 },",
    replace: "  et0:      { spec:()=>({field:'et0_in'}),                     unit:'in',    dec:3 },\n  pmi:      { spec:()=>({field:'pmi'}),                        unit:'PMI',   dec:2 }, /* AMBER PATCH pmi-reading */",
    count: 1,
  },
  {
    name: "pmi-reading-coverage",
    why: "Part of pmi-reading: the chart's note says the season dates are estimated (not recorded); before the season starts, 'Starts about <date> (estimated)'.",
    find: "async function coverageNoteText(p, c){",
    replace: "async function coverageNoteText(p, c){\n  if(p.id==='pmi') return ambPmiCoverage(c); /* AMBER PATCH pmi-reading */",
    count: 1,
  },
  {
    name: "pmi-reading-panel",
    why: "Part of pmi-reading: the panel itself (after Reference ET), ranges 30D and 1Y (default 1Y: a finished vintage's last 30 days fall after its estimated season, owner 2026-12-05); one cumulative line per vintage; no band, threshold or risk colour.",
    find: "{id:'precip', tab:'vineyard'",
    replace: "/* AMBER PATCH pmi-reading: the Powdery Mildew Index panel (docs/POWDERY-MILDEW-INDEX.md). One\n   cumulative line per vintage (compare: the shared Nov - Oct axis, as GDD); nothing is drawn\n   outside the estimated season. No band, threshold or risk colour: the model defines none. */\n{id:'pmi', tab:'vineyard', sect:'soil', span:'s4', minRole:'all', title:'Powdery Mildew Index', unit:'PMI',\n sub:(c)=> isRealClimateVintage('pmi', c.primary) ? `UC IPM Model 2 \u00b7 from ${climateSourceLabel('weather', c.primary)} daily high and low \u00b7 season dates estimated` : '',\n range:'1Y', rangeOptions:['30D','1Y'],\n render: async (b,c) => {\n   const sets = c.compare\n     ? await Promise.all(c.vintages.map(async v=>({name:String(v), color:VCOLOR[v],\n         pts: await buildDerivedSeriesReal('pmi', v, c.range, {align:c.align, scrollDays:c.scrollDays})})))\n     : [{name:'PMI', color:'#A9BF73', pts: await buildDerivedSeriesReal('pmi', c.primary, c.range, {scrollDays:c.scrollDays})}];\n   lineChart(b, sets, {unit:'PMI', dec:2, h:172, markers:sourceMarkers('air_temp', c)});\n }},\n\n{id:'precip', tab:'vineyard'",
    count: 1,
  },
  {
    name: "first-screen-no-seasonal-norm",
    why: "Speed (2026-12-07, measured): the Vineyard overview's air-temperature tile waited for getSeasonalNorm() (four series_bucketed reads of 2022-2025) before ANY tile could show. The norm only feeds that tile's hidden engine description ('avg of 4 prior seasons ...'); Amber's tiles show a value with its unit and, only for a tile without a value, the engine's no-data text, which never uses the norm (web/amber/vintages.js cards()). So Amber skips the four reads. The tiles' values, units, no-data texts, __overviewData (P3) and every chart are unchanged; only the hidden engine tile's description reads '—' instead of the norm.",
    find: "    const norm = (t!=null && t<=tAir) ? await getSeasonalNorm('air_temp','estate', realClimateSeriesEnd('air_temp', vv)) : null;",
    replace: "    const norm = null; /* AMBER PATCH first-screen-no-seasonal-norm: Amber never shows the norm (see PATCHES.md) */",
    count: 1,
  },
  {
    name: "coverage-note-after-first-screen",
    why: "Speed (2026-12-07, measured): a panel with data in its view was marked ready only after its coverage note ('Data from <date>.'), which reads the whole vintage day by day plus two hourly reads per reading: about 20 reads competing with the tiles' and charts' own reads on first load. The note of a panel WITH data is never shown in Amber (capture.js keeps it, no Amber view reads it). Now such a panel is ready as soon as its chart and headline are drawn, and its note is read and added after the first screen (window.AMBER_FIRST_SCREEN: the Vineyard tiles have their values, or 15 s), only if that render is still the panel's current one. The empty-view path (whose note P3 frontend.latest.consistent reads) is unchanged. No chart, headline, value or visible text changes.",
    find: "    await appendCoverageNote(p, body, cc);\n    if(latestP) paintPanelLatest(p, hd, c, await latestP);\n    panelStatus(p.id, 'ok');",
    replace: "    /* AMBER PATCH coverage-note-after-first-screen: ready first; the (hidden) coverage note after the first screen */\n    if(latestP) paintPanelLatest(p, hd, c, await latestP);\n    panelStatus(p.id, 'ok');\n    const ambStatusObj = window.__panelData?.[p.id];\n    Promise.resolve(window.AMBER_FIRST_SCREEN).then(() => {\n      if(!body.isConnected || window.__panelData?.[p.id] !== ambStatusObj || ambStatusObj?.status !== 'ok' || body.querySelector('.cov-note')) return;\n      return appendCoverageNote(p, body, cc);\n    }).catch(err => console.error(p.id, 'coverage', err));",
    count: 1,
  },
];

for (const p of PATCHES) {
  const n = typeof p.find === "string" ? js.split(p.find).length - 1 : (js.match(p.find) || []).length;
  if (n !== p.count) throw new Error(`patch "${p.name}": expected ${p.count} match(es), found ${n}. Classic changed under this patch; review it.`);
  js = typeof p.find === "string" ? js.split(p.find).join(p.replace) : js.replace(p.find, p.replace);
}

const header = (kind) => `/* GENERATED by scripts/amber-sync-engine.mjs from archive/classic-ui/index.html (sha256 ${srcSha}).
   Do not edit: change classic or the patch list, then re-run the script.
   Patches: ${PATCHES.map((p) => p.name).join(", ")}. */\n`;
const files = { "engine.js": header("js") + js };

mkdirSync(OUT, { recursive: true });
let stale = false;
for (const [name, body] of Object.entries(files)) {
  const path = join(OUT, name);
  const cur = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (cur !== body) { stale = true; if (!CHECK) writeFileSync(path, body); }
}
writeFileSync(join(OUT, "PATCHES.md"), [
  "# Amber engine patches", "",
  "Generated by `scripts/amber-sync-engine.mjs`. Everything else in `engine.js` is classic's code, byte for byte.", "",
  ...PATCHES.map((p) => `- **${p.name}** (${p.count}×): ${p.why}`),
  "", "The engine renders hidden (web/amber/index.html #amb-engine); no classic stylesheet is loaded.", "",
].join("\n"));
if (CHECK) { console.log(stale ? "STALE: run node scripts/amber-sync-engine.mjs" : "up to date"); process.exit(stale ? 1 : 0); }
console.log(`engine synced from classic sha256 ${srcSha.slice(0, 12)}: ${PATCHES.length} patches applied`);
