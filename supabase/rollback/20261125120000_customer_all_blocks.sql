-- Rollback for 20261125120000_customer_all_blocks (docs/SECURITY.md, "Customer block access at sign-up").
-- Restores handle_new_user() from 20261028120000 and removes exactly what the backfill added:
-- 27 customer_block_access rows (ACCT-TEST: 3; eight new CUST-* accounts: 3 each) and the eight
-- CUST-* account ids it set. A sign-up after the migration also got a CUST-* account: the
-- "like 'CUST-%'" clauses cover those (only this migration creates CUST- ids).
-- Then: supabase migration repair --status reverted 20261125120000
begin;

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

  insert into user_profiles (id, full_name, role, status, first_name, last_name, account_type)
  values (new.id, v_full_name, 'customer', 'approved', nullif(trim(v_first), ''), nullif(trim(v_last), ''), v_type);
  return new;
end $$;

delete from customer_block_access
where customer_account_id in ('ACCT-TEST', 'CUST-A034ADF2', 'CUST-58D1C0F0', 'CUST-5109D410',
                              'CUST-30346B0E', 'CUST-749D26A6', 'CUST-4CFDA93F', 'CUST-6ADE6B45', 'CUST-E5E7D335')
   or customer_account_id like 'CUST-%';

update user_profiles set customer_account_id = null
where customer_account_id like 'CUST-%';

commit;
