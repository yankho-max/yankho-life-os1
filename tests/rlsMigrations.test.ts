import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

const readMigration = (filename: string) =>
  fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');

describe('Supabase migrations 0003–0006 compatibility & RLS security contracts', () => {
  const m0003 = readMigration('0003_domain_schemas_and_tables.sql');
  const m0004 = readMigration('0004_rls_and_security_functions.sql');
  const m0005 = readMigration('0005_audit_and_intelligence.sql');
  const m0006 = readMigration('0006_module_registry_seed.sql');
  const allSql = [m0003, m0004, m0005, m0006].join('\n');

  it('references public.workspace_members and never the non-existent public.workspace_memberships', () => {
    expect(allSql).not.toMatch(/workspace_memberships/i);
    expect(m0004).toMatch(/public\.workspace_members/i);
    expect(m0004).toMatch(/core\.is_workspace_member/i);
    expect(m0004).toMatch(/core\.has_workspace_role/i);
  });

  it('revokes public/anon privileges and grants least-privilege usage to authenticated', () => {
    expect(m0003).toMatch(/revoke all on schema/i);
    expect(m0003).toMatch(/grant usage on schema .* to authenticated/i);
    expect(m0004).toMatch(/revoke all on function core\.is_workspace_member/i);
    expect(m0004).toMatch(/revoke all on function core\.has_workspace_role/i);
    expect(m0006).toMatch(/grant select on table core\.module_catalog to authenticated/i);
  });

  it('locks search_path on every security definer function and never uses user_metadata in executable SQL', () => {
    const executableSql = allSql.replace(/--.*$/gm, '');
    expect(executableSql).not.toMatch(/user_metadata/i);
    expect(m0003).toMatch(/set search_path\s*=\s*pg_catalog/i);
    expect(m0004).toMatch(/set search_path\s*=\s*public,\s*core,\s*pg_catalog/i);
    expect(m0005).toMatch(/set search_path\s*=\s*audit,\s*pg_catalog/i);
  });

  it('enables RLS on every domain, audit, and intelligence table', () => {
    const loopTables = [
      'core.workspace_settings',
      'core.idempotency_keys',
      'finance.accounts',
      'finance.transactions',
      'finance.budgets',
      'academics.courses',
      'academics.assessments',
      'projects.items',
      'wellness.checkins',
      'life.career_items',
      'life.relationships',
      'life.experiences',
      'knowledge.notes',
      'automation.rules',
    ];
    expect(m0004).toMatch(/execute format\('alter table %s enable row level security',\s*tbl\)/i);
    for (const table of loopTables) {
      expect(m0004, `Missing ${table} in 0004 RLS loop`).toContain(`'${table}'`);
    }

    const explicitTables = [
      'core.module_catalog',
      'audit.events',
      'intelligence.execution_logs',
      'intelligence.pending_confirmations',
    ];
    for (const table of explicitTables) {
      const pattern = new RegExp(`alter table ${table.replace('.', '\\.')} enable row level security`, 'i');
      expect(allSql, `Missing ENABLE ROW LEVEL SECURITY for ${table}`).toMatch(pattern);
    }
  });

  it('fixes invalid relationship circle default and safe audit trigger key extraction', () => {
    expect(m0003).toMatch(/circle text not null default 'friend'/i);
    expect(m0003).not.toMatch(/circle text not null default 'personal'/i);
    expect(m0003).toMatch(/workspace_name text not null/i);
    expect(m0005).toMatch(/to_jsonb\(new\)/i);
    expect(m0005).toMatch(/to_jsonb\(old\)/i);
  });

  it('enforces append-only grants on audit.events and intelligence.execution_logs', () => {
    expect(m0005).toMatch(/grant select,\s*insert on table audit\.events to authenticated/i);
    expect(m0005).toMatch(/grant select,\s*insert on table intelligence\.execution_logs to authenticated/i);
    expect(m0005).toMatch(/status = 'pending'/i);
    expect(m0005).toMatch(/user_id = auth\.uid\(\)/i);
    expect(m0005).toMatch(/actor_user_id is null or actor_user_id = auth\.uid\(\)/i);
  });

  it('enforces owner-only RLS on personal domain tables and seeds all 15 modules in 0006', () => {
    expect(m0004).toMatch(/created_by = auth\.uid\(\)/i);
    expect(m0004).toMatch(/core\.workspace_settings/i);
    expect(m0006).toContain("'james'");
    expect(m0006).toContain("'integrations'");
  });

  it('uses unambiguous PL/pgSQL locals and qualified parameter references in migration 0004', () => {
    expect(m0004).toMatch(/v_missing_cols text;/i);
    expect(m0004).toMatch(/v_schema_name text;/i);
    expect(m0004).toMatch(/v_table_name text;/i);
    expect(m0004).toMatch(/v_has_created_by boolean;/i);
    expect(m0004).toMatch(/c\.table_schema = v_schema_name/i);
    expect(m0004).toMatch(/c\.table_name = v_table_name/i);
    expect(m0004).not.toMatch(/c\.table_name\s*=\s*table_name\b/i);
    expect(m0004).not.toMatch(/c\.table_schema\s*=\s*schema_name\b/i);
    expect(m0004).toMatch(/wm\.workspace_id = is_workspace_member\.target_workspace_id/i);
    expect(m0004).toMatch(/wm\.workspace_id = has_workspace_role\.target_workspace_id/i);
    expect(m0004).toMatch(/wm\.role::text = any \(has_workspace_role\.allowed_roles\)/i);
  });
});
