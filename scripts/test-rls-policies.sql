-- ==============================================================================
-- THE SPROUTS SPOT — RLS & PRIVILEGE ESCALATION VERIFICATION CHECKLIST
-- Run in Supabase Dashboard -> SQL Editor AFTER running
-- supabase-security-migration.sql.
-- Every test runs inside a rolled-back transaction so NO data is modified.
-- ==============================================================================

-- 1. Confirm RLS is enabled on ALL public tables
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename;

-- 2. Inspect ALL active policies on public tables and storage.objects
SELECT schemaname, tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname IN ('public', 'storage')
ORDER BY schemaname, tablename, policyname;

-- 3. Confirm NO policy allows unrestricted access to private tables
--    (store_settings and storage.objects SELECT on product-images are intentionally public)
SELECT schemaname, tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename NOT IN ('store_settings')
  AND (qual = 'true' OR with_check = 'true');

-- 4. Confirm security triggers are installed
SELECT event_object_table, trigger_name, event_manipulation
FROM information_schema.triggers
WHERE trigger_schema = 'public'
ORDER BY event_object_table, trigger_name;

-- 5. Confirm SECURITY DEFINER functions set an explicit search_path
SELECT proname, prosecdef, proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prosecdef = true;

-- 6. Verify anonymous visitor CANNOT read orders, profiles, addresses, payments, audit_logs
BEGIN;
  SET LOCAL ROLE anon;
  SELECT count(*) AS anon_orders_visible FROM public.orders;             -- Expect: 0
  SELECT count(*) AS anon_profiles_visible FROM public.profiles;         -- Expect: 0
  SELECT count(*) AS anon_addresses_visible FROM public.customer_addresses; -- Expect: 0
  SELECT count(*) AS anon_payments_visible FROM public.payments;         -- Expect: 0
  SELECT count(*) AS anon_audit_visible FROM public.audit_logs;          -- Expect: 0
  SELECT count(*) AS anon_products_visible FROM public.products;         -- Expect: >0 (public menu)
ROLLBACK;

-- 7. Template: Impersonate Customer A (replace UUID with a real customer id)
-- BEGIN;
--   SET LOCAL ROLE authenticated;
--   SELECT set_config('request.jwt.claim.sub', '<CUSTOMER_A_UUID>', true);
--   SELECT count(*) FROM public.orders WHERE customer_id <> '<CUSTOMER_A_UUID>'; -- Expect: 0
--   UPDATE public.profiles SET role = 'admin' WHERE id = '<CUSTOMER_A_UUID>';   -- Expect: ERROR Forbidden
--   INSERT INTO storage.objects (bucket_id, name) VALUES ('product-images', 'hack.png'); -- Expect: ERROR RLS violation
-- ROLLBACK;

-- 8. Template: Impersonate Delivery Partner A (replace UUID with a real delivery partner id)
-- BEGIN;
--   SET LOCAL ROLE authenticated;
--   SELECT set_config('request.jwt.claim.sub', '<DELIVERY_A_UUID>', true);
--   SELECT count(*) FROM public.orders WHERE assigned_delivery_partner_id IS DISTINCT FROM '<DELIVERY_A_UUID>'; -- Expect: 0
--   UPDATE public.delivery_partner_profiles SET total_earnings = 999999 WHERE user_id = '<DELIVERY_A_UUID>';   -- Expect: silently reset to OLD.total_earnings
--   SELECT total_earnings FROM public.delivery_partner_profiles WHERE user_id = '<DELIVERY_A_UUID>';
-- ROLLBACK;
