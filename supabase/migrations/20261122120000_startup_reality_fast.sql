-- Page startup: the two "is there real data?" reads (docs/picovale-pipeline-plan.md §10.13).
-- CLI-safe (no system_health object). Rollback:
-- supabase/rollback/20261122120000_startup_reality_fast.sql.
--
-- Measured on production (2026-11-18), as the synthetic customer, warm:
-- real_metric_vintage_counts() over the page's 14 metrics x 6 vintages took
-- about 0.75 s and domain_reality() about 0.8 s (it calls the count three
-- times). Both run before the first panel can render, and in the browser,
-- under concurrent load, they took 2.1 s and 1.6 s.
--
-- Neither caller needs the full count:
-- - the page and insights-scan test n >= 100;
-- - domain_reality tests n > 0.
-- 1. public.real_metric_vintage_counts_min(metrics, vintages, p_min): the same
--    rows as real_metric_vintage_counts, but n is capped at p_min (one bounded
--    index probe per metric and vintage). For any threshold <= p_min the
--    answer is identical (checked on production: the same pairs at n >= 100
--    and at n > 0). SECURITY INVOKER, like the original: RLS applies.
--    About 0.2 s.
-- 2. domain_reality(): computes existence once (a materialized CTE over the
--    capped count with p_min 1) instead of three full counts. Same output.
-- real_metric_vintage_counts() itself is unchanged (insights-scan still uses
-- it).
set local lock_timeout = '3s';

create function public.real_metric_vintage_counts_min(p_metrics text[], p_vintages integer[], p_min integer)
returns table(metric_key text, vintage integer, n bigint)
language sql
stable
as $f$
  select m.k, v.v, c.n
    from unnest(p_metrics) m(k) cross join unnest(p_vintages) v(v)
    cross join lateral (select count(*) n from (select 1 from public.sensor_readings s
                         where s.metric_key = m.k and s.vintage = v.v
                           and s.source_system in (select source_system from public.real_data_sources)
                         limit greatest(p_min, 1)) x) c
   where c.n > 0
$f$;
revoke all on function public.real_metric_vintage_counts_min(text[], integer[], integer) from public, anon;
grant execute on function public.real_metric_vintage_counts_min(text[], integer[], integer) to authenticated, service_role, mcp_reader;

do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_ret constant text := E'  return query\n';
  v_call constant text := 'real_metric_vintage_counts(sensor_domains, p_vintages)';
begin
  if (length(v_def) - length(replace(v_def, v_ret, ''))) / length(v_ret) <> 1 then
    raise exception 'domain_reality: "return query" anchor not found exactly once';
  end if;
  if (length(v_def) - length(replace(v_def, v_call, ''))) / length(v_call) <> 3 then
    raise exception 'domain_reality: expected exactly three count calls';
  end if;
  v_def := replace(v_def, v_call, 'rc');
  v_def := replace(v_def, v_ret, v_ret || E'     with rc as materialized (select * from public.real_metric_vintage_counts_min(sensor_domains, p_vintages, 1))\n');
  execute v_def;
end $do$;
