// Supabase Auth config through the Management API, for auth-smtp.mjs and
// auth-email-templates.mjs (docs/launch-mailing-list-signin.md).
// The Supabase CLI's login token comes from the macOS Keychain (as
// rotate-health-writer-password.mjs does) and stays in memory. Nothing here
// prints a token, password or key; error text is passed through redact().
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REF = "wwdpunaefaiazsjamrkc";
export const ROLLBACK_DIR = join(homedir(), "mars-telemetry-rollback");
const API = `https://api.supabase.com/v1/projects/${REF}/config/auth`;

// Removes anything secret-shaped, plus any exact values passed in.
export function redact(text, secrets = []) {
  let s = String(text ?? "");
  for (const v of secrets) if (v && v.length >= 6) s = s.split(v).join("<redacted>");
  return s.replace(/\b(re|sb_secret|sbp|sk)_[A-Za-z0-9_-]{8,}/g, "<redacted>").replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<redacted>");
}

let token;
function mgmtToken() {
  if (!token) {
    token = execFileSync("security", ["find-generic-password", "-s", "Supabase CLI", "-w"], { encoding: "utf8" }).trim();
    if (token.startsWith("go-keyring-base64:")) token = Buffer.from(token.slice(18), "base64").toString("utf8").trim();
  }
  return token;
}

export async function getAuthConfig() {
  const r = await fetch(API, { headers: { Authorization: `Bearer ${mgmtToken()}` } });
  if (!r.ok) throw new Error(`read auth config: HTTP ${r.status}`);
  return r.json();
}

// secrets: values to scrub from an error body (e.g. the SMTP password).
export async function patchAuthConfig(patch, secrets = []) {
  const r = await fetch(API, { method: "PATCH", headers: { Authorization: `Bearer ${mgmtToken()}`, "Content-Type": "application/json" }, body: JSON.stringify(patch) });
  if (!r.ok) throw new Error(`update auth config (${Object.keys(patch).join(", ")}): HTTP ${r.status} ${redact((await r.text()).slice(0, 300), [...secrets, mgmtToken()])}`);
}

// Saves the named fields (never smtp_pass, only whether it was set) before a
// change, and returns the file path.
export function saveRollback(cfg, fields, name) {
  mkdirSync(ROLLBACK_DIR, { recursive: true });
  const out = Object.fromEntries(fields.filter((k) => k !== "smtp_pass").map((k) => [k, cfg[k] ?? null]));
  if (fields.includes("smtp_pass")) out.smtp_pass_was_set = !!cfg.smtp_pass;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(ROLLBACK_DIR, `${name}-${stamp}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2));
  return file;
}
