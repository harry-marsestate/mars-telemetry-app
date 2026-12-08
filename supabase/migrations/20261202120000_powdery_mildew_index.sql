-- Powdery Mildew Index (PMI) and daily mildew index (DMI): a derived reading,
-- computed on read from daily_weather (docs/POWDERY-MILDEW-INDEX.md). Owner
-- brief 2026-12-05.
--
-- Source: UC IPM, "Models: Powdery Mildew of Grape", Model 2 of 2 (Snyder et al.,
-- U.C. Cooperative Extension Leaflet 21342, April 1983),
-- https://ipm.ucanr.edu/DISEASE/DATABASE/grapepowderymildew.html, an ARCHIVED page
-- ("not actively maintained", revised March 17, 2020), fetched 2026-12-05.
-- Table 1 is stored as printed (snapshot: docs/sources/ucipm-grape-powdery-mildew-table1.txt).
--
-- 1. public.pmi_dmi_table: Table 1, 10 low bins x 11 high bins = 110 cells, as
--    printed, with the value read from it (owner rule: stray spaces removed, so
--    "0.05 0" is 0.050). Cells printed "----" or "*" have NO value (the "*"
--    footnote is sulfur advice, not a value).
-- 2. public.pmi_season_dates: per vintage, the season start and stop. We have no
--    recorded leaf-out, shoot length or berry sugar below 22 Brix, so every row is
--    an ESTIMATE (estimated = true), replaceable by a later migration with recorded
--    dates and no code change:
--      start = estimated budburst + 12 days; budburst = first day the sum of
--        max((Tmax + Tmin)/2 - 5 C, 0) from 1 Jan reaches 318.6 C-days (GDD5 model,
--        Cabernet Sauvignon, Garcia de Cortazar-Atauri, Brisson & Gaudillere 2009,
--        Int J Biometeorol 53:317-326, Table 8);
--      stop = the vintage's first ETS berry-maturity sample date (berries were
--        already >= 22.1 Brix then, so it is a late upper bound of "12-15% sugar");
--        with no sample, the day the same GDD5 sum reaches 2345.5 C-days (its value on
--        2026-08-25, the earliest first sample in thermal time); never after 31 Oct.
--    Closed vintages 2022-2026 are stored frozen. 2027 (open) is computed live by
--    public.pmi_season() from the same rule once its 1 Jan data exist; until then
--    it shows "Starts about 1 May 2027 (estimated)" (median 2022-2026 start).
-- 3. public.pmi_dmi_for(low, high): the Table 1 value, or null with a reason.
--    Bins include their lower bound and exclude their upper bound (owner rule).
-- 4. public.pmi_season(vintage), public.pmi_daily(vintage): SECURITY INVOKER, so
--    the caller's RLS on daily_weather applies (operators and customers, as GDD).
--    pmi_daily: one row per daily_weather day of the vintage (daily_derived's
--    vintage rule) plus any in-season day without a row; DMI and the running PMI
--    inside the season only; a day with no DMI adds nothing and carries a reason.
-- 5. metric_derivation: pmi and dmi are derived from air_temp.
-- 6. domain_reality(): two bridge rows (pmi, dmi), real where air_temp is real.
--
-- Measured data is NOT written (no sensor_readings / daily_weather row). Guard:
-- the four P1 closed-vintage checksums are computed at the start and the end of
-- this transaction and must be identical, or the migration aborts.
-- Access: both tables RLS on, SELECT for operator and customer (as
-- vintage_production_notes), no writes for any API role; mcp_reader column-level
-- SELECT of what the functions read (the gateway's get_derived_series reads PMI
-- through pmi_daily, under the key owner's RLS). Every new function revokes PUBLIC
-- and anon EXECUTE.
-- Rollback: supabase/rollback/20261202120000_powdery_mildew_index.sql

begin;
set local lock_timeout = '3s';

-- ── 0. Closed-vintage checksum guard (before) ─────────────────────────────
-- The same expressions as system_health.run_p1_checks()'s four checksums.
create function pg_temp.pmi_closed_checksums() returns jsonb language sql stable as $f$
  select jsonb_build_object(
    'sensor_readings', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
       select vintage, count(*) n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text s
         from public.sensor_readings where vintage between 2022 and 2026
          and not (source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land') and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10)
        group by vintage) x),
    'daily_weather', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
       select vintage, count(*) n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
         from public.daily_weather where vintage between 2022 and 2026
          and (day at time zone 'UTC')::date >= make_date(vintage, 3, 31) and (day at time zone 'UTC')::date < make_date(vintage, 11, 1)
        group by vintage) x),
    'offseason_sensor', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
       select vintage, count(*) n, sum(hashtextextended(concat_ws('|', metric_key, sensor_id, block_id, tank_id, recorded_at, value, source_system), 0))::text s
         from public.sensor_readings where vintage between 2022 and 2026
          and source_system in ('open_meteo_ecmwf_ifs', 'open_meteo_era5_land')
          and extract(month from recorded_at at time zone 'America/Los_Angeles') not between 4 and 10
        group by vintage) x),
    'offseason_daily', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
       select vintage, count(*) n, sum(hashtextextended(concat_ws('|', day, tmax_f, tmin_f, tavg_f, dtr_f, rh_avg, solar_avg, wind_avg, vpd_peak_kpa), 0))::text s
         from public.daily_weather where vintage between 2022 and 2026
          and (day at time zone 'UTC')::date < make_date(vintage, 3, 31)
        group by vintage) x),
    'winery', jsonb_build_object(
       'harvest_receipts', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
           select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.harvest_receipts t where vintage between 2022 and 2026 group by vintage) x),
       'lab_samples', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
           select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.lab_samples t where vintage between 2022 and 2026 group by vintage) x),
       'labour_actuals', (select jsonb_object_agg(vintage::text, jsonb_build_object('rows', n, 'sum', s)) from (
           select vintage, count(*) n, sum(hashtextextended((to_jsonb(t) - 'id' - 'synced_at' - 'ingested_at')::text, 0))::text s from public.labour_actuals t where vintage between 2022 and 2026 group by vintage) x)))
