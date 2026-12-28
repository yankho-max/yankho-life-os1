-- Yankho Life OS — Migration 0011 Rollback SQL
-- Reverses privilege adjustments in 0011_private_schema_and_legacy_registry_hardening.sql
-- ONLY run if post-migration verification unexpectedly indicates an application regression.
-- Does NOT drop triggers, functions, RLS policies, or tables.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'private') then
    grant usage on schema private to anon, authenticated, service_role;
  end if;

  if to_regprocedure('private.is_workspace_member(uuid)') is not null then
    grant execute on function private.is_workspace_member(uuid) to public, anon, authenticated, service_role;
  end if;

  if to_regprocedure('private.is_workspace_admin(uuid)') is not null then
    grant execute on function private.is_workspace_admin(uuid) to public, anon, authenticated, service_role;
  end if;

  if to_regprocedure('private.handle_new_user()') is not null then
    grant execute on function private.handle_new_user() to public, anon, authenticated;
  end if;

  if to_regclass('public.module_registry') is not null then
    grant select on table public.module_registry to anon, authenticated;
    drop policy if exists legacy_module_registry_read_authenticated on public.module_registry;
  end if;
end $$;
