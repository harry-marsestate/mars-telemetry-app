import { type JevConfig, jevConfigFromEnv } from "./jev.ts";
import { DEFAULT_THRESHOLD_TOKENS, type FilterMode } from "./evidence-filter.ts";

// The Jev flags (docs/jev-integration.md, "Flags"), resolved once per request
// for the caller's role. Every flag defaults off; Jev is never called unless
// the caller's role is in JEV_ROLES, a flag is on, AND JEV_API_KEY is set.
//   JEV_FILTER_MODE            off (default) | shadow | on
//   JEV_CLAIM_CHECK_ENABLED    "true" turns the background claim check on
//   JEV_ROLES                  comma list of operator / customer (default "operator")
//   JEV_STORE_CUSTOMER_FLAGS   "true" stores flagged customer sentences;
//                              otherwise customer checks store counts only
//   JEV_API_KEY, JEV_PROVIDER  key; "typesafe" (default) or "openrouter"
export type JevSettings = {
  filterMode: FilterMode;
  claimCheck: boolean;
  storeFlagText: boolean;
  thresholdTokens: number;
  cfg: JevConfig | null;
  // A flag asks for Jev for this role but there is no key: Jev stays off.
  missingKey: boolean;
};

const ROLES = new Set(["operator", "customer"]);

export function jevSettings(get: (k: string) => string | undefined, role: string | null): JevSettings {
  const roles = (get("JEV_ROLES") ?? "operator").split(",").map((r) => r.trim()).filter((r) => ROLES.has(r));
  const roleOn = role != null && roles.includes(role);
  const raw = get("JEV_FILTER_MODE");
  const mode: FilterMode = raw === "shadow" || raw === "on" ? raw : "off";
  const claim = get("JEV_CLAIM_CHECK_ENABLED") === "true";
  const wants = roleOn && (mode !== "off" || claim);
  const cfg = wants ? jevConfigFromEnv(get) : null;
  return {
    filterMode: wants && cfg ? mode : "off",
    claimCheck: wants && cfg != null && claim,
    storeFlagText: role === "operator" || (role === "customer" && get("JEV_STORE_CUSTOMER_FLAGS") === "true"),
    thresholdTokens: DEFAULT_THRESHOLD_TOKENS,
    cfg,
    missingKey: wants && !cfg,
  };
}
