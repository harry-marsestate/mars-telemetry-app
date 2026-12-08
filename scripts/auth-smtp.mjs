#!/usr/bin/env node
// Custom SMTP (Resend) for Supabase Auth emails (docs/launch-mailing-list-signin.md).
// The default mailer sends 2 auth emails an hour project-wide.
//
//   node scripts/auth-smtp.mjs --check
//   (set -a; . ~/.mars-secrets/resend-smtp.env; set +a; node scripts/auth-smtp.mjs --preflight --test-to <you@example.com>)
//   (set -a; . ~/.mars-secrets/resend-smtp.env; set +a; node scripts/auth-smtp.mjs --apply)
//   node scripts/auth-smtp.mjs --rollback ~/mars-telemetry-rollback/auth-smtp-pre-<stamp>.json
//
// --preflight sends ONE email through Resend's API from SENDER to --test-to;
//   it fails (and says so) if Resend refuses, e.g. mail.marsestates.com not
//   verified. Success is recorded (time and a 12-character key digest only).
// --apply runs only within 15 minutes of a successful preflight with the same
//   key: saves the current values to ~/mars-telemetry-rollback/, sets SMTP,
//   raises the email rate limit, then reads everything back.
// RESEND_SMTP_KEY is read from the environment, sent only to Resend (preflight)
// and Supabase (apply), and never printed: every message goes through redact().
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getAuthConfig, patchAuthConfig, redact, ROLLBACK_DIR, saveRollback } from "./auth-config.mjs";

export const SENDER_EMAIL = "no-reply@mail.marsestates.com";
export const SENDER_NAME = "Mars Estate";
// Resend's SMTP: 465 is implicit TLS (Resend also offers 587 STARTTLS).
export const SMTP = { smtp_host: "smtp.resend.com", smtp_port: "465", smtp_user: "resend", smtp_admin_email: SENDER_EMAIL, smtp_sender_name: SENDER_NAME };
export const EMAIL_RATE_PER_HOUR = 100;
const SHOWN = ["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_admin_email", "smtp_sender_name", "smtp_max_frequency", "rate_limit_email_sent", "mailer_otp_length", "mailer_otp_exp"];
export const PREFLIGHT_FILE = join(ROLLBACK_DIR, "smtp-preflight.json");
export const PREFLIGHT_MAX_AGE_MS = 15 * 60_000;

export const keyDigest = (key) => createHash("sha256").update(key).digest("hex").slice(0, 12);

// A preflight record lets --apply run only if it is recent and for this key.
export function preflightOk(record, key, now = Date.now()) {
  if (!record || record.sender !== SENDER_EMAIL) return "no successful preflight recorded";
  if (record.key_sha256_12 !== keyDigest(key)) return "the last preflight used a different key";
  if (!(now - Date.parse(record.at) <= PREFLIGHT_MAX_AGE_MS)) return "the last successful preflight is more than 15 minutes old";
  return null;
}

export function describe(cfg) {
  return SHOWN.map((k) => `${k}: ${k === "smtp_pass" ? (cfg[k] ? "set" : "not set") : cfg[k] == null || cfg[k] === "" ? "not set" : JSON.stringify(cfg[k])}`);
}

function needKey() {
  const key = process.env.RESEND_SMTP_KEY;
  if (!key || !key.startsWith("re_")) throw new Error("RESEND_SMTP_KEY is not set (load ~/.mars-secrets/resend-smtp.env in the same command)");
  return key;
}

async function preflight(to) {
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new Error("--preflight needs --test-to <email>");
  const key = needKey();
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: `${SENDER_NAME} <${SENDER_EMAIL}>`,
      to: [to],
      subject: "Mars Telemetry email check",
      text: "This is a one-off check that Mars Telemetry can send email from mail.marsestates.com. No action needed.",
    }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = redact(body?.message ?? "", [key]);
    const hint = /not verified|domain/i.test(msg) ? " -> mail.marsestates.com is not verified in Resend yet (Resend > Domains)." : "";
    throw new Error(`preflight FAILED: Resend HTTP ${r.status} ${body?.name ?? ""}: ${msg}${hint}`);
  }
  writeFileSync(PREFLIGHT_FILE, JSON.stringify({ at: new Date().toISOString(), sender: SENDER_EMAIL, key_sha256_12: keyDigest(key) }, null, 2));
  console.log(`preflight OK: Resend accepted the email (id ${String(body.id ?? "").slice(0, 8)}…) from ${SENDER_EMAIL}. Check the inbox, then run --apply within 15 minutes.`);
}

