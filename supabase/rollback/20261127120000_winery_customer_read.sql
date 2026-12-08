-- Rollback for 20261127120000_winery_customer_read.sql: vessels operator-only
-- again, harvest_receipts readable as before (using true).
begin;
drop policy if exists vessels_customer_read on public.vessels;
drop policy if exists harvest_receipts_read on public.harvest_receipts;
create policy harvest_receipts_read on public.harvest_receipts for select using (true);
commit;
