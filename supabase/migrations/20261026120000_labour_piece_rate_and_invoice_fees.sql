-- September 2026 labour round (piece-rate lines and invoice-level fees).
--
-- 1. Piece-rate labour. The September Labor tab bills one line per ton, not
--    per hour ('Harvest:116 Harvest Crew/Ton:116.00 General Labor', Duration
--    tons at a per-ton rate). Stored with hours (and rate_per_hour) NULL and
--    the tonnage in piece_rate_tons/piece_rate_per_ton, so it can never be
--    summed as hours. hours was already nullable (expenses), so nothing is
--    relaxed; the new checks say when NULL is allowed. 2023/2024 rows are not
--    touched (their 116.00 lines were stored as hours by the round-1 import;
--    see docs/SECURITY.md).
--    notes keeps the Labor tab's Notes cell verbatim (first used by September;
--    July and August have no notes).
-- 2. Hour totals and cost_per_hour in labour_actuals_by_category and
--    labour_actuals_by_month leave piece-rate rows out of both the hours and
--    the dollars of the ratio, so cost_per_hour stays an hourly rate. Their
--    dollars still count in labor_cost and total_cost. Same columns, same
--    order; for every row without piece-rate columns the expressions give the
--    same values as before.
-- 3. labour_invoice_fees: invoice-level fees that appear only on the PDF
--    invoices (management fee), kept out of labour_actuals. Access copied
--    from labour_actuals: operator-read policy, SELECT for authenticated, no
--    mcp_reader grant (mcp_reader holds labour_actuals only as a view
--    dependency; no view reads this table).
--
-- Down (rollback), in this order:
--   delete from public.labour_actuals where source_file in
--     ('sample_invoice_backup_2026_09.xlsx:Labor', 'sample_invoice_backup_2026_09.xlsx:Expenses');
--   drop table public.labour_invoice_fees;
--   re-run the two view definitions from 20260914120000 / 20260918120000
--     (create or replace view ... with (security_invoker = true));
--   alter table public.labour_actuals drop constraint labour_actuals_piece_rate_pair,
--     drop constraint labour_actuals_piece_rate_labor_only,
--     drop constraint labour_actuals_labor_hours_or_piece_rate,
--     drop column piece_rate_tons, drop column piece_rate_per_ton, drop column notes;

alter table public.labour_actuals
  add column piece_rate_tons    numeric,
  add column piece_rate_per_ton numeric,
  add column notes              text,
  add constraint labour_actuals_piece_rate_pair
    check ((piece_rate_tons is null) = (piece_rate_per_ton is null)),
  add constraint labour_actuals_piece_rate_labor_only
    check (piece_rate_tons is null or (entry_kind = 'labor' and rate_per_hour is null)),
  -- A labor row has hours exactly when it is not piece-rate.
  add constraint labour_actuals_labor_hours_or_piece_rate
    check (entry_kind <> 'labor' or (hours is null) = (piece_rate_tons is not null));

create or replace view public.labour_actuals_by_category with (security_invoker = true) as
select
  vintage,
  job_category,
  coalesce(sum(hours) filter (where entry_kind = 'labor' and piece_rate_tons is null), 0) as labor_hours,
  coalesce(sum(amount_usd) filter (where entry_kind = 'labor'), 0) as labor_cost,
  coalesce(sum(amount_usd) filter (where entry_kind = 'expense'), 0) as expense_cost,
  coalesce(sum(amount_usd) filter (where entry_kind = 'labor'), 0)
    + coalesce(sum(amount_usd) filter (where entry_kind = 'expense'), 0) as total_cost,
  case when coalesce(sum(hours) filter (where entry_kind = 'labor' and piece_rate_tons is null), 0) > 0
    then sum(amount_usd) filter (where entry_kind = 'labor' and piece_rate_tons is null)
       / sum(hours) filter (where entry_kind = 'labor' and piece_rate_tons is null)
    else null end as cost_per_hour
from public.labour_actuals
group by vintage, job_category;

create or replace view public.labour_actuals_by_month with (security_invoker = true) as
select
  vintage,
  period_month,
  job_category,
  coalesce(sum(hours) filter (where entry_kind = 'labor' and piece_rate_tons is null), 0) as labor_hours,
  coalesce(sum(amount_usd) filter (where entry_kind = 'labor'), 0) as labor_cost,
  coalesce(sum(amount_usd) filter (where entry_kind = 'expense'), 0) as expense_cost,
  coalesce(sum(amount_usd) filter (where entry_kind = 'labor'), 0)
    + coalesce(sum(amount_usd) filter (where entry_kind = 'expense'), 0) as total_cost,
  case when coalesce(sum(hours) filter (where entry_kind = 'labor' and piece_rate_tons is null), 0) > 0
    then sum(amount_usd) filter (where entry_kind = 'labor' and piece_rate_tons is null)
       / sum(hours) filter (where entry_kind = 'labor' and piece_rate_tons is null)
    else null end as cost_per_hour
from public.labour_actuals
group by vintage, period_month, job_category;

create table public.labour_invoice_fees (
  invoice_number text primary key,
  vendor         text not null,
  property       text not null,                  -- 'Mars Farming' / 'Mars Development', as labour_actuals.invoice_type
  invoice_date   date not null,
  fee_kind       text not null check (fee_kind = 'management'),
  amount         numeric not null,
  source_file    text not null,
  ingested_at    timestamptz default now()
);

alter table public.labour_invoice_fees enable row level security;

revoke all on public.labour_invoice_fees from public, anon, authenticated;
create policy labour_invoice_fees_read on public.labour_invoice_fees for select
  using (current_role_name() = 'operator');
grant select on public.labour_invoice_fees to authenticated;
