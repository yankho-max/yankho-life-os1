# Database Design — Yankho Life OS

Target Supabase project: `zkqyiqnhigzpfaozygvj` (`eu-west-1`).

## Preserved Existing Migrations
- `0001_life_os_core_foundation`
- `0002_core_indexes_and_policy_hardening`

## Added Versioned Migrations
- `0003_domain_schemas_and_tables.sql`:
  - Schemas: `core`, `life`, `finance`, `academics`, `projects`, `wellness`, `knowledge`, `intelligence`, `automation`, `audit`.
  - Money uses `bigint` minor units (`amount_minor`, `opening_balance_minor`, `budget_minor`, `limit_minor`) + `char(3)` ISO currency.
  - Composite workspace indexes, GIN tag index on `knowledge.notes`, `updated_at` triggers.
- `0004_rls_and_security_functions.sql`:
  - `core.is_workspace_member(uuid)` and `core.has_workspace_role(uuid, text[])` `SECURITY DEFINER` helpers with locked `search_path`.
  - Row Level Security enabled on every new table; delete restricted to `owner`/`admin`.
- `0005_audit_and_intelligence.sql`:
  - `audit.events` table with triggers on `finance.transactions` and `core.workspace_settings`.
  - `intelligence.execution_logs` and `intelligence.pending_confirmations`.
- `0006_module_registry_seed.sql`:
  - Idempotent seed of all 13 modules in `core.module_catalog`.

See `supabase/README.md` before applying to the live database.
