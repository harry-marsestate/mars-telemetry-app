-- Customer-safe labour hours (docs/SECURITY.md, "Customer labour hours").
-- labour_hours(): hours (and per-ton tons) by vintage, month and operation
-- category, from labor rows only. No dollar, rate, expense, vendor, fee or
-- invoice column exists in its result, and expense-only categories never
-- appear. labour_actuals, labour_invoice_fees and their views are unchanged
-- and stay operator-only.
--
-- SECURITY DEFINER because customers cannot read labour_actuals; the role
-- gate is inside: operators, and customers linked to a customer account
-- (an operator sets customer_account_id). A self-registered customer who
-- has not been linked yet, a pending or rejected account, or anyone with no
-- profile gets zero rows. labor_hours/piece_rate_tons are the same
-- expressions as labour_actuals_by_month (20261027120000).
--
-- Grants: EXECUTE for authenticated only (nothing for PUBLIC, anon,
-- service_role or mcp_reader).
--
-- Down: drop function public.labour_hours(int);

create function public.labour_hours(p_vintage int default null)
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
     and (public.current_role_name() = 'operator'
          or (public.current_role_name() = 'customer'
              and exists (select 1 from public.user_profiles p
                           where p.id = auth.uid() and p.customer_account_id is not null)))
   group by la.vintage, la.period_month, la.job_category
$$;

revoke all on function public.labour_hours(int) from public, anon, service_role;
grant execute on function public.labour_hours(int) to authenticated;

notify pgrst, 'reload schema';
