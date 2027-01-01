-- OPTIONAL / UNAPPLIED PROPOSAL — DO NOT AUTO-APPLY WITHOUT REVIEW
-- Target: Persist Web Push subscriptions & distributed Cloud Run rate-limit buckets in Supabase.

BEGIN;

CREATE TABLE IF NOT EXISTS core.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, endpoint)
);

ALTER TABLE core.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_own_rw ON core.push_subscriptions;
CREATE POLICY push_subscriptions_own_rw ON core.push_subscriptions
  FOR ALL TO authenticated
  USING (
    user_id = auth.uid()
    AND private.is_workspace_member(workspace_id)
  )
  WITH CHECK (
    user_id = auth.uid()
    AND private.is_workspace_member(workspace_id)
  );

REVOKE ALL ON core.push_subscriptions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.push_subscriptions TO authenticated;
GRANT ALL ON core.push_subscriptions TO service_role;

COMMIT;
