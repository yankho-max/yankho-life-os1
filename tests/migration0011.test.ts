import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

describe('Migration 0011 — Private schema privilege hardening & legacy registry least privilege', () => {
  const sql = fs.readFileSync(
    path.join(MIGRATIONS_DIR, '0011_private_schema_and_legacy_registry_hardening.sql'),
    'utf8'
  );
  const executableSql = sql.replace(/--.*$/gm, '');

  it('hardens private schema & helper functions while preserving authenticated USAGE and RLS helper execution', () => {
    expect(executableSql).not.toMatch(/user_metadata/i);
    expect(executableSql).not.toMatch(/workspace_memberships/i);

    // Must revoke public/anon schema access while keeping authenticated USAGE for dependent RLS policies
    expect(executableSql).toMatch(/revoke all on schema private from public,\s*anon;/i);
    expect(executableSql).toMatch(/grant usage on schema private to authenticated,\s*service_role;/i);

    // Workspace helpers: revoke public & anon, keep explicit authenticated & service_role EXECUTE
    expect(executableSql).toMatch(/revoke all on function private\.is_workspace_member\(uuid\) from public,\s*anon;/i);
    expect(executableSql).toMatch(/grant execute on function private\.is_workspace_member\(uuid\) to authenticated,\s*service_role;/i);

    expect(executableSql).toMatch(/revoke all on function private\.is_workspace_admin\(uuid\) from public,\s*anon;/i);
    expect(executableSql).toMatch(/grant execute on function private\.is_workspace_admin\(uuid\) to authenticated,\s*service_role;/i);

    // Trigger function: revoke public, anon, and authenticated direct RPC execution without dropping/recreating triggers
    expect(executableSql).toMatch(/revoke all on function private\.handle_new_user\(\) from public,\s*anon,\s*authenticated;/i);
    expect(executableSql).not.toMatch(/grant execute on function private\.handle_new_user\(\) to (public|anon|authenticated)/i);
    expect(executableSql).not.toMatch(/\bdrop trigger\b/i);
    expect(executableSql).not.toMatch(/\bdrop function\b/i);
  });

  it('applies least-privilege read-only grants to legacy public.module_registry while preserving its authenticated SELECT policy', () => {
    expect(executableSql).toMatch(/to_regclass\('public\.module_registry'\)/i);
    expect(executableSql).toMatch(/revoke all on table public\.module_registry from public,\s*anon;/i);
    expect(executableSql).toMatch(
      /revoke insert,\s*update,\s*delete,\s*truncate,\s*references,\s*trigger on table public\.module_registry from authenticated;/i
    );
    expect(executableSql).toMatch(/grant select on table public\.module_registry to authenticated;/i);
    expect(executableSql).toMatch(/grant select,\s*insert,\s*update,\s*delete on table public\.module_registry to service_role;/i);
    expect(executableSql).toMatch(/alter table public\.module_registry enable row level security;/i);
    expect(executableSql).not.toMatch(/drop policy/i);
  });

  it('restores pre-migration schema/function ACLs and full public.module_registry privileges for anon and authenticated without claiming unverified completeness', () => {
    expect(executableSql).toMatch(/p\.prosecdef\s*=\s*true/i);
    expect(executableSql).toMatch(/raise exception/i);

    const rollbackRaw = fs.readFileSync(
      path.resolve(
        process.cwd(),
        'supabase/rollback/0011_private_schema_and_legacy_registry_hardening.rollback.sql'
      ),
      'utf8'
    );
    const rollbackExec = rollbackRaw.replace(/--.*$/gm, '');

    // Must warn that rollback completeness depends on comparing against live pre-flight ACL snapshots
    expect(rollbackRaw).toMatch(/pg_namespace\.nspacl/i);
    expect(rollbackRaw).toMatch(/pg_proc\.proacl/i);
    expect(rollbackRaw).toMatch(/pg_class\.relacl/i);
    expect(rollbackRaw).toMatch(/relrowsecurity/i);

    // Schema & function ACL restoration (must include PUBLIC, anon, authenticated, service_role)
    expect(rollbackExec).toMatch(/grant usage on schema private to public,\s*anon,\s*authenticated,\s*service_role;/i);
    expect(rollbackExec).toMatch(
      /grant execute on function private\.is_workspace_member\(uuid\) to public,\s*anon,\s*authenticated,\s*service_role;/i
    );
    expect(rollbackExec).toMatch(
      /grant execute on function private\.is_workspace_admin\(uuid\) to public,\s*anon,\s*authenticated,\s*service_role;/i
    );
    expect(rollbackExec).toMatch(
      /grant execute on function private\.handle_new_user\(\) to public,\s*anon,\s*authenticated,\s*service_role;/i
    );

    // Legacy public.module_registry MUST restore full table privileges (ALL PRIVILEGES, not SELECT-only)
    expect(rollbackExec).toMatch(
      /grant all privileges on table public\.module_registry to anon,\s*authenticated,\s*service_role;/i
    );
    expect(rollbackExec).not.toMatch(/grant select on table public\.module_registry/i);
    expect(rollbackExec).toMatch(/drop policy if exists legacy_module_registry_read_authenticated on public\.module_registry;/i);
    expect(rollbackExec).not.toMatch(/\bdrop trigger\b/i);
    expect(rollbackExec).not.toMatch(/\bdrop function\b/i);

    const verifySql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        'supabase/verification/0011_private_schema_and_legacy_registry_verify.sql'
      ),
      'utf8'
    );
    expect(verifySql).toMatch(/n\.nspacl/i);
    expect(verifySql).toMatch(/p\.proacl/i);
    expect(verifySql).toMatch(/p\.prosecdef/i);
    expect(verifySql).toMatch(/c\.relacl/i);
    expect(verifySql).toMatch(/c\.relrowsecurity/i);
    expect(verifySql).toMatch(/from pg_trigger/i);
    expect(verifySql).toMatch(/from pg_policies/i);
    expect(verifySql).toMatch(/has_schema_privilege\('public',\s*'private',\s*'USAGE'\)/i);
    expect(verifySql).toMatch(/has_schema_privilege\('authenticated',\s*'private',\s*'USAGE'\)/i);
    expect(verifySql).toMatch(/has_function_privilege\('authenticated',\s*'private\.is_workspace_member\(uuid\)',\s*'EXECUTE'\)/i);
    expect(verifySql).toMatch(/table_name = 'module_registry'/i);
  });
});


