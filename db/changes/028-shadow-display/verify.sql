-- 028 Read-only check after up.sql. Run it as the API's database user.
--   psql "$DATABASE_URL" -f verify.sql
-- Expected: columns 2 | rules 3 | api_can_use_table t; then the Shadows with a pattern (five).
SELECT (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'shadows' AND column_name IN ('display_pattern', 'display_line')) AS columns,
       (SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'index\_session\_shadow\_displays\_%') AS rules,
       (SELECT bool_and(has_table_privilege('public.session_shadow_displays', p)) FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p)
         AND has_sequence_privilege(pg_get_serial_sequence('public.session_shadow_displays', 'id'), 'USAGE') AS api_can_use_table;
SELECT id, name, display_pattern, display_line FROM shadows WHERE display_pattern IS NOT NULL ORDER BY id;
