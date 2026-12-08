-- ROLLBACK for 20261103120000_marsestates_site_knowledge.sql and
-- 20261103120100_p1_site_ingest.sql (run by hand, in one transaction):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/rollback/20261103120000_marsestates_site_knowledge.sql
-- then:
--   supabase migration repair --status reverted 20261103120100 20261103120000
-- and redeploy the saved chat function (docs/site-knowledge.md, "Rollback").
--
-- To only STOP the daily ingest (keeping the stored pages and the chat
-- tool): select cron.unschedule('ingest-marsestates-site');
begin;

-- 1. P1: remove exactly the block 20261103120100 inserted; fails (and
--    changes nothing) if it is not there exactly once.
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_start int := position('  -- marsestates.com copy (ingest-marsestates-site)' in v_def);
  v_end int;
  v_block text;
begin
  if v_start = 0 then raise exception 'P1 site block not found'; end if;
  v_end := position('  -- end marsestates.com copy' in substr(v_def, v_start));
  if v_end = 0 then raise exception 'P1 site block end marker not found'; end if;
  -- The block, its end marker line, and the blank line the migration added
  -- after it: the function returns to its exact previous text.
  v_block := substr(v_def, v_start, v_end - 1 + length(E'  -- end marsestates.com copy\n') + 1);
  if right(v_block, 2) <> E'\n\n' then raise exception 'P1 site block not followed by the inserted blank line'; end if;
  if (length(v_def) - length(replace(v_def, v_block, ''))) / length(v_block) <> 1 then
    raise exception 'P1 site block not found exactly once';
  end if;
  execute replace(v_def, v_block, '');
end $do$;
revoke all on function system_health.run_p1_checks() from public, anon, authenticated, service_role;

-- 2. Schedule (ignore "could not find" if it was already unscheduled).
do $do$ begin perform cron.unschedule('ingest-marsestates-site'); exception when others then null; end $do$;

-- 3. Run-log asset: earlier rows for this asset would violate the old
--    constraint, so they go first (they are only this feature's run log).
delete from system_health.ingestion_runs where asset = 'ingest-marsestates-site';
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report'));

-- 4. Functions and tables.
drop function public.search_site_pages(text, int);
drop function public.site_ingest_apply(jsonb, text[], boolean);
drop table public.site_chunks;
drop table public.site_pages;

notify pgrst, 'reload schema';
commit;
