import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

describe('Migration 0010 and repository migration consistency audit', () => {
  it('maintains sequential migration numbering with zero duplicate prefixes or duplicate CREATE TABLE definitions', () => {
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    expect(files).toEqual([
      '0003_domain_schemas_and_tables.sql',
      '0004_rls_and_security_functions.sql',
      '0005_audit_and_intelligence.sql',
      '0006_module_registry_seed.sql',
      '0007_james_core_and_executions.sql',
      '0008_integrations_and_context.sql',
      '0009_activity_capture_and_timers.sql',
      '0010_service_role_credential_vault_access.sql',
      '0011_private_schema_and_legacy_registry_hardening.sql',
    ]);

    const prefixes = files.map((f) => f.split('_')[0]);
    expect(new Set(prefixes).size).toBe(prefixes.length);

    const seenTables = new Map<string, string>();
    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const matches = sql.matchAll(/create table (?:if not exists )?([a-z_]+\.[a-z_]+)/gi);
      for (const m of matches) {
        const tbl = m[1].toLowerCase();
        expect(seenTables.get(tbl), `Duplicate table definition ${tbl} in ${file} and ${seenTables.get(tbl)}`).toBeUndefined();
        seenTables.set(tbl, file);
      }
    }
  });

  it('0010 grants credential_vault and oauth_states strictly to service_role and revokes all browser roles', () => {
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0010_service_role_credential_vault_access.sql'),
      'utf8'
    );
    const executableSql = sql.replace(/--.*$/gm, '');

    expect(executableSql).not.toMatch(/user_metadata/i);
    expect(executableSql).not.toMatch(/workspace_memberships/i);
    expect(executableSql).toMatch(/grant usage on schema integrations to service_role;/i);
    expect(executableSql).toMatch(
      /grant select, insert, update, delete[\s\S]*on table integrations\.credential_vault[\s\S]*to service_role;/i
    );
    expect(executableSql).toMatch(
      /grant select, insert, update, delete[\s\S]*on table integrations\.oauth_states[\s\S]*to service_role;/i
    );
    expect(executableSql).toMatch(
      /revoke all[\s\S]*on table integrations\.credential_vault, integrations\.oauth_states[\s\S]*from public, anon, authenticated;/i
    );
    expect(executableSql).not.toMatch(/grant\s+[^;]*\bto\s+(public|anon|authenticated)\b/i);
    expect(executableSql).toMatch(/alter table integrations\.credential_vault enable row level security;/i);
    expect(executableSql).toMatch(/alter table integrations\.oauth_states enable row level security;/i);
    expect(executableSql).not.toMatch(/create policy/i);
  });
});
