// P3 frontend.latest.consistent: the comparison for one panel, pure so it can
// be unit-tested (tests/p3-latest-check.test.mjs) and injected into the page
// by scripts/p3-frontend.mjs (it runs there from its source text, so it must
// not reference anything outside itself).
//
// ok: one entry per range that rendered:
//   { k, endsAt, atDefault, chip, sets: [{ name, newest, latest }] }
// where endsAt is the instant the view ends (the page's viewAsOf: an archived
// vintage's 1Y climate view ends Dec 31, every other view at the as-of) and
// atDefault says it ends at the as-of the overview tile reads. For each range
// the headline must equal that view's latest reading, drawn as the end marker
// (see latestProblems); ranges that end at the same instant must agree.
// One panel's ranges, as rendered: { k, status, ...view }. A range whose
// panel shows the "data not available" placeholder (status 'placeholder',
// the page's own marker) is skipped explicitly; any other status that isn't
// 'ok' is a failure, never silently skipped (2026-11-18, no simulated data).
//
// An empty view (status 'empty_view', the page's data-empty-view marker): the
// selected window holds no data point while the vintage has data elsewhere
// (solar 2026 at 1D/5D/30D). Accepted only when its chip says exactly
// "No reading in this view" AND another range of the panel shows data or a
// coverage note says where the data is. Everything else stays strict.
// (Self-contained: P3 injects this function into the page by its source text.)
export function classifyRanges(where, seen) {
  const EMPTY_VIEW_CHIP = "No reading in this view";
  const ok = [], placeholder = [], empty = [], problems = [];
  for (const x of seen) {
    if (x.status === "ok") ok.push(x);
    else if (x.status === "placeholder") placeholder.push(x.k);
    else if (x.status === "empty_view") {
      if (x.chip !== EMPTY_VIEW_CHIP) problems.push(`${where} ${x.k}: empty view but the chip says ${JSON.stringify(x.chip ?? null)}`);
      else empty.push(x);
    } else problems.push(`${where} ${x.k}: panel status ${x.status ?? "missing"}`);
  }
  if (ok.length && placeholder.length) problems.push(`${where}: data on ${ok.map((x) => x.k).join(",")} but a placeholder on ${placeholder.join(",")}`);
  if (empty.length && placeholder.length) problems.push(`${where}: an empty view on ${empty.map((x) => x.k).join(",")} but a placeholder on ${placeholder.join(",")}`);
  if (empty.length && !ok.length && !empty.some((x) => x.coverage)) problems.push(`${where}: every view is empty and no coverage note says where the data is`);
  return { ok, placeholder, empty, problems };
}

