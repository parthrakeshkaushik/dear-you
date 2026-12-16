-- ==============================================================================
-- DEAR YOU — MIGRATION: PRIVATE GIFT PHOTOGRAPH STORAGE POLICIES (`gift-photos`)
-- ==============================================================================
-- Ensures the private `gifts` bucket allows creator-owned upload/update/delete
-- of `gift-photos/` assets alongside `gift-audio/`, while remaining non-public.

DROP POLICY IF EXISTS "Owners can upload isolated gift media" ON storage.objects;
DROP POLICY IF EXISTS "Owners can update isolated gift media" ON storage.objects;
DROP POLICY IF EXISTS "Owners can delete isolated gift media" ON storage.objects;

CREATE POLICY "Owners can upload isolated gift media"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id IN ('gifts', 'gift-audio')
    AND auth.role() = 'authenticated'
    AND (
      name LIKE ('gift-audio/gift-draft-' || auth.uid()::text || '-%')
      OR name LIKE ('gift-photos/gift-draft-' || auth.uid()::text || '-%')
      OR EXISTS (
        SELECT 1 FROM public.gifts g
        WHERE g.owner_id = auth.uid()
          AND (
            name LIKE ('gift-audio/' || g.id::text || '/%')
            OR name LIKE ('gift-photos/' || g.id::text || '/%')
          )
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
      OR name LIKE ('gift-photos/gift-draft-' || auth.uid()::text || '-%')
      OR EXISTS (
        SELECT 1 FROM public.gifts g
        WHERE g.owner_id = auth.uid()
          AND (
            name LIKE ('gift-audio/' || g.id::text || '/%')
            OR name LIKE ('gift-photos/' || g.id::text || '/%')
          )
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
      OR name LIKE ('gift-photos/gift-draft-' || auth.uid()::text || '-%')
      OR EXISTS (
        SELECT 1 FROM public.gifts g
        WHERE g.owner_id = auth.uid()
          AND (
            name LIKE ('gift-audio/' || g.id::text || '/%')
            OR name LIKE ('gift-photos/' || g.id::text || '/%')
          )
      )
    )
  );
