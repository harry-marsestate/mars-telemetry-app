-- Rollback of 20261129120000_labour_invoice_ingest.sql.
-- Refuses while any ingested invoice is still loaded: roll each run back first
-- (sql/labour_ingest_rollback.sql -v run_id=...). Roll back 20261129120100
-- (the P1 check) before this one: it reads labour_ingest_quarantine.
--   then: supabase migration repair --status reverted 20261129120000
do $$
begin
  if exists (select 1 from public.labour_ingest_invoices) then
    raise exception 'labour_ingest_invoices still has rows: run sql/labour_ingest_rollback.sql for each run_id first';
  end if;
  if exists (select 1 from system_health.ingestion_runs where asset = 'ingest-labour-invoices') then
    raise notice 'ingestion_runs rows for ingest-labour-invoices are deleted with the asset (they are logs only)';
  end if;
end $$;

drop function public.labour_ingest_apply(text);
drop function public.labour_ingest_shape_error(jsonb);
drop function public.labour_ingest_field_error(jsonb, text, text, text, int);
drop function public.labour_ingest_obj_error(jsonb, text, text[], text[]);
drop table public.labour_ingest_quarantine;
drop table public.labour_ingest_lines;
drop table public.labour_ingest_invoices;

delete from system_health.ingestion_runs where asset = 'ingest-labour-invoices';
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site',
                   'backfill-climate-fullyear', 'ingest-picovale', 'promote-picovale', 'feedback-digest'));

notify pgrst, 'reload schema';
