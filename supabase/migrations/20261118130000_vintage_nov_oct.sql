-- Vintage = Nov 1 - Oct 31 (owner decision 2026-11-18; docs/SECURITY.md,
-- "Vintage = Nov 1 - Oct 31"). NOT APPLIED until the owner's "go".
--
-- Vintage N = Nov 1 00:00 Pacific of N-1 through Oct 31 23:59:59 Pacific of N:
-- the new vintage starts right after harvest. On 2026-11-18 the current
-- vintage becomes 2027 and 2026 (Nov 2025 - Oct 2026) is closed. The growing
-- season stays Apr 1 - Oct 31 and GDD accrues only then (season GDD per
-- vintage is unchanged). This is the rule 20260930100000 introduced and
-- 20261102120000 replaced with the calendar year; this migration goes back to
-- it, on today's data (the full-calendar-year backfill added Nov - Dec rows).
-- Rollback: supabase/rollback/20261118130000_vintage_nov_oct.sql (by hand).
--
-- 0. Guard: P1 runs first; its closed-vintage checksums and GDD check must
--    pass (nothing has drifted), or nothing changes. The previous baselines,
--    the previous run_p1_checks() definition and the rows' previous vintages
--    are kept in backup.vintage_nov_oct_20261118 for the rollback.
-- 1. public.vintage_of_date(date) and public.harvest_vintage(ts): the one SQL
--    rule (harvest_vintage = vintage_of_date of the Pacific date).
-- 2. Re-stamp, by the rule, every row whose vintage was assigned from a date:
--    real climate hours (Open-Meteo, and Picovale should phase 2 have landed
--    first), their daily_weather days, and labour (vintage from period_month:
--    e.g. the Nov - Dec 2022 Contractor invoices move to 2023). Not touched:
--    InnoVint's own vintage labels (harvest_receipts), lab samples (wine-lot
--    vintages, and berry samples are all Apr - Oct), simulated rows (none in
--    Nov - Dec), calibration rows. Per-table counts are RAISEd as NOTICEs.
-- 3. daily_derived: a day belongs to the vintage of its date (was: to its
--    calendar year). Same columns, grants, security_invoker; GDD still Apr - Oct.
-- 4. vintage-current-sync back to 07:05 UTC (just after Nov 1 00:00 PDT;
--    Nov 1 is always still PDT), and run now: 2027 becomes current.
-- 5. run_p1_checks(): rule wording back to Nov 1; the closed vintages are
--    2022 - 2026 in the checksums; the off-season expectation follows the
--    new windows (Nov 1 of the year before - Mar 31).
-- 6. Guarded re-baseline: the four closed-vintage checksum baselines and the
--    mock/real precedence set are cleared and P1 runs again to set them; it
--    must then pass them all (off-season complete), or everything rolls back.

set local lock_timeout = '3s';

-- ── 0. Guard and backup ───────────────────────────────────────────────────
create table if not exists backup.vintage_nov_oct_20261118 (
  kind text not null, key text not null, value text, primary key (kind, key));

do $$
declare
  v_run bigint := system_health.run_p1_checks();
  v_bad text;
begin
  select string_agg(check_id || '=' || status, ', ') into v_bad
    from system_health.health_results
   where run_id = v_run
     and check_id in ('database.checksum.sensor_readings_closed_vintages', 'database.checksum.daily_weather_closed_vintages',
                      'database.checksum.climate_offseason_closed_vintages', 'database.checksum.winery_closed_vintages',
                      'database.integrity.gdd_calibrated_2022_2025')
     and status <> 'pass';
  if v_bad is not null then
    raise exception 'vintage_nov_oct: P1 must pass the closed-vintage checks before the re-stamp (%). Nothing changed.', v_bad;
  end if;
  insert into backup.vintage_nov_oct_20261118 (kind, key, value)
  select 'baseline', check_id, value::text from system_health.health_baselines
   where check_id in ('database.checksum.sensor_readings_closed_vintages', 'database.checksum.daily_weather_closed_vintages',
                      'database.checksum.climate_offseason_closed_vintages', 'database.checksum.winery_closed_vintages',
                      'database.integrity.mock_real_precedence')
  union all
  select 'function', 'system_health.run_p1_checks()', pg_get_functiondef('system_health.run_p1_checks()'::regprocedure)
  union all
  select 'p1_run_before', 'run_id', v_run::text;
end $$;

-- ── 1. The rule ──────────────────────────────────────────────────────────
create or replace function public.vintage_of_date(p_date date)
 returns integer
 language sql
 immutable
 parallel safe
 set search_path to ''
as $function$
  select extract(year from p_date)::int + case when extract(month from p_date) >= 11 then 1 else 0 end
