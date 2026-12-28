-- Yankho Life OS — Migration 0011 Pre-Flight, Post-Application & Post-Rollback Verification Queries
-- Run PRE-FLIGHT checks BEFORE applying 0011, and run POST-APPLICATION (or POST-ROLLBACK) checks immediately afterward.
-- Note: PostgreSQL does NOT have a role named 'public'; PUBLIC ACL entries have grantee OID 0 in aclexplode().
-- Rollback restores equivalent effective privileges (verified via aclexplode + has_*_privilege), not raw NULL vs explicit ACL bytes.

-- 1. Inspect `private` schema owner, raw ACL (`nspacl`), PUBLIC (`grantee = 0`) USAGE via aclexplode,
--    and role-specific USAGE privileges for anon, authenticated, and service_role
select
  n.nspname as schema_name,
  pg_get_userbyid(n.nspowner) as owner_role,
  n.nspacl as current_schema_acl,
  exists (
    select 1
    from aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) as a
    where a.grantee = 0
      and a.privilege_type = 'USAGE'
  ) as public_private_usage,
  has_schema_privilege('anon', 'private', 'USAGE') as anon_private_usage,
  has_schema_privilege('authenticated', 'private', 'USAGE') as authenticated_private_usage,
  has_schema_privilege('service_role', 'private', 'USAGE') as service_role_private_usage
from pg_namespace n
where n.nspname = 'private';

-- 2. Inspect existing `private` schema function ownership, SECURITY DEFINER, search_path, raw ACL (`proacl`),
--    and exploded ACL entries (including grantee OID 0 for PUBLIC)
select
  n.nspname as schema_name,
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as args,
  pg_get_userbyid(p.proowner) as owner_role,
  p.prosecdef as is_security_definer,
  p.proconfig as function_config,
  p.proacl as current_acl
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'private'
  and p.proname in ('handle_new_user', 'is_workspace_member', 'is_workspace_admin')
order by p.proname;

select
  p.proname as function_name,
  a.grantee as grantee_oid,
  case when a.grantee = 0 then 'PUBLIC' else r.rolname end as grantee_name,
  a.privilege_type,
  a.is_grantable
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
left join pg_roles r on r.oid = a.grantee
where n.nspname = 'private'
  and p.proname in ('handle_new_user', 'is_workspace_member', 'is_workspace_admin')
order by p.proname, a.grantee, a.privilege_type;

-- 3. Verify auth.users signup trigger dependency on private.handle_new_user()
select
  t.tgname as trigger_name,
  t.tgrelid::regclass as target_table,
  t.tgenabled,
  pg_get_triggerdef(t.oid) as trigger_definition
from pg_trigger t
join pg_proc p on p.oid = t.tgfoid
join pg_namespace n on n.oid = p.pronamespace
where not t.tgisinternal
  and n.nspname = 'private'
  and p.proname = 'handle_new_user';

-- 4. Verify all RLS policies referencing private.is_workspace_member / private.is_workspace_admin
select
  schemaname,
  tablename,
  policyname,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where coalesce(qual, '') ilike '%private.%'
   or coalesce(with_check, '') ilike '%private.%'
order by schemaname, tablename, policyname;

-- 5. Function EXECUTE privilege assertions:
--    PUBLIC checked via aclexplode grantee = 0; roles checked via has_function_privilege(role, oid, 'EXECUTE').
--    Post-0011 expected: public/anon=false, authenticated=true on workspace helpers, authenticated=false on handle_new_user.
select
  exists (
    select 1
    from pg_proc p
    where p.oid = to_regprocedure('private.is_workspace_member(uuid)')
      and exists (
        select 1
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
        where a.grantee = 0
          and a.privilege_type = 'EXECUTE'
      )
  ) as public_exec_member,
  has_function_privilege('anon', to_regprocedure('private.is_workspace_member(uuid)'), 'EXECUTE') as anon_exec_member,
  has_function_privilege('authenticated', to_regprocedure('private.is_workspace_member(uuid)'), 'EXECUTE') as auth_exec_member,
  has_function_privilege('service_role', to_regprocedure('private.is_workspace_member(uuid)'), 'EXECUTE') as service_exec_member,
  exists (
    select 1
    from pg_proc p
    where p.oid = to_regprocedure('private.is_workspace_admin(uuid)')
      and exists (
        select 1
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
        where a.grantee = 0
          and a.privilege_type = 'EXECUTE'
      )
  ) as public_exec_admin,
  has_function_privilege('anon', to_regprocedure('private.is_workspace_admin(uuid)'), 'EXECUTE') as anon_exec_admin,
  has_function_privilege('authenticated', to_regprocedure('private.is_workspace_admin(uuid)'), 'EXECUTE') as auth_exec_admin,
  has_function_privilege('service_role', to_regprocedure('private.is_workspace_admin(uuid)'), 'EXECUTE') as service_exec_admin,
  exists (
    select 1
    from pg_proc p
    where p.oid = to_regprocedure('private.handle_new_user()')
      and exists (
        select 1
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
        where a.grantee = 0
          and a.privilege_type = 'EXECUTE'
      )
  ) as public_exec_signup_fn,
  has_function_privilege('anon', to_regprocedure('private.handle_new_user()'), 'EXECUTE') as anon_exec_signup_fn,
  has_function_privilege('authenticated', to_regprocedure('private.handle_new_user()'), 'EXECUTE') as auth_exec_signup_fn,
  has_function_privilege('service_role', to_regprocedure('private.handle_new_user()'), 'EXECUTE') as service_exec_signup_fn;

-- 6. Inspect legacy public.module_registry ACLs (`relacl` + exploded grantee OID 0 for PUBLIC),
--    role-specific privileges (anon, authenticated, service_role), RLS state, and policies
select
  n.nspname as schema_name,
  c.relname as table_name,
  pg_get_userbyid(c.relowner) as owner_role,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced,
  c.relacl as current_table_acl,
  exists (
    select 1
    from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as a
    where a.grantee = 0
      and a.privilege_type = 'SELECT'
  ) as public_select,
  has_table_privilege('anon', to_regclass('public.module_registry'), 'SELECT') as anon_select,
  has_table_privilege('anon', to_regclass('public.module_registry'), 'INSERT') as anon_insert,
  has_table_privilege('authenticated', to_regclass('public.module_registry'), 'SELECT') as auth_select,
  has_table_privilege('authenticated', to_regclass('public.module_registry'), 'INSERT') as auth_insert,
  has_table_privilege('service_role', to_regclass('public.module_registry'), 'SELECT') as service_select
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'module_registry';

select
  a.grantee as grantee_oid,
  case when a.grantee = 0 then 'PUBLIC' else r.rolname end as grantee_name,
  a.privilege_type,
  a.is_grantable
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as a
left join pg_roles r on r.oid = a.grantee
where n.nspname = 'public'
  and c.relname = 'module_registry'
order by a.grantee, a.privilege_type;

select
  grantee,
  privilege_type,
  is_grantable
from information_schema.table_privileges
where table_schema = 'public'
  and table_name = 'module_registry'
order by grantee, privilege_type;

select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename = 'module_registry'
order by policyname;
