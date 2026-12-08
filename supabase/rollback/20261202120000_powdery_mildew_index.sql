-- Rollback for supabase/migrations/20261202120000_powdery_mildew_index.sql (and the P1
-- checks of 20261202120100, which must be rolled back FIRST:
-- supabase/rollback/20261202120100_p1_powdery_mildew.sql).
-- Removes the PMI functions, both tables (with their policies and grants), the two
-- metric_derivation rows and the two domain_reality() bridge rows. No measured data
-- was written by the migration, so none is touched here.
-- After running: `supabase migration repair --status reverted 20261202120000`;
-- restore the baselines saved before the apply (security.policies.baseline,
-- security.mcp_reader.grants) with system_health.set_baseline (values in
-- ~/mars-telemetry-rollback/powdery-mildew-index/); run
-- `node tests/policy-baseline.test.mjs --write` on the revert commit.
begin;
set local lock_timeout = '3s';

drop function if exists public.pmi_daily(integer);
drop function if exists public.pmi_season(integer);
drop function if exists public.pmi_dmi_for(numeric, numeric);
drop table if exists public.pmi_season_dates;
drop table if exists public.pmi_dmi_table;
delete from public.metric_derivation where metric_key in ('pmi', 'dmi');

do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_rows constant text := $a$,
      ('pmi','pmi'),
      ('dmi','dmi')$a$;
begin
  if position(v_rows in v_def) = 0 then
    raise notice 'domain_reality: no pmi/dmi bridge rows (already rolled back)';
    return;
  end if;
  execute replace(v_def, v_rows, '');
end $do$;

commit;