$function$;
comment on function public.vintage_of_date(date) is
  'Vintage of a Pacific calendar date: Nov 1 of N-1 - Oct 31 of N is vintage N (docs/SECURITY.md, "Vintage = Nov 1 - Oct 31").';

create or replace function public.harvest_vintage(p_ts timestamp with time zone)
 returns integer
 language sql
 immutable
 set search_path to 'public'
as $function$
  select public.vintage_of_date((p_ts at time zone 'America/Los_Angeles')::date)
$function$;

-- ── 2. Re-stamp ──────────────────────────────────────────────────────────
do $$
declare
  v_n bigint;
begin
  insert into backup.vintage_nov_oct_20261118 (kind, key, value)
  select 'sensor_readings', source_system || '|' || vintage || '->' || public.harvest_vintage(recorded_at), count(*)::text
    from public.sensor_readings
   where source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land', 'picovale')
     and vintage is distinct from public.harvest_vintage(recorded_at)
   group by source_system, vintage, public.harvest_vintage(recorded_at);

  -- Simulated and other sources: none is dated Nov - Dec. Refuse rather than guess.
  select count(*) into v_n from public.sensor_readings
   where source_system not in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land', 'picovale')
     and vintage is distinct from public.harvest_vintage(recorded_at);
  if v_n > 0 then
    raise exception 'vintage_nov_oct: % non-climate sensor_readings rows would change vintage; decide them first', v_n;
  end if;

  update public.sensor_readings
     set vintage = public.harvest_vintage(recorded_at)
   where source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land', 'picovale')
     and vintage is distinct from public.harvest_vintage(recorded_at);
  get diagnostics v_n = row_count;
  raise notice 'sensor_readings re-stamped: %', v_n;

  update public.daily_weather
     set vintage = public.vintage_of_date((day at time zone 'UTC')::date)
   where vintage is distinct from public.vintage_of_date((day at time zone 'UTC')::date);
  get diagnostics v_n = row_count;
  raise notice 'daily_weather re-stamped: %', v_n;

  insert into backup.vintage_nov_oct_20261118 (kind, key, value)
  select 'labour_actuals', id::text, vintage::text from public.labour_actuals
   where vintage is distinct from public.vintage_of_date(period_month);
  update public.labour_actuals
     set vintage = public.vintage_of_date(period_month)
   where vintage is distinct from public.vintage_of_date(period_month);
  get diagnostics v_n = row_count;
  raise notice 'labour_actuals re-stamped: %', v_n;
end $$;

-- ── 3. daily_derived ─────────────────────────────────────────────────────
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
          WHERE public.vintage_of_date((d.day AT TIME ZONE 'UTC'::text)::date) = d.vintage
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

-- ── 4. Current vintage ───────────────────────────────────────────────────
select cron.alter_job((select jobid from cron.job where jobname = 'vintage-current-sync'), schedule := '5 7 * * *');
select public.sync_current_vintage();

-- ── 5. P1 ────────────────────────────────────────────────────────────────
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_pair text[];
  v_a int; v_b int; v_c int;
  v_off constant text := $off$  -- Off-season climate of the closed vintages: Open-Meteo hours outside
  -- Apr - Oct and daily_weather days before Mar 31. A vintage runs Nov 1 -
  -- Oct 31 (20261118130000), so its off-season is Nov 1 of the year before -
  -- Mar 31 (the full-calendar-year backfill, 20261111120000, supplied it).
  -- Expected: every Pacific hour of Nov 1 - Dec 31 (year before) for each
  -- metric the previous vintage has in its season, and of Jan 1 - Mar 31 for
  -- each metric this vintage has in its season (2022: Jan - Mar only, no
  -- earlier data). Baseline set only once every closed vintage is complete;
  -- none yet = pass, partial = warn.
  declare
    v_complete boolean; v_any boolean;
  begin
    with v as (select generate_series(2022, 2026) vintage),
    sr as (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text s
        from sensor_readings where vintage between 2022 and 2026
         and source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
         and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10
       group by vintage),
    dw as (
      select vintage, count(*) n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
        from daily_weather where vintage between 2022 and 2026
         and (day at time zone 'UTC')::date < make_date(vintage, 3, 31)
       group by vintage),
    inseason as (
      select vintage, count(distinct metric_key) m from sensor_readings
       where vintage between 2021 and 2026
         and source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
         and extract(month from recorded_at at time zone 'America/Los_Angeles') between 4 and 10
       group by vintage),
    expected as (
      select v.vintage,
        coalesce((select m from inseason i where i.vintage = v.vintage - 1), 0)
          * extract(epoch from (make_date(v.vintage, 1, 1)::timestamp at time zone 'America/Los_Angeles') - (make_date(v.vintage - 1, 11, 1)::timestamp at time zone 'America/Los_Angeles')) / 3600
        + coalesce((select m from inseason i where i.vintage = v.vintage), 0)
          * extract(epoch from (make_date(v.vintage, 4, 1)::timestamp at time zone 'America/Los_Angeles') - (make_date(v.vintage, 1, 1)::timestamp at time zone 'America/Los_Angeles')) / 3600 rows_expected,
        (make_date(v.vintage, 3, 31) - make_date(v.vintage, 1, 1)) + case when v.vintage > 2022 then 61 else 0 end days_expected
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
        case when v_base is null then 'baseline initialised' when v_base <> v_obs then 'off-season climate for a closed vintage (2022-2026) changed' end);
    end if;
  exception when others then
    perform system_health.record_result(v_run, 'database', 'database.checksum.climate_offseason_closed_vintages', 'error', null, null, left(sqlerrm, 500));
  end;

