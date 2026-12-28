# Database Design — Yankho Life OS

Target Supabase project: `zkqyiqnhigzpfaozygvj` (`eu-west-1`).

## Applied Base & Application Migrations (`0001`–`0010` Applied Live)
All 10 migrations (`0001`–`0010`) are applied on the live database, and all 44 application tables have Row Level Security (`RLS`) enabled:
- `0001_life_os_core_foundation` *(applied — base tables and `private` schema foundation)*
- `0002_core_indexes_and_policy_hardening` *(applied)*
- `0003_domain_schemas_and_tables.sql` *(applied)*:
  - Schemas: `core`, `life`, `finance`, `academics`, `projects`, `wellness`, `knowledge`, `intelligence`, `automation`, `audit`.
  - Money uses `bigint` minor units (`amount_minor`, `opening_balance_minor`, `budget_minor`, `limit_minor`) + `char(3)` ISO currency.
  - Composite workspace indexes, GIN tag index on `knowledge.notes`, `updated_at` triggers, and 15-module `core.workspace_settings.enabled_modules` default.
- `0004_rls_and_security_functions.sql` *(applied live as `0004_rls_and_security_functions_corrected`)*:
  - `core.is_workspace_member(uuid)` and `core.has_workspace_role(uuid, text[])` `SECURITY DEFINER` helpers with locked `search_path`, qualified `wm.*` columns, and disambiguated `v_*` locals querying `public.workspace_members`.
  - Row Level Security enabled on every new table; delete restricted to `owner`/`admin`.
- `0005_audit_and_intelligence.sql` *(applied)*:
  - `audit.events` table (append-only `SELECT`/`INSERT`) with triggers on `finance.transactions` and `core.workspace_settings`.
  - `intelligence.execution_logs` (append-only) and `intelligence.pending_confirmations`.
- `0006_module_registry_seed.sql` *(applied)*:
  - Idempotent seed of all **15 canonical modules** in `core.module_catalog` (`command-centre`, `goals`, `habits`, `academics`, `finance`, `projects`, `wellness`, `career`, `relationships`, `knowledge`, `experiences`, `analytics`, `james`, `integrations`, `administration`).
- `0007_james_core_and_executions.sql` *(applied)*:
  - `james.identities`, `james.memories`, `james.agent_runs`, `james.decisions` with strict per-user RLS (`created_by = auth.uid()` / `user_id = auth.uid()`) and extended `intelligence.pending_confirmations` execution columns.
- `0008_integrations_and_context.sql` *(applied)*:
  - `integrations.providers`, `connections`, `credential_vault`, `permission_grants`, `sync_cursors`, `sync_history`, `external_records`, `webhook_subscriptions`, append-only `audit_events`, and persistent single-use `oauth_states`.
  - `integrations.credential_vault` and `integrations.oauth_states` have zero `public`/`anon`/`authenticated` grants and default-deny RLS.
- `0009_activity_capture_and_timers.sql` *(applied)*:
  - `activity.records`, append-only `activity.revisions`, and `activity.preferences` enforcing workspace membership AND personal ownership (`user_id = auth.uid()` / `edited_by = auth.uid()`).
- `0010_service_role_credential_vault_access.sql` *(applied)*:
  - Server-side hardening granting `USAGE ON SCHEMA integrations` and `SELECT, INSERT, UPDATE, DELETE` on `integrations.credential_vault` and `integrations.oauth_states` strictly to `service_role`, while keeping `public, anon, authenticated` revoked.

## Prepared Corrective Migration (Pending Production Approval)
- `0011_private_schema_and_legacy_registry_hardening.sql` *(prepared · NOT yet applied to production)*:
  - Hardens the earlier database foundation functions inside the `private` schema (`private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`) by revoking unnecessary `PUBLIC` and `anon` `EXECUTE` privileges while preserving `authenticated` schema `USAGE` and `EXECUTE` on the two workspace helper functions (required by dependent RLS policies) and verifying `private.handle_new_user()` is `SECURITY DEFINER` (`p.prosecdef = true`) before restricting it from direct `PUBLIC`/`anon`/`authenticated` execution without modifying existing `auth.users` triggers.
  - Applies least-privilege read-only grants (`SELECT` only for `authenticated`, `ALL` revoked from `public, anon`) to legacy `public.module_registry` while preserving its authenticated read-only RLS policy.
  - Captures an idempotent pre-migration snapshot (`private._migration_0011_acl_snapshot`, RLS-enabled and restricted to `service_role`) before modifying grants or policies. Using supported DDL (never touching PostgreSQL system catalogs directly), `supabase/rollback/0011_private_schema_and_legacy_registry_hardening.rollback.sql` restores **equivalent effective privileges** (including `PUBLIC` OID `0` for `NULL` function ACLs via `acldefault`), RLS enabled/forced flags, and policies (`raw_acl`/`acl_is_null` are retained in the snapshot for audit only; `REVOKE`/`GRANT` produces explicit `aclitem[]` entries with equivalent effective permissions rather than identical raw `NULL`/grantor catalog bytes). Pre-flight & post-apply checks live in `supabase/verification/0011_private_schema_and_legacy_registry_verify.sql`.


## Canonical Module Registry vs Legacy Tables
- **Canonical 15-module catalogue**: `core.module_catalog` (`0006_module_registry_seed.sql`) and `src/lib/modules.ts` (`MODULE_REGISTRY`, 15 modules), synchronized with `core.workspace_settings.enabled_modules` via `normalizeEnabledModules()`.
- **Legacy registry**: `public.module_registry` is a legacy 13-entry table from the earlier foundation migration, not the current application registry. Frontend navigation and sync read/normalize against the 15-module canonical catalogue (`core.module_catalog` / `core.workspace_settings`).

See `supabase/README.md` for compatibility and schema-exposure details, and `docs/LIVE_TESTING.md` for the live integration test procedure.
