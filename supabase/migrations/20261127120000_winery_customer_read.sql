-- Winery for customers (owner decision, 2026-11-22): customers see the same
-- Cellar and Harvest information operators see, read-only, scoped the way the
-- rest of customer access is scoped.
--
-- What the Winery tabs read (web/amber/winery.js, engine fetchVessels /
-- refreshInnovintSyncStatus):
--   public.vessels                   -- Cellar register. Was operator-only.
--   public.harvest_receipts_current  -- Harvest register; a security_invoker view
--     over public.harvest_receipts and public.harvest_receipts_excluded.
--   public.innovint_sync_status      -- the "SNAPSHOT / date" line.
--   Environment reads nothing (no cellar sensors yet).
-- harvest_receipts_excluded and innovint_sync_status are already readable by
-- authenticated (using true; no block, no personal data): unchanged.
--
-- Both registers are block-linked (block_id; null = not tied to a block). A
-- customer reads rows of accessible_blocks() (customer_block_access) plus the
-- rows with no block, as sensor_read does. harvest_receipts_read was
-- "using (true)", which let every signed-in account, including the Block 2-only
-- account, read every block's receipts; it now follows the same rule (operators
-- unchanged). SELECT only: no customer insert, update or delete, and nothing for
-- anon (no grant). Exposed columns: vessel code/type/capacity/volume/lot and
-- receipt block/lot/variety/tons/dates/weigh tag/source ids. No personal data
-- about named people, no pricing or costs, no credentials, no internal notes.
--
-- Rollback: supabase/rollback/20261127120000_winery_customer_read.sql

create policy vessels_customer_read on public.vessels
  for select to authenticated
  using (public.current_role_name() = 'customer'
         and (block_id is null or block_id in (select public.accessible_blocks())));

drop policy harvest_receipts_read on public.harvest_receipts;
create policy harvest_receipts_read on public.harvest_receipts
  for select to authenticated
  using (public.current_role_name() = 'operator'
         or (public.current_role_name() = 'customer'
             and (block_id is null or block_id in (select public.accessible_blocks()))));
