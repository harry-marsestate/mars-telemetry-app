-- Vintage = calendar year (docs/SECURITY.md, "Vintage = calendar year").
--
-- A vintage was the harvest year starting Nov 1 Pacific; it is now the Pacific
-- calendar year, Jan 1 - Dec 31. The growing season stays Apr 1 - Oct 31;
-- Nov-Dec belong to the same vintage. Rollback: supabase/rollback/20261102120000_vintage_calendar_year.sql
-- (not a migration; run by hand).
--
-- 1. public.harvest_vintage(ts): the one SQL definition. Every caller follows
--    it (ets_ingest_apply, sync_current_vintage, health_system_status,
--    run_p1_checks). Name kept: a vintage is still the year of its harvest.
--    No index, default, check or policy uses it (checked 2026-10-28).
-- 2. Relabel rows OUR rule assigned under the old boundary (dated Nov-Dec,
--    stored as the next year): Open-Meteo climate hours, their daily_weather
--    days, and lab samples whose vintage came from the sample date. None
--    existed on 2026-10-28; this is for rows the old rule writes if this runs
--    after 1 Nov 2026. Not touched: InnoVint's own labels (harvest_receipts),
--    wine-lot vintages on lab samples, labour (vintage per invoice file; every
--    row already equals its period_month year), calibration rows.
-- 3. daily_derived: GDD accrues Apr 1 - Oct 31 only, so a vintage's GDD stays
--    its growing-season total while its Nov-Dec days are now in the vintage.
--    Same columns, grants and security_invoker (P1
--    security.structure.daily_derived unchanged). No 2022-2025 value changes:
--    no stored day is in Nov-Dec.
-- 4. vintage-current-sync 07:05 -> 08:05 UTC: just after Jan 1 00:00 PST
--    (08:00 UTC; Jan 1 is always PST).
-- 5. run_p1_checks: its three Nov-1 messages and comment, text only.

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
 where source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
   and vintage is distinct from public.harvest_vintage(recorded_at);

update public.daily_weather
   set vintage = extract(year from day at time zone 'UTC')::int
 where vintage <> extract(year from day at time zone 'UTC')::int
   and extract(month from day at time zone 'UTC') >= 11
   and vintage = extract(year from day at time zone 'UTC')::int + 1;

update public.lab_samples
   set vintage = extract(year from collected_on)::int
 where collected_on is not null
   and extract(month from collected_on) >= 11
   and vintage = extract(year from collected_on)::int + 1;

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
          WHERE EXTRACT(doy FROM d.day) >= 91::numeric AND EXTRACT(year FROM (d.day AT TIME ZONE 'UTC'::text)) = d.vintage::numeric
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

select cron.alter_job((select jobid from cron.job where jobname = 'vintage-current-sync'), schedule := '5 8 * * *');
select public.sync_current_vintage();

-- Text only: each old string must be present exactly once, or nothing changes.
do $$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['-- Vintage = harvest year, starting Nov 1 Pacific (public.harvest_vintage).', '-- Vintage = calendar year, Pacific (public.harvest_vintage).'],
    ['hours); warn from 14 days before Nov 1 if the next vintage is missing.', 'hours); warn from 14 days before Jan 1 if the next vintage is missing.'],
    ['real climate rows whose vintage breaks the harvest-year rule (Nov 1 Pacific starts next vintage)', 'real climate rows whose vintage breaks the vintage rule (the Pacific calendar year)'],
    ['the current harvest vintage is not in public.vintages', 'the current vintage is not in public.vintages'],
    ['the next vintage starts Nov 1 and is not in public.vintages yet', 'the next vintage starts Jan 1 and is not in public.vintages yet']
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'run_p1_checks text not found exactly once: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $$;
