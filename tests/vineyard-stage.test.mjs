// stageForDate() in archive/classic-ui/index.html (docs/vineyard-stage.md): every boundary
// day and the day before it, the Dec 31 / Jan 1 wrap, a leap day, and that
// the Pacific calendar date (not UTC) decides. The chat's copy
// (_shared/vineyard-stage.ts) must equal the page's, and reach customers'
// prompt, guide tool and screen context only.
//
//   node --test tests/vineyard-stage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as shared from "../supabase/functions/_shared/vineyard-stage.ts";
import { dashboardMap, runGuideTool } from "../supabase/functions/chat/dashboard-guide.ts";
import { contextText, validateContext } from "../supabase/functions/chat/dashboard-context.ts";

const HTML = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
const table = HTML.match(/const VINEYARD_STAGES = \[[\s\S]*?\n\];/)?.[0];
const fnAt = HTML.indexOf("function stageForDate(");
let depth = 0, end = HTML.indexOf("{", fnAt);
for (; end < HTML.length; end++) { if (HTML[end] === "{") depth++; if (HTML[end] === "}" && --depth === 0) break; }
assert.ok(table && fnAt > -1, "VINEYARD_STAGES / stageForDate not found");
const { VINEYARD_STAGES, stageForDate } = new Function(`${table}\n${HTML.slice(fnAt, end + 1)}\nreturn { VINEYARD_STAGES, stageForDate };`)();

const NAMES = ["Winter dormancy", "Budburst", "Shoot and leaf growth", "Flowering and fruitset", "Veraison and berry ripening", "Harvest"];
// Noon Pacific on a calendar date (PDT/PST both stay on the same date).
const at = (y, m, d) => new Date(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T12:00:00-08:00`);
const stage = (y, m, d) => VINEYARD_STAGES[stageForDate(at(y, m, d))].name;

test("six stages, in cycle order, with the agreed names and a one-line note each", () => {
  assert.deepEqual(VINEYARD_STAGES.map((s) => s.name), NAMES);
  assert.ok(VINEYARD_STAGES.every((s) => s.note.length > 0 && s.note.length <= 90 && !/\$|\d/.test(s.note)));
});

test("each boundary day starts its stage; the day before is still the previous stage", () => {
  const cases = [
    [[11, 1], [10, 31], "Winter dormancy", "Harvest"],
    [[4, 1], [3, 31], "Budburst", "Winter dormancy"],
    [[5, 1], [4, 30], "Shoot and leaf growth", "Budburst"],
    [[6, 1], [5, 31], "Flowering and fruitset", "Shoot and leaf growth"],
    [[8, 1], [7, 31], "Veraison and berry ripening", "Flowering and fruitset"],
    [[9, 15], [9, 14], "Harvest", "Veraison and berry ripening"],
  ];
  for (const [[m, d], [pm, pd], now, before] of cases) {
    assert.equal(stage(2026, m, d), now, `${m}/${d}`);
    assert.equal(stage(2026, pm, pd), before, `${pm}/${pd}`);
  }
});

test("dormancy wraps the year end", () => {
  assert.equal(stage(2026, 12, 31), "Winter dormancy");
  assert.equal(stage(2027, 1, 1), "Winter dormancy");
});

test("leap day", () => {
  assert.equal(stage(2028, 2, 29), "Winter dormancy");
  assert.equal(stage(2028, 3, 1), "Winter dormancy");
});

test("every day of a leap year maps to exactly one stage, each stage one unbroken run", () => {
  const seen = [];
  for (let t = at(2028, 1, 1); t < at(2029, 1, 1); t = new Date(t.getTime() + 864e5)) {
    const i = stageForDate(t);
    assert.ok(Number.isInteger(i) && i >= 0 && i < 6);
    if (seen.at(-1) !== i) seen.push(i);
  }
  // Jan-Mar dormancy, then each stage once in order, then dormancy again from Nov.
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 0]);
});

test("the Pacific calendar date decides, not UTC", () => {
  // 2026-10-31 23:30 PDT is already Nov 1 in UTC: still Harvest.
  assert.equal(VINEYARD_STAGES[stageForDate(new Date("2026-10-31T23:30:00-07:00"))].name, "Harvest");
  // 2027-03-31 20:00 PDT is Apr 1 in UTC: still dormancy.
  assert.equal(VINEYARD_STAGES[stageForDate(new Date("2027-03-31T20:00:00-07:00"))].name, "Winter dormancy");
});

test("today (late October 2026) is Harvest", () => {
  assert.equal(stage(2026, 10, 27), "Harvest");
});

test("the chat's copy equals the page's: same table, same stage every day", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(shared.VINEYARD_STAGES)), JSON.parse(JSON.stringify(VINEYARD_STAGES)));
  assert.ok(HTML.includes(`? '${shared.VINEYARD_STAGE_TITLE}' : `), "vineyardStageTitle() keeps the shared title for the current vintage");
  for (let t = at(2028, 1, 1); t < at(2029, 1, 1); t = new Date(t.getTime() + 864e5)) assert.equal(shared.stageForDate(t), stageForDate(t), t.toISOString());
});

test("chat entry: today's stage, its line, and the full calendar", () => {
  const e = shared.vineyardStageEntry(at(2026, 10, 27));
  assert.match(e, /Today's stage: Harvest\. Its line reads: "The grapes are picked at perfect ripeness, with sugar and acidity in balance\."/);
  assert.match(e, /Winter dormancy Nov 1 - Mar 31; Budburst Apr 1 - Apr 30; Shoot and leaf growth May 1 - May 31; Flowering and fruitset Jun 1 - Jul 31; Veraison and berry ripening Aug 1 - Sep 14; Harvest Sep 15 - Oct 31\./);
  assert.match(shared.vineyardStageEntry(at(2027, 6, 10)), /Today's stage: Flowering and fruitset\./);
});

test("customers get the strip in the map, guide tool and screen context; operators never", async () => {
  const reality = new Map();
  const now = at(2026, 10, 27);
  assert.match(dashboardMap("customer", reality, now), /Vineyard Data tab:\n- Where we are in this vintage \[stage strip, top of the tab\]: .*Today's stage: Harvest\./);
  assert.doesNotMatch(dashboardMap("operator", reality, now), /Where we are in this vintage|Today's stage/);
  const guide = (role) => runGuideTool({ tab: "vineyard" }, role, reality, async () => null).then((r) => r.content);
  assert.match(await guide("customer"), /^- Where we are in this vintage/);
  assert.doesNotMatch(await guide("operator"), /Where we are in this vintage/);
  const ctx = (role) => contextText(validateContext({ tab: "vineyard" }, role, ["B2"]), role, reality, null);
  assert.match(ctx("customer"), /Panels on that tab this user can see: Where we are in this vintage; /);
  assert.doesNotMatch(ctx("operator"), /Where we are in this vintage/);
});
