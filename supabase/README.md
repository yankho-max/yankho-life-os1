# Supabase Migrations — Yankho Life OS

Target project:
- **Project**: `yankho-life-os`
- **Reference**: `zkqyiqnhigzpfaozygvj`
- **Region**: `eu-west-1`
- **URL**: `https://zkqyiqnhigzpfaozygvj.supabase.co`

## Live Migration State (`0001`–`0010` Applied · 44 Application Tables RLS-Enabled)
- `0001_life_os_core_foundation` *(applied — base tables and `private` schema foundation functions: `private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`, plus legacy 13-entry `public.module_registry`)*
- `0002_core_indexes_and_policy_hardening` *(applied)*
- `0003`–`0010` *(all applied live and verified across 44 RLS-enabled tables; `core.module_catalog` verified at 15 canonical modules)*

Confirmed live membership table name: `public.workspace_members` (NOT `public.workspace_memberships`).

## Applied Versioned Migrations (`0003`–`0010`)
1. **`0003_domain_schemas_and_tables.sql`** *(applied)*:
   - Custom domain schemas (`core`, `life`, `finance`, `academics`, `projects`, `wellness`, `knowledge`, `intelligence`, `automation`, `audit`), least-privilege schema grants, `workspace_name`, `life.relationships.circle` default `'friend'`, `default auth.uid()`, and 15-module `core.workspace_settings.enabled_modules` default.
2. **`0004_rls_and_security_functions.sql`** *(applied live as `0004_rls_and_security_functions_corrected`)*:
   - `core.is_workspace_member(uuid)` and `core.has_workspace_role(uuid, text[])` querying **`public.workspace_members`** with qualified `wm.*` / function parameter references and `v_*` PL/pgSQL locals.
3. **`0005_audit_and_intelligence.sql`** *(applied)*:
   - Append-only `audit.events` and `intelligence.execution_logs`, plus `intelligence.pending_confirmations`.
4. **`0006_module_registry_seed.sql`** *(applied)*:
   - Canonical **15-module catalogue** (`core.module_catalog` including `james` and `integrations`), superseding legacy 13-entry `public.module_registry`.
5. **`0007_james_core_and_executions.sql`** *(applied)*:
   - `james` schema (`identities`, `memories`, `agent_runs`, `decisions`) and execution-tracking columns on `intelligence.pending_confirmations`.
6. **`0008_integrations_and_context.sql`** *(applied)*:
   - `integrations` schema (`providers`, `connections`, `credential_vault`, `permission_grants`, `sync_cursors`, `sync_history`, `external_records`, `webhook_subscriptions`, `audit_events`, `oauth_states`).
7. **`0009_activity_capture_and_timers.sql`** *(applied)*:
   - `activity` schema (`records`, append-only `revisions`, `preferences`) with strict workspace membership + per-user ownership policies.
8. **`0010_service_role_credential_vault_access.sql`** *(applied)*:
   - Explicit `service_role` privileges on `integrations.credential_vault` and `integrations.oauth_states` with `public, anon, authenticated` revoked and default-deny RLS kept active.

## Prepared Corrective Migration (Pending Production Approval)
9. **`0011_private_schema_and_legacy_registry_hardening.sql`** *(prepared · NOT yet applied to production)*:
   - Revokes unnecessary `PUBLIC` and `anon` execution privileges on `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`, and `private.handle_new_user()`.
   - Preserves `authenticated` `USAGE` on schema `private` and explicit `authenticated` `EXECUTE` on `private.is_workspace_member(uuid)` and `private.is_workspace_admin(uuid)` so dependent RLS policies continue working unchanged.
   - Pre-flight verifies `private.handle_new_user()` has `p.prosecdef = true` before revoking direct `public`/`anon`/`authenticated` execution while preserving its existing `auth.users` trigger.
   - Enforces least-privilege `SELECT`-only grants for `authenticated` on legacy `public.module_registry` while preserving its authenticated read-only RLS policy.
   - Captures an idempotent pre-migration snapshot (`private._migration_0011_acl_snapshot`, RLS-enabled and restricted to `service_role`) before applying hardening changes (`raw_acl` and `acl_is_null` are recorded for audit inspection only).
   - Rollback SQL: `supabase/rollback/0011_private_schema_and_legacy_registry_hardening.rollback.sql` (uses supported DDL without modifying system catalogs directly to restore **equivalent effective privileges**—including `PUBLIC` OID `0` when `acl_is_null = true`—plus RLS enabled/forced flags and policies from `private._migration_0011_acl_snapshot`, aborting if the snapshot is absent; note that `REVOKE`/`GRANT` produces an explicit `aclitem[]` rather than resetting `NULL` ACLs or non-default grantors).
   - Pre-flight & post-application verification SQL: `supabase/verification/0011_private_schema_and_legacy_registry_verify.sql` (uses `aclexplode` with `grantee = 0` for `PUBLIC` alongside `anon`, `authenticated`, and `service_role` privilege checks).

## Live Integration Testing
Live tests remain **pending execution** until run against dedicated test accounts and a dedicated test workspace (`LIVE_SUPABASE_TEST=1`). See `docs/LIVE_TESTING.md` for the safe execution procedure.
