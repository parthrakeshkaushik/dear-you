-- ==============================================================================
-- DEAR YOU — MIGRATION: RLS HARDENING FOR PRIVILEGED TABLES & ROLE PROTECTION
-- ==============================================================================

-- 1. Ensure otp_verification_logs is locked behind RLS (service_role only)
ALTER TABLE public.otp_verification_logs ENABLE ROW LEVEL SECURITY;

-- 2. Restrict developer_audit_logs inserts strictly to active verified developers
-- (Backend routes using service_role bypass RLS; ordinary authenticated creators must not forge audit entries)
DROP POLICY IF EXISTS "Admins can insert audit logs" ON public.developer_audit_logs;
CREATE POLICY "Active developers can insert audit logs"
    ON public.developer_audit_logs FOR INSERT
    WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE id = auth.uid()
          AND role = 'developer'
          AND account_status = 'active'
    ));

-- 3. Require account_status = 'active' on developer moderation RLS policy over gifts
DROP POLICY IF EXISTS "Developers have full moderation access to all gifts" ON public.gifts;
CREATE POLICY "Developers have full moderation access to all gifts"
    ON public.gifts FOR ALL
    USING (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE id = auth.uid()
          AND role = 'developer'
          AND account_status = 'active'
    ));

-- 4. Revoke anonymous & ordinary authenticated direct grants on sensitive administrative/verification tables
REVOKE ALL ON TABLE public.otp_verification_logs FROM anon, authenticated;
REVOKE ALL ON TABLE public.developer_audit_logs FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.admin_users FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.policy_acceptances FROM anon, authenticated;
