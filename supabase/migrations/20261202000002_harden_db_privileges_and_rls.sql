-- ==============================================================================
-- DEAR YOU — MIGRATION: DATABASE LEAST-PRIVILEGE, RLS ISOLATION & DISTRIBUTED RATE LIMITING
-- ==============================================================================

-- 1. Revoke overly broad GRANT ALL & default privileges granted in earlier migrations
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- 2. Protect public.gifts columns from anonymous PostgREST row leaks (password_hash / theme_config)
-- Public gift pages and API routes read via Next.js backend service_role; direct table reads belong strictly to owners & active developers.
DROP POLICY IF EXISTS "Public can view published active gifts metadata" ON public.gifts;

DROP POLICY IF EXISTS "Admins have full access to their gifts" ON public.gifts;
DROP POLICY IF EXISTS "Admins have full access to their own gifts" ON public.gifts;
CREATE POLICY "Owners can access their own non-deleted gifts"
    ON public.gifts FOR ALL
    TO authenticated
    USING (
        owner_id = auth.uid()
        AND deleted_at IS NULL
    )
    WITH CHECK (
        owner_id = auth.uid()
        AND deleted_at IS NULL
    );

-- Safe public metadata projection exposing ZERO password_hash, theme_config, email, or owner_id
CREATE OR REPLACE VIEW public.public_gift_metadata AS
SELECT
    id,
    slug,
    title,
    recipient_name,
    event_type,
    event_date,
    selected_theme,
    cover_image,
    status,
    expiry_enabled,
    expires_at,
    expiry_timezone,
    password_hint,
    is_demo,
    created_at
FROM public.gifts
WHERE status = 'published'
  AND moderation_status = 'active'
  AND deleted_at IS NULL;

-- 3. Enable & enforce RLS on public.music_tracks (was missing RLS completely)
ALTER TABLE public.music_tracks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read active curated music tracks" ON public.music_tracks;
CREATE POLICY "Public can read active curated music tracks"
    ON public.music_tracks FOR SELECT
    TO anon, authenticated
    USING (is_active = TRUE);

DROP POLICY IF EXISTS "Active developers can manage curated music tracks" ON public.music_tracks;
CREATE POLICY "Active developers can manage curated music tracks"
    ON public.music_tracks FOR ALL
    TO authenticated
    USING (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE id = auth.uid()
          AND role = 'developer'
          AND account_status = 'active'
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE id = auth.uid()
          AND role = 'developer'
          AND account_status = 'active'
    ));

-- 4. Lock down child gift collection tables with explicit WITH CHECK ownership policies
DROP POLICY IF EXISTS "Admins have full access to their gift sections" ON public.gift_sections;
CREATE POLICY "Owners manage their gift sections"
    ON public.gift_sections FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_sections.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_sections.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to their memories" ON public.memories;
CREATE POLICY "Owners manage their memories"
    ON public.memories FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = memories.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = memories.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to their timeline entries" ON public.timeline_entries;
CREATE POLICY "Owners manage their timeline entries"
    ON public.timeline_entries FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = timeline_entries.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = timeline_entries.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to quiz questions" ON public.quiz_questions;
CREATE POLICY "Owners manage their quiz questions"
    ON public.quiz_questions FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = quiz_questions.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = quiz_questions.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to quiz options" ON public.quiz_options;
CREATE POLICY "Owners manage their quiz options"
    ON public.quiz_options FOR ALL TO authenticated
    USING (EXISTS (
        SELECT 1 FROM public.quiz_questions q
        JOIN public.gifts g ON g.id = q.gift_id
        WHERE q.id = quiz_options.question_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM public.quiz_questions q
        JOIN public.gifts g ON g.id = q.gift_id
        WHERE q.id = quiz_options.question_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL
    ));

DROP POLICY IF EXISTS "Admins have full access to gift letters" ON public.gift_letters;
CREATE POLICY "Owners manage their gift letters"
    ON public.gift_letters FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_letters.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_letters.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to gift wishes" ON public.gift_wishes;
