// scripts/auth-smtp.mjs and scripts/auth-email-templates.mjs: the parts that
// don't touch the network (templates, preflight gate, redaction).
//   node --test tests/auth-email-scripts.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMAILS, LAUNCH_OTP_EXP, plainText, preheader, TEMPLATES } from "../scripts/auth-email-templates.mjs";
import { describe, keyDigest, PREFLIGHT_MAX_AGE_MS, preflightOk, SENDER_EMAIL, SMTP } from "../scripts/auth-smtp.mjs";
import { redact } from "../scripts/auth-config.mjs";

const SIGNUP_LINK = "{{ .SiteURL }}/?token_hash={{ .TokenHash }}&amp;type=signup";
const RECOVERY_LINK = "{{ .SiteURL }}/?token_hash={{ .TokenHash }}&amp;type=recovery";

test("Confirm signup: link first, code second; Magic Link: code only; Reset password: link only", () => {
  const c = TEMPLATES.mailer_templates_confirmation_content, m = TEMPLATES.mailer_templates_magic_link_content, r = TEMPLATES.mailer_templates_recovery_content;
  assert.match(c, /\{\{ \.Token \}\}/);
  assert.ok(c.includes(`<a class="bta" href="${SIGNUP_LINK}"`), "button");
  assert.ok(c.includes(`>${SIGNUP_LINK}</a>`), "the full URL as text below it");
  assert.match(m, /\{\{ \.Token \}\}/);
  assert.doesNotMatch(m, /TokenHash|ConfirmationURL/);
  assert.ok(r.includes(`<a class="bta" href="${RECOVERY_LINK}"`) && r.includes(`>${RECOVERY_LINK}</a>`));
  assert.doesNotMatch(r, /\.Token \}\}/);
  assert.equal(LAUNCH_OTP_EXP, 900);
  assert.ok(c.indexOf("{{ .TokenHash }}") < c.indexOf("{{ .Token }}"), "the link comes first, the code second");
  assert.match(plainText(c), /Signing in with the mailing list option\? Enter this code instead:\n\n123456\n/);
  assert.match(plainText(c), /The link and code expire in 15 minutes\./);
  assert.match(plainText(m), /Enter this code on the sign-in page:\n\n123456\n\nIt expires in 15 minutes/);
  assert.match(plainText(r), /The link expires in 15 minutes/);
});

test("subjects: brand first, no code, no shouting", () => {
  assert.deepEqual(EMAILS.map((e) => e.subject), [
    "Mars Estate: confirm your email for Mars Telemetry",
    "Mars Estate: your Mars Telemetry sign-in code",
    "Mars Estate: reset your Mars Telemetry password",
  ]);
  for (const { subject } of EMAILS) {
    assert.doesNotMatch(subject, /\{\{|!|urgent/i);
    assert.doesNotMatch(subject, /\b[A-Z]{3,}\b/);
  }
});

test("every email: says who and why, nothing mentions Supabase, nothing remote", () => {
  for (const e of EMAILS) {
    const text = plainText(e.html);
    assert.doesNotMatch(e.html, /supabase/i, `${e.name}: no Supabase anywhere, visible or not`);
    assert.match(text, /Mars Telemetry, the private vineyard data dashboard for Mars Estate, Howell Mountain/);
    assert.match(text, /If you didn't ask for this, you can ignore this email\./);
    assert.match(text, /Mars Estate · Howell Mountain\n+\[telemetry\.marsestates\.com\]\(https:\/\/telemetry\.marsestates\.com\)/);
    assert.ok(preheader(e.html).length > 20 && !/\{\{/.test(preheader(e.html)), `${e.name}: preheader, without the code`);
    assert.doesNotMatch(e.html, /<img|<script|src=|url\(/i, "no images, scripts or remote resources");
    for (const href of e.html.matchAll(/href="([^"]+)"/g)) assert.match(href[1], /^(\{\{ \.SiteURL \}\}\/\?token_hash=|https:\/\/telemetry\.marsestates\.com$)/);
  }
});

test("SMTP settings: Resend, port 465, the verified subdomain's no-reply sender", () => {
  assert.deepEqual(SMTP, { smtp_host: "smtp.resend.com", smtp_port: "465", smtp_user: "resend", smtp_admin_email: "no-reply@mail.marsestates.com", smtp_sender_name: "Mars Estate" });
  assert.equal(SENDER_EMAIL, "no-reply@mail.marsestates.com");
});

test("--apply needs a recent preflight with the same key", () => {
  const key = "re_TESTKEY_123456789", now = Date.parse("2026-10-28T12:00:00Z");
  const ok = { at: "2026-10-28T11:55:00Z", sender: SENDER_EMAIL, key_sha256_12: keyDigest(key) };
  assert.equal(preflightOk(ok, key, now), null);
  assert.match(preflightOk(null, key, now), /no successful preflight/);
  assert.match(preflightOk(ok, "re_OTHERKEY_987654321", now), /different key/);
  assert.match(preflightOk({ ...ok, at: new Date(now - PREFLIGHT_MAX_AGE_MS - 1000).toISOString() }, key, now), /more than 15 minutes/);
  assert.equal(keyDigest(key).length, 12);
});

test("nothing secret is printed: --check shows smtp_pass as set/not set, errors are redacted", () => {
  const lines = describe({ smtp_host: "smtp.resend.com", smtp_pass: "re_SUPERSECRET_abcdef", rate_limit_email_sent: 100 });
  assert.ok(lines.includes("smtp_pass: set"));
  assert.ok(!lines.join("\n").includes("SUPERSECRET"));
  assert.equal(redact("bad key re_SUPERSECRET_abcdef here"), "bad key <redacted> here");
  assert.equal(redact("x mytoken123 y", ["mytoken123"]), "x <redacted> y");
  assert.equal(redact("sbp_0123456789abcdef and eyJhbGciOi.eyJzdWIiOiIx.c2ln"), "<redacted> and <redacted>");
});
