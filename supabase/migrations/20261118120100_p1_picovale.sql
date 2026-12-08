-- P1: Picovale phase-1 health (docs/picovale-pipeline-plan.md §9.4).
--
-- Takes the LIVE system_health.run_p1_checks() and inserts one block before
-- its final `return v_run;` (must occur exactly once), the same way as
-- 20261103120100_p1_site_ingest.sql. No other check, and no stored baseline,
-- changes: the closed-vintage checksums and their baselines are untouched.
-- Rollback: supabase/rollback/20261118120100_p1_picovale.sql removes exactly
-- this block (run it before the landing rollback).
--
-- Three checks, all from data we already hold (the ingest's run log and the
-- landing table):
--   ingestion.picovale.last_run      our pipeline: a run in the last 45 min that
--                                    didn't error (cron, auth, function, parsing)
--   ingestion.picovale.freshness     per station, newest reading under 45 min old.
--                                    Classified: pipeline failure (fail) vs a
--                                    Picovale API error, a site uplink/base-station
--                                    gap (all stations stale, API answering) or a
--                                    station fault (some stale) -- warn, fail after
--                                    24 h. Clears by itself once the ingest catches up.
--   ingestion.picovale.completeness  missing 15-min slots per station per Pacific
--                                    day, days 2-8 days old (buffered data has had
--                                    time to arrive); warn above 4 per station-day.
-- P1 runs daily (12:00 UTC); each 15-min run of ingest-picovale also records
-- the per-station state (newest stamp, age, stale, api_ok) in ingestion_runs.

set local lock_timeout = '3s';

create view picovale.daily_completeness as
with s as (select distinct namekey, recorded_at from picovale.readings),
g as (select namekey, recorded_at, lag(recorded_at) over (partition by namekey order by recorded_at) as prev from s)
select g.namekey, st.station_id, st.block_id,
       (g.recorded_at at time zone 'America/Los_Angeles')::date as pacific_day,
       count(*) as stamps,
       coalesce(sum(greatest(0, round(extract(epoch from g.recorded_at - g.prev) / 900) - 1)), 0)::int as missing_slots
  from g join picovale.stations st using (namekey)
 group by 1, 2, 3, 4;
comment on view picovale.daily_completeness is
  'Per station and Pacific day: distinct stamps and missing 15-min slots (a gap is counted on the day of the stamp that ends it).';

