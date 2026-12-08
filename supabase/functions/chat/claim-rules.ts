// Deterministic checks for the claim check (docs/jev-integration.md, "A"),
// run alongside Jev, which is weak at numbers and dates (jev-1.13
// jaggedness): they complement its verdicts, they don't replace them.
//   ungrounded_number  a number or date in a claim sentence that appears
//                      nowhere in the turn's evidence (rows, server notes,
//                      dashboard context, standing facts), allowing rounding,
//                      thousands separators, signs, and UTC or Pacific dates.
//   scope_offer        a sentence that offers or presents a per-block version
//                      of a series the evidence calls estate-wide (the
//                      Solar-as-B2 failure).

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MON = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const monthNum = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().replace(".", "").slice(0, 3))) + 1;
const pad = (n: number) => String(n).padStart(2, "0");

type DateRef = { y: number | null; md: string };

// Dates in prose, removed from the text as they are read so their day and
// year digits are not also read as numbers.
export function extractDates(text: string): { dates: DateRef[]; rest: string } {
  const dates: DateRef[] = [];
  let rest = text.replace(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2}| ?P[DS]T)?)?/g, (_m, y, mo, d) => {
    dates.push({ y: Number(y), md: `${mo}-${d}` });
    return " ";
  });
  // "September 8 to 15, 2026", "Aug 25-Sep 22", "August 25, 2026", "Aug 1".
  rest = rest.replace(new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|–|to|through|and)\\s*(\\d{1,2})(?!\\d|[.,]\\d|\\s*(?:°|%)))?(?:,?\\s+(\\d{4}))?(?!\\d|[.,]\\d)`, "gi"), (_m, mo, d1, d2, y) => {
    const m = monthNum(mo);
    for (const d of [d1, d2].filter(Boolean)) dates.push({ y: y ? Number(y) : null, md: `${pad(m)}-${pad(Number(d))}` });
    return " ";
  });
  // "1 April", "22 August 2025".
  rest = rest.replace(new RegExp(`\\b(\\d{1,2})\\s+${MON}(?:,?\\s+(\\d{4}))?\\b`, "gi"), (_m, d, mo, y) => {
    dates.push({ y: y ? Number(y) : null, md: `${pad(monthNum(mo))}-${pad(Number(d))}` });
    return " ";
  });
  return { dates, rest };
}

// Numbers a claim states. Digits inside identifiers (B2, SX24CS, T-9,
// ethanol_at_20c, 0-7 cm layer bounds) are not claims; times of day are
// skipped; integers below 10 are skipped (counts and ordinals in prose).
export function extractClaimNumbers(text: string): string[] {
  const rest = text
    .replace(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)/gi, " ")
    .replace(/\b\d{1,2}:\d{2}\b/g, " ");
  const out: string[] = [];
  for (const m of rest.matchAll(/(?<![A-Za-z0-9_.]|[A-Za-z][-–])[-+−]?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![A-Za-z_]|\d)/g)) {
    const raw = (m[1] + (m[2] ?? "")).replace(/,/g, "");
    if (!m[2] && Number(raw) < 10) continue;
    out.push(raw);
  }
  return out;
}

export type EvidenceIndex = { numbers: number[]; dates: Set<string>; monthDays: Set<string> };

// Every number and date in the evidence, read permissively (digits inside
// identifiers count, so "ethanol_at_20c" grounds a "20 °C").
export function indexEvidence(texts: string[]): EvidenceIndex {
  const numbers: number[] = [];
  const dates = new Set<string>(), monthDays = new Set<string>();
  for (const t of texts) {
    const { dates: ds } = extractDates(t);
    for (const d of ds) { if (d.y) dates.add(`${d.y}-${d.md}`); monthDays.add(d.md); }
    for (const m of t.replace(/(\d),(?=\d{3}\b)/g, "$1").matchAll(/\d+(?:\.\d+)?/g)) numbers.push(Number(m[0]));
  }
  return { numbers, dates, monthDays };
}

// A claimed number is grounded if some evidence value rounds to it at the
// claim's own precision (2953.8 -> "2,954"; 0.0389 -> "0.039").
export function grounded(raw: string, idx: EvidenceIndex): boolean {
  const x = Math.abs(Number(raw));
  const dp = raw.includes(".") ? raw.split(".")[1].length : 0;
  const tol = 0.5 * 10 ** -dp + 1e-9;
  return idx.numbers.some((e) => Math.abs(Math.abs(e) - x) <= tol);
}

export function ungroundedIn(sentence: string, idx: EvidenceIndex): string[] {
  const { dates, rest } = extractDates(sentence);
  const bad: string[] = [];
  for (const d of dates) {
    const ok = d.y ? idx.dates.has(`${d.y}-${d.md}`) : idx.monthDays.has(d.md);
    if (!ok) bad.push(d.y ? `${d.y}-${d.md}` : d.md);
  }
  for (const n of extractClaimNumbers(rest)) if (!grounded(n, idx)) bad.push(n);
  return bad;
}

// ── Scope offers ────────────────────────────────────────────────────────
// Words an answer uses for each estate-wide series (guide panel ids and
// get_series metric keys).
const SCOPED_TERMS: Record<string, string[]> = {
  airtemp: ["air temperature", "temperature", "temperatures", "temp", "heat", "warmth"], air_temp: ["air temperature", "temperature", "temperatures", "temp", "heat", "warmth"],
  gdd: ["gdd", "degree days", "degree-days", "heat accumulation"], dtr: ["diurnal", "day-night", "temperature swing"],
  rh: ["humidity"], humidity: ["humidity"], wind: ["wind"], wind_speed: ["wind"],
  solar: ["solar", "sunlight", "radiation", "insolation", "uv"], uv: ["uv"],
  soilmoist: ["soil moisture", "soil"], soil_moisture: ["soil moisture", "soil"], soiltemp: ["soil temperature"], soil_temp: ["soil temperature"],
  vpd: ["vpd", "vapour pressure", "vapor pressure"], et0: ["et0", "et₀", "evapotranspiration"],
  precip: ["rain", "rainfall", "precipitation", "precip"], precipitation: ["rain", "rainfall", "precipitation", "precip"],
};

// Series the evidence itself marks estate-wide with "do not offer per-block
// versions": a get_series note, a guide entry or dashboard context, or the
// standing facts (all written by the same SCOPE_LINE / SCOPE_ESTATE_NOTE code).
export function estateWideSeries(items: { tool: string; input: Record<string, unknown> | null; content: string }[]): Set<string> {
  const out = new Set<string>();
  for (const e of items) {
    if (e.tool === "get_series" && /Scope: estate-wide/.test(e.content) && typeof e.input?.metric === "string") out.add(e.input.metric);
    let current: string | null = null;
    for (const line of e.content.split("\n")) {
      const id = line.match(/\[([a-z0-9_-]+)\]/)?.[1] ?? line.match(/^get_series ([a-z_]+):/)?.[1];
      if (id) current = id;
      if (current && /Scope: estate-wide[^.]*\.\s*Do not offer/.test(line)) out.add(current);
    }
  }
  return new Set([...out].filter((k) => SCOPED_TERMS[k]));
}

const PER_BLOCK = /\b(?:for|in|on|at|from)\s+(?:your\s+|the\s+)?(?:block\s+)?B[1-3]\b(?!\s+(?:lot|sample|ferment))|\b(?:block\s+)?B[1-3]['’]s\b|\bper[- ]block\b|\bblock[- ]by[- ]block\b|\bby block\b/i;
const DENIES = /estate-wide|whole estate|entire estate|estate as a whole|for the estate|\b(?:no|not|isn['’]t|aren['’]t|doesn['’]t|don['’]t|without|never|can['’]t|cannot)\b[^.]{0,60}\b(?:per[- ]block|block[- ]level|by block|block breakdown|broken down|separate|individual block|its own|each block|block-specific|your block)/i;
const LAB_CONTEXT = /\b(?:ferment\w*|lots?|brix|samples?|smoke|tanks?|barrels?|must|wines?|berr\w*|vessels?|irrigation|labou?r)\b/i;

export function scopeOffer(sentence: string, scoped: Set<string>): string | null {
  if (!scoped.size || !PER_BLOCK.test(sentence) || DENIES.test(sentence) || LAB_CONTEXT.test(sentence)) return null;
  const s = sentence.toLowerCase();
  // A per-block sensor or probe for an estate-wide series ("block B2's own
  // probe") names no metric word.
  if (/(?<![a-z])(probe|sensor|station)s?(?![a-z])/.test(s)) return [...scoped][0];
  // A per-block sensor or probe for an estate-wide series ("block B2's own
  // probe") names no metric word.
  for (const k of scoped) {
    const term = SCOPED_TERMS[k].find((t) => new RegExp(`(?<![a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`).test(s));
    if (term) return k;
  }
  return null;
}
