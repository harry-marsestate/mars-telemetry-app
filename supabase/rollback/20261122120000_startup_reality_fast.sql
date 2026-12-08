-- ROLLBACK for 20261122120000_startup_reality_fast.sql (by hand, one
-- transaction, AFTER reverting the page that calls
-- real_metric_vintage_counts_min). Then:
--   supabase migration repair --status reverted 20261122120000
begin;
set local lock_timeout = '3s';
do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_cte constant text := E'     with rc as materialized (select * from public.real_metric_vintage_counts_min(sensor_domains, p_vintages, 1))\n';
begin
  if (length(v_def) - length(replace(v_def, v_cte, ''))) / length(v_cte) <> 1 then
    raise exception 'domain_reality: rollback anchor not found exactly once';
  end if;
  v_def := replace(v_def, v_cte, '');
  v_def := replace(v_def, 'from rc c', 'from real_metric_vintage_counts(sensor_domains, p_vintages) c');
  execute v_def;
end $do$;
drop function public.real_metric_vintage_counts_min(text[], integer[], integer);
commit;