do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_anchor constant text := E'  return v_run;\n';
  v_block constant text := $block$  -- Picovale on-site sensors (ingest-picovale, every 15 min; phase-1 landing)
  declare
    v_pv_last record;
    v_pv_age numeric;
    v_pv_pipeline_ok boolean;
    v_pv_st jsonb;
    v_pv_stale int;
    v_pv_api_bad int;
    v_pv_total int;
    v_pv_oldest numeric;
    v_pv_class text;
  begin
    select started_at, status, http_status, rows_written, error, detail into v_pv_last
      from system_health.ingestion_runs where asset = 'ingest-picovale' order by started_at desc limit 1;
    v_pv_age := round(extract(epoch from now() - v_pv_last.started_at) / 60, 1);
    v_pv_pipeline_ok := v_pv_last.started_at is not null and v_pv_last.status <> 'error' and v_pv_age <= 45;
    begin
      v_obs := jsonb_build_object('started_at', v_pv_last.started_at, 'status', v_pv_last.status, 'http_status', v_pv_last.http_status,
                                  'rows_written', v_pv_last.rows_written, 'age_min', v_pv_age, 'error', left(v_pv_last.error, 300));
      v_status := case when v_pv_last.started_at is null or v_pv_last.status = 'error' or v_pv_age > 45 then 'fail'
                       when v_pv_last.status = 'partial' then 'warn' else 'pass' end;
      perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.last_run', v_status, v_obs,
        '{"status": "success", "max_age_min": 45}'::jsonb,
        case when v_pv_last.started_at is null then 'pipeline failure: no ingest-picovale run recorded (is the cron job ingest-picovale scheduled?)'
             when v_pv_last.status = 'error' then 'pipeline failure: the last ingest-picovale run errored (see ingestion_runs.error)'
             when v_pv_age > 45 then 'pipeline failure: no ingest-picovale run in 45 min (cron, auth or the function)'
             when v_pv_last.status = 'partial' then 'the last run failed for some stations (see ingestion_runs.detail.stations.*.error)' end);
    exception when others then
      perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.last_run', 'error', null, null, left(sqlerrm, 500));
    end;

    begin
      select jsonb_object_agg(s.namekey, jsonb_build_object(
               'station_id', s.station_id, 'block_id', s.block_id, 'newest_at', n.newest,
               'age_min', round(extract(epoch from now() - n.newest) / 60, 1),
               'stale', n.newest is null or now() - n.newest > interval '45 minutes',
               'api_ok', coalesce((v_pv_last.detail->'stations'->s.namekey->>'api_ok')::boolean, false),
               'last_error', left(v_pv_last.detail->'stations'->s.namekey->>'error', 200))),
             count(*) filter (where n.newest is null or now() - n.newest > interval '45 minutes'),
             count(*) filter (where (n.newest is null or now() - n.newest > interval '45 minutes')
                                and not coalesce((v_pv_last.detail->'stations'->s.namekey->>'api_ok')::boolean, false)),
             count(*),
             max(round(extract(epoch from now() - n.newest) / 60, 1))
        into v_pv_st, v_pv_stale, v_pv_api_bad, v_pv_total, v_pv_oldest
        from picovale.stations s
        left join lateral (select max(recorded_at) as newest from picovale.readings r where r.namekey = s.namekey) n on true;
      v_pv_class := case when not v_pv_pipeline_ok then 'pipeline_failure'
                         when v_pv_stale = 0 then 'fresh'
                         when v_pv_api_bad = v_pv_stale then 'picovale_api_error'
                         when v_pv_stale = v_pv_total then 'site_uplink_or_base_station'
                         else 'station_fault' end;
      v_status := case when v_pv_class = 'fresh' then 'pass'
                       when v_pv_class = 'pipeline_failure' then 'fail'
                       when coalesce(v_pv_oldest, 1e9) > 24 * 60 then 'fail'
                       else 'warn' end;
      perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.freshness', v_status,
        jsonb_build_object('classification', v_pv_class, 'stale_stations', v_pv_stale, 'stations', v_pv_st),
        '{"max_age_min": 45, "classification": "fresh"}'::jsonb,
        case v_pv_class
          when 'pipeline_failure' then 'pipeline failure (ours): see ingestion.picovale.last_run; station data is not being collected'
          when 'picovale_api_error' then 'Picovale''s API is answering with errors for the stale station(s) (HTTP 5xx, timeouts or non-WDDX); our pipeline is running'
          when 'site_uplink_or_base_station' then 'every station is stale while Picovale''s API answers: site uplink (Starlink) or base-station outage. Data should be buffered on site; the ingest catches up by itself'
          when 'station_fault' then 'some stations are stale while the others report: a station fault (radio, battery, sensor) -- check that station''s battery'
        end || case when v_status = 'fail' and v_pv_class <> 'pipeline_failure' then ' (stale for more than 24 h)' else '' end);
    exception when others then
      perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.freshness', 'error', null, null, left(sqlerrm, 500));
    end;

    begin
      select coalesce(jsonb_agg(jsonb_build_object('namekey', namekey, 'day', pacific_day, 'stamps', stamps, 'missing_slots', missing_slots)
                                order by pacific_day, namekey), '[]'),
             count(*) filter (where missing_slots > 4)
        into v_obs, v_n
        from picovale.daily_completeness
       where pacific_day between v_pacific_today - 8 and v_pacific_today - 2;
      perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.completeness',
        case when v_n > 0 then 'warn' else 'pass' end,
        jsonb_build_object('station_days', v_obs, 'over_threshold', v_n),
        '{"max_missing_slots_per_station_day": 4, "days": "2-8 days old"}'::jsonb,
        case when v_n > 0 then 'more than 4 missing 15-min readings on some station-days (lost, not late: they had 2 days to arrive)' end);
    exception when others then
      perform system_health.record_result(v_run, 'ingestion', 'ingestion.picovale.completeness', 'error', null, null, left(sqlerrm, 500));
    end;
  end;
  -- end Picovale on-site sensors
$block$;
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'run_p1_checks: final "return v_run;" not found exactly once';
  end if;
  if position('ingestion.picovale.' in v_def) > 0 then
    raise exception 'run_p1_checks already has the Picovale checks';
  end if;
  execute replace(v_def, v_anchor, v_block || E'\n' || v_anchor);
end $do$;
