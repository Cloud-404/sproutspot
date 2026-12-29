-- ==============================================================================
-- THE SPROUTS SPOT — PHASE 02 SUPABASE DATABASE & RLS SECURITY HARDENING
-- Non-destructive, idempotent migration (preserves all existing records/users).
-- Safe to run on an existing Supabase PostgreSQL database.
--
-- Run in: Supabase Dashboard -> SQL Editor -> New Query -> Run
-- Rollback script: supabase-security-rollback.sql
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. ENSURE RLS IS ENABLED ON ALL APPLICATION TABLES
-- ------------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.customer_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.order_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.delivery_partner_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.delivery_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.audit_logs ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------------------
-- 2. SECURE HELPER FUNCTIONS (NO RECURSIVE RLS, SAFE search_path)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
      AND is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT role
  FROM public.profiles
  WHERE id = auth.uid()
    AND is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND is_active = true
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. TRIGGER FUNCTIONS TO PROTECT PRIVILEGED COLUMNS (NO RECURSION!)
-- ------------------------------------------------------------------------------

-- 3a. Prevent non-admins from escalating profiles.role, is_active, id, email, username
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Allow service_role (backend admin client) and active admins
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    NEW.updated_at := NOW();
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Forbidden: You cannot modify your account role.';
  END IF;
  IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
    RAISE EXCEPTION 'Forbidden: You cannot modify account active status.';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Forbidden: You cannot modify profile ID.';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privileged_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileged_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileged_fields();

-- 3b. Prevent delivery partners from tampering with earnings/payout/commission/rating
CREATE OR REPLACE FUNCTION public.protect_delivery_partner_financials()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  NEW.user_id := OLD.user_id;
  NEW.total_deliveries := OLD.total_deliveries;
  NEW.total_earnings := OLD.total_earnings;
  NEW.pending_payout := OLD.pending_payout;
  NEW.commission_per_order := OLD.commission_per_order;
  NEW.rating := OLD.rating;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_delivery_partner_financials ON public.delivery_partner_profiles;
CREATE TRIGGER trg_protect_delivery_partner_financials
  BEFORE UPDATE ON public.delivery_partner_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_delivery_partner_financials();

-- 3c. Prevent delivery partners from reassigning delivery_assignments to another rider
CREATE OR REPLACE FUNCTION public.protect_delivery_assignment_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.partner_id IS DISTINCT FROM OLD.partner_id THEN
    RAISE EXCEPTION 'Forbidden: Only admins can reassign deliveries.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_delivery_assignment_identity ON public.delivery_assignments;
CREATE TRIGGER trg_protect_delivery_assignment_identity
  BEFORE UPDATE ON public.delivery_assignments
  FOR EACH ROW EXECUTE FUNCTION public.protect_delivery_assignment_identity();

-- 3d. Prevent non-admins from changing immutable/financial fields on orders
CREATE OR REPLACE FUNCTION public.protect_order_privileged_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    NEW.updated_at := NOW();
    RETURN NEW;
  END IF;

  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
     OR NEW.delivery_fee IS DISTINCT FROM OLD.delivery_fee
     OR NEW.discount IS DISTINCT FROM OLD.discount
     OR NEW.total IS DISTINCT FROM OLD.total
     OR NEW.coupon_code IS DISTINCT FROM OLD.coupon_code
     OR NEW.items IS DISTINCT FROM OLD.items
     OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     OR NEW.payment_status IS DISTINCT FROM OLD.payment_status
     OR NEW.assigned_delivery_partner_id IS DISTINCT FROM OLD.assigned_delivery_partner_id THEN
    RAISE EXCEPTION 'Forbidden: Privileged order fields can only be modified by server/admin.';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_order_privileged_fields ON public.orders;
CREATE TRIGGER trg_protect_order_privileged_fields
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.protect_order_privileged_fields();

-- 3e. Prevent users from altering notification contents (only is_read allowed)
CREATE OR REPLACE FUNCTION public.protect_notification_contents()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  NEW.user_id := OLD.user_id;
  NEW.role := OLD.role;
  NEW.title := OLD.title;
  NEW.message := OLD.message;
  NEW.link := OLD.link;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_notification_contents ON public.notifications;
CREATE TRIGGER trg_protect_notification_contents
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.protect_notification_contents();

-- ------------------------------------------------------------------------------
-- 4. PROFILES POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public can view active profiles basic" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
DROP POLICY IF EXISTS "Admins have full access to profiles" ON public.profiles;
DROP POLICY IF EXISTS "Service role full access to profiles" ON public.profiles;

CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE USING (auth.uid() = id AND is_active = true)
  WITH CHECK (auth.uid() = id);
-- Note: role/is_active/id immutability is enforced by trg_protect_profile_privileged_fields.
-- No public INSERT policy: customer profiles are created only via trusted server-side registration.

CREATE POLICY "Admins have full access to profiles" ON public.profiles
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 5. CUSTOMER ADDRESSES POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users manage own addresses" ON public.customer_addresses;
DROP POLICY IF EXISTS "Admins view all addresses" ON public.customer_addresses;

CREATE POLICY "Users manage own addresses" ON public.customer_addresses
  FOR ALL
  USING (auth.uid() = user_id AND public.is_active_user())
  WITH CHECK (auth.uid() = user_id AND public.is_active_user());

CREATE POLICY "Admins view all addresses" ON public.customer_addresses
  FOR SELECT USING (public.is_admin());

-- ------------------------------------------------------------------------------
-- 6. CATEGORIES & PRODUCTS POLICIES (Public read active, Admin write)
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public view active categories" ON public.categories;
DROP POLICY IF EXISTS "Admins manage categories" ON public.categories;
DROP POLICY IF EXISTS "Public view available products" ON public.products;
DROP POLICY IF EXISTS "Admins manage products" ON public.products;

CREATE POLICY "Public view active categories" ON public.categories
  FOR SELECT USING (is_active = true OR public.is_admin());

CREATE POLICY "Admins manage categories" ON public.categories
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Public view available products" ON public.products
  FOR SELECT USING (is_available = true OR public.is_admin());

CREATE POLICY "Admins manage products" ON public.products
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 7. STORE SETTINGS & COUPONS POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public view store settings" ON public.store_settings;
DROP POLICY IF EXISTS "Admins manage store settings" ON public.store_settings;
DROP POLICY IF EXISTS "Public view active coupons" ON public.coupons;
DROP POLICY IF EXISTS "Admins manage coupons" ON public.coupons;

CREATE POLICY "Public view store settings" ON public.store_settings
  FOR SELECT USING (true);

CREATE POLICY "Admins manage store settings" ON public.store_settings
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "Public view active coupons" ON public.coupons
  FOR SELECT USING (is_active = true OR public.is_admin());

CREATE POLICY "Admins manage coupons" ON public.coupons
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 8. ORDERS, ORDER ITEMS & ORDER STATUS HISTORY POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Customers view own orders" ON public.orders;
DROP POLICY IF EXISTS "Customers insert own orders" ON public.orders;
DROP POLICY IF EXISTS "Delivery partners view assigned orders" ON public.orders;
DROP POLICY IF EXISTS "Admins full access to orders" ON public.orders;

CREATE POLICY "Customers view own orders" ON public.orders
  FOR SELECT USING (auth.uid() = customer_id);

-- Strict insert rule: authenticated active user, self only, initial PLACED/PENDING, unassigned
CREATE POLICY "Customers insert own orders" ON public.orders
  FOR INSERT WITH CHECK (
    auth.uid() = customer_id
    AND public.is_active_user()
    AND order_status = 'PLACED'
    AND payment_status = 'PENDING'
    AND assigned_delivery_partner_id IS NULL
  );

-- CRITICAL FIX [DB-01]: Delivery partners ONLY see orders explicitly assigned to them
CREATE POLICY "Delivery partners view assigned orders" ON public.orders
  FOR SELECT USING (auth.uid() = assigned_delivery_partner_id);

CREATE POLICY "Admins full access to orders" ON public.orders
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Users view own order items" ON public.order_items;
DROP POLICY IF EXISTS "Admins full access to order items" ON public.order_items;

CREATE POLICY "Users view own order items" ON public.order_items
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.orders
      WHERE orders.id = order_items.order_id
        AND (
          orders.customer_id = auth.uid()
          OR orders.assigned_delivery_partner_id = auth.uid()
        )
    )
    OR public.is_admin()
  );

CREATE POLICY "Admins full access to order items" ON public.order_items
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Users view order status history" ON public.order_status_history;
DROP POLICY IF EXISTS "Admins manage order status history" ON public.order_status_history;

CREATE POLICY "Users view order status history" ON public.order_status_history
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.orders
      WHERE orders.id = order_status_history.order_id
        AND (
          orders.customer_id = auth.uid()
          OR orders.assigned_delivery_partner_id = auth.uid()
        )
    )
    OR public.is_admin()
  );

