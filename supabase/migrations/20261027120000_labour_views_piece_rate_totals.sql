-- get_labour_summary's headline hourly rate (PR A after the September 2026
-- round, see docs/SECURITY.md). labour_actuals_by_category and
-- labour_actuals_by_month gain two columns at the end so the tool can take
-- per-ton labour out of the headline rate and report it separately:
--   piece_rate_tons  tons billed per ton (labour_actuals.piece_rate_tons)
--   piece_rate_cost  their dollars (already inside labor_cost/total_cost)
-- Every existing column keeps its name, position and expression, so readers
-- that select named columns get the same values. security_invoker and the
-- grants (authenticated, mcp_reader) are kept; mcp_reader's column
-- privileges grow by these two columns on each view.
--
-- Down (create or replace view cannot drop columns):
--   drop view public.labour_actuals_by_month, public.labour_actuals_by_category;
--   re-create both from 20261026120000, then re-grant
--   select on both to authenticated, mcp_reader.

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
    else null end as cost_per_hour,
  -- Appended (create or replace view may only add columns at the end).
  coalesce(sum(piece_rate_tons) filter (where entry_kind = 'labor'), 0) as piece_rate_tons,
  coalesce(sum(amount_usd) filter (where entry_kind = 'labor' and piece_rate_tons is not null), 0) as piece_rate_cost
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
    else null end as cost_per_hour,
  -- Appended (create or replace view may only add columns at the end).
  coalesce(sum(piece_rate_tons) filter (where entry_kind = 'labor'), 0) as piece_rate_tons,
  coalesce(sum(amount_usd) filter (where entry_kind = 'labor' and piece_rate_tons is not null), 0) as piece_rate_cost
from public.labour_actuals
group by vintage, period_month, job_category;
