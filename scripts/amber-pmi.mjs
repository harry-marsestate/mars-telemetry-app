// Powdery Mildew Index panel check (docs/POWDERY-MILDEW-INDEX.md). For a signed-in Amber page and
// the current vintage and the one before, on 30D and 1Y: the panel's headline (latest chip) and the
// Amber chart's end marker equal the newest PMI the database gives this user (pmi_daily under their
// own RLS) at or before the view's as-of; an empty view has no headline value; before the estimated
// season the engine's note says "Starts about ... (estimated)". Returns { cases, problems, rows }
// (rows: pmi_daily row count per vintage, for the visibility check). Read only; restores the page.
// Used by scripts/p3-frontend.mjs (frontend.amber.pmi_panel) and scripts/amber-browser-check.mjs (group pmi).
export async function pmiCheck(page) {
  return page.evaluate(async () => {
      const out = { cases: [], problems: [], rows: {} };
      const before = [...state.vineyard.vintages], range0 = state.range.pmi;
      if (!PANELS.find((p) => p.id === "pmi")) { out.problems.push("no pmi panel in the engine"); return out; }
      try {
        for (const v of [CURRENT, CURRENT - 1]) {
          const { data, error } = await sb.rpc("pmi_daily", { p_vintage: v });
          if (error) { out.problems.push(`${v}: pmi_daily failed: ${error.message}`); continue; }
          out.rows[v] = data.length;
          for (const k of ["30D", "1Y"]) {
            state.vineyard.vintages = [v]; state.range.pmi = k;
            await rerenderPanel("pmi");
            for (let i = 0; i < 40 && window.__panelData.pmi?.status === "rendering"; i++) await new Promise((x) => setTimeout(x, 250));
            const asOf = +viewAsOf("pmi", v, k);
            let truth = null; for (const x of data) if (x.pmi != null && Date.parse(x.day) <= asOf && (!truth || x.day > truth.day)) truth = x;
            const pd = window.__panelData.pmi ?? {}, chip = pd.latest?.v ?? null;
            const marker = window.__amberView?.endMarkers?.("pmi")?.markers?.[0]?.v ?? null;
            const c = { v, k, status: pd.status, db: truth ? +truth.pmi : null, chip, marker, note: pd.coverage ?? null };
            out.cases.push(c);
            // A view whose window holds no PMI (e.g. a finished vintage's last 30 days, after the
            // estimated stop) is the engine's empty view: "No reading in this view", no headline value.
            if (pd.status === "empty_view") { if (chip != null) out.problems.push(`${v} ${k}: empty view with a headline (${chip})`); }
            else if (truth) {
              if (chip == null || Math.abs(chip - +truth.pmi) > 0.001) out.problems.push(`${v} ${k}: headline ${chip} but the database's latest PMI is ${truth.pmi} (${String(truth.day).slice(0, 10)})`);
              if (k === "1Y" && (marker == null || Math.abs(marker - +truth.pmi) > 0.001)) out.problems.push(`${v} ${k}: end marker ${marker}, database ${truth.pmi}`);
            } else if (chip != null) out.problems.push(`${v} ${k}: a headline (${chip}) but the database has no PMI at or before ${new Date(asOf).toISOString().slice(0, 10)}`);
            // Before the estimated season (2027 in December): the engine's note says when it starts.
            if (!data.some((x) => x.pmi != null) && !/^Starts about .* \(estimated\)\.$/.test(c.note || "")) out.problems.push(`${v} ${k}: no 'Starts about ... (estimated)' note (${c.note})`);
          }
        }
      } finally {
        state.vineyard.vintages = before; state.range.pmi = range0; await rerenderPanel("pmi");
      }
      return out;
    });
}
