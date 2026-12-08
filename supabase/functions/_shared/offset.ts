// OFFSET Commerce mailing list -> public.mailing_list_members
// (docs/SECURITY.md, "Mailing-list sign-in"). Used by offset-sync (every 10
// minutes) and by mailing-list-signin's live fallback for someone who just
// joined.
//
// READ-ONLY BY RULE: only GET requests, only to OFFSET's documented Reporting
// API host. The key (OFFSET_API_KEY) has no scope limits on OFFSET's side, so
// nothing here may ever call an endpoint that changes data.
//
// Personal data: nothing from a response is ever logged or returned. Errors
// carry the HTTP status only, never a body. Only the six fields below are
// kept; everything else in a customer record (addresses, phones, consent and
// preauth tokens, IPs, user agents) is dropped in memory.

export const OFFSET_REPORTING_BASE = "https://api.securecheckout.com/v1/reporting";
export const PAGE_SIZE = 100;
const MAX_PAGES = 50;
// OFFSET's timestamps carry no zone, so each incremental window reaches two
// days back from the last successful run and a day past now.
const OVERLAP_MS = 2 * 86_400_000;
const AHEAD_MS = 86_400_000;

export interface MemberRow {
  email: string;
  first_name: string | null;
  last_name: string | null;
  offset_customer_id: string;
  opted_in: boolean | null;
  created: string | null;
}

// deno-lint-ignore no-explicit-any
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;

export class OffsetHttpError extends Error {
  constructor(readonly status: number) {
    super(`OFFSET Reporting API HTTP ${status}`);
  }
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

// A mailing-list signup: agreed to the list at signup, or OFFSET's own
// customer_type says so. Unsubscribing later (marketing_opt_in "No") doesn't
// remove anyone: the row stays and only opted_in changes.
// deno-lint-ignore no-explicit-any
export function toMemberRow(rec: any): MemberRow | null {
  if (!rec || typeof rec !== "object") return null;
  if (rec.agreed_to_mailing_list !== "Yes" && rec.customer_type !== "Mailing List") return null;
  const email = str(rec.email)?.toLowerCase();
  const id = rec.id == null ? null : String(rec.id).trim();
  if (!email || !email.includes("@") || !id) return null;
  return {
    email,
    first_name: str(rec.first_name),
    last_name: str(rec.last_name),
    offset_customer_id: id,
    opted_in: rec.marketing_opt_in === "Yes" ? true : rec.marketing_opt_in === "No" ? false : null,
    created: str(rec.created),
  };
}

// A page is an object keyed by customer id (seen live) or, defensively, an array.
export function pageRecords(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") return Object.values(body).filter((v) => v && typeof v === "object");
  return [];
}

export interface SyncDeps {
  apiKey: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface SyncResult {
  pages: number;
  fetched: number;
  eligible: number;
  inserted: number;
  updated: number;
  skipped: number;
}

// One incremental pass (customers changed since the stored cursor), then the
// cursor moves to this run's start. A failure leaves the cursor where it was.
export async function syncMembers(rpc: Rpc, deps: SyncDeps): Promise<SyncResult> {
  const doFetch = deps.fetch ?? fetch;
  const runStart = (deps.now ?? Date.now)();
  const counts: SyncResult = { pages: 0, fetched: 0, eligible: 0, inserted: 0, updated: 0, skipped: 0 };
  try {
    const { data: cursor, error: cErr } = await rpc("mailing_list_sync_cursor", {});
    if (cErr) throw new Error("could not read the sync cursor");
    const from = Math.max(0, Math.floor(((cursor ? Date.parse(cursor) : 0) - OVERLAP_MS) / 1000));
    const to = Math.floor((runStart + AHEAD_MS) / 1000);

    for (let page = 0; page < MAX_PAGES; page++) {
      const resp = await doFetch(`${OFFSET_REPORTING_BASE}/customers/last-update/${from}/${to}/${PAGE_SIZE}/${page}`, {
        method: "GET",
        headers: { "X-Auth-Token": deps.apiKey, "Content-Type": "application/json" },
      });
      if (!resp.ok) {
        await resp.body?.cancel();
        throw new OffsetHttpError(resp.status);
      }
      const records = pageRecords(await resp.json());
      counts.pages++;
      counts.fetched += records.length;
      const rows = records.map(toMemberRow).filter((r): r is MemberRow => r !== null);
      counts.eligible += rows.length;
      if (rows.length) {
        const { data, error } = await rpc("mailing_list_upsert", { p_rows: rows });
        if (error) throw new Error("mailing_list_upsert failed");
        counts.inserted += data?.inserted ?? 0;
        counts.updated += data?.updated ?? 0;
        counts.skipped += data?.skipped ?? 0;
      }
      if (records.length < PAGE_SIZE) {
        await rpc("mailing_list_sync_finish", { p_cursor: new Date(runStart).toISOString(), p_status: "ok", p_counts: counts });
        return counts;
      }
    }
    throw new Error(`more than ${MAX_PAGES} pages`);
  } catch (err) {
    const status = err instanceof OffsetHttpError ? `offset http ${err.status}` : err instanceof Error ? err.message : "error";
    await rpc("mailing_list_sync_finish", { p_cursor: null, p_status: status, p_counts: counts });
    throw err;
  }
}
