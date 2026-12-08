// The real-climate panels end at 14:20 Pacific on the as-of date
// (archive/classic-ui/index.html pacificWallTime, used by realClimateSeriesEnd and
// realClimateAsOfInstant): PDT or PST as that date has it, never a fixed
// -07:00 (which ended winter panels at 13:20 PST). Runs the page's own code.
//
//   node --test tests/panel-end-time.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const HTML = readFileSync(new URL("../archive/classic-ui/index.html", import.meta.url), "utf8");
const fn = (name) => {
  const at = HTML.indexOf(`function ${name}(`);
  assert.ok(at > -1, `${name} not found`);
  let depth = 0, end = HTML.indexOf("{", at);
  for (; end < HTML.length; end++) { if (HTML[end] === "{") depth++; if (HTML[end] === "}" && --depth === 0) break; }
  return HTML.slice(at, end + 1);
};
const { pacificWallTime } = new Function(`${fn("pacificWallTime")} return { pacificWallTime };`)();

test("14:20 Pacific on each side of both DST changes", () => {
  const cases = {
    "2026-07-28": "2026-07-28T21:20:00.000Z", // PDT
    "2026-10-31": "2026-10-31T21:20:00.000Z", // PDT
    "2026-11-01": "2026-11-01T22:20:00.000Z", // PST from 02:00 that day
    "2026-11-02": "2026-11-02T22:20:00.000Z",
    "2026-12-31": "2026-12-31T22:20:00.000Z",
    "2027-03-13": "2027-03-13T22:20:00.000Z",
    "2027-03-14": "2027-03-14T21:20:00.000Z", // PDT from 02:00 that day
    "2028-02-29": "2028-02-29T22:20:00.000Z",
  };
  for (const [day, want] of Object.entries(cases)) assert.equal(pacificWallTime(day, 14, 20).toISOString(), want, day);
});

test("both panel-end sites use it; no fixed Pacific offset is left on the as-of", () => {
  assert.match(fn("realClimateSeriesEnd"), /pacificWallTime\(realClimateAsOfCurrent, 14, 20\)/);
  assert.match(fn("realClimateAsOfInstant"), /pacificWallTime\(realClimateAsOfCurrent, 14, 20\)/);
  assert.doesNotMatch(HTML, /realClimateAsOfCurrent\s*\+\s*'T\d\d:\d\d:\d\d-0[78]:00'/);
});
