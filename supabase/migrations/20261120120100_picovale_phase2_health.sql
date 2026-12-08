-- Picovale phase 2: run log, promotion crons, hourly freshness and P1
-- (docs/picovale-pipeline-plan.md §10.11). NOT APPLIED until the owner's "go".
--
-- Touches system_health. If the CLI role lacks access, apply this file as
-- postgres in one transaction, then run
-- `supabase migration repair --status applied 20261120120100`. That is what
-- the 20261118130000 go did.
-- Rollback: supabase/rollback/20261120120100_picovale_phase2_health.sql. It
-- restores the previous definitions saved in backup.picovale_phase2_20261120.
--
-- 1. ingestion_runs accepts asset 'promote-picovale'.
-- 2. picovale.promote_logged(): promotion plus one run-log row, errors
--    included. Two crons:
--    - picovale-promote, at 14,29,44,59 past each hour, with a 3 h look-back;
--    - picovale-promote-sweep, daily at 03:40 UTC, with an 8-day look-back.
--    Both run one minute after each ingest run, so a catch-up landed by the
--    ingest is promoted straight after.
-- 3. Hourly freshness alert:
--    - producer 'p1_picovale_hourly' and check
--      ingestion.picovale.freshness_hourly, at 07 past each hour;
--    - the newest promoted reading per station: warn over 2 h, fail over 6 h;
--    - health_system_status lists it, and treats it as stale (fail) when no
--      run has happened in 75 minutes.
-- 4. run_p1_checks(), by guarded text replacement (each old string exactly
--    once):
--    - ingestion.climate.last_run and ingestion.climate.model_pinned pass with
--      "retired" once every metric ingest-climate-2026 wrote is cut over
--      (metric_source_cutover). The function and its history are kept.
--    - ingestion.climate.freshness and
--      database.integrity.daily_weather_pacific_days read the air_temp source
--      in force (Open-Meteo before the cutover, Picovale from it), not IFS by
--      name.
--    - ingestion.climate.current_vintage also checks Picovale rows' vintage
--      stamps.
--    - database.integrity.soil_moisture_range also covers the six depth keys
--      (0-100).
--    No baseline changes: the closed-vintage checksums (2022-2026) contain no
--    Picovale row.

set local lock_timeout = '3s';

create table if not exists backup.picovale_phase2_20261120 (kind text not null, key text not null, value text, primary key (kind, key));
insert into backup.picovale_phase2_20261120 (kind, key, value) values
  ('function', 'system_health.run_p1_checks()', pg_get_functiondef('system_health.run_p1_checks()'::regprocedure)),
  ('function', 'public.health_system_status()', pg_get_functiondef('public.health_system_status()'::regprocedure));

-- ── 1. Run log ───────────────────────────────────────────────────────────
alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site', 'backfill-climate-fullyear', 'ingest-picovale', 'promote-picovale'));

-- ── 2. Promotion crons ───────────────────────────────────────────────────
create function picovale.promote_logged(p_lookback interval)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := clock_timestamp();
  r jsonb;
begin
  r := picovale.promote(now() - p_lookback);
  perform public.log_ingestion_run('promote-picovale', v_start, 'success', 200, (r->>'inserted')::int, null, r || jsonb_build_object('lookback', p_lookback::text));
  return r;
exception when others then
  perform public.log_ingestion_run('promote-picovale', v_start, 'error', 500, 0, left(sqlerrm, 2000), jsonb_build_object('lookback', p_lookback::text));
  return jsonb_build_object('error', sqlerrm);
end $$;
revoke all on function picovale.promote_logged(interval) from public;

select cron.schedule('picovale-promote', '14,29,44,59 * * * *', $cmd$ select picovale.promote_logged(interval '3 hours') $cmd$);
select cron.schedule('picovale-promote-sweep', '40 3 * * *', $cmd$ select picovale.promote_logged(interval '8 days') $cmd$);

-- ── 3. Hourly freshness ──────────────────────────────────────────────────
alter table system_health.health_runs drop constraint health_runs_producer_check;
alter table system_health.health_runs add constraint health_runs_producer_check
  check (producer = any (array['p1_database', 'p2_probes', 'p3_frontend', 'p3_backup', 'p1_picovale_hourly']));

create function system_health.run_picovale_freshness()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run bigint := system_health.record_run('p1_picovale_hourly');
  v_obs jsonb;
  v_old numeric;
  v_status text;
begin
  -- One representative promoted series per station (an indexed max).
  select jsonb_object_agg(st.namekey, jsonb_build_object('station_id', st.station_id, 'block_id', st.block_id, 'sensor_id', x.sensor_id,
           'newest_at', n.newest, 'age_hours', round(extract(epoch from now() - n.newest) / 3600, 2))),
         max(coalesce(extract(epoch from now() - n.newest) / 3600, 1e6))
    into v_obs, v_old
    from picovale.stations st
    cross join lateral (select case when st.role = 'weather+soil' then 'air_temp' else 'soil_moisture_8in' end as metric_key,
                               'PV-' || st.station_id || '-' || case when st.role = 'weather+soil' then 'AIRTEMP' else 'SM1' end as sensor_id) x
    left join lateral (select max(recorded_at) as newest from sensor_readings s
                        where s.metric_key = x.metric_key and s.sensor_id = x.sensor_id) n on true;
  v_status := case when v_old is null or v_old > 6 then 'fail' when v_old > 2 then 'warn' else 'pass' end;
  perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.freshness_hourly', v_status, v_obs,
    '{"warn_after_hours": 2, "fail_after_hours": 6}'::jsonb,
    case v_status when 'fail' then 'on-site sensor data is more than 6 hours old for a station (see ingestion.picovale.freshness for pipeline vs site)'
                  when 'warn' then 'on-site sensor data is more than 2 hours old for a station' end);
  return v_run;
