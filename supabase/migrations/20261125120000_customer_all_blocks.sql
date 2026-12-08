-- Customers get every block (docs/SECURITY.md, "Customer block access at
-- sign-up"). Every real customer has all blocks (B1, B2, B3); only the
-- synthetic HEALTH-CUST-B2 account is narrower, as the RLS boundary case.
--
-- Open sign-up (20261028120000) created approved customers with no
-- customer_account_id and no customer_block_access rows, so accessible_blocks()
-- returned nothing for them and RLS hid every per-block row: since the on-site
-- probes took over on 2026-11-13, that is all live soil moisture (the 2027 soil
-- chart read "no data" for every real customer).
--
-- 1. handle_new_user(): a new customer gets its own account id
--    ('CUST-' + the first 8 hex digits of its user id) and a row for every
--    block. Otherwise unchanged from 20261028120000.
-- 2. Backfill: a customer profile with no account id gets one the same way;
--    a customer account that holds no block gets every block. An account
--    that already holds some blocks (HEALTH-CUST-B2) is not touched.
-- RLS, grants, accessible_blocks() and current_role_name() are unchanged:
-- pending/rejected or unconfirmed accounts still reach no data.
--
-- Down: restore handle_new_user() from 20261028120000; delete the rows this
-- inserted (customer_block_access rows of the accounts listed in the migration
-- output) and set those profiles' customer_account_id back to null.

create or replace function handle_new_user() returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_full_name text := new.raw_user_meta_data->>'full_name';
  v_name      text := coalesce(v_full_name, new.raw_user_meta_data->>'name');
  v_space     int  := 0;
  v_first     text := nullif(trim(coalesce(new.raw_user_meta_data->>'first_name', new.raw_user_meta_data->>'given_name')), '');
  v_last      text := nullif(trim(coalesce(new.raw_user_meta_data->>'last_name',  new.raw_user_meta_data->>'family_name')), '');
  v_type      text := case when new.raw_app_meta_data->>'account_type' = 'service' then 'service' else 'human' end;
  -- A service account (agent key holder) becomes an operator: no customer account.
  v_account   text := case when v_type = 'service' then null else 'CUST-' || upper(left(replace(new.id::text, '-', ''), 8)) end;
begin
  if v_name is not null then
    v_space := position(' ' in v_name);
  end if;
  if v_first is null then
    v_first := case when v_space > 0 then split_part(v_name, ' ', 1) else v_name end;
  end if;
  if v_last is null and v_space > 0 then
    v_last := trim(substring(v_name from v_space + 1));
  end if;

  insert into user_profiles (id, full_name, role, status, first_name, last_name, account_type, customer_account_id)
  values (new.id, v_full_name, 'customer', 'approved', nullif(trim(v_first), ''), nullif(trim(v_last), ''), v_type, v_account);
  if v_account is not null then
    insert into customer_block_access (customer_account_id, block_id)
    select v_account, b.block_id from blocks b
    on conflict do nothing;
  end if;
  return new;
end $$;

update user_profiles
set customer_account_id = 'CUST-' || upper(left(replace(id::text, '-', ''), 8))
where role = 'customer' and account_type = 'human' and customer_account_id is null;

insert into customer_block_access (customer_account_id, block_id)
select a.customer_account_id, b.block_id
from (select distinct customer_account_id from user_profiles
      where role = 'customer' and customer_account_id is not null) a
cross join blocks b
where not exists (select 1 from customer_block_access c where c.customer_account_id = a.customer_account_id)
on conflict do nothing;
