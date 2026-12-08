// Wine samples keep their wine-lot vintage; only berry samples take it from
// the sample date (docs/ETS-INGEST.md; the Nov 1 - Oct 31 vintage rule,
// docs/SECURITY.md). Runs the real Python parsers on the tracked ETS CSVs
// and on a synthetic December 2026 wine sample.
//   node --test tests/ets-wine-vintage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ING = new URL("../ingestion", import.meta.url).pathname;
const py = (code, ...args) => {
  const r = spawnSync("python3", ["-I", "-c", `import sys, json; sys.path.insert(0, sys.argv[1])\n${code}`, ING, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("tracked CSV: every winery sample's vintage is its lot's, never the sample date's -- the December 2025 wine stays 2025", () => {
  const rows = py(`
from ets_labs.parse_winery import parse_winery, _SAMPLE_META
from vintage import vintage_of
s, _, _ = parse_winery()
print(json.dumps([[x['lab_sample_no'], x['sample_type'], x['vintage'], x['collected_on'], _SAMPLE_META[x['sample_description_raw']][1], vintage_of(x['collected_on'])] for x in s]))`);
  assert.equal(rows.length, 25);
  for (const [no, , v, , lot] of rows) assert.equal(v, lot, no);
  const dec = rows.find((r) => r[0] === "512127118");
  assert.deepEqual(dec.slice(1, 4), ["wine", 2025, "2025-12-12"]);
  assert.equal(dec[5], 2026, "the date rule would have said 2026; the lot vintage wins");
  // Every Nov-Dec winery sample would differ under the date rule, and none does.
  const late = rows.filter((r) => ["11", "12"].includes(r[3].slice(5, 7)));
  assert.ok(late.length >= 6);
  assert.ok(late.every((r) => r[2] === r[4] && r[5] === r[4] + 1));
});

test("berry samples (both CSV paths) take the vintage from the sample date, and all are Apr - Oct", () => {
  const rows = py(`
from ets_labs.parse import parse
from ets_labs.parse_report_0924 import parse as parse0924
from vintage import vintage_of
out = []
for s in (parse()[0], parse0924()[0]):
    out += [[x['lab_sample_no'], x['sample_type'], x['vintage'], x['collected_on'], vintage_of(x['collected_on'])] for x in s]
print(json.dumps(out))`);
  assert.ok(rows.length > 0);
  for (const [no, type, v, date, rule] of rows) {
    assert.match(type, /^(berry_|must|ferment|trial_ferment)/, no);
    if (type.startsWith("berry_")) {
      assert.equal(v, rule, no);
      assert.ok(Number(date.slice(5, 7)) >= 4 && Number(date.slice(5, 7)) <= 10, `${no} ${date}`);
    }
  }
});

test("a synthetic December 2026 wine sample (MA25CH lot) is vintage 2025, not 2027", () => {
  const src = readFileSync(new URL("../seed-data/lab_raw/ETSLabsReport_09_20_2026.csv", import.meta.url), "utf8").split(/\r?\n/);
  const header = src[0];
  const cols = header.split(",");
  const row = Object.fromEntries(cols.map((c) => [c, ""]));
  Object.assign(row, { "Sample #": "612150001", "Group #": "9999999", "Sample Description": "MA25CH", "Analysis Name": "Ethanol (Alcohol) at 20°C", "Result": "13.9", "Date": "12/15/2026" });
  const dir = mkdtempSync(join(tmpdir(), "ets-wine-"));
  const file = join(dir, "dec_wine.csv");
  writeFileSync(file, `${header}\n${cols.map((c) => `"${String(row[c]).replace(/"/g, '""')}"`).join(",")}\n`);
  const [s] = py(`
from pathlib import Path
from ets_labs.parse_winery import parse_winery
from vintage import vintage_of
s, _, _ = parse_winery(Path(sys.argv[2]))
print(json.dumps([[x['sample_type'], x['vintage'], x['collected_on'], vintage_of(x['collected_on'])] for x in s]))`, file);
  assert.deepEqual(s, ["wine", 2025, "2026-12-15", 2027]);
});