async function apply() {
  const key = needKey();
  const record = existsSync(PREFLIGHT_FILE) ? JSON.parse(readFileSync(PREFLIGHT_FILE, "utf8")) : null;
  const why = preflightOk(record, key);
  if (why) throw new Error(`refusing --apply: ${why}. Run --preflight --test-to <you> first.`);
  const before = await getAuthConfig();
  const file = saveRollback(before, ["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_admin_email", "smtp_sender_name", "smtp_max_frequency", "rate_limit_email_sent"], "auth-smtp-pre");
  console.log(`rollback copy: ${file.replace(process.env.HOME, "~")}`);
  await patchAuthConfig({ ...SMTP, smtp_pass: key }, [key]);
  console.log("SMTP settings: sent");
  // Supabase only allows raising the email rate limit once custom SMTP is on.
  await patchAuthConfig({ rate_limit_email_sent: EMAIL_RATE_PER_HOUR }, [key]);
  console.log(`rate_limit_email_sent: sent (${EMAIL_RATE_PER_HOUR}/hour)`);
  const after = await getAuthConfig();
  const bad = Object.entries(SMTP).filter(([k, v]) => String(after[k] ?? "") !== v).map(([k]) => k);
  if (!after.smtp_pass) bad.push("smtp_pass");
  if (after.rate_limit_email_sent !== EMAIL_RATE_PER_HOUR) bad.push("rate_limit_email_sent");
  if (after.smtp_max_frequency !== before.smtp_max_frequency) bad.push("smtp_max_frequency changed");
  for (const line of describe(after)) console.log("  " + line);
  if (bad.length) throw new Error(`read-back mismatch: ${bad.join(", ")}`);
  console.log("apply OK. Next: the Forgot password real-inbox test (docs/launch-mailing-list-signin.md).");
}

async function rollback(file) {
  if (!file || !existsSync(file)) throw new Error("--rollback needs the rollback JSON written by --apply");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  // Lower the rate limit while SMTP is still on, then clear SMTP.
  if (saved.rate_limit_email_sent != null) await patchAuthConfig({ rate_limit_email_sent: saved.rate_limit_email_sent });
  const patch = Object.fromEntries(["smtp_host", "smtp_port", "smtp_user", "smtp_admin_email", "smtp_sender_name"].map((k) => [k, saved[k] ?? null]));
  if (!saved.smtp_pass_was_set) patch.smtp_pass = null;
  await patchAuthConfig(patch);
  for (const line of describe(await getAuthConfig())) console.log("  " + line);
  console.log("rollback sent; check the values above against the file.");
}

async function main() {
  const argv = process.argv.slice(2);
  const val = (n) => { const i = argv.indexOf(n); return i > -1 ? argv[i + 1] : undefined; };
  if (argv.includes("--check")) {
    for (const line of describe(await getAuthConfig())) console.log(line);
    const p = existsSync(PREFLIGHT_FILE) ? JSON.parse(readFileSync(PREFLIGHT_FILE, "utf8")) : null;
    console.log(`last successful preflight: ${p?.at ?? "none"}`);
  } else if (argv.includes("--preflight")) await preflight(val("--test-to"));
  else if (argv.includes("--apply")) await apply();
  else if (argv.includes("--rollback")) await rollback(val("--rollback"));
  else console.log("usage: --check | --preflight --test-to <email> | --apply | --rollback <file>");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(redact(e.message, [process.env.RESEND_SMTP_KEY])); process.exit(1); });
}
