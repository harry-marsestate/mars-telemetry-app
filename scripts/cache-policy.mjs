// Used by scripts/p3-frontend.mjs (frontend.amber.assets, frontend.amber.consent, frontend.amber.link_preview).
// A response a browser may reuse without revalidating: no header (heuristic freshness),
// immutable, or a positive max-age, unless no-cache/no-store. Amber's asset URLs have no version or hash.
export function staleRisk(cc) {
  if (!cc) return true; // no header: browsers apply heuristic freshness
  const v = cc.toLowerCase();
  if (/\bno-store\b|\bno-cache\b/.test(v)) return false;
  const age = Number(v.match(/(?:^|[,\s])max-age=(\d+)/)?.[1] ?? NaN);
  if (/\bimmutable\b/.test(v)) return true;
  if (Number.isNaN(age)) return true;
  return age > 0; // reused for max-age seconds, must-revalidate or not
}

// A URL that carries a version in its file name (name-v1.png). Only such a URL may be cached
// long-lived and immutable: a changed file gets a new name, so no client keeps a stale copy.
// Today that is only the link preview image (web/og/, served immutable by web/vercel.json).
export const VERSIONED = /-v\d+\.[a-z0-9]+$/i;
// Problem with a response's cache-control for its path, or null. Versioned: must be immutable
// with max-age of at least 30 days (the point of versioning). Unversioned: must revalidate.
export function cacheProblem(path, cc) {
  if (!VERSIONED.test(path)) return staleRisk(cc) ? `${path}: cacheable without revalidation (${cc || "no cache-control"})` : null;
  const v = (cc || "").toLowerCase(), age = Number(v.match(/(?:^|[,\s])max-age=(\d+)/)?.[1] ?? 0);
  return /\bimmutable\b/.test(v) && age >= 30 * 86400 && !/\bno-store\b|\bno-cache\b|\bprivate\b/.test(v) ? null : `${path}: versioned but not served long-lived immutable (${cc || "no cache-control"})`;
}
