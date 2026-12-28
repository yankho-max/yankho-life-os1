-- Yankho Life OS — Migration 0011: Private Schema Privilege Hardening & Legacy Module Registry Least Privilege
-- Target Supabase project: zkqyiqnhigzpfaozygvj (eu-west-1)
-- Prerequisites: Migrations 0001–0010 applied.
--
-- Scope:
--   0. Capture an idempotent pre-migration snapshot (effective ACL entries via aclexplode + acldefault
--      including PUBLIC OID 0, audit-only raw_acl/acl_is_null metadata, RLS enabled/forced state,
--      and existing policies) into private._migration_0011_acl_snapshot so rollback can restore
--      equivalent effective privileges, RLS state, and policies via supported DDL without
--      modifying PostgreSQL system catalogs directly.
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

-- ── 0. Pre-migration effective ACL / RLS / policy snapshot (idempotent: never overwrites original baseline) ──
do $$
declare
  v_fn text;
  v_fn_oid oid;
begin
  if exists (select 1 from pg_namespace where nspname = 'private') then
    create table if not exists private._migration_0011_acl_snapshot (
      object_key text primary key,
      object_kind text not null check (object_kind in ('schema', 'function', 'table')),
      object_identity text not null,
      owner_name text,
      acl_is_null boolean not null default false,
      raw_acl text[],
      acl_entries jsonb not null default '[]'::jsonb,
      rls_enabled boolean,
      rls_forced boolean,
      policies jsonb not null default '[]'::jsonb,
      created_policy_name text,
      captured_at timestamptz not null default timezone('utc', now())
    );

    revoke all on table private._migration_0011_acl_snapshot from public, anon, authenticated;
    grant select, insert, update, delete on table private._migration_0011_acl_snapshot to service_role;
    alter table private._migration_0011_acl_snapshot enable row level security;

    -- Snapshot schema:private
    insert into private._migration_0011_acl_snapshot (
      object_key, object_kind, object_identity, owner_name, acl_is_null, raw_acl, acl_entries
    )
    select
      'schema:private',
      'schema',
      'private',
      pg_get_userbyid(n.nspowner),
      (n.nspacl is null),
      n.nspacl::text[],
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'grantee_oid', a.grantee,
            'grantee_name', case when a.grantee = 0 then 'PUBLIC' else r.rolname end,
            'privilege_type', a.privilege_type,
            'is_grantable', a.is_grantable
          )
          order by a.grantee, a.privilege_type
        )
        from aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) as a
        left join pg_roles r on r.oid = a.grantee
        where a.grantee <> n.nspowner
      ), '[]'::jsonb)
    from pg_namespace n
    where n.nspname = 'private'
    on conflict (object_key) do nothing;

    -- Snapshot private functions
    foreach v_fn in array array[
      'private.is_workspace_member(uuid)',
      'private.is_workspace_admin(uuid)',
      'private.handle_new_user()'
    ] loop
      v_fn_oid := to_regprocedure(v_fn);
      if v_fn_oid is not null then
        insert into private._migration_0011_acl_snapshot (
          object_key, object_kind, object_identity, owner_name, acl_is_null, raw_acl, acl_entries
        )
        select
          'function:' || v_fn,
          'function',
          v_fn,
          pg_get_userbyid(p.proowner),
          (p.proacl is null),
          p.proacl::text[],
          coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'grantee_oid', a.grantee,
                'grantee_name', case when a.grantee = 0 then 'PUBLIC' else r.rolname end,
                'privilege_type', a.privilege_type,
                'is_grantable', a.is_grantable
              )
              order by a.grantee, a.privilege_type
            )
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
            left join pg_roles r on r.oid = a.grantee
            where a.grantee <> p.proowner
          ), '[]'::jsonb)
        from pg_proc p
        where p.oid = v_fn_oid
        on conflict (object_key) do nothing;
      end if;
    end loop;

    -- Snapshot public.module_registry ACLs, RLS flags, and pre-existing policies
    if to_regclass('public.module_registry') is not null then
      insert into private._migration_0011_acl_snapshot (
        object_key, object_kind, object_identity, owner_name, acl_is_null, raw_acl, acl_entries,
        rls_enabled, rls_forced, policies
      )
      select
        'table:public.module_registry',
        'table',
        'public.module_registry',
        pg_get_userbyid(c.relowner),
        (c.relacl is null),
        c.relacl::text[],
        coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'grantee_oid', a.grantee,
              'grantee_name', case when a.grantee = 0 then 'PUBLIC' else r.rolname end,
              'privilege_type', a.privilege_type,
              'is_grantable', a.is_grantable
            )
            order by a.grantee, a.privilege_type
          )
          from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as a
          left join pg_roles r on r.oid = a.grantee
          where a.grantee <> c.relowner
        ), '[]'::jsonb),
        c.relrowsecurity,
        c.relforcerowsecurity,
        coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'policyname', pol.policyname,
              'permissive', pol.permissive,
              'roles', pol.roles,
              'cmd', pol.cmd,
              'qual', pol.qual,
              'with_check', pol.with_check
            )
            order by pol.policyname
          )
          from pg_policies pol
          where pol.schemaname = 'public'
            and pol.tablename = 'module_registry'
        ), '[]'::jsonb)
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = 'module_registry'
      on conflict (object_key) do nothing;
    end if;
  end if;
end $$;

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

      if to_regclass('private._migration_0011_acl_snapshot') is not null then
        update private._migration_0011_acl_snapshot
        set created_policy_name = 'legacy_module_registry_read_authenticated'
        where object_key = 'table:public.module_registry'
          and created_policy_name is null;
      end if;
    end if;
  end if;
end $$;
