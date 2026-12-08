-- labour_hours(): every approved, email-confirmed customer gets hours and
-- tons, linked to a customer account or not (docs/SECURITY.md, "Customer
-- labour hours"). Replaces 20261029120000's body; only the customer branch
-- changes (the customer_account_id requirement is removed). Operators are
-- unchanged; pending, rejected, unconfirmed and profile-less callers still
-- get zero rows, because current_role_name() (20261028120000) returns
-- 'pending' or NULL for them. Same columns, SECURITY DEFINER, pinned
-- search_path and grants (EXECUTE for authenticated only).
--
-- Down: re-run the create or replace from 20261029120000.

create or replace function public.labour_hours(p_vintage int default null)
returns table (vintage int, period_month date, job_category text, labor_hours numeric, piece_rate_tons numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select la.vintage, la.period_month, la.job_category,
         coalesce(sum(la.hours) filter (where la.piece_rate_tons is null), 0),
         coalesce(sum(la.piece_rate_tons), 0)
    from public.labour_actuals la
   where la.entry_kind = 'labor'
     and (p_vintage is null or la.vintage = p_vintage)
     and public.current_role_name() in ('operator', 'customer')
   group by la.vintage, la.period_month, la.job_category
$$;

revoke all on function public.labour_hours(int) from public, anon, service_role;
grant execute on function public.labour_hours(int) to authenticated;

notify pgrst, 'reload schema';
