-- Yankho Life OS — Migration 0011 Pre-Flight & Post-Application Verification Queries
-- Run PRE-FLIGHT checks before applying 0011, and POST-APPLICATION checks immediately after applying 0011.

-- 1. Inspect existing private schema ownership, SECURITY DEFINER, search_path, and current ACLs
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

-- 2. Verify auth.users signup trigger dependency on private.handle_new_user()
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

-- 3. Verify all RLS policies referencing private.is_workspace_member / private.is_workspace_admin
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

-- 4. Post-application role privilege assertions (expected: anon=false, authenticated=true on workspace helpers, authenticated=false on handle_new_user)
select
  has_schema_privilege('anon', 'private', 'USAGE') as anon_private_usage,
  has_schema_privilege('authenticated', 'private', 'USAGE') as authenticated_private_usage,
  has_function_privilege('anon', 'private.is_workspace_member(uuid)', 'EXECUTE') as anon_exec_member,
  has_function_privilege('authenticated', 'private.is_workspace_member(uuid)', 'EXECUTE') as auth_exec_member,
  has_function_privilege('anon', 'private.is_workspace_admin(uuid)', 'EXECUTE') as anon_exec_admin,
  has_function_privilege('authenticated', 'private.is_workspace_admin(uuid)', 'EXECUTE') as auth_exec_admin,
  has_function_privilege('anon', 'private.handle_new_user()', 'EXECUTE') as anon_exec_signup_fn,
  has_function_privilege('authenticated', 'private.handle_new_user()', 'EXECUTE') as auth_exec_signup_fn;

-- 5. Verify legacy public.module_registry grants & RLS policies (should be SELECT-only for authenticated, zero anon/public access)
select
  grantee,
  privilege_type
from information_schema.table_privileges
where table_schema = 'public'
  and table_name = 'module_registry'
order by grantee, privilege_type;

select
  schemaname,
  tablename,
  policyname,
  roles,
  cmd
from pg_policies
where schemaname = 'public'
  and tablename = 'module_registry'
order by policyname;