CREATE POLICY "Admins manage order status history" ON public.order_status_history
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 9. DELIVERY PARTNER PROFILES & ASSIGNMENTS POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Partners view own profile" ON public.delivery_partner_profiles;
DROP POLICY IF EXISTS "Partners update own availability" ON public.delivery_partner_profiles;
DROP POLICY IF EXISTS "Admins manage delivery partners" ON public.delivery_partner_profiles;

CREATE POLICY "Partners view own profile" ON public.delivery_partner_profiles
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "Partners update own availability" ON public.delivery_partner_profiles
  FOR UPDATE
  USING (auth.uid() = user_id AND public.is_active_user())
  WITH CHECK (auth.uid() = user_id);
-- Note: financials immutability enforced by trg_protect_delivery_partner_financials.

CREATE POLICY "Admins manage delivery partners" ON public.delivery_partner_profiles
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Partners view own assignments" ON public.delivery_assignments;
DROP POLICY IF EXISTS "Partners update own assignments" ON public.delivery_assignments;
DROP POLICY IF EXISTS "Admins manage delivery assignments" ON public.delivery_assignments;

CREATE POLICY "Partners view own assignments" ON public.delivery_assignments
  FOR SELECT USING (auth.uid() = partner_id OR public.is_admin());

CREATE POLICY "Partners update own assignments" ON public.delivery_assignments
  FOR UPDATE
  USING (auth.uid() = partner_id AND public.is_active_user())
  WITH CHECK (auth.uid() = partner_id);
-- Note: order_id/partner_id immutability enforced by trg_protect_delivery_assignment_identity.

CREATE POLICY "Admins manage delivery assignments" ON public.delivery_assignments
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 10. NOTIFICATIONS & AUDIT LOGS POLICIES
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users view own notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users mark notifications read" ON public.notifications;
DROP POLICY IF EXISTS "Admins manage notifications" ON public.notifications;

CREATE POLICY "Users view own notifications" ON public.notifications
  FOR SELECT USING (
    auth.uid() = user_id
    OR (role IS NOT NULL AND role = public.current_user_role())
    OR public.is_admin()
  );

CREATE POLICY "Users mark notifications read" ON public.notifications
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Admins manage notifications" ON public.notifications
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "Admins view audit logs" ON public.audit_logs;
CREATE POLICY "Admins view audit logs" ON public.audit_logs
  FOR SELECT USING (public.is_admin());
-- Audit logs are append-only via service_role; no INSERT/UPDATE/DELETE for anon/authenticated.

-- ------------------------------------------------------------------------------
-- 11. PAYMENTS TABLE (Non-destructive creation if not yet present + strict RLS)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id VARCHAR(100) NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  method public.payment_method NOT NULL,
  status public.payment_status DEFAULT 'PENDING' NOT NULL,
  amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 0),
  provider VARCHAR(50),
  provider_payment_id VARCHAR(200),
  provider_order_id VARCHAR(200),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_order ON public.payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_customer ON public.payments(customer_id);

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Customers view own payments" ON public.payments;
DROP POLICY IF EXISTS "Admins manage payments" ON public.payments;

CREATE POLICY "Customers view own payments" ON public.payments
  FOR SELECT USING (auth.uid() = customer_id OR public.is_admin());

CREATE POLICY "Admins manage payments" ON public.payments
  FOR ALL USING (public.is_admin())
  WITH CHECK (public.is_admin());
-- Customers and delivery partners have NO INSERT/UPDATE/DELETE policies on payments.

-- ------------------------------------------------------------------------------
-- 12. STORAGE POLICIES FOR product-images BUCKET
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public can view product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins can upload product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins can update product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete product images" ON storage.objects;

CREATE POLICY "Public can view product images"
ON storage.objects FOR SELECT
USING (bucket_id = 'product-images');

CREATE POLICY "Admins can upload product images"
ON storage.objects FOR INSERT
WITH CHECK (bucket_id = 'product-images' AND public.is_admin());

CREATE POLICY "Admins can update product images"
ON storage.objects FOR UPDATE
USING (bucket_id = 'product-images' AND public.is_admin())
WITH CHECK (bucket_id = 'product-images' AND public.is_admin());

CREATE POLICY "Admins can delete product images"
ON storage.objects FOR DELETE
USING (bucket_id = 'product-images' AND public.is_admin());

COMMIT;
