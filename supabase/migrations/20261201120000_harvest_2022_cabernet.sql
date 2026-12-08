-- 2022 Cabernet Sauvignon harvest tonnage for Blocks 2 and 3 (owner request 2026-11-30).
--
-- Source: Operator B's email "Mars Estate 2022 harvest tonnage" (2026-11-26 05:21 UTC)
-- with Joseph Cellars crush invoice JC2213 dated 2022-11-25, page 2 "FRUIT RECEIVING &
-- PROCESSING":
--   10/1/2022  weigh tag 2238  Cabernet Sauvignon  8.073 tons
--   10/1/2022  weigh tag 2239  Cabernet Sauvignon  4.206 tons      (total 12.279)
-- Block mapping is the owner's instruction (2026-11-30): 2238 -> Block 2, 2239 -> Block 3.
-- The invoice's own lot codes (MA22CSV2, MA22CSV3, "ADDITIONS" on the same page)
-- corroborate the Block 2 / Block 3 split. Tonnage only: no dollar amount from the
-- invoice is stored anywhere. The Zinfandel load (tag 2229, 4.802 t) is already in
-- harvest_receipts from InnoVint and is not touched.
--
-- Convention followed (live rows, 2022-2026): one row per weigh tag, weight_unit 'tons',
-- weight_tons in US short tons, receipt_date a timestamptz, block_id B1-B3.
-- The invoice gives a date but no time, so receipt_date is midnight Pacific of 2022-10-01
-- (the date-only encoding; it renders as 1 Oct 2022 in Pacific and in UTC).
--
-- Not InnoVint data, so:
--   * source_system = 'joseph_cellars_invoice'. ingest-innovint's reconcile-delete is
--     bounded to source_system = 'innovint', so the nightly sync never deletes these rows,
--     and its upsert keys on innovint_receipt_id, which these keys can never collide with.
--   * innovint_receipt_id (the primary key) is 'joseph_cellars:JC2213:<tag>'; the three
--     InnoVint-only ids (action, lot, block) are NULL instead of borrowed values, so their
--     NOT NULL constraints are dropped. That changes no existing row and no checksum.
--   * domain_reality() and insights-scan count only source_system 'innovint' receipts.
--     2022 is already "real" through the Zinfandel receipt, so nothing they report changes.
-- Provenance per row: public.harvest_receipt_provenance (below). It holds no data a
-- dashboard role needs, so it gets no grant and no policy: no new access for any role.
--
-- Visibility: unchanged policy harvest_receipts_read (operators everything; customers the
-- rows of their blocks), exactly as for every other vintage's receipts.
--
-- Closed vintage: 2022 <= 2026, so P1 database.checksum.winery_closed_vintages changes in
-- harvest_receipts."2022" only. Re-baseline right after applying, guarded:
--   sql/rebaseline_2026-12-01_harvest_2022_cabernet.sql
-- Rollback: supabase/rollback/20261201120000_harvest_2022_cabernet.sql

do $guard$
begin
  if exists (select 1 from public.harvest_receipts
              where vintage = 2022 and (block_id in ('B2', 'B3') or weigh_tag_number in ('2238', '2239'))) then
    raise exception 'a 2022 receipt for Block 2/3 or weigh tag 2238/2239 already exists: review it before writing (refusing to overwrite)';
  end if;
end $guard$;

alter table public.harvest_receipts
  alter column innovint_action_id drop not null,
  alter column innovint_lot_id    drop not null,
  alter column innovint_block_id  drop not null;

comment on column public.harvest_receipts.innovint_receipt_id is
  'Primary key. InnoVint growerReceipt id (grwrec_...) for source_system innovint; '
  '''joseph_cellars:<invoice>:<weigh tag>'' for source_system joseph_cellars_invoice '
  '(provenance in harvest_receipt_provenance).';

insert into public.harvest_receipts
  (innovint_receipt_id, innovint_action_id, innovint_lot_id, innovint_block_id, block_id, vintage,
   weight_value, weight_unit, weight_tons, receipt_date, weigh_tag_number, varietal_name,
   lot_code, lot_name, grower_id, vineyard_id, appellation_id, source_system, synced_at)
values
  ('joseph_cellars:JC2213:2238', null, null, null, 'B2', 2022,
   8.073, 'tons', 8.073, timestamptz '2022-10-01 00:00 America/Los_Angeles', '2238', 'Cabernet Sauvignon',
   'MA22CSV2', null, null, null, null, 'joseph_cellars_invoice', now()),
  ('joseph_cellars:JC2213:2239', null, null, null, 'B3', 2022,
   4.206, 'tons', 4.206, timestamptz '2022-10-01 00:00 America/Los_Angeles', '2239', 'Cabernet Sauvignon',
   'MA22CSV3', null, null, null, null, 'joseph_cellars_invoice', now());

create table public.harvest_receipt_provenance (
  receipt_id      text primary key references public.harvest_receipts (innovint_receipt_id) on delete cascade,
  source_document text not null,
  source_line     text not null,
  source_email    text not null,
  block_mapping   text not null,
  recorded_at     timestamptz not null default now()
);
comment on table public.harvest_receipt_provenance is
  'Where a non-InnoVint harvest_receipts row came from (document, page line, email, block mapping). '
  'No API grant: read by the owner/service only.';
alter table public.harvest_receipt_provenance enable row level security;
revoke all on table public.harvest_receipt_provenance from public, anon, authenticated;

insert into public.harvest_receipt_provenance (receipt_id, source_document, source_line, source_email, block_mapping) values
  ('joseph_cellars:JC2213:2238',
   'Joseph Cellars invoice JC2213 "Harvest Crush Services 2022", dated 2022-11-25, page 2 "FRUIT RECEIVING & PROCESSING"',
   '10/1/2022 | weigh tag 2238 | Cabernet Sauvignon | 8.073 tons',
   'Operator B, "Mars Estate 2022 harvest tonnage", 2026-11-26 05:21 UTC: "12.279 U.S. tons of Cabernet Sauvignon (8.073 on #2238 and 4.206 on #2239)"; original weigh tags not available',
   'Block 2: owner instruction 2026-11-30; corroborated by invoice lot code MA22CSV2'),
  ('joseph_cellars:JC2213:2239',
   'Joseph Cellars invoice JC2213 "Harvest Crush Services 2022", dated 2022-11-25, page 2 "FRUIT RECEIVING & PROCESSING"',
   '10/1/2022 | weigh tag 2239 | Cabernet Sauvignon | 4.206 tons',
   'Operator B, "Mars Estate 2022 harvest tonnage", 2026-11-26 05:21 UTC: "12.279 U.S. tons of Cabernet Sauvignon (8.073 on #2238 and 4.206 on #2239)"; original weigh tags not available',
   'Block 3: owner instruction 2026-11-30; corroborated by invoice lot code MA22CSV3');
