# Supabase Migrations — Yankho Life OS

Target project:
- **Project**: `yankho-life-os`
- **Reference**: `zkqyiqnhigzpfaozygvj`
- **Region**: `eu-west-1`
- **URL**: `https://zkqyiqnhigzpfaozygvj.supabase.co`

## Existing Applied Migrations
- `0001_life_os_core_foundation`
- `0002_core_indexes_and_policy_hardening`

Confirmed live table name: `public.workspace_members` (NOT `public.workspace_memberships`).

## Audit Notes on Migrations `0003`–`0006`
Fixed during the audit before applying to live:
1. **`0003_domain_schemas_and_tables.sql`**:
   - Added pre-flight check asserting `public.workspaces` exists.
   - Added explicit `REVOKE ALL ... FROM public, anon` and `GRANT USAGE ... TO authenticated` on all custom schemas.
   - Added `workspace_name` column to `core.workspace_settings`.
   - Fixed `life.relationships.circle` default from invalid `'personal'` to `'friend'` (matching its `CHECK` constraint).
   - Added `default auth.uid()` on `created_by` columns.
   - Included `'james'` and `'integrations'` in default `core.workspace_settings.enabled_modules` (15 modules).
2. **`0004_rls_and_security_functions.sql`** *(reconciled with live `0004_rls_and_security_functions_corrected`)*:
   - Fixed `core.is_workspace_member(uuid)` and `core.has_workspace_role(uuid, text[])` to query **`public.workspace_members`**.
   - Qualified column (`wm.*`) and parameter (`is_workspace_member.*` / `has_workspace_role.*`) references without renaming input parameters.
   - Prefixed PL/pgSQL local variables (`v_missing_cols`, `v_schema_name`, `v_table_name`, `v_has_created_by`) to eliminate the `information_schema.columns.table_name` ambiguity error.
   - Added pre-flight assertions checking `public.workspace_members` has `workspace_id`, `user_id`, and `role`.
   - Cast `wm.role::text = any (has_workspace_role.allowed_roles)` to work safely whether `role` is text or enum.
   - Separated workspace-shared configuration (`core.workspace_settings`: members read, `owner`/`admin` write) from per-user records (`core.idempotency_keys` and all personal domain tables: `created_by = auth.uid()` on all permitted verbs).
   - Added explicit least-privilege table grants (`select, insert` only on `core.idempotency_keys`).
3. **`0005_audit_and_intelligence.sql`**:
   - Fixed `audit.record_change()` to extract `id` via `to_jsonb()` so updating `core.workspace_settings` (keyed by `workspace_id`) does not error.
   - Restricted `audit.events` and `intelligence.execution_logs` to append-only (`select, insert`), scoped `intelligence.execution_logs` `SELECT` to `user_id = auth.uid()`, and blocked spoofed `actor_user_id` inserts on `audit.events`.
   - Enforced `status = 'pending'` on insert and valid transitions (`approved`, `rejected`, `expired`) on update for `intelligence.pending_confirmations`.
4. **`0006_module_registry_seed.sql`**:
   - Added explicit `GRANT USAGE ON SCHEMA core` and read-only `GRANT SELECT` on `core.module_catalog`.
   - Seeded all **15** modules (`james`, `integrations`, plus the original 13) matching `ALL_MODULE_SLUGS`.

## Reconciled Live `public.*` Contract (`0001` / `0002`)
`src/lib/supabaseSync.ts` matches the verified live columns without altering existing tables:

| Table | `deleted_at` | `updated_at` | Actor column | Mapped app fields |
| --- | --- | --- | --- | --- |
| `public.tasks` | No (hard delete) | Yes | `created_by` | `notes -> description`, `priority` maps `critical <-> urgent`, `dueDate -> due_at` (`timestamptz`), `completedAt -> completed_at`, `category`/`isDailyPriority` in `metadata`, `source` defaults `'app'`, `assigned_to` preserved if set |
| `public.daily_plans` | No (hard delete) | Yes | `created_by` | `planDate -> plan_date`, `focusTheme -> theme`, `topPriorities -> priorities`, `reflection`, `schedule` & `energy_level` preserved if set; natural key `(workspace_id, plan_date)` matched before insert |
| `public.goals` | No (hard delete) | Yes | `created_by` | `status` maps `archived <-> abandoned` (`draft -> paused` preserving `metadata.remoteStatus`), `progressPercent -> current_value / target_value` (`unit`), plus `metadata.progressPercent`, `start_date` preserved if set |
| `public.habits` | No (hard delete) | Yes | `created_by` | `targetPerWeek -> target_per_period`, `category` in `metadata`, `description`/`start_date`/`end_date` preserved if set |
| `public.habit_entries` | No (hard delete) | No | `recorded_by` | `habitId -> habit_id`, `completedOn -> entry_date`, `completedCount -> completed_count`, `note` preserved if set; natural key `(habit_id, entry_date)` matched before insert |

