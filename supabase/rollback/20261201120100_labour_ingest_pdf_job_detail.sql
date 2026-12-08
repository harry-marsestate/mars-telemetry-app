-- Rollback for supabase/migrations/20261201120100_labour_ingest_pdf_job_detail.sql.
-- Refuses while any PDF-path invoice is still loaded: roll those runs back first with
-- sql/labour_ingest_rollback.sql (by run id). Restores labour_ingest_apply(text) as the workbook
-- function (its body was never changed) and the ledger's columns.
begin;
do $$ begin
  if exists (select 1 from public.labour_ingest_invoices where backup = 'pdf_job_detail') then
    raise exception 'PDF-path invoices are still loaded; roll their runs back first (sql/labour_ingest_rollback.sql)';
  end if;
end $$;
drop function public.labour_ingest_apply(text);
drop function public.labour_ingest_apply_pdf(text);
drop function public.labour_ingest_pdf_shape_error(jsonb);
alter function public.labour_ingest_apply_workbook(text) rename to labour_ingest_apply;
alter table public.labour_ingest_invoices
  drop constraint labour_ingest_invoices_allowance,
  drop constraint labour_ingest_invoices_backup_file,
  drop column labour_rate_rounding,
  drop column expense_rounding_bound,
  drop column expense_rounding_diff,
  drop column expense_printed_subtotal,
  drop column expense_lines_sum,
  drop column backup,
  alter column workbook_file set not null;
notify pgrst, 'reload schema';
commit;
