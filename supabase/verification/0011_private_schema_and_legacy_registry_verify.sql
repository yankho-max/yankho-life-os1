-- Yankho Life OS — Migration 0011 Pre-Flight & Post-Application Verification Queries
-- Run PRE-FLIGHT checks BEFORE applying 0011 (record nspacl, proacl, relacl, relrowsecurity for exact rollback verification),
-- and run POST-APPLICATION (or POST-ROLLBACK) checks immediately afterward.

-- 1. Inspect `private` schema owner and raw ACL (`nspacl`) plus role USAGE privileges
select
  n.nspname as schema_name,
  pg_get_userbyid(n.nspowner) as owner_role,
  n.nspacl as current_schema_acl,
  has_schema_privilege('public', 'private', 'USAGE') as public_private_usage,
  has_schema_privilege('anon', 'private', 'USAGE') as anon_private_usage,
  has_schema_privilege('authenticated', 'private', 'USAGE') as authenticated_private_usage,
  has_schema_privilege('service_role', 'private', 'USAGE') as service_role_private_usage
from pg_namespace n
where n.nspname = 'private';

-- 2. Inspect existing `private` schema function ownership, SECURITY DEFINER, search_path, and raw ACL (`proacl`)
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

-- 5. Role privilege assertions (post-0011 expected: public/anon=false, authenticated=true on workspace helpers, authenticated=false on handle_new_user)
select
  has_function_privilege('public', 'private.is_workspace_member(uuid)', 'EXECUTE') as public_exec_member,
  has_function_privilege('anon', 'private.is_workspace_member(uuid)', 'EXECUTE') as anon_exec_member,
  has_function_privilege('authenticated', 'private.is_workspace_member(uuid)', 'EXECUTE') as auth_exec_member,
  has_function_privilege('service_role', 'private.is_workspace_member(uuid)', 'EXECUTE') as service_exec_member,
  has_function_privilege('public', 'private.is_workspace_admin(uuid)', 'EXECUTE') as public_exec_admin,
  has_function_privilege('anon', 'private.is_workspace_admin(uuid)', 'EXECUTE') as anon_exec_admin,
  has_function_privilege('authenticated', 'private.is_workspace_admin(uuid)', 'EXECUTE') as auth_exec_admin,
  has_function_privilege('service_role', 'private.is_workspace_admin(uuid)', 'EXECUTE') as service_exec_admin,
  has_function_privilege('public', 'private.handle_new_user()', 'EXECUTE') as public_exec_signup_fn,
  has_function_privilege('anon', 'private.handle_new_user()', 'EXECUTE') as anon_exec_signup_fn,
  has_function_privilege('authenticated', 'private.handle_new_user()', 'EXECUTE') as auth_exec_signup_fn,
  has_function_privilege('service_role', 'private.handle_new_user()', 'EXECUTE') as service_exec_signup_fn;

-- 6. Capture legacy public.module_registry raw ACL (`relacl`), RLS state (`relrowsecurity`), grants, and policies
select
  n.nspname as schema_name,
  c.relname as table_name,
  pg_get_userbyid(c.relowner) as owner_role,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced,
  c.relacl as current_table_acl
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'module_registry';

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
  roles,
  cmd
from pg_policies
where schemaname = 'public'
  and tablename = 'module_registry'
order by policyname;
