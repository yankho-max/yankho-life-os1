-- Yankho Life OS — Migration 0011 Snapshot Rollback SQL
-- Restores equivalent effective privileges (including PUBLIC OID 0 via aclexplode + acldefault),
-- RLS enabled/forced flags, and policies from `private._migration_0011_acl_snapshot`
-- created by `0011_private_schema_and_legacy_registry_hardening.sql`.
--
-- SCOPE & LIMITATIONS:
--   - Uses ONLY supported PostgreSQL DDL (REVOKE / GRANT / ALTER TABLE / DROP|CREATE POLICY).
--     Does NOT modify PostgreSQL system catalogs (pg_proc, pg_namespace, pg_class) directly.
--   - Restores equivalent effective permissions per grantee/privilege, NOT identical raw catalog
--     representation: if an object originally had a NULL ACL (e.g. private.handle_new_user()
--     defaulting to PUBLIC EXECUTE) or non-default grantors, REVOKE/GRANT produces an explicit
--     aclitem[] with equivalent effective privileges under the executing grantor rather than
--     resetting raw_acl back to NULL. `raw_acl` and `acl_is_null` in the snapshot are preserved
--     for audit/inspection only.
--   - Does NOT use broad static GRANT substitutes; aborts immediately if the snapshot is missing
--     or empty.
--   - Drops only the policy created by 0011 (if any), restores pre-existing policies if missing,
--     and restores exact relrowsecurity / relforcerowsecurity flags on `public.module_registry`.

do $$
declare
  v_snap record;
  v_entry jsonb;
  v_grantee_oid bigint;
  v_grantee_name text;
  v_priv text;
  v_grantable boolean;
  v_recipient text;
  v_grant_opt text;
  v_role text;
  v_pol jsonb;
  v_pol_roles text;
  v_pol_sql text;