$f$;
create temp table pmi_checksum_before on commit drop as select pg_temp.pmi_closed_checksums() v;

-- ── 1. Table 1 ────────────────────────────────────────────────────────────
create table public.pmi_dmi_table (
  low_from   integer      not null check (low_from between 40 and 85 and low_from % 5 = 0),
  high_from  integer      not null check (high_from between 55 and 105 and high_from % 5 = 0),
  printed    text         not null check (length(printed) between 1 and 10),
  dmi        numeric(4,3) check (dmi is null or dmi > 0),
  source_url text         not null default 'https://ipm.ucanr.edu/DISEASE/DATABASE/grapepowderymildew.html',
  source     text         not null default 'UC IPM, Models: Powdery Mildew of Grape, Model 2 of 2, Table 1 "Daily mildew indexes for various high and low daily temperatures" (Snyder, La Vine, Sall, Wrysinski & Schick, U.C. Cooperative Extension Leaflet 21342, April 1983). Archived page, revised March 17, 2020.',
  fetched_on date         not null default date '2026-12-05',
  primary key (low_from, high_from),
  -- A value exactly where the page prints one; none for "----" or "*".
  check ((dmi is null) = (replace(printed, ' ', '') in ('----', '*'))),
  check (dmi is null or dmi = replace(printed, ' ', '')::numeric)
);
comment on table public.pmi_dmi_table is
  'UC IPM powdery mildew Model 2, Table 1 (daily mildew index by daily low bin x daily high bin, F), as printed; fetched 2026-12-05 from an archived page. Bin [low_from, low_from + 5) x [high_from, high_from + 5). Read-only; changes by migration only.';
