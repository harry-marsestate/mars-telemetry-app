-- Rollback of 20261129120100_p1_labour_invoices.sql: removes exactly the
-- inserted block (the text between the ETS last_run error line and the next
-- block), leaving run_p1_checks() as it was before.
--   then: supabase migration repair --status reverted 20261129120100
do $do$
declare
  v_def text := pg_get_functiondef('system_health.run_p1_checks()'::regprocedure);
  v_start int; v_end int; v_block text;
  c_open constant text := E'\n  -- Labour invoices monthly import (migrations 20261129120000/120100;';
  c_close constant text := E'''ingestion.labour_invoices.monthly_import'', ''error'', null, null, left(sqlerrm, 500));\n  end;\n';
begin
  v_start := position(c_open in v_def);
  v_end := position(c_close in v_def);
  if v_start = 0 or v_end = 0 or v_end < v_start then
    raise exception 'run_p1_checks: the labour invoices block was not found';
  end if;
  v_block := substr(v_def, v_start, v_end + length(c_close) - v_start);
  if (length(v_def) - length(replace(v_def, v_block, ''))) / length(v_block) <> 1 then
    raise exception 'run_p1_checks: the labour invoices block is not unique';
  end if;
  execute replace(v_def, v_block, '');
end $do$;