exception when others then
  perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.freshness_hourly', 'error', null, null, left(sqlerrm, 500));
  return v_run;
end $$;
revoke all on function system_health.run_picovale_freshness() from public, anon, authenticated, service_role;
select cron.schedule('picovale-freshness-hourly', '7 * * * *', 'select system_health.run_picovale_freshness()');

do $do$
declare
  v_def text := pg_get_functiondef('public.health_system_status()'::regprocedure);
  v_anchor constant text := E'                        where h.producer = p.producer order by started_at desc limit 1) r on true;\n';
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'health_system_status: producers anchor not found exactly once';
  end if;
  execute replace(v_def, v_anchor, v_anchor || $add$
  -- Picovale hourly freshness (20261120120100): hourly, so stale after 75 min.
  select v_producers || jsonb_build_array(jsonb_build_object(
           'producer', 'p1_picovale_hourly', 'schedule_utc', 'hourly :07',
           'run_id', h.id, 'started_at', h.started_at, 'finished_at', h.finished_at,
           'status', case when h.id is null or h.started_at < now() - interval '75 minutes' then 'fail' else h.status end,
           'stale', h.id is null or h.started_at < now() - interval '75 minutes',
           'summary', case when h.id is null then null else health_run_summary(h.id) end))
    into v_producers
    from (select 1) one
    left join lateral (select id, started_at, finished_at, status from system_health.health_runs
                        where producer = 'p1_picovale_hourly' order by started_at desc limit 1) h on true;
$add$);
end $do$;

-- ── 4. P1 ────────────────────────────────────────────────────────────────
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_retired constant text := $r$not exists (select 1 from unnest(array['air_temp','humidity','precipitation','soil_moisture','soil_temp']) m(k)
        where not exists (select 1 from metric_source_cutover c where c.metric_key = m.k and c.active and c.cutover_at <= now()))$r$;
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    [E'a(asset, check_id) loop\n    begin\n',
     E'a(asset, check_id) loop\n    begin\n'
     || E'      -- Retired at the Picovale cutover (20261120120100): every metric it wrote is cut over.\n'
     || E'      if v_rec.asset = ''ingest-climate-2026'' and ' || v_retired || E' then\n'
     || E'        perform system_health.record_result(v_run, ''ingestion'', v_rec.check_id, ''pass'', jsonb_build_object(''retired'', true), jsonb_build_object(''retired'', true),\n'
     || E'          ''retired: every metric ingest-climate-2026 wrote is cut over to the on-site sensors (metric_source_cutover); the function and its history are kept'');\n'
     || E'        continue;\n'
     || E'      end if;\n'],
    [E'into v_obs from sensor_readings where metric_key = ''air_temp'' and source_system = ''open_meteo_ecmwf_ifs'';',
     E'into v_obs from sensor_readings where metric_key = ''air_temp'' and source_system in (select source_system from real_data_sources)\n'
     || E'        and public.reading_in_force(metric_key, source_system, recorded_at) and recorded_at > now() - interval ''40 days'';'],
    [E'where source_system in (''open_meteo_ecmwf_ifs'', ''open_meteo_era5_land'') and recorded_at > now() - interval ''3 days'';',
     E'where source_system in (''open_meteo_ecmwf_ifs'', ''open_meteo_era5_land'', ''picovale'') and recorded_at > now() - interval ''3 days'';'],
    [E'into v_obs from sensor_readings where metric_key = ''soil_moisture'';',
     E'into v_obs from sensor_readings where metric_key = ''soil_moisture'' or metric_key like ''soil\\_moisture\\_%in'';'],
    [E'    v_status := case when v_obs->''requested_models'' = v_exp->''requested_models'' then ''pass'' else ''fail'' end;',
     E'    v_status := case when ' || v_retired || E' then ''pass'' when v_obs->''requested_models'' = v_exp->''requested_models'' then ''pass'' else ''fail'' end;']
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'run_p1_checks text not found exactly once: %', left(v_pair[1], 120);
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  -- daily_weather_pacific_days: the two hourly recomputations (Pacific and UTC buckets).
  if (length(v_def) - length(replace(v_def, E'where metric_key = ''air_temp'' and source_system = ''open_meteo_ecmwf_ifs'' and (recorded_at at time zone', ''))) / length(E'where metric_key = ''air_temp'' and source_system = ''open_meteo_ecmwf_ifs'' and (recorded_at at time zone') <> 2 then
    raise exception 'run_p1_checks: daily_weather_pacific_days recomputations not found exactly twice';
  end if;
  v_def := replace(v_def, E'where metric_key = ''air_temp'' and source_system = ''open_meteo_ecmwf_ifs'' and (recorded_at at time zone',
    E'where metric_key = ''air_temp'' and source_system in (select source_system from real_data_sources) and public.reading_in_force(metric_key, source_system, recorded_at) and (recorded_at at time zone');
  execute v_def;
end $do$;
