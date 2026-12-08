-- Climate: full calendar year (docs/SECURITY.md, "Climate: full calendar year").
--
-- Every vintage's climate now covers Jan 1 - Dec 31 (Pacific), not only the
-- growing season (Apr 1 - Oct 31). The months are added by the one-time
-- backfill scripts/climate-backfill/run.ts from the same Open-Meteo models
-- and labels as each vintage's existing rows. This migration only makes the
-- database ready for them; it changes no stored row.
-- Rollback: supabase/rollback/20261111120000_climate_full_year.sql (by hand).
--
-- 1. daily_derived: every day of the vintage, Jan 1 - Dec 31. It dropped
--    days before day-of-year 91 (Apr 1; Mar 31 in a leap year). GDD is
--    unchanged: gdd_day is still 0 outside Apr - Oct, so gdd_cumulative is 0
--    before Apr 1, flat after Oct 31, and every Apr - Oct value (and the
--    season total) stays as it is. Same columns, grants, security_invoker.
-- 2. P1's closed-vintage checksums (sensor_readings, daily_weather) keep
--    their stored baselines: they now leave out exactly the rows the backfill
--    adds (Open-Meteo hours outside Apr - Oct; daily_weather days before
--    Mar 31 or from Nov 1), none of which exist today, so their observed
--    values are unchanged. Those rows get their own check,
--    database.checksum.climate_offseason_closed_vintages, whose baseline is
--    set only when every closed vintage is complete (a partial backfill
--    warns rather than freezing a partial baseline).
-- 3. system_health.ingestion_runs accepts asset 'backfill-climate-fullyear'
--    (the backfill's run log; kept apart from ingest-climate-2026 so the
--    hourly ingest's freshness check never reads a backfill run).
-- 4. anomalies_eval (dashboard, chat get_anomalies, MCP): unchanged behaviour.
--    It leaves out exactly what the backfill adds -- Open-Meteo hours outside
--    Apr - Oct from before 2026-04-01 Pacific, and the daily_derived days the
--    old view dropped (day-of-year < 91) or the backfill adds or fills
--    (outside Apr - Oct, before 2026-04-01) -- so a winter snapshot of
--    2022 - 2026 returns what it did before. Winter rules are a separate,
--    deliberate project. Same signature, owner and grants (create or replace).

create or replace view public.daily_derived with (security_invoker = true) as
 WITH d AS (
         SELECT daily_weather.vintage,
            daily_weather.day,
            daily_weather.tmax_f,
            daily_weather.tmin_f,
            daily_weather.tavg_f,
            daily_weather.dtr_f,
            daily_weather.rh_avg,
            daily_weather.solar_avg,
            daily_weather.wind_avg,
            daily_weather.vpd_peak_kpa
           FROM daily_weather
        ), gdd AS (
         SELECT d.vintage,
            d.day,
            CASE WHEN EXTRACT(month FROM (d.day AT TIME ZONE 'UTC'::text)) BETWEEN 4 AND 10
                 THEN GREATEST(0::numeric, (d.tmax_f + d.tmin_f) / 2::numeric - 50::numeric)
                 ELSE 0::numeric END AS gdd_day,
            d.dtr_f,
            0.6108 * exp(17.27 * ((d.tavg_f - 32::numeric) * 5::numeric / 9::numeric) / ((d.tavg_f - 32::numeric) * 5::numeric / 9::numeric + 237.3)) * (1::numeric - d.rh_avg / 100.0) AS vpd_kpa,
            0.0023 * ((d.tavg_f - 32::numeric) * 5::numeric / 9::numeric + 17.8) * sqrt(GREATEST(0::numeric, (d.tmax_f - d.tmin_f) * 5::numeric / 9::numeric)) * 15.0 / 25.4 AS et0_in,
            d.vpd_peak_kpa
           FROM d
          WHERE EXTRACT(year FROM (d.day AT TIME ZONE 'UTC'::text)) = d.vintage::numeric
        )
 SELECT gdd.vintage,
    gdd.day,
    gdd.gdd_day,
    gdd.dtr_f,
    gdd.vpd_kpa,
    gdd.et0_in,
    sum(gdd.gdd_day) OVER (PARTITION BY gdd.vintage ORDER BY gdd.day) AS gdd_cumulative,
    gdd.gdd_day * COALESCE(c.scalar, 1::numeric) AS gdd_day_calibrated,
    sum(gdd.gdd_day * COALESCE(c.scalar, 1::numeric)) OVER (PARTITION BY gdd.vintage ORDER BY gdd.day) AS gdd_cumulative_calibrated,
    gdd.dtr_f * COALESCE(c.scalar, 1::numeric) AS dtr_f_calibrated,
    gdd.vpd_peak_kpa
   FROM gdd
     LEFT JOIN vintage_climate_calibration c ON c.vintage = gdd.vintage;

-- 4. anomalies_eval: leave out the backfilled off-season rows (see header).
create or replace function public.anomalies_eval(p_vintage integer, p_as_of timestamp with time zone, p_tab text DEFAULT 'vineyard'::text)
 RETURNS TABLE(rule_key text, tab text, severity text, title text, message text, metric_key text, block_id text, tank_id text, observed_value numeric, evaluated_at timestamp with time zone)
 LANGUAGE sql
 STABLE
AS $function$
  with latest_sensor as materialized (
    select distinct on (metric_key, coalesce(block_id,''), coalesce(tank_id,''))
      metric_key, block_id, tank_id, value, recorded_at
    from sensor_readings
    where vintage = p_vintage
      and recorded_at <= p_as_of
      -- not the hours the full-calendar-year backfill added (20261111120000):
      -- Open-Meteo hours outside Apr - Oct from before the live ingest began
      -- (2026-04-01 Pacific). None existed before it, so winter snapshots of
      -- 2022 - 2026 evaluate exactly what they did; the live ingest's own
      -- hours (Nov 2026 on) are evaluated as before.
      and not (source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
               and recorded_at < timestamptz '2026-04-01 00:00 America/Los_Angeles'
               and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10)
    order by metric_key, coalesce(block_id,''), coalesce(tank_id,''), recorded_at desc
  ),
  latest_derived_row as materialized (
    select gdd_cumulative, dtr_f, vpd_kpa, et0_in, vpd_peak_kpa, day
    from daily_derived
    where vintage = p_vintage
      and day <= p_as_of
      -- the days daily_derived returned before 20261111120000 (it dropped
      -- day-of-year < 91), less the days the backfill adds or fills
      -- (outside Apr - Oct, before 2026-04-01)
      and extract(doy from day) >= 91
      and not (day < timestamptz '2026-04-01 00:00 UTC' and extract(month from day at time zone 'UTC') not between 4 and 10)
    order by day desc
    limit 1
  ),
  derived_unpivot as (
    select 'gdd'::text as metric_key, null::text as block_id, null::text as tank_id, gdd_cumulative as value, day::timestamptz as recorded_at from latest_derived_row
    union all
    select 'dtr', null, null, dtr_f, day::timestamptz from latest_derived_row
    union all
    select 'vpd', null, null, vpd_kpa, day::timestamptz from latest_derived_row
    union all
    select 'et0', null, null, et0_in, day::timestamptz from latest_derived_row
    union all
    select 'vpd_peak', null, null, vpd_peak_kpa, day::timestamptz from latest_derived_row
  ),
  all_latest as (
    select * from latest_sensor
    union all
    select * from derived_unpivot
  ),
  evaluated as (
    select
      t.rule_key, t.tab, t.severity, t.title, t.message,
      t.metric_key, a.block_id, a.tank_id,
      a.value as observed_value, a.recorded_at as evaluated_at,
      case
        when t.operator = 'lt' then a.value < t.threshold
        when t.operator = 'gt' then a.value > t.threshold
      end as breached
    from anomaly_thresholds t
    join all_latest a on a.metric_key = t.metric_key
    where t.enabled
      and t.tab = p_tab
      and a.recorded_at >= p_as_of - (t.window_hours || ' hours')::interval
      and (
        case
          when t.valid_from_doy is null and t.valid_to_doy is null then true
          when coalesce(t.valid_from_doy,1) <= coalesce(t.valid_to_doy,366)
            then extract(doy from p_as_of) between coalesce(t.valid_from_doy,1) and coalesce(t.valid_to_doy,366)
          else extract(doy from p_as_of) >= t.valid_from_doy or extract(doy from p_as_of) <= t.valid_to_doy
        end
      )
  )
  select rule_key, tab, severity, title, message, metric_key, block_id, tank_id,
         observed_value, evaluated_at
  from evaluated
  where breached
$function$;


alter table system_health.ingestion_runs drop constraint ingestion_runs_asset_check;
alter table system_health.ingestion_runs add constraint ingestion_runs_asset_check
  check (asset in ('ingest-innovint', 'ingest-climate-2026', 'ingest-ets-report', 'ingest-marsestates-site', 'backfill-climate-fullyear'));

-- Each old string must be present exactly once, or nothing changes.
do $$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['from sensor_readings where vintage between 2022 and 2025 group by vintage) x;',
     'from sensor_readings where vintage between 2022 and 2025
         and not (source_system in (''open_meteo_ecmwf_ifs'', ''open_meteo_era5_land'') and extract(month from recorded_at at time zone ''America/Los_Angeles'') not between 4 and 10)
       group by vintage) x;'],
    ['from daily_weather where vintage between 2022 and 2025 group by vintage) x;',
     'from daily_weather where vintage between 2022 and 2025
         and (day at time zone ''UTC'')::date >= make_date(vintage, 3, 31) and (day at time zone ''UTC'')::date < make_date(vintage, 11, 1)
       group by vintage) x;'],
    ['  -- InnoVint/lab/labour history can legitimately be corrected upstream',
     $blk$  -- Off-season climate of the closed vintages: Open-Meteo hours outside
  -- Apr - Oct and daily_weather days before Mar 31 / from Nov 1 (the
  -- full-calendar-year backfill, 20261111120000). Baseline set only once every
  -- closed vintage has all its hours (each metric it has in the season, every
  -- Pacific hour Jan 1 - Mar 31 and Nov 1 - Dec 31); none yet = pass, partial = warn.
  declare
    v_complete boolean; v_any boolean;
  begin
    with v as (select generate_series(2022, 2025) vintage),
    sr as (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text s
        from sensor_readings where vintage between 2022 and 2025
         and source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
         and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10
       group by vintage),
    dw as (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
        from daily_weather where vintage between 2022 and 2025
         and ((day at time zone 'UTC')::date < make_date(vintage, 3, 31) or (day at time zone 'UTC')::date >= make_date(vintage, 11, 1))
       group by vintage),
    expected as (
      select v.vintage,
        (select count(distinct metric_key) from sensor_readings r where r.vintage = v.vintage
            and r.source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
            and extract(month from r.recorded_at at time zone 'America/Los_Angeles') between 4 and 10)
        * (extract(epoch from (make_date(v.vintage, 4, 1)::timestamp at time zone 'America/Los_Angeles') - (make_date(v.vintage, 1, 1)::timestamp at time zone 'America/Los_Angeles'))
         + extract(epoch from (make_date(v.vintage + 1, 1, 1)::timestamp at time zone 'America/Los_Angeles') - (make_date(v.vintage, 11, 1)::timestamp at time zone 'America/Los_Angeles'))) / 3600 rows_expected,
        (make_date(v.vintage, 3, 31) - make_date(v.vintage, 1, 1)) + 61 days_expected
      from v)
    select jsonb_object_agg(e.vintage::text, jsonb_build_object('rows', coalesce(sr.n, 0), 'sum', sr.s, 'days', coalesce(dw.n, 0), 'days_sum', dw.s)),
           bool_and(coalesce(sr.n, 0) = e.rows_expected and coalesce(dw.n, 0) = e.days_expected),
           bool_or(coalesce(sr.n, 0) > 0 or coalesce(dw.n, 0) > 0)
      into v_obs, v_complete, v_any
      from expected e left join sr using (vintage) left join dw using (vintage);
    if not v_complete then
      perform system_health.record_result(v_run, 'database', 'database.checksum.climate_offseason_closed_vintages',
        case when v_any then 'warn' else 'pass' end, v_obs, null,
        case when v_any then 'off-season climate backfill incomplete: re-run scripts/climate-backfill/run.ts --mode=apply (it resumes)'
             else 'no off-season climate rows yet (backfill not run)' end);
    else
      v_base := system_health.baseline_or_init('database.checksum.climate_offseason_closed_vintages', v_obs);
      perform system_health.record_result(v_run, 'database', 'database.checksum.climate_offseason_closed_vintages',
        case when v_base is null or v_base = v_obs then 'pass' else 'fail' end, v_obs, v_base,
        case when v_base is null then 'baseline initialised' when v_base <> v_obs then 'off-season climate for a closed vintage (2022-2025) changed' end);
    end if;
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.checksum.climate_offseason_closed_vintages', 'error', null, null, left(sqlerrm, 500));
  end;

  -- InnoVint/lab/labour history can legitimately be corrected upstream$blk$]
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'run_p1_checks text not found exactly once: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $$;
