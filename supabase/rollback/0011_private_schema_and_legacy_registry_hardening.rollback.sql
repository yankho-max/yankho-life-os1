-- Yankho Life OS — Migration 0011 Rollback SQL
-- Reverses privilege and policy adjustments made by 0011_private_schema_and_legacy_registry_hardening.sql.
-- Does NOT drop triggers, functions, tables, or pre-existing RLS policies.
--
-- IMPORTANT — PRE-FLIGHT VERIFICATION REQUIREMENT:
--   Before applying 0011 (or running this rollback), capture the live pre-migration ACLs using
--   `supabase/verification/0011_private_schema_and_legacy_registry_verify.sql`:
--     1. pg_namespace.nspacl for schema `private`
--     2. pg_proc.proacl for `private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`
--     3. pg_class.relacl, pg_class.relrowsecurity, and information_schema.table_privileges for `public.module_registry`
--   This script restores the Supabase default pre-0011 privileges matching what 0011 revokes.
--   Do NOT treat rollback as complete without comparing post-rollback pg_namespace.nspacl, pg_proc.proacl,
--   pg_class.relacl, and relrowsecurity against your captured pre-flight state.

do $$
begin
  -- 1. Restore schema `private` USAGE ACLs (adjust if pre-flight pg_namespace.nspacl restricted PUBLIC or anon).
  if exists (select 1 from pg_namespace where nspname = 'private') then
    grant usage on schema private to public, anon, authenticated, service_role;
  end if;

  -- 2. Restore EXECUTE on `private` schema functions to PostgreSQL/Supabase pre-0011 defaults
  --    (adjust if pre-flight pg_proc.proacl omitted PUBLIC or specific roles).
  if to_regprocedure('private.is_workspace_member(uuid)') is not null then
    grant execute on function private.is_workspace_member(uuid) to public, anon, authenticated, service_role;
  end if;

  if to_regprocedure('private.is_workspace_admin(uuid)') is not null then
    grant execute on function private.is_workspace_admin(uuid) to public, anon, authenticated, service_role;
  end if;

  if to_regprocedure('private.handle_new_user()') is not null then
    grant execute on function private.handle_new_user() to public, anon, authenticated, service_role;
  end if;

  -- 3. Restore Supabase default `public` table privileges on legacy `public.module_registry`
  --    (0011 revoked ALL from public/anon and INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER from authenticated).
  --    If pre-flight pg_class.relacl granted privileges to PUBLIC or narrower privileges to anon, match pre-flight ACLs.
  --    If pre-flight pg_class.relrowsecurity was false, also run:
  --      alter table public.module_registry disable row level security;
  if to_regclass('public.module_registry') is not null then
    grant all privileges on table public.module_registry to anon, authenticated, service_role;
    drop policy if exists legacy_module_registry_read_authenticated on public.module_registry;
  end if;
end $$;
