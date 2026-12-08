// Fails when the RLS policy set the migrations produce differs from
// supabase/policy-baseline.json, so a policy that is added, changed or dropped
// cannot go unnoticed: the same PR must update the fixture (and, after
// applying, re-baseline P1 security.policies.baseline; docs/SECURITY.md
// "Checklist: a migration that changes access or closed-vintage data").
//
// Static and cheap (no database): every `create policy`, `alter policy ... to`,
// `drop policy` and `drop table` in supabase/migrations, in file order; the last
// statement wins. Each policy is fingerprinted by its whitespace-normalised
// defining statement plus any later role change. The fixture's names equal
// production's pg_policies (checked when it was written, 2026-11-24: 47).
//
//   node --test tests/policy-baseline.test.mjs
//   node tests/policy-baseline.test.mjs --write   # regenerate the fixture after a deliberate change
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../supabase/migrations/", import.meta.url);
const FIXTURE = new URL("../supabase/policy-baseline.json", import.meta.url);
const qual = (t) => { const n = t.replace(/"/g, "").toLowerCase(); return n.includes(".") ? n : `public.${n}`; };
const norm = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function derive() {
  const pol = new Map(); // "schema.table.policy" -> {cmd, roles, def, file}
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(f, dir), "utf8").replace(/--[^\n]*/g, "");
    const re = /\b(create\s+policy|alter\s+policy|drop\s+policy(?:\s+if\s+exists)?|drop\s+table(?:\s+if\s+exists)?)\s+("[^"]+"|[\w.]+)(?:\s+on\s+("[^"]+"|[\w."]+))?([^;]*);/gi;
    for (const m of sql.matchAll(re)) {
      const kind = m[1].toLowerCase().replace(/\s+/g, " ");
      if (kind.startsWith("drop table")) {
        if (/alter\s+publication\s+\S+\s*$/i.test(sql.slice(Math.max(0, m.index - 80), m.index))) continue; // a publication member, not the table
        const t = qual(m[2]);
        for (const k of [...pol.keys()]) if (k.startsWith(t + ".")) pol.delete(k);
        continue;
      }
      const key = `${qual(m[3])}.${m[2].replace(/"/g, "")}`;
      if (kind.startsWith("drop policy")) { pol.delete(key); continue; }
      const rest = norm(m[4]);
      if (kind === "alter policy") {
        const cur = pol.get(key);
        if (!cur) throw new Error(`${f}: alter policy ${key} before it exists`);
        const to = rest.match(/^to\s+(.+)$/);
        if (!to) throw new Error(`${f}: unsupported alter policy form: ${rest}`);
        pol.set(key, { ...cur, roles: to[1].split(/\s*,\s*/).sort().join(","), altered: f });
        continue;
      }
      const cmd = (rest.match(/\bfor\s+(all|select|insert|update|delete)\b/) || [, "all"])[1];
      const roles = (rest.match(/\bto\s+([\w\s,]+?)(?=\s+(?:using|with\s+check)\b|$)/) || [, "public"])[1].split(/\s*,\s*/).sort().join(",");
      pol.set(key, { cmd, roles, def: rest, file: f });
    }
  }
  return Object.fromEntries([...pol.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, {
    cmd: v.cmd, roles: v.roles, from: v.altered ? `${v.file} + ${v.altered}` : v.file,
    fingerprint: createHash("sha256").update(`${v.cmd}|${v.roles}|${v.def}`).digest("hex").slice(0, 16),
  }]));
}

if (process.argv.includes("--write")) {
  writeFileSync(FIXTURE, JSON.stringify(derive(), null, 2) + "\n");
  console.log(`wrote ${FIXTURE.pathname} (${Object.keys(derive()).length} policies)`);
} else {
  test("the RLS policies the migrations produce equal supabase/policy-baseline.json", () => {
    const want = JSON.parse(readFileSync(FIXTURE, "utf8")), got = derive();
    const added = Object.keys(got).filter((k) => !(k in want)), removed = Object.keys(want).filter((k) => !(k in got));
    const changed = Object.keys(got).filter((k) => k in want && JSON.stringify(got[k]) !== JSON.stringify(want[k]));
    assert.deepEqual({ added, removed, changed }, { added: [], removed: [], changed: [] },
      "a migration adds, changes or drops an RLS policy: if deliberate, run `node tests/policy-baseline.test.mjs --write`, " +
      "give the reason per policy in the PR and docs/SECURITY.md, and after applying re-baseline P1 security.policies.baseline");
  });
}