insert into public.pmi_dmi_table (low_from, high_from, printed, dmi) values
  (40, 55, '0.083', 0.083),
  (40, 60, '0.083', 0.083),
  (40, 65, '0.083', 0.083),
  (40, 70, '0.083', 0.083),
  (40, 75, '0.083', 0.083),
  (40, 80, '0.077', 0.077),
  (40, 85, '0.067', 0.067),
  (40, 90, '0.067', 0.067),
  (40, 95, '0.056', 0.056),
  (40, 100, '0.05 0', 0.050),
  (40, 105, '0.043', 0.043),
  (45, 55, '0.083', 0.083),
  (45, 60, '0.083', 0.083),
  (45, 65, '0.083', 0.083),
  (45, 70, '0.083', 0.083),
  (45, 75, '0.091', 0.091),
  (45, 80, '0.083', 0.083),
  (45, 85, '0.077', 0.077),
  (45, 90, '0.067', 0.067),
  (45, 95, '0.059', 0.059),
  (45, 100, '0.05 3', 0.053),
  (45, 105, '0.048', 0.048),
  (50, 55, '0.083', 0.083),
  (50, 60, '0.083', 0.083),
  (50, 65, '0.083', 0.083),
  (50, 70, '0.083', 0.083),
  (50, 75, '0.100', 0.100),
  (50, 80, '0.091', 0.091),
  (50, 85, '0.083', 0.083),
  (50, 90, '0.077', 0.077),
  (50, 95, '0.063', 0.063),
  (50, 100, '0.05 9', 0.059),
  (50, 105, '0.053', 0.053),
  (55, 55, '0.083', 0.083),
  (55, 60, '0.083', 0.083),
  (55, 65, '0.083', 0.083),
  (55, 70, '0.091', 0.091),
  (55, 75, '0.111', 0.111),
  (55, 80, '0.100', 0.100),
  (55, 85, '0.091', 0.091),
  (55, 90, '0.083', 0.083),
  (55, 95, '0.077', 0.077),
  (55, 100, '0.06 3', 0.063),
  (55, 105, '0.059', 0.059),
  (60, 55, '----', null),
  (60, 60, '0.083', 0.083),
  (60, 65, '0.083', 0.083),
  (60, 70, '0.111', 0.111),
  (60, 75, '0 .111', 0.111),
  (60, 80, '0.111', 0.111),
  (60, 85, '0.100', 0.100),
  (60, 90, '0.091', 0.091),
  (60, 95, '0.077', 0.077),
  (60, 100, '0.071', 0.071),
  (60, 105, '0.067', 0.067),
  (65, 55, '----', null),
  (65, 60, '----', null),
  (65, 65, '0.100', 0.100),
  (65, 70, '0.143', 0.143),
  (65, 75, '0. 143', 0.143),
  (65, 80, '0.125', 0.125),
  (65, 85, '0.125', 0.125),
  (65, 90, '0.100', 0.100),
  (65, 95, '0.091', 0.091),
  (65, 100, '0.077', 0.077),
  (65, 105, '0.071', 0.071),
  (70, 55, '----', null),
  (70, 60, '----', null),
  (70, 65, '----', null),
  (70, 70, '0.143', 0.143),
  (70, 75, '0.1 67', 0.167),
  (70, 80, '0.143', 0.143),
  (70, 85, '0.125', 0.125),
  (70, 90, '0.111', 0.111),
  (70, 95, '0.091', 0.091),
  (70, 100, '0.077', 0.077),
  (70, 105, '0.067', 0.067),
  (75, 55, '----', null),
  (75, 60, '----', null),
  (75, 65, '----', null),
  (75, 70, '----', null),
  (75, 75, '0.14 3', 0.143),
  (75, 80, '0.125', 0.125),
  (75, 85, '0.091', 0.091),
  (75, 90, '0.083', 0.083),
  (75, 95, '0.067', 0.067),
  (75, 100, '0.056', 0.056),
  (75, 105, '*', null),
  (80, 55, '----', null),
  (80, 60, '----', null),
  (80, 65, '----', null),
  (80, 70, '----', null),
  (80, 75, '----', null),
  (80, 80, '0.091', 0.091),
  (80, 85, '0.077', 0.077),
  (80, 90, '0.059', 0.059),
  (80, 95, '*', null),
  (80, 100, '*', null),
  (80, 105, '*', null),
  (85, 55, '----', null),
  (85, 60, '----', null),
  (85, 65, '----', null),
  (85, 70, '----', null),
  (85, 75, '----', null),
  (85, 80, '----', null),
  (85, 85, '0.059', 0.059),
  (85, 90, '0.059', 0.059),
  (85, 95, '*', null),
  (85, 100, '*', null),
  (85, 105, '*', null);

