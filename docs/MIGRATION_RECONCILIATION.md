# Supabase Migration Reconciliation (`0001` – `0011`+)

## 1. Current State on Live Project (`zkqyiqnhigzpfaozygvj`, `eu-west-1`)

| Migration | Status in Live Supabase | Status in Git (`supabase/migrations/`) | Notes |
| --- | --- | --- | --- |
| `0001` (baseline schema/workspaces/auth trigger) | Applied | **Missing DDL file** | Created directly in Supabase prior to Git export. Defines `public.workspaces`, `public.workspace_members`, `private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`. |
| `0002` (core personal tables) | Applied | **Missing DDL file** | Created directly in Supabase prior to Git export. Defines `public.tasks`, `public.daily_plans`, `public.goals`, `public.habits`, `public.habit_entries`, `public.module_registry` (legacy 13-module table). |
| `0003` – `0010` | Applied | Present | Domain schemas (`core`, `finance`, `academics`, `wellness`, `career`, `relationships`, `knowledge`, `experiences`, `automation`, `audit`, `intelligence`, `james`, `integrations`, `activity`), canonical 15-module `core.module_catalog`, RLS on all 44 tables, and `service_role` vault grants. |
| `0011_private_schema_and_legacy_registry_hardening.sql` | **Not yet applied** | Present (with snapshot/rollback & verify scripts) | Hardens `private` schema & functions and locks legacy `public.module_registry` to read-only `SELECT` for `authenticated`. |

## 2. Reconstructing `0001` & `0002` into Git (No Production Mutation)

To make `supabase db reset` and clean staging replays reproducible without altering production data:

1. Capture read-only DDL for the `private` and `public` baseline objects from `zkqyiqnhigzpfaozygvj`:
   ```bash
   # Requires direct Postgres connection string (read-only pg_dump schema only, no data)
   pg_dump "$SUPABASE_DB_URL" \
     --schema-only --no-owner --no-privileges \
     --schema=private \
     --table=public.workspaces \
     --table=public.workspace_members \
     --table=public.tasks \
     --table=public.daily_plans \
     --table=public.goals \
     --table=public.habits \
     --table=public.habit_entries \
     --table=public.module_registry \
     > /tmp/baseline_public_private.sql
   ```
2. Verify recorded migration versions in Supabase history:
   ```sql
   SELECT version, name
   FROM supabase_migrations.schema_migrations
   ORDER BY version;
   ```
3. Split the extracted baseline DDL into `supabase/migrations/0001_<recorded_name>.sql` and `supabase/migrations/0002_<recorded_name>.sql` matching the exact timestamps in `supabase_migrations.schema_migrations`.
4. Test a full clean replay on an ephemeral local Postgres / `supabase start` instance before registering locally. Never modify existing applied migration versions in `supabase_migrations.schema_migrations`.

## 3. Safe Procedure to Verify and Apply Migration `0011`

Do **not** apply `0011` blindly. Follow this exact sequence against `zkqyiqnhigzpfaozygvj`:

1. **Pre-flight Snapshot (read-only inspection + rollback capture)**:
   Run `supabase/verification/0011_private_schema_and_legacy_registry_preflight.sql` (or inspect `pg_namespace`, `pg_proc`, and `information_schema.role_table_grants`) and save the output so the rollback snapshot matches pre-migration effective privileges.
2. **Apply Migration `0011` inside a single maintenance window**:
   Execute `supabase/migrations/0011_private_schema_and_legacy_registry_hardening.sql` via `supabase db push` or SQL Editor (wrapping statements in a transaction as structured in the file).
3. **Post-apply Verification**:
   Run `supabase/verification/0011_private_schema_and_legacy_registry_verify.sql` to assert:
   - `PUBLIC` and `anon` have zero `USAGE` on `private` and zero `EXECUTE` on `private.*` functions.
   - `authenticated` retains `USAGE` on `private` and `EXECUTE` on `private.is_workspace_member(uuid)` and `private.is_workspace_admin(uuid)` (required by existing RLS policies).
   - `private.handle_new_user()` trigger on `auth.users` continues firing normally on sign-up.
   - `public.module_registry` only allows `SELECT` for `authenticated`.
4. **Rollback if Needed**:
   Execute `supabase/rollback/0011_private_schema_and_legacy_registry_hardening.rollback.sql` using the captured pre-flight snapshot. (Note: rollback restores equivalent effective privileges, RLS state, and policies rather than synthetic raw PostgreSQL catalog rows.)

## 4. Optional Proposed Enhancements (`supabase/proposed/`)

`supabase/proposed/0012_cloud_run_enhancements.sql` lives **outside** `supabase/migrations/` and has **not** been applied to live Supabase. It provides optional tables (`core.push_subscriptions` and `core.rate_limit_buckets`) if you later want multi-instance Cloud Run Web Push persistence and shared PostgreSQL rate-limiting beyond single-instance in-memory defaults.
