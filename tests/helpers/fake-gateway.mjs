// Preload for tests/daily-check-resolved.test.mjs: answers the daily check's
// gateway calls from the fixture in $FAKE_GATEWAY_FIXTURE (JSON: {tools: {name:
// structuredContent}}). Tools not in the fixture return a tool error; the site
// fetch fails (the script then says it could not read which UI is served).
import { readFileSync } from "node:fs";
const fx = JSON.parse(readFileSync(process.env.FAKE_GATEWAY_FIXTURE, "utf8"));
const NAMES = ["get_system_health", "get_health_history", "get_health_baselines", "get_series", "get_derived_series", "get_anomalies", "get_vessels",
  "get_lot_analyses", "get_labour_summary", "get_berry_maturity", "get_smoke_markers", "get_wine_lab_results"];
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes("/functions/v1/mcp")) throw new TypeError("fetch failed (offline test)");
  const b = JSON.parse(init.body);
  if (b.method === "initialize") return json({ jsonrpc: "2.0", id: b.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } });
  if (b.method?.startsWith("notifications/")) return new Response(null, { status: 202 });
  if (b.method === "tools/list") return json({ jsonrpc: "2.0", id: b.id, result: { tools: NAMES.map((name) => ({ name, annotations: { readOnlyHint: true } })) } });
  if (b.method === "tools/call") {
    const d = fx.tools[b.params.name];
    if (d === undefined) return json({ jsonrpc: "2.0", id: b.id, result: { isError: true, content: [{ type: "text", text: "not in fixture" }] } });
    return json({ jsonrpc: "2.0", id: b.id, result: { structuredContent: d, content: [{ type: "text", text: JSON.stringify(d) }] } });
  }
  return json({ jsonrpc: "2.0", id: b.id, error: { code: -32601, message: "unknown" } });
};
