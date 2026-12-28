# Database Design — Yankho Life OS

Target Supabase project: `zkqyiqnhigzpfaozygvj` (`eu-west-1`).

## Preserved Base Migrations
- `0001_life_os_core_foundation`
- `0002_core_indexes_and_policy_hardening`

## Versioned Migrations (`0003`–`0010`)
- `0003_domain_schemas_and_tables.sql`:
  - Schemas: `core`, `life`, `finance`, `academics`, `projects`, `wellness`, `knowledge`, `intelligence`, `automation`, `audit`.
  - Money uses `bigint` minor units (`amount_minor`, `opening_balance_minor`, `budget_minor`, `limit_minor`) + `char(3)` ISO currency.
  - Composite workspace indexes, GIN tag index on `knowledge.notes`, `updated_at` triggers, and 15-module `core.workspace_settings.enabled_modules` default.
- `0004_rls_and_security_functions.sql` *(reconciled with live `0004_rls_and_security_functions_corrected`)*:
  - `core.is_workspace_member(uuid)` and `core.has_workspace_role(uuid, text[])` `SECURITY DEFINER` helpers with `set search_path = ''`, qualified `wm.*` columns, and disambiguated `v_*` locals querying `public.workspace_members`.
  - Row Level Security enabled on every new table; delete restricted to `owner`/`admin`.
- `0005_audit_and_intelligence.sql`:
  - `audit.events` table (append-only `SELECT`/`INSERT`) with triggers on `finance.transactions` and `core.workspace_settings`.
  - `intelligence.execution_logs` (append-only) and `intelligence.pending_confirmations`.
- `0006_module_registry_seed.sql`:
  - Idempotent seed of all **15 canonical modules** in `core.module_catalog` (`command-centre`, `goals`, `habits`, `academics`, `finance`, `projects`, `wellness`, `career`, `relationships`, `knowledge`, `experiences`, `analytics`, `james`, `integrations`, `administration`), without altering legacy `public.modules` rows if present.
- `0007_james_core_and_executions.sql`:
  - `james.identities`, `james.memories`, `james.agent_runs`, `james.decisions` with strict per-user RLS (`created_by = auth.uid()` / `user_id = auth.uid()`) and extended `intelligence.pending_confirmations` execution columns.
- `0008_integrations_and_context.sql`:
  - `integrations.providers`, `connections`, `credential_vault`, `permission_grants`, `sync_cursors`, `sync_history`, `external_records`, `webhook_subscriptions`, append-only `audit_events`, and persistent single-use `oauth_states`.
  - `integrations.credential_vault` and `integrations.oauth_states` have zero `public`/`anon`/`authenticated` grants and default-deny RLS.
- `0009_activity_capture_and_timers.sql`:
  - `activity.records`, append-only `activity.revisions`, and `activity.preferences` enforcing workspace membership AND personal ownership (`user_id = auth.uid()` / `edited_by = auth.uid()`).
- `0010_service_role_credential_vault_access.sql`:
  - Server-side hardening granting `USAGE ON SCHEMA integrations` and `SELECT, INSERT, UPDATE, DELETE` on `integrations.credential_vault` and `integrations.oauth_states` strictly to `service_role`, while keeping `public, anon, authenticated` revoked.

## Canonical Module Registry vs Legacy Tables
- **Canonical frontend + backend registry**: `src/lib/modules.ts` (`MODULE_REGISTRY`, 15 modules) and `core.module_catalog` (`0006_module_registry_seed.sql`), synchronized with `core.workspace_settings.enabled_modules`.
- **Legacy references**: `public.module_registry` does not exist in this repository (`0` references); `0006` preserves `public.modules` if present from `0001`/`0002` while treating `core.module_catalog` + `core.workspace_settings.enabled_modules` (normalized via `normalizeEnabledModules()`) as authoritative.

## Private Schema Security Audit
- Repository migrations `0003`–`0010` and application source files contain zero `private.*` objects or grants.
- Sensitive server-only tables live in `integrations.credential_vault` and `integrations.oauth_states` (revoked from `public, anon, authenticated`, RLS enabled with zero client policies, granted only to `service_role` in `0010`).
- Because `0001`/`0002` and live catalog state live outside this container, verify any pre-existing `private` schema objects directly in Supabase SQL Editor with:
  ```sql
  select nspname, nspacl
  from pg_namespace
  where nspname = 'private';

  select routine_schema, routine_name, grantee, privilege_type
  from information_schema.routine_privileges
  where routine_schema = 'private'
    and grantee in ('PUBLIC', 'anon', 'authenticated')
  order by routine_name, grantee;

  select table_schema, table_name, grantee, privilege_type
  from information_schema.table_privileges
  where table_schema = 'private'
    and grantee in ('PUBLIC', 'anon', 'authenticated')
  order by table_name, grantee;
  ```

See `supabase/README.md` for compatibility and schema-exposure details.