Custom-schema tables (`0003`–`0005`):
- Tables with `deleted_at` (soft delete): `academics.courses`, `academics.assessments`, `finance.transactions`, `projects.items`, `knowledge.notes`.
- Append-only (`SELECT` + `INSERT` only, `isAppendOnly: true`): `intelligence.execution_logs`, `core.idempotency_keys`, `audit.events`.

5. **`0007_james_core_and_executions.sql`** *(pending live apply)*:
   - Creates `james` schema (`identities`, `memories`, `agent_runs`, `decisions`) with RLS enabled on every table: `identities` readable by members / writable by `owner`/`admin`; `memories`, `agent_runs`, and `decisions` strictly owner-only (`created_by = auth.uid()` / `user_id = auth.uid()`).
   - Extends `intelligence.pending_confirmations` with execution tracking columns (`agent_run_id`, `arguments_hash`, `signature_mac`, `required_roles`, `expires_at`, `execution_status`, `execution_result`, `execution_error`, `executed_at`) and locks `authenticated` `UPDATE` to `(status, resolved_at)` only.
6. **`0008_integrations_and_context.sql`** *(pending live apply)*:
   - Creates `integrations` schema (`providers` seeded with 6 providers, `connections`, `credential_vault`, `permission_grants`, `sync_cursors`, `sync_history`, `external_records`, `webhook_subscriptions`, append-only `audit_events`, and persistent single-use `oauth_states`) with RLS enabled on every table.
   - `integrations.credential_vault` and `integrations.oauth_states` have **zero `public`/`anon`/`authenticated` grants** (strictly server-side `service_role` only).
   - `connections`, `permission_grants`, `sync_cursors`, `sync_history`, `external_records`, and `webhook_subscriptions` `SELECT` policies restrict access to `owner`/`admin` or the user recorded in `connected_by`, and `audit_events` `INSERT` checks `actor_user_id`.
7. **`0009_activity_capture_and_timers.sql`** *(hardened · pending live apply)*:
   - Creates `activity` schema (`records`, append-only `revisions`, `preferences`) with pre-flight dependency checks (`public.workspaces`, `auth.users`, `core.is_workspace_member(uuid)`, `core.set_updated_at()`).
   - Enforces **strict per-user ownership on all verbs** (workspace membership alone never grants access to another member's personal sleep/focus/wellbeing records):
     - `activity.records` (`SELECT`/`INSERT`/`UPDATE`/`DELETE`): `core.is_workspace_member(workspace_id) and user_id = auth.uid()`
     - `activity.revisions` (append-only `SELECT`/`INSERT`): `core.is_workspace_member(workspace_id) and edited_by = auth.uid()`, plus `INSERT` checks parent `activity.records` row belongs to `auth.uid()` in the same workspace
     - `activity.preferences` (`SELECT`/`INSERT`/`UPDATE`/`DELETE`): `core.is_workspace_member(workspace_id) and user_id = auth.uid()`
   - Adds partial and composite B-tree indexes for paginated timelines, activity-type analytics, revision history (`idx_activity_revisions_ws_editor_created`), module linkage, and active/paused timers.
8. **`0010_service_role_credential_vault_access.sql`** *(reconciled with live hardening migration)*:
   - Grants `usage` on schema `integrations` and `select, insert, update, delete` on `integrations.credential_vault` and `integrations.oauth_states` strictly to `service_role`.
   - Explicitly re-revokes all privileges on both tables from `public, anon, authenticated` and keeps default-deny RLS enabled (zero browser policies).

## Compatibility Verification Required Before Applying Pending Migrations
Migrations `0001` and `0002` are **not** stored in this workspace and no live DB credentials are configured here. When applying `0003`–`0010` to a fresh environment or staging branch:
1. Inspect existing `CHECK` and `UNIQUE` constraints on `public.*`:
   ```sql
   select conrelid::regclass as table_name, conname, pg_get_constraintdef(oid)
   from pg_constraint
   where connamespace = 'public'::regnamespace
     and contype in ('p','u','f','c')
   order by table_name, contype, conname;
   ```
2. Verify `public.workspaces.id` is `uuid`, and `public.workspace_members` has `workspace_id` (`uuid`), `user_id` (`uuid`), and `role` (`text` or enum containing `'owner'`/`'admin'`).
3. Verify `public.tasks.status` accepts `'todo'`, `'in_progress'`, `'done'` and `public.goals.status` / `public.habits.cadence` match the app enums.
4. Verify `public.daily_plans` (`workspace_id, plan_date`), `public.habit_entries` (`habit_id, entry_date`), `finance.budgets`, and `wellness.checkins` unique constraints match the natural-key lookup logic in `src/lib/supabaseSync.ts`.
5. Run `0003` → `0004` → `0005` → `0006` → `0007` → `0008` → `0009` → `0010` in order inside a staging branch or transaction first.
6. Expose schemas in **Supabase Dashboard → Settings → API → Exposed schemas**: `public, core, academics, finance, projects, wellness, life, knowledge, automation, intelligence, audit, james, integrations, activity`.
7. Re-run Supabase Security & Performance Advisors afterward.
