// The weekly feedback digest email (supabase/functions/feedback-digest/digest.ts):
// plain text, newest first, grouped by role, untrusted text kept inert, and the
// Monday 08:00 New York hour across daylight saving.
//
//   node --test tests/feedback-digest.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDigest, isDigestHour, etTime } from "../supabase/functions/feedback-digest/digest.ts";

const rows = [
  { id: 1, created_at: "2026-11-17T15:05:00Z", role: "customer", customer_account_id: "ACCT-A", page: "vineyard", vintage: 2027, message: "The soil chart is great.", name: "Synthetic Customer" },
  { id: 2, created_at: "2026-11-19T20:30:00Z", role: "operator", customer_account_id: null, page: "chat", vintage: null, message: "Ask Mars was slow today.", name: "Synthetic Operator" },
  { id: 3, created_at: "2026-11-20T09:00:00Z", role: "customer", customer_account_id: "ACCT-B2", page: "winery", vintage: 2027, message: "<b>bold?</b>\nSubject: fake\r\nsecond line", name: null },
];

test("subject counts the rows; body: header, count, groups by role (customers first), newest first", () => {
  const { subject, text } = buildDigest(rows, new Date("2026-11-23T13:00:00Z"));
  assert.equal(subject, "Mars Telemetry feedback: 3 new this week");
  assert.match(text, /^MARS TELEMETRY \/ USER FEEDBACK\nWeekly digest, Mon 23 Nov 2026, 08:00 ET\n\n3 new messages since the last digest/);
  const c = text.indexOf("== CUSTOMER (2) =="), o = text.indexOf("== OPERATOR (1) ==");
  assert.ok(c > 0 && o > c);
  assert.ok(text.indexOf("#3") < text.indexOf("#1"), "newest first within a role");
  assert.match(text, /From:  Synthetic Customer \/ customer \/ account ACCT-A\nPage:  vineyard, vintage 2027/);
  assert.match(text, /From:  \(no name\) \/ customer \/ account ACCT-B2/);
});

test("untrusted text stays inert: no HTML is produced, lines are quoted, control characters are removed", () => {
  const { text } = buildDigest([{ ...rows[2], message: "<script>x</script>\u0007\r\nSubject: fake" }]);
  assert.match(text, /  \| <script>x<\/script>\n  \| Subject: fake/);
  assert.doesNotMatch(text, /\u0007|\r/);
});

test("the digest hour is Monday 08:xx in New York, in summer (12:00 UTC) and winter (13:00 UTC)", () => {
  assert.equal(isDigestHour(new Date("2026-11-23T13:00:00Z")), true);  // EST
  assert.equal(isDigestHour(new Date("2026-11-23T12:00:00Z")), false); // 07:00 EST
  assert.equal(isDigestHour(new Date("2027-06-07T12:00:00Z")), true);  // EDT
  assert.equal(isDigestHour(new Date("2027-06-07T13:00:00Z")), false); // 09:00 EDT
  assert.equal(isDigestHour(new Date("2026-11-24T13:00:00Z")), false); // Tuesday
  assert.equal(etTime("2026-11-17T15:05:00Z"), "Tue 17 Nov 2026, 10:05 ET");
});
