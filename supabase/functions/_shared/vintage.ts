// The ONE definition of "current vintage" for every Edge Function (chat,
// the MCP gateway, insights-scan, the ingests, health-probe). docs/SECURITY.md,
// "Vintage = Nov 1 - Oct 31".
//
// Vintage N = Nov 1 of N-1 00:00 through Oct 31 of N 23:59:59, Pacific (owner
// decision 2026-11-18): the new vintage starts right after harvest, and is
// named for the harvest that ends it. The growing season is Apr 1 - Oct 31 of
// N; GDD accrues only then. (2026-11-02 to go-live the vintage was the
// calendar year; before that, this same Nov 1 rule.) The same rule lives in SQL
// (public.harvest_vintage), web/index.html (harvestVintage) and Python
// (ingestion/vintage.py); tests and P1/P3/P4 keep them in agreement.
export const FIRST_VINTAGE = 2022;

function pacificYearMonthDay(ms: number): [number, number, number] {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return [get("year"), get("month"), get("day")];
}

export function harvestVintage(ms: number): number {
  const [y, m] = pacificYearMonthDay(ms);
  return m >= 11 ? y + 1 : y;
}

// The vintage of a Pacific calendar date (YYYY-MM-DD).
export function vintageOfDate(date: string): number {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
  return m >= 11 ? y + 1 : y;
}

// A vintage's first and last Pacific dates (inclusive).
export function vintageFirstDay(vintage: number): string { return `${vintage - 1}-11-01`; }
export function vintageLastDay(vintage: number): string { return `${vintage}-10-31`; }

export function currentVintage(now: Date = new Date()): number {
  return harvestVintage(now.getTime());
}

// Every vintage from the first to the current one, inclusive.
export function vintagesThrough(now: Date = new Date()): number[] {
  const out: number[] = [];
  for (let v = FIRST_VINTAGE; v <= currentVintage(now); v++) out.push(v);
  return out;
}

// A vintage's growing season runs Apr 1 - Oct 31 (Pacific) of its own year.
export function seasonStarted(vintage: number, now: Date = new Date()): boolean {
  const [y, m] = pacificYearMonthDay(now.getTime());
  return y > vintage || (y === vintage && m >= 4);
}
export function seasonEnded(vintage: number, now: Date = new Date()): boolean {
  const [y, m] = pacificYearMonthDay(now.getTime());
  return y > vintage || (y === vintage && m >= 11);
}

// The latest vintage whose growing season is complete. A vintage ends with
// its season (Oct 31), so this is always the one before the current; the
// seasonEnded branch is kept for any date-only caller.
export function latestCompleteVintage(now: Date = new Date()): number {
  const cur = currentVintage(now);
  return seasonEnded(cur, now) ? cur : cur - 1;
}

// One sentence for model prompts, so "which vintage is current" is always
// answered from the rule, never from a year written into a prompt.
export function vintageContext(now: Date = new Date()): string {
  const cur = currentVintage(now);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const head = `Today is ${day} (Pacific). The current vintage is ${cur}: vintage ${cur} runs November 1, ${cur - 1} - October 31, ${cur} (a new vintage starts right after harvest), and its growing season runs April 1 - October 31, ${cur}.`;
  if (seasonEnded(cur, now)) return `${head} The ${cur} growing season has ended, and ${cur} is the latest complete season.`;
  if (seasonStarted(cur, now)) return `${head} Its growing season is in progress.`;
  return `${head} It is the off-season: the ${cur} growing season typically begins in March or April (GDD counts from April 1), and ${cur - 1} is the latest complete season.`;
}
