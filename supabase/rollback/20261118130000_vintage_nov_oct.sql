-- ROLLBACK for 20261118130000_vintage_nov_oct.sql (run by hand, in one
-- transaction; then: supabase migration repair --status reverted 20261118130000).
-- Back to vintage = Pacific calendar year, using what the migration saved in
-- backup.vintage_nov_oct_20261118: the previous run_p1_checks() definition,
-- the previous P1 baselines and each labour row's previous vintage. Climate
-- rows and daily_weather days go back to their calendar year (every such row
-- was stamped that way before the migration). Redeploy the Edge Functions and
-- the page from the commit before the vintage PR, and use the Python
-- ingestion from it, in the same window.
begin;
set local lock_timeout = '3s';

create or replace function public.harvest_vintage(p_ts timestamp with time zone)
 returns integer
 language sql
 immutable
 set search_path to 'public'
as $function$
  select extract(year from p_ts at time zone 'America/Los_Angeles')::int
$function$;

update public.sensor_readings
   set vintage = public.harvest_vintage(recorded_at)
 where source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land', 'picovale')
   and vintage is distinct from public.harvest_vintage(recorded_at);

update public.daily_weather
   set vintage = extract(year from day at time zone 'UTC')::int
 where vintage is distinct from extract(year from day at time zone 'UTC')::int;

update public.labour_actuals l
   set vintage = b.value::int
  from backup.vintage_nov_oct_20261118 b
 where b.kind = 'labour_actuals' and b.key = l.id::text;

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

drop function if exists public.vintage_of_date(date);

select cron.alter_job((select jobid from cron.job where jobname = 'vintage-current-sync'), schedule := '5 8 * * *');
select public.sync_current_vintage();

do $$
begin
  execute (select value from backup.vintage_nov_oct_20261118 where kind = 'function' and key = 'system_health.run_p1_checks()');
end $$;

delete from system_health.health_baselines
 where check_id in (select key from backup.vintage_nov_oct_20261118 where kind = 'baseline');
insert into system_health.health_baselines (check_id, value, set_by)
select key, value::jsonb, 'rollback 20261118130000' from backup.vintage_nov_oct_20261118 where kind = 'baseline';

commit;
