-- ==============================================================================
-- THE SPROUTS SPOT — PHASE 05 ORDER IDEMPOTENCY & INTEGRITY MIGRATION
-- Non-destructive, idempotent migration (preserves all existing orders).
--
-- Run in: Supabase Dashboard -> SQL Editor -> New Query -> Run
-- ==============================================================================

BEGIN;

-- 1. Add idempotency_key column for duplicate order prevention
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);

-- 2. Unique partial index guarantees at most one order per customer/key
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency_key_unique
  ON public.orders (customer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 3. Monetary safety checks (non-negative totals; NOT VALID avoids failing on any legacy row)
DO $$ BEGIN
  ALTER TABLE public.orders
    ADD CONSTRAINT chk_orders_non_negative_amounts
    CHECK (subtotal >= 0 AND delivery_fee >= 0 AND discount >= 0 AND total >= 0) NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 4. Coupon usage count check
DO $$ BEGIN
  ALTER TABLE public.coupons
    ADD CONSTRAINT chk_coupons_non_negative_usage
    CHECK (usage_count >= 0 AND discount_value >= 0) NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

COMMIT;
