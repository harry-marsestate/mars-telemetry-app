// The chat's climate tools over the full calendar year (chat/tools.ts):
// a range's vintages are Pacific calendar years (December 2025 is 2025 only,
// though it ends 08:00 UTC on Jan 1); get_derived_series keeps the growing
// season as its default window, also for the gateway's total_count.
//   npx deno test --no-lock --config supabase/functions/mcp/deno.json tests/chat-climate-full-year.test.ts
import { assertEquals, assertMatch } from "jsr:@std/assert@1";
import { derivedSeriesDates, pacificYearsSpanned, TOOLS } from "../supabase/functions/chat/tools.ts";

Deno.test("a range's vintages follow the Nov 1 - Oct 31 rule (Pacific)", () => {
  // "soil temperature in December 2025": Dec 1 00:00 PST -> Dec 31 23:59:59.999 PST -- vintage 2026
  assertEquals(pacificYearsSpanned(Date.parse("2025-12-01T08:00:00Z"), Date.parse("2026-01-01T07:59:59.999Z")), [2026]);
  // "temperature in January 2024"
  assertEquals(pacificYearsSpanned(Date.parse("2024-01-01T08:00:00Z"), Date.parse("2024-02-01T07:59:59.999Z")), [2024]);
  assertEquals(pacificYearsSpanned(Date.parse("2024-12-15T08:00:00Z"), Date.parse("2025-01-15T08:00:00Z")), [2025]);
  // October 2024 into November 2024 crosses the boundary (Nov 1 00:00 PDT = 07:00 UTC).
  assertEquals(pacificYearsSpanned(Date.parse("2024-10-15T07:00:00Z"), Date.parse("2024-11-15T08:00:00Z")), [2024, 2025]);
  assertEquals(pacificYearsSpanned(Date.parse("2024-10-31T07:00:00Z"), Date.parse("2024-11-01T06:59:59Z")), [2024]);
});

Deno.test("get_derived_series: season by default, any day of the year on request", () => {
  assertEquals(derivedSeriesDates({ vintage: 2024 }), { start_date: "2024-04-01", end_date: "2024-10-31" });
  assertEquals(derivedSeriesDates({ vintage: 2024, start_date: "2024-01-01" }), { start_date: "2024-01-01", end_date: undefined });
  // Before Apr 1: from the vintage's first day, Nov 1 of the year before.
  assertEquals(derivedSeriesDates({ vintage: 2024, end_date: "2024-01-31" }), { start_date: "2023-11-01", end_date: "2024-01-31" });
  assertEquals(derivedSeriesDates({ vintage: 2025, start_date: "2024-11-01", end_date: "2024-12-31" }), { start_date: "2024-11-01", end_date: "2024-12-31" });
  assertEquals(derivedSeriesDates({ vintage: 9999 }).end_date, undefined); // the current vintage runs to its latest day
});

Deno.test("descriptions state full-year coverage, the GDD season rule and the season defaults", () => {
  const d = (n: string) => TOOLS.find((t) => t.name === n)!;
  assertMatch(d("get_series").description!, /whole year of every vintage \(vintage N runs Nov 1 of N-1 - Oct 31 of N/);
  assertMatch(d("get_derived_series").description!, /0 before Apr 1 and flat after Oct 31/);
  // get_anomalies: an archived vintage is evaluated at its last instant, Oct 31 23:59:59 Pacific.
  assertMatch(JSON.stringify(d("get_anomalies").input_schema), /the vintage's end \(Oct 31, 23:59:59 Pacific\) for an archived vintage/);
});