begin
  if to_regclass('private._migration_0011_acl_snapshot') is null then
    raise exception 'Migration 0011 rollback aborted: private._migration_0011_acl_snapshot does not exist. Cannot restore equivalent effective pre-migration privileges without the pre-migration snapshot.';
  end if;

  if not exists (select 1 from private._migration_0011_acl_snapshot) then
    raise exception 'Migration 0011 rollback aborted: private._migration_0011_acl_snapshot is empty. Cannot restore equivalent effective pre-migration privileges.';
  end if;

  -- 1. Restore schema:private equivalent effective ACL privileges
  select * into v_snap
  from private._migration_0011_acl_snapshot
  where object_key = 'schema:private';

  if found and exists (select 1 from pg_namespace where nspname = 'private') then
    revoke all on schema private from public;
    for v_role in
      select distinct r.rolname
      from pg_namespace n
      cross join lateral aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) as a
      join pg_roles r on r.oid = a.grantee
      where n.nspname = 'private'
        and a.grantee <> n.nspowner
        and a.grantee <> 0
    loop
      execute format('revoke all on schema private from %I', v_role);
    end loop;

    for v_entry in select e.val from jsonb_array_elements(v_snap.acl_entries) as e(val) loop
      v_grantee_oid := (v_entry->>'grantee_oid')::bigint;
      v_grantee_name := v_entry->>'grantee_name';
      v_priv := upper(v_entry->>'privilege_type');
      v_grantable := coalesce((v_entry->>'is_grantable')::boolean, false);

      if v_priv not in ('USAGE', 'CREATE') then
        raise exception 'Unexpected schema privilege in snapshot: %', v_priv;
      end if;

      v_recipient := case when v_grantee_oid = 0 then 'public' else format('%I', v_grantee_name) end;
      v_grant_opt := case when v_grantable then ' with grant option' else '' end;
      execute format('grant %s on schema private to %s%s', v_priv, v_recipient, v_grant_opt);
    end loop;
  end if;

  -- 2. Restore private function EXECUTE equivalent effective privileges from snapshot
  for v_snap in
    select *
    from private._migration_0011_acl_snapshot
    where object_kind = 'function'
    order by object_key
  loop
    if to_regprocedure(v_snap.object_identity) is null then
      continue;
    end if;

    execute format('revoke all on function %s from public', v_snap.object_identity);
    for v_role in
      select distinct r.rolname
      from pg_proc p
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
      join pg_roles r on r.oid = a.grantee
      where p.oid = to_regprocedure(v_snap.object_identity)
        and a.grantee <> p.proowner
        and a.grantee <> 0
    loop
      execute format('revoke all on function %s from %I', v_snap.object_identity, v_role);
    end loop;

    for v_entry in select e.val from jsonb_array_elements(v_snap.acl_entries) as e(val) loop
      v_grantee_oid := (v_entry->>'grantee_oid')::bigint;
      v_grantee_name := v_entry->>'grantee_name';
      v_priv := upper(v_entry->>'privilege_type');
      v_grantable := coalesce((v_entry->>'is_grantable')::boolean, false);

      if v_priv <> 'EXECUTE' then
        raise exception 'Unexpected function privilege in snapshot: %', v_priv;
      end if;

      v_recipient := case when v_grantee_oid = 0 then 'public' else format('%I', v_grantee_name) end;
      v_grant_opt := case when v_grantable then ' with grant option' else '' end;
      execute format('grant %s on function %s to %s%s', v_priv, v_snap.object_identity, v_recipient, v_grant_opt);
    end loop;
  end loop;

  -- 3. Restore public.module_registry equivalent effective privileges, policies, and RLS state
  select * into v_snap
  from private._migration_0011_acl_snapshot
  where object_key = 'table:public.module_registry';

  if found and to_regclass('public.module_registry') is not null then
    revoke all on table public.module_registry from public;
    for v_role in
      select distinct r.rolname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as a
      join pg_roles r on r.oid = a.grantee
      where n.nspname = 'public'
        and c.relname = 'module_registry'
        and a.grantee <> c.relowner
        and a.grantee <> 0
    loop
      execute format('revoke all on table public.module_registry from %I', v_role);
    end loop;

    for v_entry in select e.val from jsonb_array_elements(v_snap.acl_entries) as e(val) loop
      v_grantee_oid := (v_entry->>'grantee_oid')::bigint;
      v_grantee_name := v_entry->>'grantee_name';
      v_priv := upper(v_entry->>'privilege_type');
      v_grantable := coalesce((v_entry->>'is_grantable')::boolean, false);

      if v_priv not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER') then
        raise exception 'Unexpected table privilege in snapshot: %', v_priv;
      end if;

      v_recipient := case when v_grantee_oid = 0 then 'public' else format('%I', v_grantee_name) end;
      v_grant_opt := case when v_grantable then ' with grant option' else '' end;
      execute format('grant %s on table public.module_registry to %s%s', v_priv, v_recipient, v_grant_opt);
    end loop;

    -- Drop ONLY the policy added by migration 0011 (never drop pre-existing policies)
    if v_snap.created_policy_name is not null then
      execute format('drop policy if exists %I on public.module_registry', v_snap.created_policy_name);
    end if;

    -- Restore any pre-existing policies if they are no longer present
    for v_pol in select p.val from jsonb_array_elements(v_snap.policies) as p(val) loop
      if not exists (
        select 1
        from pg_policies pol
        where pol.schemaname = 'public'
          and pol.tablename = 'module_registry'
          and pol.policyname = (v_pol->>'policyname')
      ) then
        select string_agg(
          case when lower(r.role_name) = 'public' then 'public' else format('%I', r.role_name) end,
          ', '
        )
        into v_pol_roles
        from jsonb_array_elements_text(v_pol->'roles') as r(role_name);

        v_pol_sql := format(
          'create policy %I on public.module_registry as %s for %s to %s',
          v_pol->>'policyname',
          coalesce(v_pol->>'permissive', 'PERMISSIVE'),
          coalesce(v_pol->>'cmd', 'ALL'),
          coalesce(v_pol_roles, 'public')
        );
        if (v_pol->>'qual') is not null then
          v_pol_sql := v_pol_sql || format(' using (%s)', v_pol->>'qual');
        end if;
        if (v_pol->>'with_check') is not null then
          v_pol_sql := v_pol_sql || format(' with check (%s)', v_pol->>'with_check');
        end if;
        execute v_pol_sql;
      end if;
    end loop;

    -- Restore exact RLS flags (enabled/disabled & forced/unforced)
    if coalesce(v_snap.rls_enabled, false) then
      alter table public.module_registry enable row level security;
    else
      alter table public.module_registry disable row level security;
    end if;

    if coalesce(v_snap.rls_forced, false) then
      alter table public.module_registry force row level security;
    else
      alter table public.module_registry no force row level security;
    end if;
  end if;

  -- Remove snapshot table after exact rollback succeeds
  drop table if exists private._migration_0011_acl_snapshot;
end $$;