-- ── 2. Season dates (estimates) ───────────────────────────────────────────
create table public.pmi_season_dates (
  vintage           integer not null primary key check (vintage between 2022 and 2100),
  start_date        date,
  stop_date         date,
  budburst_date     date,
  expected_start    date,
  estimated         boolean not null,
  start_method      text not null check (length(start_method) between 1 and 400),
  stop_method       text not null check (length(stop_method) between 1 and 400),
  source            text not null check (length(source) between 1 and 1500),
  budburst_gdd5_c   numeric not null default 318.6,
  start_offset_days integer not null default 12 check (start_offset_days between 0 and 60),
  stop_gdd5_c       numeric not null default 2345.5,
  created_at        timestamptz not null default now(),
  check ((start_date is null) = (stop_date is null)),
  check (start_date is null or start_date <= stop_date),
  check (start_date is null or start_date >= make_date(vintage - 1, 11, 1)),
  check (stop_date is null or stop_date <= make_date(vintage, 10, 31)),
  check (expected_start is null or expected_start between make_date(vintage - 1, 11, 1) and make_date(vintage, 10, 31))
);
comment on table public.pmi_season_dates is
  'Powdery Mildew Index season per vintage (start = 12 days after leaf appearance / 6-inch shoot growth; stop = berries at 12-15% sugar). ESTIMATED where estimated = true. A row with null dates is computed live by public.pmi_season() from its rule columns. Read-only for dashboard roles; replace a row with recorded dates by migration.';

