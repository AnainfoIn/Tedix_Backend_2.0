-- 006 Read-only check before up.sql: the table must not exist yet, accounts must be there, and the
-- user that runs up.sql (the API's database user) must be allowed to create the table.
--   psql "$DATABASE_URL" -f check-before.sql
-- All four of ready_no_app_auth_tokens_yet, accounts_table_present, can_reference_accounts and
-- can_create_in_public must be t. If can_reference_accounts is f, an admin runs (see DB_CHANGES.md):
--   GRANT REFERENCES ON accounts TO <run_as>;
-- If can_create_in_public is f:  GRANT CREATE ON SCHEMA public TO <run_as>;
SELECT to_regclass('public.app_auth_tokens') IS NULL AS ready_no_app_auth_tokens_yet,
       to_regclass('public.accounts') IS NOT NULL AS accounts_table_present,
       (SELECT COUNT(*) FROM accounts) AS accounts,
       (SELECT COUNT(*) FROM accounts WHERE activated) AS activated_accounts;

SELECT current_user AS run_as,
       (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'accounts') AS accounts_owner,
       has_table_privilege('public.accounts', 'REFERENCES') AS can_reference_accounts,
       has_schema_privilege('public', 'CREATE') AS can_create_in_public;
