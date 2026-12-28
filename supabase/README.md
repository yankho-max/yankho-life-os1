# Supabase Migrations — Yankho Life OS

Target project:
- **Project**: `yankho-life-os`
- **Reference**: `zkqyiqnhigzpfaozygvj`
- **Region**: `eu-west-1`
- **URL**: `https://zkqyiqnhigzpfaozygvj.supabase.co`

## Existing Applied Migrations
- `0001_life_os_core_foundation`
- `0002_core_indexes_and_policy_hardening`

## New Migrations (Pending Application)
These migrations were authored in this repository and have **NOT** been executed against the live Supabase project from this workspace (no database credentials or Supabase CLI session are present here):

1. `0003_domain_schemas_and_tables.sql` — Schemas (`core`, `life`, `finance`, `academics`, `projects`, `wellness`, `knowledge`, `intelligence`, `automation`, `audit`) and relational tables with integer minor-unit money constraints.
2. `0004_rls_and_security_functions.sql` — `SECURITY DEFINER` membership/role helpers (locked `search_path`, never trusts `user_metadata`) and least-privilege RLS policies.
3. `0005_audit_and_intelligence.sql` — Audit event log triggers, AI execution logs, and confirmation-gated action table.
4. `0006_module_registry_seed.sql` — Complete 13-module catalog seed.

## How to Apply Safely
1. Inspect existing tables in Supabase SQL Editor or via `supabase db remote commit` before applying.
2. Verify foreign key references to `public.workspaces(id)` match your `0001` column types.
3. Run migrations `0003` → `0006` in order.
4. Re-run the Supabase Security & Performance Advisors afterward.
5. Expose all domain schemas you intend to query via PostgREST under **Settings → API → Exposed schemas** (or create typed RPC/view wrappers in `public`).