insert into public.pmi_season_dates (vintage, start_date, stop_date, budburst_date, expected_start, estimated, start_method, stop_method, source) values
  (2022, date '2022-04-05', date '2022-09-01', date '2022-03-24', null, true,
   'Estimated: budburst (GDD5 318.6 C-days from 1 Jan, reached 2022-03-24) + 12 days',
   'Estimated: no berry sample for 2022; GDD5 reached 2345.5 C-days on 2022-09-01',
   'Start: Garcia de Cortazar-Atauri I, Brisson N, Gaudillere JP (2009) Performance of several models for predicting budburst date of grapevine (Vitis vinifera L.). Int J Biometeorol 53:317-326, doi:10.1007/s00484-009-0217-4: GDD model, base 5 C, from 1 January, daily mean temperature; Table 8, Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8 days, French sites); budburst = Baggiolini stage C. Our daily mean = (tmax_f + tmin_f)/2 from daily_weather. Stop: ETS berry-maturity samples (first sample date, an upper bound) or the same GDD5 sum at 2345.5 C-days. Page rule: UC IPM Model 2 (Snyder et al. 1983): accumulate from 12 days after leaf appearance or 6-inch shoot growth until the berries contain 12-15% sugar.'),
  (2023, date '2023-05-23', date '2023-10-18', date '2023-05-11', null, true,
   'Estimated: budburst (GDD5 318.6 C-days from 1 Jan, reached 2023-05-11) + 12 days',
   'Upper bound: first ETS berry-maturity sample date (2023-10-18, date inferred from the harvest receipt; 25.4-26.4 Brix)',
   'Start: Garcia de Cortazar-Atauri I, Brisson N, Gaudillere JP (2009) Performance of several models for predicting budburst date of grapevine (Vitis vinifera L.). Int J Biometeorol 53:317-326, doi:10.1007/s00484-009-0217-4: GDD model, base 5 C, from 1 January, daily mean temperature; Table 8, Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8 days, French sites); budburst = Baggiolini stage C. Our daily mean = (tmax_f + tmin_f)/2 from daily_weather. Stop: ETS berry-maturity samples (first sample date, an upper bound) or the same GDD5 sum at 2345.5 C-days. Page rule: UC IPM Model 2 (Snyder et al. 1983): accumulate from 12 days after leaf appearance or 6-inch shoot growth until the berries contain 12-15% sugar.'),
  (2024, date '2024-05-02', date '2024-09-06', date '2024-04-20', null, true,
   'Estimated: budburst (GDD5 318.6 C-days from 1 Jan, reached 2024-04-20) + 12 days',
   'Upper bound: first ETS berry-maturity sample date (2024-09-06; 24.2-24.7 Brix)',
   'Start: Garcia de Cortazar-Atauri I, Brisson N, Gaudillere JP (2009) Performance of several models for predicting budburst date of grapevine (Vitis vinifera L.). Int J Biometeorol 53:317-326, doi:10.1007/s00484-009-0217-4: GDD model, base 5 C, from 1 January, daily mean temperature; Table 8, Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8 days, French sites); budburst = Baggiolini stage C. Our daily mean = (tmax_f + tmin_f)/2 from daily_weather. Stop: ETS berry-maturity samples (first sample date, an upper bound) or the same GDD5 sum at 2345.5 C-days. Page rule: UC IPM Model 2 (Snyder et al. 1983): accumulate from 12 days after leaf appearance or 6-inch shoot growth until the berries contain 12-15% sugar.'),
  (2025, date '2025-05-01', date '2025-09-16', date '2025-04-19', null, true,
   'Estimated: budburst (GDD5 318.6 C-days from 1 Jan, reached 2025-04-19) + 12 days',
   'Estimated: no berry sample for 2025; GDD5 reached 2345.5 C-days on 2025-09-16',
   'Start: Garcia de Cortazar-Atauri I, Brisson N, Gaudillere JP (2009) Performance of several models for predicting budburst date of grapevine (Vitis vinifera L.). Int J Biometeorol 53:317-326, doi:10.1007/s00484-009-0217-4: GDD model, base 5 C, from 1 January, daily mean temperature; Table 8, Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8 days, French sites); budburst = Baggiolini stage C. Our daily mean = (tmax_f + tmin_f)/2 from daily_weather. Stop: ETS berry-maturity samples (first sample date, an upper bound) or the same GDD5 sum at 2345.5 C-days. Page rule: UC IPM Model 2 (Snyder et al. 1983): accumulate from 12 days after leaf appearance or 6-inch shoot growth until the berries contain 12-15% sugar.'),
  (2026, date '2026-03-30', date '2026-08-25', date '2026-03-18', null, true,
   'Estimated: budburst (GDD5 318.6 C-days from 1 Jan, reached 2026-03-18) + 12 days',
   'Upper bound: first ETS berry-maturity sample date (2026-08-25; 22.1-23.0 Brix)',
   'Start: Garcia de Cortazar-Atauri I, Brisson N, Gaudillere JP (2009) Performance of several models for predicting budburst date of grapevine (Vitis vinifera L.). Int J Biometeorol 53:317-326, doi:10.1007/s00484-009-0217-4: GDD model, base 5 C, from 1 January, daily mean temperature; Table 8, Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8 days, French sites); budburst = Baggiolini stage C. Our daily mean = (tmax_f + tmin_f)/2 from daily_weather. Stop: ETS berry-maturity samples (first sample date, an upper bound) or the same GDD5 sum at 2345.5 C-days. Page rule: UC IPM Model 2 (Snyder et al. 1983): accumulate from 12 days after leaf appearance or 6-inch shoot growth until the berries contain 12-15% sugar.'),
  (2027, null, null, null, date '2027-05-01', true,
   'Estimated live: budburst = first day GDD5 from 1 Jan 2027 reaches 318.6 C-days, + 12 days. Until then: about 1 May (median 2022-2026 start)',
   'Estimated live: the day GDD5 reaches 2345.5 C-days, never after 31 Oct; the first ETS berry sample date is applied when the vintage closes',
   'Start: Garcia de Cortazar-Atauri I, Brisson N, Gaudillere JP (2009) Performance of several models for predicting budburst date of grapevine (Vitis vinifera L.). Int J Biometeorol 53:317-326, doi:10.1007/s00484-009-0217-4: GDD model, base 5 C, from 1 January, daily mean temperature; Table 8, Cabernet Sauvignon Gc = 318.6 (RMSEP 9.8 days, French sites); budburst = Baggiolini stage C. Our daily mean = (tmax_f + tmin_f)/2 from daily_weather. Stop: ETS berry-maturity samples (first sample date, an upper bound) or the same GDD5 sum at 2345.5 C-days. Page rule: UC IPM Model 2 (Snyder et al. 1983): accumulate from 12 days after leaf appearance or 6-inch shoot growth until the berries contain 12-15% sugar.');

