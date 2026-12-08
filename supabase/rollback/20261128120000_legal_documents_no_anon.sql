-- Rollback of 20261128120000_legal_documents_no_anon.sql: anon reads
-- legal_documents again (this makes P1 security.anon.no_data_privileges and
-- security.anon.no_table_privileges fail, as before), and the policy covers
-- anon again (re-baseline security.policies.baseline afterwards). Then revert
-- the front-end change (web/amber/consent.js reading /legal/current.json) or
-- leave it: the JSON keeps working either way.
--   then: supabase migration repair --status reverted 20261128120000
grant select on public.legal_documents to anon;
alter policy legal_documents_read on public.legal_documents to anon, authenticated;