// The owner's rule (2026-11-22): on every range the latest point equals the latest data
// available. For one vintage, the headline (chip), the chart's end marker and the lead line of
// the newest point's tooltip all show the latest stored reading (value and time), on 1D, 5D,
// 30D and 1Y alike. On 1D/5D/30D the newest point IS that reading; on 1Y the line keeps each
// month's aggregate (the running month included: yearBucketCheck checks those) and the end
// marker carries the reading. So:
//   - chip: present, and equal across ranges that end at the same instant;
//   - every range: each series' latest reading (s.latest) is drawn as its end marker
//     (x.markers, read from the rendered page; null when the panel has no Amber chart), at that
//     value; single-series panels (and solar's measured line): marker == chip, same instant,
//     and the tooltip lead (x.lead) shows that value (to the chart's x.digits);
//   - 1D/5D/30D only: each series' newest point == its latest reading, newest points agree
//     across those ranges, and single-series newest == chip (unchanged);
//   - overview tile == the chip of a view ending at the as-of.
// ovPlaceholder: the panel's "at a glance" tile shows "–" (the page marks it
// data-placeholder / __overviewData.<tab>.na). A placeholder tile goes with a
// placeholder panel; a tile and panel that disagree on whether there is data
// is a failure.
// Reference curves (solar's clear-sky line) are not data: they are never
// compared with the chip or across ranges (bucket averaging legitimately
// differs between hourly and daily views). Written inline: this function is
// injected into the page by its source text, so it references nothing outside.
export function latestProblems({ id, where, ok, hasOv, ovPainted, ovValue, ovPlaceholder = false, tol }) {
  const problems = [];
  const REF = ["Clear-sky expected"];
  ok = ok.map((x) => ({ ...x, sets: (x.sets ?? []).filter((s) => !REF.includes(s.name)), markers: x.markers == null ? null : x.markers.filter((m) => !REF.includes(m.name)) }));
  if (hasOv && ovPainted && ovPlaceholder) {
    // The tile summarises the view ending at the as-of: "–" there is wrong
    // only if that view shows data.
    if (ok.some((x) => x.atDefault)) problems.push(`${where}: the overview tile shows "–" but the panel shows data`);
    hasOv = false; // nothing to compare: both say "not available"
  }
  if (!ok.length) {
    if (hasOv && ovPainted && ovValue != null) problems.push(`${where}: the panel is a placeholder but the overview tile shows ${ovValue}`);
    return problems;
  }
  const near = (a, b, t = tol) => a != null && b != null && Math.abs(a - b) <= t;
  const single = (x) => x.sets.length === 1 || id === "solar";
  const chips = ok.map((x) => x.chip);
  const groups = [...new Set(ok.map((x) => x.endsAt))].map((e) => ok.filter((x) => x.endsAt === e));
  if (chips.some((c) => c == null)) problems.push(`${where}: no latest reading (${ok.map((x) => `${x.k}=${x.chip}`).join(" ")})`);
  else for (const g of groups) if (!g.every((x) => near(x.chip, g[0].chip))) problems.push(`${where}: chip differs by range (${g.map((x) => `${x.k}=${x.chip}`).join(" ")})`);
  // Every range: the end marker is the latest reading, equal to the headline.
  for (const x of ok) {
    if (single(x) && x.chip != null && !x.sets.some((s) => s.latest != null)) problems.push(`${where} ${x.k}: the chip shows ${x.chip} but no series carries a latest reading`);
    for (const s of x.sets) {
      if (s.latest == null) continue;
      const lead = single(x) && s === x.sets[0];
      if (lead && x.chip != null && !near(s.latest, x.chip)) problems.push(`${where} ${x.k} ${s.name}: latest reading ${s.latest} != chip ${x.chip}`);
      if (x.markers == null) continue;
      const m = x.markers.find((mk) => mk.name === s.name);
      if (!m) { problems.push(`${where} ${x.k} ${s.name}: no end marker for its latest reading ${s.latest}`); continue; }
      if (!near(m.v, s.latest)) problems.push(`${where} ${x.k} ${s.name}: end marker ${m.v} != its latest reading ${s.latest}`);
      if (lead && x.chipT && m.t && Date.parse(m.t) !== Date.parse(x.chipT)) problems.push(`${where} ${x.k} ${s.name}: end marker at ${m.t} but the chip's reading is at ${x.chipT}`);
    }
    if (x.markers != null && single(x) && x.markers.length) {
      const lv = x.lead == null ? null : Number((String(x.lead).split(" · ").slice(-1)[0] || "").replace(/,/g, "").split(" ")[0]);
      const half = 0.5 * Math.pow(10, -(x.digits ?? 3)) + 1e-9;
      const mk = x.markers.find((mm) => mm.name === x.sets[0]?.name) ?? x.markers[0];
      if (lv == null || !Number.isFinite(lv) || !near(lv, mk.v, half + tol)) problems.push(`${where} ${x.k}: newest point's tooltip lead ${JSON.stringify(x.lead)} does not show the end marker's ${mk.v}`);
    }
  }
  // 1D/5D/30D: the newest point is the latest reading (1Y's newest point is its month's aggregate).
  const pts = ok.filter((x) => x.k !== "1Y");
  for (const x of pts) for (const s of x.sets) if (s.latest != null && !near(s.newest, s.latest))
    problems.push(`${where} ${x.k} ${s.name}: newest point ${s.newest} != its latest reading ${s.latest}`);
  const names = [...new Set(pts.flatMap((x) => x.sets.map((s) => s.name)))];
  const pgroups = [...new Set(pts.map((x) => x.endsAt))].map((e) => pts.filter((x) => x.endsAt === e));
  for (const n of names) for (const g of pgroups) {
    const vals = g.map((x) => [x.k, x.sets.find((s) => s.name === n)?.newest ?? null]);
    if (vals.some(([, v]) => v == null) || !vals.every(([, v]) => near(v, vals[0][1])))
      problems.push(`${where} ${n}: newest point differs by range (${vals.map(([k, v]) => `${k}=${v}`).join(" ")})`);
  }
  for (const x of pts) if (single(x) && x.chip != null && !near(x.sets[0]?.newest, x.chip)) problems.push(`${where} ${x.k}: newest point ${x.sets[0]?.newest} != chip ${x.chip}`);
  // The overview tile has no range: it reads the as-of, so compare it with a view that ends there.
  const atDefault = ok.find((x) => x.atDefault);
  if (hasOv && ovPainted && !atDefault) problems.push(`${where}: no range ends at the as-of to compare the overview tile with`);
  else if (hasOv && ovPainted && !near(ovValue, atDefault.chip)) problems.push(`${where}: overview tile = ${ovValue} != chip ${atDefault.chip}`);
  return problems;
}
