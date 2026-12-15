-- 015 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: t | t | t | 0, then t.
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_auth_tokens'
                 AND column_name = 'new_email' AND data_type = 'character varying' AND character_maximum_length = 60) AS new_email_column,
       (SELECT pg_get_constraintdef(oid) LIKE '%email_change%' FROM pg_constraint
         WHERE conrelid = 'public.app_auth_tokens'::regclass AND conname = 'app_auth_tokens_purpose_check') AS purpose_allows_email_change,
       EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.app_auth_tokens'::regclass AND conname = 'app_auth_tokens_email_change_check') AS email_change_check,
       (SELECT count(*) FROM app_auth_tokens WHERE purpose = 'email_change') AS email_change_links;

SELECT has_column_privilege('public.app_auth_tokens', 'new_email', 'INSERT') AND has_column_privilege('public.app_auth_tokens', 'new_email', 'SELECT') AS api_can_use_new_email;