$off$;
begin
  -- (a) the rule's wording (exactly once each)
  foreach v_pair slice 1 in array array[
    ['-- Vintage = calendar year, Pacific (public.harvest_vintage).', '-- Vintage = Nov 1 - Oct 31, Pacific (public.harvest_vintage).'],
    ['hours); warn from 14 days before Jan 1 if the next vintage is missing.', 'hours); warn from 14 days before Nov 1 if the next vintage is missing.'],
    ['real climate rows whose vintage breaks the vintage rule (the Pacific calendar year)', 'real climate rows whose vintage breaks the vintage rule (Nov 1 Pacific starts the next vintage)'],
    ['the next vintage starts Jan 1 and is not in public.vintages yet', 'the next vintage starts Nov 1 and is not in public.vintages yet']
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception 'run_p1_checks text not found exactly once: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;

  -- (b) the off-season block, replaced whole
  v_a := position('  -- Off-season climate of the closed vintages:' in v_def);
  v_b := position('  -- InnoVint/lab/labour history can legitimately be corrected upstream' in v_def);
  if v_a = 0 or v_b = 0 or v_b < v_a then raise exception 'run_p1_checks: off-season block not found'; end if;
  v_def := substr(v_def, 1, v_a - 1) || v_off || substr(v_def, v_b);

  -- (c) closed vintages 2022 - 2026 in the checksum section only (the GDD
  --     integrity check keeps 2022 - 2025: its id names them)
  v_a := position('------------------------------------------------------------------ checksums' in v_def);
  v_c := position('------------------------------------------------------------------ anomalies' in v_def);
  if v_a = 0 or v_c = 0 or v_c < v_a then raise exception 'run_p1_checks: checksum section not found'; end if;
  v_def := substr(v_def, 1, v_a - 1)
        || replace(replace(substr(v_def, v_a, v_c - v_a), 'vintage between 2022 and 2025', 'vintage between 2022 and 2026'), '(2022-2025)', '(2022-2026)')
        || substr(v_def, v_c);
  if position('between 2022 and 2025' in substr(v_def, v_a, v_c - v_a + 200)) > 0 then
    raise exception 'run_p1_checks: a 2022-2025 range is left in the checksum section';
  end if;
  execute v_def;
end $do$;

-- ── 6. Guarded re-baseline ───────────────────────────────────────────────
delete from system_health.health_baselines
 where check_id in ('database.checksum.sensor_readings_closed_vintages', 'database.checksum.daily_weather_closed_vintages',
                    'database.checksum.climate_offseason_closed_vintages', 'database.checksum.winery_closed_vintages',
                    'database.integrity.mock_real_precedence');

do $$
declare
  v_run bigint := system_health.run_p1_checks();
  v_bad text;
begin
  select string_agg(check_id || '=' || status || coalesce(' (' || detail || ')', ''), '; ') into v_bad
    from system_health.health_results
   where run_id = v_run
     and check_id in ('database.checksum.sensor_readings_closed_vintages', 'database.checksum.daily_weather_closed_vintages',
                      'database.checksum.climate_offseason_closed_vintages', 'database.checksum.winery_closed_vintages',
                      'database.integrity.mock_real_precedence', 'database.integrity.gdd_calibrated_2022_2025',
                      'ingestion.climate.current_vintage')
     and status <> 'pass';
  if v_bad is not null then
    raise exception 'vintage_nov_oct: P1 after the re-stamp did not pass: %', v_bad;
  end if;
  if (select count(*) from system_health.health_baselines
       where check_id in ('database.checksum.sensor_readings_closed_vintages', 'database.checksum.daily_weather_closed_vintages',
                          'database.checksum.climate_offseason_closed_vintages', 'database.checksum.winery_closed_vintages',
                          'database.integrity.mock_real_precedence')) <> 5 then
    raise exception 'vintage_nov_oct: not every baseline was re-initialised';
  end if;
  insert into backup.vintage_nov_oct_20261118 (kind, key, value) values ('p1_run_after', 'run_id', v_run::text);
end $$;
