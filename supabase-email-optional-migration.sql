-- ==============================================================================
-- THE SPROUTS SPOT — OPTIONAL EMAIL MIGRATION (NON-DESTRUCTIVE)
-- Allows customer profiles without an email address (stores NULL, not '').
-- PostgreSQL UNIQUE constraints natively allow multiple NULL values.
--
-- Run in: Supabase Dashboard -> SQL Editor -> New Query -> Run
-- ==============================================================================

BEGIN;

ALTER TABLE public.profiles
  ALTER COLUMN email DROP NOT NULL;

COMMIT;
