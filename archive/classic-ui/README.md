# Classic dashboard (retired)

`index.html` here is the classic Mars Telemetry dashboard, byte-identical to
the last version served (sha256 `7d10bc73f2502085f98c161e728a8cfcc14d3d16e3170c727e56aabff9ee9b1b`).

- **Retired:** 2026-11-21. Amber became the default that day (served at "/");
  classic was moved here from `web/index.html`, outside `web/`, so Vercel no
  longer serves it.
- **Tags:** `classic-ui-2026-11-20` (main before the Amber work merged) and
  `classic-ui-final-2026-11-21` (main just before Amber became the default).
  Both have this exact file at `web/index.html`.
- **Still used, read-only:** it is the source Amber's engine is generated from
  (`scripts/amber-sync-engine.mjs`), and the chat's dashboard guide
  (`scripts/build-dashboard-guide.mjs`) and several tests read it. Edit it only
  if you mean to change those.

## Restore classic (worst case)

One PR to main, then the checks in `docs/UI-SWITCH.md` ("Back to classic"):

1. `git mv archive/classic-ui/index.html web/index.html`
2. Delete `web/vercel.json` (Vercel then serves `web/index.html` at "/" and Amber at `/amber/`).
3. In `web/amber/index.html` set `window.AMBER_REQUIRE_OPERATOR = true;` (Amber staff-only again).
4. Point `scripts/amber-sync-engine.mjs`, `scripts/build-dashboard-guide.mjs`,
   `scripts/p3-frontend.mjs` and the tests back to `web/index.html`
   (`git grep -l archive/classic-ui/index.html`), or leave a copy here.

Production serves classic about a minute after the merge. Supabase needs no
change: auth returns land on "/" either way. Other copies: the tags above,
`~/mars-telemetry-rollback/classic-ui-2026-11-20/`, and the zip
`~/mars-telemetry-rollback/classic-ui-archive-2026-11-21.zip`.
