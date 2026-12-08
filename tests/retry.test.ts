// _shared/retry.ts: the daily ingests' bounded retry for brief outside hiccups.
//   npx deno test --no-lock tests/retry.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { isTransientDbError, isTransientStatus, RETRY_DELAYS_MS, withRetry } from "../supabase/functions/_shared/retry.ts";

const noSleep = (waits: number[]) => (ms: number) => { waits.push(ms); return Promise.resolve(); };

Deno.test("a transient failure then success: retried, success returned", async () => {
  const waits: number[] = [];
  let calls = 0;
  const r = await withRetry(() => Promise.resolve(++calls < 2 ? { ok: false } : { ok: true }), (x) => !x.ok, RETRY_DELAYS_MS, noSleep(waits));
  assertEquals([r.ok, calls, waits], [true, 2, [5_000]]);
});

Deno.test("still transient after every try: the last result comes back, no extra attempt", async () => {
  const waits: number[] = [];
  let calls = 0;
  const r = await withRetry(() => Promise.resolve({ n: ++calls }), () => true, RETRY_DELAYS_MS, noSleep(waits));
  assertEquals([r.n, calls, waits], [3, 3, [5_000, 15_000]]);
});

Deno.test("a permanent failure is not retried", async () => {
  let calls = 0;
  await withRetry(() => { calls++; return Promise.resolve({ status: 400 }); }, (x) => isTransientStatus(x.status), RETRY_DELAYS_MS, noSleep([]));
  assertEquals(calls, 1);
});

Deno.test("the waits stay well inside an Edge Function's wall-clock limit", () => {
  assert(RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) <= 30_000);
});

Deno.test("which HTTP statuses are transient", () => {
  for (const s of [429, 500, 502, 503, 504]) assert(isTransientStatus(s), String(s));
  for (const s of [200, 400, 401, 403, 404]) assert(!isTransientStatus(s), String(s));
});

Deno.test("which database errors are transient: the 2026-11-03 clock skew, dropped connections", () => {
  assert(isTransientDbError("JWT issued at future"));
  assert(isTransientDbError("TypeError: fetch failed"));
  assert(!isTransientDbError(undefined));
  assert(!isTransientDbError("permission denied for table block_innovint_map"));
  assert(!isTransientDbError("JWT expired"));
});

Deno.test("both ingests use it at the failure points seen in production", async () => {
  const read = (p: string) => Deno.readTextFile(new URL(`../supabase/functions/${p}`, import.meta.url));
  const climate = await read("ingest-climate-2026/index.ts") + await read("ingest-climate-2026/core.ts"); // fetch lives in core.ts
  assert(/withRetry\(\s*\(\) => fetchHourlyOnce\(/.test(climate), "climate: every Open-Meteo fetch goes through withRetry");
  assert(climate.includes("transient: isTransientStatus(resp.status)"));
  const innovint = await read("ingest-innovint/index.ts");
  assert(/withRetry\([\s\S]{0,200}from\("block_innovint_map"\)[\s\S]{0,300}isTransientDbError/.test(innovint),
    "innovint: the first database read retries transient errors");
});
