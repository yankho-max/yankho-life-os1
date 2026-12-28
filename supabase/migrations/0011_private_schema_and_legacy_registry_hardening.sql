-- Yankho Life OS — Migration 0011: Private Schema Privilege Hardening & Legacy Module Registry Least Privilege
-- Target Supabase project: zkqyiqnhigzpfaozygvj (eu-west-1)
-- Prerequisites: Migrations 0001–0010 applied.
--
-- Scope:
--   1. Harden private schema foundation functions (from 0001/0002):
--        - private.handle_new_user()
--        - private.is_workspace_member(uuid)
--        - private.is_workspace_admin(uuid)
--      Revoke unnecessary PUBLIC and anon EXECUTE privileges while preserving:
--        - authenticated schema USAGE on private (still required by dependent RLS policies)
--        - authenticated EXECUTE on private.is_workspace_member(uuid) and private.is_workspace_admin(uuid)
--        - existing auth.users signup trigger behavior (handle_new_user() restricted from public/anon/authenticated direct execution)
--   2. Harden legacy public.module_registry (13-entry legacy table, superseded by 15-module core.module_catalog):
--      Enforce least-privilege grants while preserving its authenticated read-only RLS policy.
--
-- NOTE: Prepared for review/controlled apply. Do NOT alter existing trigger definitions or RLS policy logic.

-- ── 1. Private schema & foundation helper function privilege hardening ──────────
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'private') then
    revoke all on schema private from public, anon;
    grant usage on schema private to authenticated, service_role;
  end if;

  if to_regprocedure('private.is_workspace_member(uuid)') is not null then
    revoke all on function private.is_workspace_member(uuid) from public, anon;
    grant execute on function private.is_workspace_member(uuid) to authenticated, service_role;
  end if;

  if to_regprocedure('private.is_workspace_admin(uuid)') is not null then
    revoke all on function private.is_workspace_admin(uuid) from public, anon;
    grant execute on function private.is_workspace_admin(uuid) to authenticated, service_role;
  end if;

  -- Trigger function on auth.users: disallow direct invocation by public, anon, and authenticated roles.
  -- Pre-flight verify SECURITY DEFINER so existing auth.users trigger behavior remains strictly guaranteed.
  if to_regprocedure('private.handle_new_user()') is not null then
    if not exists (
      select 1
      from pg_proc p
      where p.oid = to_regprocedure('private.handle_new_user()')
        and p.prosecdef = true
    ) then
      raise exception 'Migration 0011 aborted: private.handle_new_user() is not SECURITY DEFINER; inspect trigger privileges before revoking roles.';
    end if;
    revoke all on function private.handle_new_user() from public, anon, authenticated;
  end if;
end $$;

-- ── 2. Legacy public.module_registry least-privilege hardening ──────────────────
do $$
begin
  if to_regclass('public.module_registry') is not null then
    revoke all on table public.module_registry from public, anon;
    revoke insert, update, delete, truncate, references, trigger on table public.module_registry from authenticated;
    grant select on table public.module_registry to authenticated;
    grant select, insert, update, delete on table public.module_registry to service_role;

    alter table public.module_registry enable row level security;

    -- Preserve any existing authenticated read-only SELECT policy; only add one if none exists.
    if not exists (
      select 1
      from pg_policies
      where schemaname = 'public'
        and tablename = 'module_registry'
        and cmd = 'SELECT'
    ) then
      create policy legacy_module_registry_read_authenticated
        on public.module_registry
        for select
        to authenticated
        using (true);
    end if;
  end if;
end $$;
