// Chart axis labels: no two labels on an axis overlap, and no two neighbours repeat the
// same text (2026-11-22: 2027 on 1Y, one month of data, printed "Nov Nov Nov" on top of
// itself). Measured on the rendered page: every SVG chart's <text> labels, grouped into
// axes (x: labels sharing a y attribute; y: labels sharing an x attribute), compared by
// their on-screen bounding boxes. The fix is web/amber/charts.js (xTicks / yTicks).
// Used by scripts/amber-browser-check.mjs (group multivintage, and --only labels) and,
// as a cheap operator pass, by scripts/p3-frontend.mjs. Read only.

// Pure rule for one SVG (unit-tested in tests/amber-ui.test.mjs). axes: [{ axis: 'x'|'y',
// labels: [{ text, l, r, t, b }] }] in screen px. Returns problem strings ([] = clean).
// Self-contained: the page scan below injects it by its source text.
export function axisProblems(axes, tol = 0.5) {
  const out = [];
  for (const a of axes) {
    const ls = a.labels.filter((x) => x.text && x.r - x.l > 0).sort((p, q) => (a.axis === "x" ? p.l - q.l : p.t - q.t));
    for (let i = 1; i < ls.length; i++) {
      const p = ls[i - 1], q = ls[i];
      const hit = a.axis === "x" ? p.r > q.l + tol : p.b > q.t + tol;
      if (hit) out.push(`${a.axis} labels overlap: "${p.text}" and "${q.text}"`);
      if (p.text === q.text) out.push(`${a.axis} labels repeat: "${p.text}" twice in a row`);
    }
  }
  return out;
}

// In the page: every visible SVG with text under `root` (a selector), as [{ where, problems, labels }].
export function scanSource() {
  return `(root, ruleSrc) => {
    const rule = new Function("return (" + ruleSrc + ")")();
    const out = [];
    for (const svg of document.querySelectorAll(root)) {
      // Only what a user can see: not the engine's hidden host (#amb-engine: inert, visibility hidden, off screen).
      const box = svg.getBoundingClientRect(); if (!box.width || !box.height) continue;
      if (svg.closest("[inert], [aria-hidden='true'], [hidden]") || getComputedStyle(svg).visibility === "hidden" || box.right <= 0) continue;
      const texts = [...svg.querySelectorAll("text")].filter((t) => t.textContent.trim());
      if (texts.length < 2) continue;
      const by = (attr, pool) => { const m = new Map(); for (const t of pool) { const k = t.getAttribute(attr); if (k == null) continue; (m.get(k) || m.set(k, []).get(k)).push(t); } return [...m.values()].filter((g) => g.length > 1); };
      const rect = (t) => { const r = t.getBoundingClientRect(); return { text: t.textContent.trim(), l: r.left, r: r.right, t: r.top, b: r.bottom }; };
      // x axis: labels on one baseline; y axis: the rest, sharing a left/right position.
      const xg = by("y", texts), onX = new Set(xg.flat());
      const axes = [...xg.map((g) => ({ axis: "x", labels: g.map(rect) })), ...by("x", texts.filter((t) => !onX.has(t))).map((g) => ({ axis: "y", labels: g.map(rect) }))];
      const card = svg.closest("[data-x]")?.dataset.x, depth = svg.closest(".amb-plot")?.querySelector(".amb-depth-label")?.textContent?.trim();
      const where = (svg.closest(".amb-expand") ? "EXPAND " + (card || "?") : svg.closest("#climate-chart") ? "chart" : svg.id || "svg") + (depth ? " " + depth : "");
      const problems = rule(axes);
      out.push({ where, problems, x: axes.filter((a) => a.axis === "x").map((a) => a.labels.map((l) => l.text).join(" ")) });
    }
    return out;
  }`;
}
export async function scan(frameOrPage, root) {
  return frameOrPage.evaluate(({ src, root, rule }) => new Function(`return (${src})`)()(root, rule), { src: scanSource(), root, rule: axisProblems.toString().replace(/^export\s+/, "") });
}

