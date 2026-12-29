-- ==============================================================================
-- THE SPROUTS SPOT — PHASE 02 ROLLBACK SCRIPT
-- Only run if you need to revert triggers/policies introduced by
-- supabase-security-migration.sql. Does NOT delete any business data.
-- ==============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_protect_profile_privileged_fields ON public.profiles;
DROP FUNCTION IF EXISTS public.protect_profile_privileged_fields();

DROP TRIGGER IF EXISTS trg_protect_delivery_partner_financials ON public.delivery_partner_profiles;
DROP FUNCTION IF EXISTS public.protect_delivery_partner_financials();

DROP TRIGGER IF EXISTS trg_protect_delivery_assignment_identity ON public.delivery_assignments;
DROP FUNCTION IF EXISTS public.protect_delivery_assignment_identity();

DROP TRIGGER IF EXISTS trg_protect_order_privileged_fields ON public.orders;
DROP FUNCTION IF EXISTS public.protect_order_privileged_fields();

DROP TRIGGER IF EXISTS trg_protect_notification_contents ON public.notifications;
DROP FUNCTION IF EXISTS public.protect_notification_contents();

-- Re-add baseline policies if reverting completely (NOT recommended in production)
DROP POLICY IF EXISTS "Delivery partners view assigned orders" ON public.orders;
CREATE POLICY "Delivery partners view assigned orders" ON public.orders
  FOR SELECT USING (auth.uid() = assigned_delivery_partner_id);

-- Keep public.payments table intact so no payment records are lost.

COMMIT;
