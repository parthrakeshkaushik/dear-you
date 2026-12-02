-- ==============================================================================
-- DEAR YOU — MIGRATION: STORAGE BUCKET ISOLATION, MIME ALLOWLIST & OWNERSHIP RLS
-- ==============================================================================

-- 1. Enforce strict non-public buckets, 10 MB size cap, and passive raster/audio MIME allowlists
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY[
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/x-m4a',
    'audio/aac',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif'
  ]
WHERE id IN ('gifts', 'gift-audio');

-- 2. Replace permissive authenticated policies with owner-scoped object policies
DROP POLICY IF EXISTS "Admins can upload to gifts bucket" ON storage.objects;
DROP POLICY IF EXISTS "Admins can update their gift media" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete their gift media" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated creators can upload custom audio" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated creators can update their audio" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated creators can delete their audio" ON storage.objects;

CREATE POLICY "Owners can upload isolated gift media"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id IN ('gifts', 'gift-audio')
    AND auth.role() = 'authenticated'
    AND (
      name LIKE ('gift-audio/gift-draft-' || auth.uid()::text || '-%')
      OR EXISTS (
        SELECT 1 FROM public.gifts g
        WHERE g.owner_id = auth.uid()
          AND name LIKE ('gift-audio/' || g.id::text || '/%')
      )
    )
  );

CREATE POLICY "Owners can update isolated gift media"
  ON storage.objects FOR UPDATE
  USING (
    bucket_id IN ('gifts', 'gift-audio')
    AND auth.role() = 'authenticated'
    AND (
      name LIKE ('gift-audio/gift-draft-' || auth.uid()::text || '-%')
      OR EXISTS (
        SELECT 1 FROM public.gifts g
        WHERE g.owner_id = auth.uid()
          AND name LIKE ('gift-audio/' || g.id::text || '/%')
      )
    )
  );

CREATE POLICY "Owners can delete isolated gift media"
  ON storage.objects FOR DELETE
  USING (
    bucket_id IN ('gifts', 'gift-audio')
    AND auth.role() = 'authenticated'
    AND (
      name LIKE ('gift-audio/gift-draft-' || auth.uid()::text || '-%')
      OR EXISTS (
        SELECT 1 FROM public.gifts g
        WHERE g.owner_id = auth.uid()
          AND name LIKE ('gift-audio/' || g.id::text || '/%')
      )
    )
  );
