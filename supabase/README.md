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
2. **`0004_rls_and_security_functions.sql`**:
   - Fixed `core.is_workspace_member(uuid)` and `core.has_workspace_role(uuid, text[])` to query **`public.workspace_members`**.
   - Added pre-flight assertions checking `public.workspace_members` has `workspace_id`, `user_id`, and `role`.
   - Cast `wm.role::text = any (allowed_roles)` to work safely whether `role` is text or enum.
   - Added `created_by = auth.uid()` check on `INSERT` policies where `created_by` exists.
   - Added explicit least-privilege table grants (`select, insert` only on `core.idempotency_keys`).
3. **`0005_audit_and_intelligence.sql`**:
   - Fixed `audit.record_change()` to extract `id` via `to_jsonb()` so updating `core.workspace_settings` (keyed by `workspace_id`) does not error.
   - Restricted `audit.events` and `intelligence.execution_logs` to append-only (`select, insert`).
   - Enforced `status = 'pending'` on insert and valid transitions (`approved`, `rejected`, `expired`) on update for `intelligence.pending_confirmations`.
4. **`0006_module_registry_seed.sql`**:
   - Added explicit `GRANT USAGE ON SCHEMA core` and read-only `GRANT SELECT` on `core.module_catalog`.

## Reconciled Live `public.*` Contract (`0001` / `0002`)
`src/lib/supabaseSync.ts` matches the verified live columns without altering existing tables:

| Table | `deleted_at` | `updated_at` | Actor column | Mapped app fields |
| --- | --- | --- | --- | --- |
| `public.tasks` | No (hard delete) | Yes | `created_by` | `notes -> description`, `dueDate -> due_at` (`timestamptz`), `completedAt -> completed_at`, `category`/`isDailyPriority` in `metadata`, `source` defaults `'app'`, `assigned_to` preserved if set |
| `public.daily_plans` | No (hard delete) | Yes | `created_by` | `planDate -> plan_date`, `focusTheme -> theme`, `topPriorities -> priorities`, `reflection`, `schedule` & `energy_level` preserved if set |
| `public.goals` | No (hard delete) | Yes | `created_by` | `progressPercent -> current_value / target_value` (`unit`), plus `metadata.progressPercent`, `start_date` preserved if set |
| `public.habits` | No (hard delete) | Yes | `created_by` | `targetPerWeek -> target_per_period`, `category` in `metadata`, `description`/`start_date`/`end_date` preserved if set |
| `public.habit_entries` | No (hard delete) | No | `recorded_by` | `habitId -> habit_id`, `completedOn -> entry_date`, `completedCount -> completed_count`, `note` preserved if set |

Custom-schema tables (`0003`–`0005`):
- Tables with `deleted_at` (soft delete): `academics.courses`, `academics.assessments`, `finance.transactions`, `projects.items`, `knowledge.notes`.
- Append-only (`SELECT` + `INSERT` only, `isAppendOnly: true`): `intelligence.execution_logs`, `core.idempotency_keys`, `audit.events`.

## Compatibility Verification Required Before Applying `0003`–`0006`
Migrations `0001` and `0002` are **not** stored in this workspace and no live DB credentials are configured here. Before running `0003`–`0006` in the live Supabase SQL Editor:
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
4. Verify `public.daily_plans` and `public.habit_entries` unique constraints match offline upsert behavior (`onConflict: 'id'`).
5. Run `0003` → `0004` → `0005` → `0006` in order inside a staging branch or transaction first.
6. Expose schemas in **Supabase Dashboard → Settings → API → Exposed schemas**: `public, core, academics, finance, projects, wellness, life, knowledge, automation, intelligence, audit`.
7. Re-run Supabase Security & Performance Advisors afterward.

