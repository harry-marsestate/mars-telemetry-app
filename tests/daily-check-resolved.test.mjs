// scripts/daily-systems-check.mjs, resolution markers (owner rule 2026-11-24):
// run unmodified as the routine runs it, against a fake gateway
// (tests/helpers/fake-gateway.mjs), and check its text report.
//   - a resolved incident is not a finding and is listed in RESOLVED THIS WEEK;
//   - no marker: reported as before ("Fixed for now, but failed ...");
//   - a failure after its marker: reported;
//   - a marker over 14 days old: reported;
//   - fewer than 2 passing runs since the marker, or a non-pass since: reported;
//   - another check's failure is never hidden by a marker.
//
//   node --test tests/daily-check-resolved.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("../", import.meta.url).pathname;
const H = 3600_000, ago = (h) => new Date(Date.now() - h * H).toISOString();
const A = "security.policies.baseline", B = "security.anon.no_data_privileges";
const fail = (id) => ({ check_id: id, layer: "security", status: "fail", detail: "x", observed: {}, expected: {} });
// P1 history, newest first: passes at 1 h and 25 h ago (latest = run 5); A fails 49 and 73 h ago;
// B fails 3 h ago only in the "after" variant.
function history({ failAfter = false, onePass = false, warnSince = false } = {}) {
  const runs = [
    { run_id: 5, producer: "p1_database", started_at: ago(1), status: "pass", summary: { counts: { pass: 40 }, problems: warnSince ? [{ ...fail(A), status: "warn" }] : [] } },
    ...(onePass ? [] : [{ run_id: 4, producer: "p1_database", started_at: ago(25), status: "pass", summary: { counts: { pass: 40 }, problems: [] } }]),
    ...(failAfter ? [{ run_id: 3, producer: "p1_database", started_at: ago(30), status: "fail", summary: { counts: { pass: 39, fail: 1 }, problems: [fail(A)] } }] : []),
    { run_id: 2, producer: "p1_database", started_at: ago(49), status: "fail", summary: { counts: { pass: 38, fail: 2 }, problems: [fail(A), fail(B)] } },
    { run_id: 1, producer: "p1_database", started_at: ago(73), status: "fail", summary: { counts: { pass: 38, fail: 2 }, problems: [fail(A), fail(B)] } },
  ];
  return { days: 7, runs };
}
function run({ markers = [], hist = history() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "daily-check-"));
  const fx = { tools: {
    get_system_health: { overall: "pass", current_vintage: 2027, generated_at: ago(0), p3_backup_dispatches: [], p4_gateway_self_check: [],
      producers: [{ producer: "p1_database", run_id: 5, started_at: ago(1), finished_at: ago(1), status: "pass", stale: false, schedule_utc: "12:00", summary: { counts: { pass: 40 }, problems: [] } }] },
    get_health_history: hist,
    get_health_baselines: { baselines: markers.length ? [{ check_id: "resolved_incidents", value: { incidents: markers }, set_at: ago(0), set_by: "test" }] : [] },
  } };
  const f = join(dir, "fx.json"); writeFileSync(f, JSON.stringify(fx));
  const r = spawnSync(process.execPath, ["--import", join(ROOT, "tests/helpers/fake-gateway.mjs"), join(ROOT, "scripts/daily-systems-check.mjs"), "--subject-out", join(dir, "s.txt")],
    { env: { ...process.env, FAKE_GATEWAY_FIXTURE: f, HTTPS_PROXY: "" }, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout, resolvedAt = out.indexOf("\nRESOLVED THIS WEEK\n");
  const findings = out.slice(out.indexOf("\nFINDINGS\n"), resolvedAt < 0 ? out.indexOf("\nINDEPENDENT CHECKS\n") : resolvedAt);
  return { out, findings, resolved: resolvedAt < 0 ? "" : out.slice(resolvedAt, out.indexOf("\nINDEPENDENT CHECKS\n")) };
}
const lowFor = (id, findings) => findings.includes(`Technical ID: ${id}`) && /Fixed for now, but failed 2 times/.test(findings);
const marker = (hoursAgo, id = A) => ({ check_id: id, resolved_at: ago(hoursAgo), reason: "baseline updated after the approved migration" });

test("no marker: both repeated failures are reported exactly as before, no Resolved section", () => {
  const r = run();
  assert.ok(lowFor(A, r.findings)); assert.ok(lowFor(B, r.findings));
  assert.equal(r.resolved, "");
});

test("resolved incident: hidden from findings and listed in RESOLVED THIS WEEK; the other failure still shows", () => {
  const r = run({ markers: [marker(40)] });
  assert.ok(!r.findings.includes(`Technical ID: ${A}`));
  assert.ok(lowFor(B, r.findings), "an unresolved failure (no marker) must still be reported");
  assert.match(r.resolved, /failed 2 times/);
  assert.match(r.resolved, /baseline updated after the approved migration/);
  assert.match(r.resolved, new RegExp(`Technical ID: ${A.replace(/\./g, "\\.")}`));
  assert.match(r.resolved, /Passed on all 2 runs since/);
});

test("a failure after its marker is still reported", () => {
  const r = run({ markers: [marker(40)], hist: history({ failAfter: true }) });
  assert.ok(r.findings.includes(`Technical ID: ${A}`)); assert.equal(r.resolved, "");
});

test("a marker over 14 days old stops suppressing", () => {
  const r = run({ markers: [marker(15 * 24)] });
  assert.ok(lowFor(A, r.findings)); assert.equal(r.resolved, "");
});

test("fewer than 2 passing runs since the marker: reported", () => {
  const r = run({ markers: [marker(40)], hist: history({ onePass: true }) });
  assert.ok(r.findings.includes(`Technical ID: ${A}`)); assert.equal(r.resolved, "");
});

test("a non-pass (warn) since the marker: reported", () => {
  const r = run({ markers: [marker(40)], hist: history({ warnSince: true }) });
  assert.ok(r.findings.includes(`Technical ID: ${A}`)); assert.equal(r.resolved, "");
});

test("a marker in the future or without a reason does nothing", () => {
  assert.ok(lowFor(A, run({ markers: [{ ...marker(40), resolved_at: new Date(Date.now() + H).toISOString() }] }).findings));
  assert.ok(lowFor(A, run({ markers: [{ ...marker(40), reason: "" }] }).findings));
});

test("the resolved incident does not change the status or the findings count", () => {
  const a = run(), b = run({ markers: [marker(40)] });
  const n = (o) => (o.out.match(/^• \[(CRITICAL|HIGH|MEDIUM|LOW)\]/gm) || []).length;
  assert.equal(n(b), n(a) - 1);
  const subj = (o) => o.out.split("\n")[0];
  assert.equal(subj(a).split(" - ")[0], subj(b).split(" - ")[0]);
});