-- ── RLS and grants (both tables): like vintage_production_notes ───────────
alter table public.pmi_dmi_table enable row level security;
alter table public.pmi_season_dates enable row level security;
revoke all on table public.pmi_dmi_table, public.pmi_season_dates from public, anon, authenticated;
grant select on table public.pmi_dmi_table, public.pmi_season_dates to authenticated;
-- mcp_reader: column-level, only what pmi_dmi_for() / pmi_season() read (RPC dependencies,
-- supabase/functions/mcp/allowlist.ts; scripts/check-mcp-boundaries.mjs).
grant select (low_from, high_from, printed, dmi) on table public.pmi_dmi_table to mcp_reader;
grant select (vintage, start_date, stop_date, budburst_date, expected_start, estimated, start_method, stop_method, source, budburst_gdd5_c, start_offset_days, stop_gdd5_c) on table public.pmi_season_dates to mcp_reader;
-- Policies for every role (as daily_weather_read), so the gateway's mcp_reader reads them under
-- the key owner's identity; only authenticated and mcp_reader hold a grant (anon none).
create policy pmi_dmi_table_read on public.pmi_dmi_table
  for select
  using (public.current_role_name() in ('operator', 'customer'));
create policy pmi_season_dates_read on public.pmi_season_dates
  for select
  using (public.current_role_name() in ('operator', 'customer'));

-- ── 3. DMI for one day ────────────────────────────────────────────────────
create function public.pmi_dmi_for(p_tmin numeric, p_tmax numeric)
returns table (dmi numeric, reason text)
language sql
stable
security invoker
set search_path = ''
as $f$
  select t.dmi,
         case when p_tmin is null or p_tmax is null then 'no_data'
              when p_tmin < 40   then 'low_below_table'
              when p_tmin >= 90  then 'low_above_table'
              when p_tmax < 55   then 'high_below_table'
              when p_tmax >= 110 then 'high_above_table'
              when t.printed is null then 'not_in_table'
              when t.dmi is null and replace(t.printed, ' ', '') = '*' then 'star_cell'
              when t.dmi is null then 'blank_cell'
         end
    from (select 1) one
    left join public.pmi_dmi_table t
      on p_tmin >= 40 and p_tmin < 90 and p_tmax >= 55 and p_tmax < 110
     and t.low_from  = (floor(p_tmin / 5) * 5)::int
     and t.high_from = (floor(p_tmax / 5) * 5)::int
$f$;

-- ── 4a. Season for one vintage ────────────────────────────────────────────
create function public.pmi_season(p_vintage integer)
returns table (vintage integer, start_date date, stop_date date, budburst_date date, expected_start date,
               estimated boolean, live boolean, start_method text, stop_method text, source text)
language plpgsql
stable
security invoker
set search_path = ''
as $f$
declare
  r record;
  v_jan1 date := make_date(p_vintage, 1, 1);
  v_oct31 date := make_date(p_vintage, 10, 31);
  v_bb date; v_stop date; v_start date;
begin
  -- Named columns (no created_at): mcp_reader holds a column-level grant.
  select s.vintage, s.start_date, s.stop_date, s.budburst_date, s.expected_start, s.estimated, s.start_method,
         s.stop_method, s.source, s.budburst_gdd5_c, s.start_offset_days, s.stop_gdd5_c
    into r from public.pmi_season_dates s where s.vintage = p_vintage;
  if not found then return; end if;
  if r.start_date is not null then
    return query select r.vintage, r.start_date, r.stop_date, r.budburst_date, r.expected_start,
                        r.estimated, false, r.start_method, r.stop_method, r.source;
    return;
  end if;
  -- Live rule: needs the vintage's 1 Jan day; the sum runs over the days stored.
  if exists (select 1 from public.daily_weather d where d.vintage = p_vintage and (d.day at time zone 'UTC')::date = v_jan1) then
    select min(c.dd) filter (where c.cum >= r.budburst_gdd5_c), min(c.dd) filter (where c.cum >= r.stop_gdd5_c)
      into v_bb, v_stop
      from (select (d.day at time zone 'UTC')::date dd,
                   sum(greatest(((d.tmax_f + d.tmin_f) / 2 - 32) * 5 / 9 - 5, 0)) over (order by d.day) cum
              from public.daily_weather d
             where d.vintage = p_vintage and (d.day at time zone 'UTC')::date between v_jan1 and v_oct31) c;
  end if;
  v_start := v_bb + r.start_offset_days;
  if v_start is null or v_start > v_oct31 then
    v_start := null; v_stop := null;
  else
    v_stop := least(coalesce(v_stop, v_oct31), v_oct31);
    if v_stop < v_start then v_start := null; v_stop := null; end if;
  end if;
  return query select r.vintage, v_start, v_stop, v_bb, r.expected_start, r.estimated, true,
                      r.start_method, r.stop_method, r.source;
