-- anon holds no table privilege (P1 security.anon.no_data_privileges and
-- security.anon.no_table_privileges; docs/SECURITY.md). 20261127120100 granted
-- anon SELECT on public.legal_documents so the signed-out sign-up form could read
-- the current versions. The form now reads /legal/current.json, which
-- scripts/legal-pages.mjs builds next to /terms and /privacy from the same .docx
-- files whose version and SHA-256 are seeded in legal_documents
-- (tests/legal-pages.test.mjs keeps the three equal).
--
-- Server-side validation is unchanged: record_signup_consent() (trigger, runs
-- as its owner), record_consent() and consent_status() still read this table,
-- and only an exact match with the current row is recorded. Signed-in users
-- keep their read (policy now for authenticated only).
--
-- Rollback: supabase/rollback/20261128120000_legal_documents_no_anon.sql
revoke all on public.legal_documents from anon;
alter policy legal_documents_read on public.legal_documents to authenticated;
