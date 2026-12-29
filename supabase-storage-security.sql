-- ==============================================================================
-- THE SPROUTS SPOT — PHASE 03 SUPABASE STORAGE SECURITY MIGRATION
-- Hardens the existing `product-images` bucket without deleting any objects
-- or changing existing image paths.
--
-- Run in: Supabase Dashboard -> SQL Editor -> New Query -> Run
-- Prerequisite: public.is_admin() from supabase-security-migration.sql
-- ==============================================================================

BEGIN;

-- 1. Enforce bucket-level MIME type & 5 MB size limits on existing bucket
UPDATE storage.buckets
SET
  public = true,
  file_size_limit = 5242880, -- 5 MB
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'product-images';

-- 2. Replace overly permissive policies on storage.objects for `product-images`
DROP POLICY IF EXISTS "Public can view product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins can upload product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins can update product images" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete product images" ON storage.objects;

-- Public storefront read access (preserves all existing product image URLs)
CREATE POLICY "Public can view product images"
ON storage.objects FOR SELECT
USING (bucket_id = 'product-images');

-- Admin-only upload restricted strictly to products/ folder
CREATE POLICY "Admins can upload product images"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'product-images'
  AND public.is_admin()
  AND name LIKE 'products/%'
);

-- Admin-only replace/update
CREATE POLICY "Admins can update product images"
ON storage.objects FOR UPDATE
TO authenticated
USING (
  bucket_id = 'product-images'
  AND public.is_admin()
  AND name LIKE 'products/%'
)
WITH CHECK (
  bucket_id = 'product-images'
  AND public.is_admin()
  AND name LIKE 'products/%'
);

-- Admin-only delete
CREATE POLICY "Admins can delete product images"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'product-images'
  AND public.is_admin()
  AND name LIKE 'products/%'
);

COMMIT;