end
$f$;

-- ── 4b. Daily DMI and running PMI for one vintage ─────────────────────────
create function public.pmi_daily(p_vintage integer)
returns table (vintage integer, day timestamptz, tmax_f numeric, tmin_f numeric, dmi numeric, pmi numeric,
               no_dmi_reason text, in_season boolean, season_start date, season_stop date,
               season_expected_start date, season_estimated boolean)
language sql
stable
security invoker
set search_path = ''
as $f$
  with s as (select * from public.pmi_season(p_vintage)),
  d as (
    select (dw.day at time zone 'UTC')::date dd, dw.tmax_f, dw.tmin_f
      from public.daily_weather dw
     where dw.vintage = p_vintage
       and public.vintage_of_date((dw.day at time zone 'UTC')::date) = dw.vintage),
  days as (
    select dd from d
    union
    -- an in-season day with no stored row (no data), up to the newest stored day
    select g::date from s, generate_series(s.start_date, least(s.stop_date, (select max(dd) from d)), interval '1 day') g
     where s.start_date is not null),
  x as (
    select days.dd, d.tmax_f, d.tmin_f, s.start_date, s.stop_date, s.expected_start, s.estimated,
           (s.start_date is not null and days.dd between s.start_date and s.stop_date) in_season,
           l.dmi, l.reason
      from days
      left join d using (dd)
      left join s on true
      left join lateral public.pmi_dmi_for(d.tmin_f, d.tmax_f) l on true)
  select p_vintage, (x.dd::timestamp at time zone 'UTC'), x.tmax_f, x.tmin_f,
         case when x.in_season then x.dmi end,
         case when x.in_season then sum(case when x.in_season then coalesce(x.dmi, 0) else 0 end) over (order by x.dd) end,
         case when x.start_date is null then 'season_not_started'
              when x.dd < x.start_date then 'before_season'
              when x.dd > x.stop_date then 'after_season'
              else x.reason end,
         x.in_season, x.start_date, x.stop_date, x.expected_start, x.estimated
    from x
   order by x.dd
$f$;

revoke all on function public.pmi_dmi_for(numeric, numeric) from public, anon;
revoke all on function public.pmi_season(integer) from public, anon;
revoke all on function public.pmi_daily(integer) from public, anon;
grant execute on function public.pmi_dmi_for(numeric, numeric) to authenticated, service_role, mcp_reader;
grant execute on function public.pmi_season(integer) to authenticated, service_role, mcp_reader;
grant execute on function public.pmi_daily(integer) to authenticated, service_role, mcp_reader;

-- ── 5. metric_derivation ──────────────────────────────────────────────────
insert into public.metric_derivation (metric_key, derived_from, notes) values
  ('pmi', 'air_temp', 'Powdery Mildew Index: running sum of dmi between the estimated season dates (pmi_season_dates)'),
  ('dmi', 'air_temp', 'Daily mildew index: UC IPM Model 2 Table 1 value for the day''s tmax_f/tmin_f (pmi_dmi_table)');

-- ── 6. domain_reality(): pmi and dmi, real where air_temp is real ─────────
do $do$
declare
  v_def text := pg_get_functiondef('public.domain_reality(integer[])'::regprocedure);
  v_anchor constant text := $a$('et0_in','et0_in')$a$;
begin
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'domain_reality: the et0_in bridge row was not found exactly once (the function changed)';
  end if;
  if position($a$('pmi','pmi')$a$ in v_def) > 0 then raise exception 'domain_reality: pmi is already bridged'; end if;
  execute replace(v_def, v_anchor, v_anchor || $a$,
      ('pmi','pmi'),
      ('dmi','dmi')$a$);
end $do$;

-- ── Guard (after): measured data and closed vintages unchanged ────────────
do $do$
begin
  if (select v from pmi_checksum_before) is distinct from pg_temp.pmi_closed_checksums() then
    raise exception 'closed-vintage checksums changed inside this migration: aborting';
  end if;
  raise notice 'closed-vintage checksums identical before and after: %', md5((select v from pmi_checksum_before)::text);
end $do$;

commit;