CREATE POLICY "Owners manage their gift wishes"
    ON public.gift_wishes FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_wishes.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_wishes.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to secret messages" ON public.secret_messages;
CREATE POLICY "Owners manage their secret messages"
    ON public.secret_messages FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = secret_messages.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = secret_messages.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

DROP POLICY IF EXISTS "Admins have full access to gift media" ON public.gift_media;
CREATE POLICY "Owners manage their gift media"
    ON public.gift_media FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_media.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL))
    WITH CHECK (EXISTS (SELECT 1 FROM public.gifts g WHERE g.id = gift_media.gift_id AND g.owner_id = auth.uid() AND g.deleted_at IS NULL));

-- Restrict platform_activity_events strictly to active developers and owning creators
DROP POLICY IF EXISTS "Developers view activity events" ON public.platform_activity_events;
CREATE POLICY "Developers view activity events"
    ON public.platform_activity_events FOR SELECT TO authenticated
    USING (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE id = auth.uid() AND role = 'developer' AND account_status = 'active'
    ));

-- 5. Least-privilege table & sequence grants (strictly scoped by RLS)
GRANT SELECT ON TABLE public.public_gift_metadata TO anon, authenticated;
GRANT SELECT ON TABLE public.music_tracks TO anon, authenticated;
GRANT SELECT ON TABLE public.admin_users TO authenticated;
GRANT SELECT ON TABLE public.policy_acceptances TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.gifts,
    public.gift_sections,
    public.memories,
    public.timeline_entries,
    public.quiz_questions,
    public.quiz_options,
    public.gift_letters,
    public.gift_wishes,
    public.secret_messages,
    public.gift_media
TO authenticated;
GRANT SELECT, INSERT ON TABLE public.developer_audit_logs TO authenticated;
GRANT SELECT ON TABLE public.platform_activity_events TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;

-- 6. Distributed Sliding-Window Rate-Limit Store & RPC (service_role only)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
    bucket_key TEXT PRIMARY KEY,
    attempts INT NOT NULL DEFAULT 1,
    reset_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_distributed_rate_limit(
    p_key TEXT,
    p_max_attempts INT,
    p_window_ms BIGINT
)
RETURNS TABLE(allowed BOOLEAN, remaining_attempts INT, retry_after_seconds INT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_now TIMESTAMPTZ := clock_timestamp();
    v_window INTERVAL := (p_window_ms::TEXT || ' milliseconds')::INTERVAL;
    v_row public.rate_limit_buckets%ROWTYPE;
BEGIN
    SELECT * INTO v_row FROM public.rate_limit_buckets WHERE bucket_key = p_key FOR UPDATE;

    IF NOT FOUND OR v_row.reset_at <= v_now THEN
        INSERT INTO public.rate_limit_buckets (bucket_key, attempts, reset_at, updated_at)
        VALUES (p_key, 1, v_now + v_window, v_now)
        ON CONFLICT (bucket_key) DO UPDATE
        SET attempts = 1,
            reset_at = EXCLUDED.reset_at,
            updated_at = v_now;

        RETURN QUERY SELECT (p_max_attempts >= 1), GREATEST(0, p_max_attempts - 1), CEIL(p_window_ms / 1000.0)::INT;
        RETURN;
    END IF;

    IF v_row.attempts >= p_max_attempts THEN
        RETURN QUERY SELECT
            FALSE,
            0,
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.reset_at - v_now)))::INT);
        RETURN;
    END IF;

    UPDATE public.rate_limit_buckets
    SET attempts = v_row.attempts + 1,
        updated_at = v_now
    WHERE bucket_key = p_key;

    RETURN QUERY SELECT
        TRUE,
        GREATEST(0, p_max_attempts - (v_row.attempts + 1)),
        GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.reset_at - v_now)))::INT);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_distributed_rate_limit(TEXT, INT, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_distributed_rate_limit(TEXT, INT, BIGINT) TO service_role;
