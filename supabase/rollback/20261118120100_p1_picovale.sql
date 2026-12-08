-- ROLLBACK for 20261118120100_p1_picovale.sql (run by hand, BEFORE
-- supabase/rollback/20261118120000_picovale_phase1_landing.sql). Then:
-- supabase migration repair --status reverted 20261118120100
-- Removes exactly the Picovale block from run_p1_checks() and the
-- completeness view. Nothing else in P1 changes.
begin;
set local lock_timeout = '3s';

do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_start int := position('  -- Picovale on-site sensors (ingest-picovale' in v_def);
  v_end_marker constant text := E'  -- end Picovale on-site sensors\n\n';
  v_end int := position(v_end_marker in v_def);
begin
  if v_start = 0 or v_end = 0 or v_end < v_start then
    raise exception 'run_p1_checks: Picovale block not found';
  end if;
  execute substr(v_def, 1, v_start - 1) || substr(v_def, v_end + length(v_end_marker));
end $do$;

drop view if exists picovale.daily_completeness;

commit;
