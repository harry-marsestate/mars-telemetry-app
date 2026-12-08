// The vineyard-year stage shown to customers at the top of the Vineyard tab
// ("Where we are in this vintage", web/index.html VINEYARD_STAGES /
// stageForDate). The chat reads the same table so its answers match the
// strip; tests/vineyard-stage.test.mjs keeps the two copies equal.
// Boundaries and their evidence: docs/vineyard-stage.md.
export const VINEYARD_STAGES = [
  { name: "Winter dormancy", start: [11, 1], note: "The vines rest through winter, and each one is pruned by hand for the season ahead." },
  { name: "Budburst", start: [4, 1], note: "Buds swell and open as the first tender green shoots emerge." },
  { name: "Shoot and leaf growth", start: [5, 1], note: "Shoots and leaves grow quickly, carefully tended by hand to shape each vine." },
  { name: "Flowering and fruitset", start: [6, 1], note: "The vines flower, and tiny green berries set and begin to swell." },
  { name: "Veraison and berry ripening", start: [8, 1], note: "The berries soften and turn from green to deep purple as they gather sweetness." },
  { name: "Harvest", start: [9, 15], note: "The grapes are picked at perfect ripeness, with sugar and acidity in balance." },
] as const;

export const VINEYARD_STAGE_TITLE = "Where we are in this vintage";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const key = (i: number) => VINEYARD_STAGES[i].start[0] * 100 + VINEYARD_STAGES[i].start[1];
const latestFirst = VINEYARD_STAGES.map((_, i) => i).sort((a, b) => key(b) - key(a));

// Index into VINEYARD_STAGES for d's America/Los_Angeles calendar date: the
// latest start on or before that month/day, else the latest start of all.
export function stageForDate(d: Date): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const md = Number(parts.find((x) => x.type === "month")!.value) * 100 + Number(parts.find((x) => x.type === "day")!.value);
  return latestFirst.find((i) => key(i) <= md) ?? latestFirst[0];
}

// "Nov 1 - Mar 31": a stage runs to the day before the next start.
function range(i: number): string {
  const [m, d] = VINEYARD_STAGES[i].start;
  const next = VINEYARD_STAGES[latestFirst[(latestFirst.indexOf(i) + latestFirst.length - 1) % latestFirst.length]].start;
  const end = new Date(Date.UTC(2001, next[0] - 1, next[1]) - 864e5); // non-leap year: Feb ends on the 28th
  return `${MONTHS[m - 1]} ${d} - ${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}`;
}

// The dashboard-map entry for customers: what the strip shows today, the
// calendar behind it, and how to talk about it.
export function vineyardStageEntry(now: Date = new Date()): string {
  const s = VINEYARD_STAGES[stageForDate(now)];
  const calendar = VINEYARD_STAGES.map((x, i) => `${x.name} ${range(i)}`).join("; ");
  return `- ${VINEYARD_STAGE_TITLE} [stage strip, top of the tab]: six stages of the vineyard year on one line, today's lit, with one line under it. Today's stage: ${s.name}. Its line reads: "${s.note}" Calendar (Pacific dates, approximate, set from Mars Estate's own labour and harvest records; the strip notes "Timing varies with the season."): ${calendar}. When asked where the vines are in the year or what is happening in the vineyard now, answer from today's stage so you match the strip, in plain words. The stage comes from the date alone, not from field observations: do not claim a specific event is under way or finished (for example, that picking is still going on) unless a tool shows it. Every day belongs to one of the six stages; there is no separate post-harvest stage, so the weeks after the last pick until leaf fall show as Harvest. · no data tool`;
}