const RANGE_KEYS = ["1D", "5D", "30D", "1Y"];
async function settle(page) {
  await page.waitForTimeout(300);
  for (let i = 0; i < 120; i++) {
    const busy = await page.evaluate(() => Object.values(window.__amberView.model.panels).some((p) => p.status === "rendering") || !!document.querySelector("#climate-chart [aria-busy], .amb-expand:not([hidden]) [aria-busy]"));
    if (!busy) break; await page.waitForTimeout(250);
  }
  await page.waitForTimeout(250);
}

// Every reading x range x selection on the dashboard chart (and its per-depth soil charts),
// EXPAND for each range x selection, and the Atlas. sels(vintages, current, cap) picks the
// selections. Returns [{ case, where, problem }] (problem null = clean) and a list of labels.
export async function labelSweep(page, { sels = null, expand = true, atlas = true, readings = null, log = () => {}, tag = "" } = {}) {
  const t = await page.evaluate(() => ({ vintages: [...VINTAGES], current: CURRENT, cap: VINTAGE_SELECT_CAP, ids: window.__amberView.readingIds, opts: Object.fromEntries(window.__amberView.readingIds.map((id) => [id, PANELS.find((p) => p.id === id)?.rangeOptions || (id === "wind" || PANELS.find((p) => p.id === id)?.range ? Object.keys(RANGES) : [])])) }));
  const ids = readings || t.ids;
  const picks = sels ? sels(t.vintages, t.current, t.cap) : [...t.vintages.map((v) => [v]), [t.current - 1, t.current], t.vintages.slice(-Math.min(t.cap, t.vintages.length))];
  const out = [];
  const add = (c, rows) => { for (const r of rows) out.push({ case: c, where: r.where, problem: r.problems.length ? r.problems.join("; ") : null, x: r.x }); };
  await page.evaluate(() => document.querySelector('[data-p3-tab="vineyard"]')?.click());
  await page.waitForTimeout(1000);
  const before = await page.evaluate(() => ({ reading: document.querySelector("#metric")?.value, range: { ...state.range }, vintages: [...state.vineyard.vintages] }));
  for (const sel of picks) {
    await page.evaluate((vs) => window.__amberView.selectVintages(vs), sel);
    await settle(page);
    for (const k of RANGE_KEYS) {
      const set = ids.filter((id) => t.opts[id]?.includes(k));
      if (!set.length) continue;
      await page.evaluate(async ({ set, k }) => { for (const id of set) state.range[id] = k; await renderTab("vineyard"); }, { set, k });
      await settle(page);
      for (const id of set) {
        await page.evaluate((id) => { const m = document.querySelector("#metric"); m.value = id; m.dispatchEvent(new Event("change")); }, id);
        await settle(page);
        add(`${tag}${sel.join("+")} ${id} ${k}`, await scan(page, "#climate-chart svg.vintage-chart"));
      }
      if (expand) {
        await page.evaluate(() => document.querySelector("[data-expand]")?.click());
        await page.waitForTimeout(800); await settle(page);
        add(`${tag}${sel.join("+")} EXPAND ${k}`, await scan(page, ".amb-expand svg.vintage-chart"));
        await page.evaluate(() => document.querySelector("[data-close-expand]")?.click());
        await page.waitForTimeout(300);
      }
      const bad = out.filter((x) => x.problem && x.case.startsWith(`${tag}${sel.join("+")} `) && x.case.endsWith(` ${k}`));
      log(`${tag}${sel.join("+").padEnd(16)} ${k.padEnd(3)} ${bad.length ? bad.map((b) => `${b.case.split(" ").slice(-2)[0]} ${b.where}: ${b.problem}`).join(" | ") : "ok"}`);
    }
  }
  // Restore what the user had.
  await page.evaluate(async (b) => { Object.assign(state.range, b.range); window.__amberView.selectVintages(b.vintages); const m = document.querySelector("#metric"); if (m && b.reading) { m.value = b.reading; m.dispatchEvent(new Event("change")); } }, before);
  await settle(page);
  if (atlas) {
    await page.evaluate(() => { location.hash = "atlas"; });
    await page.waitForTimeout(3000);
    for (const f of page.frames()) add(`${tag}atlas`, await scan(f, "svg").catch(() => []));
    await page.evaluate(() => { location.hash = "vineyard"; });
    await page.waitForTimeout(1000);
  }
  return out;
}
