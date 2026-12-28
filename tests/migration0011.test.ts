import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SUPABASE_DIR = path.resolve(process.cwd(), 'supabase');
const MIGRATIONS_DIR = path.join(SUPABASE_DIR, 'migrations');
const ROLLBACK_DIR = path.join(SUPABASE_DIR, 'rollback');
const VERIFY_DIR = path.join(SUPABASE_DIR, 'verification');

function collectSqlFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSqlFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.sql')) {
      results.push(full);
    }
  }
  return results.sort();
}

describe('Migration 0011 — Private schema privilege hardening & legacy registry least privilege', () => {
  const migrationRaw = fs.readFileSync(
    path.join(MIGRATIONS_DIR, '0011_private_schema_and_legacy_registry_hardening.sql'),
    'utf8'
  );
  const migrationSql = migrationRaw.replace(/--.*$/gm, '');

  const rollbackRaw = fs.readFileSync(
    path.join(ROLLBACK_DIR, '0011_private_schema_and_legacy_registry_hardening.rollback.sql'),
    'utf8'
  );
  const rollbackSql = rollbackRaw.replace(/--.*$/gm, '');

  const verifyRaw = fs.readFileSync(
    path.join(VERIFY_DIR, '0011_private_schema_and_legacy_registry_verify.sql'),
    'utf8'
  );
  const verifySql = verifyRaw.replace(/--.*$/gm, '');

  it('captures an idempotent pre-migration ACL, RLS, and policy snapshot before hardening privileges', () => {
    expect(migrationSql).toMatch(/create table if not exists private\._migration_0011_acl_snapshot/i);
    expect(migrationSql).toMatch(
      /revoke all on table private\._migration_0011_acl_snapshot from public,\s*anon,\s*authenticated;/i
    );
    expect(migrationSql).toMatch(/alter table private\._migration_0011_acl_snapshot enable row level security;/i);
    expect(migrationSql).toMatch(/on conflict \(object_key\) do nothing;/i);

    // Captures schema:private, private functions, and public.module_registry via aclexplode
    expect(migrationSql).toMatch(/'schema:private'/);
    expect(migrationSql).toMatch(/'private\.is_workspace_member\(uuid\)'/);
    expect(migrationSql).toMatch(/'private\.is_workspace_admin\(uuid\)'/);
    expect(migrationSql).toMatch(/'private\.handle_new_user\(\)'/);
    expect(migrationSql).toMatch(/'table:public\.module_registry'/);
    expect(migrationSql).toMatch(/aclexplode\(coalesce\(n\.nspacl,\s*acldefault\('n',\s*n\.nspowner\)\)\)/i);
    expect(migrationSql).toMatch(/aclexplode\(coalesce\(p\.proacl,\s*acldefault\('f',\s*p\.proowner\)\)\)/i);
    expect(migrationSql).toMatch(/aclexplode\(coalesce\(c\.relacl,\s*acldefault\('r',\s*c\.relowner\)\)\)/i);
    expect(migrationSql).toMatch(/c\.relrowsecurity/i);
    expect(migrationSql).toMatch(/c\.relforcerowsecurity/i);
    expect(migrationSql).toMatch(/from pg_policies pol/i);
  });

  it('hardens private schema & helper functions while preserving authenticated USAGE and RLS helper execution', () => {
    expect(migrationSql).toMatch(/p\.prosecdef\s*=\s*true/i);
    expect(migrationSql).toMatch(/raise exception/i);

    expect(migrationSql).toMatch(/revoke all on schema private from public,\s*anon;/i);
    expect(migrationSql).toMatch(/grant usage on schema private to authenticated,\s*service_role;/i);

    expect(migrationSql).toMatch(/revoke all on function private\.is_workspace_member\(uuid\) from public,\s*anon;/i);
    expect(migrationSql).toMatch(
      /grant execute on function private\.is_workspace_member\(uuid\) to authenticated,\s*service_role;/i
    );

    expect(migrationSql).toMatch(/revoke all on function private\.is_workspace_admin\(uuid\) from public,\s*anon;/i);
    expect(migrationSql).toMatch(
      /grant execute on function private\.is_workspace_admin\(uuid\) to authenticated,\s*service_role;/i
    );

    expect(migrationSql).toMatch(
      /revoke all on function private\.handle_new_user\(\) from public,\s*anon,\s*authenticated;/i
    );
    expect(migrationSql).not.toMatch(/grant execute on function private\.handle_new_user\(\) to (public|anon|authenticated)/i);
    expect(migrationSql).not.toMatch(/\bdrop trigger\b/i);
    expect(migrationSql).not.toMatch(/\bdrop function\b/i);
  });

  it('applies least-privilege read-only grants to legacy public.module_registry and tracks any newly added policy', () => {
    expect(migrationSql).toMatch(/to_regclass\('public\.module_registry'\)/i);
    expect(migrationSql).toMatch(/revoke all on table public\.module_registry from public,\s*anon;/i);
    expect(migrationSql).toMatch(
      /revoke insert,\s*update,\s*delete,\s*truncate,\s*references,\s*trigger on table public\.module_registry from authenticated;/i
    );
    expect(migrationSql).toMatch(/grant select on table public\.module_registry to authenticated;/i);
    expect(migrationSql).toMatch(
      /grant select,\s*insert,\s*update,\s*delete on table public\.module_registry to service_role;/i
    );
    expect(migrationSql).toMatch(/alter table public\.module_registry enable row level security;/i);
    expect(migrationSql).toMatch(/set created_policy_name = 'legacy_module_registry_read_authenticated'/i);
    expect(migrationSql).not.toMatch(/drop policy/i);
  });

  it('restores exact pre-migration ACLs, RLS state, and policies from snapshot without broad GRANT substitutes', () => {
    // Must abort if snapshot is absent or empty (never fall back to broad static grants)
    expect(rollbackSql).toMatch(/to_regclass\('private\._migration_0011_acl_snapshot'\) is null/i);
    expect(rollbackSql).toMatch(/raise exception 'Migration 0011 rollback aborted/i);
    expect(rollbackSql).not.toMatch(/grant all privileges on table public\.module_registry/i);
    expect(rollbackSql).not.toMatch(/grant select on table public\.module_registry/i);
    expect(rollbackSql).not.toMatch(/grant usage on schema private to public/i);
    expect(rollbackSql).not.toMatch(/grant execute on function private\./i);

    // Must revoke current non-owner grants dynamically and replay captured acl_entries (handling PUBLIC grantee_oid = 0)
    expect(rollbackSql).toMatch(/revoke all on schema private from public;/i);
    expect(rollbackSql).toMatch(/revoke all on function %s from public/i);
    expect(rollbackSql).toMatch(/revoke all on table public\.module_registry from public;/i);
    expect(rollbackSql).toMatch(/case when v_grantee_oid = 0 then 'public' else format\('%I',\s*v_grantee_name\) end/i);
    expect(rollbackSql).toMatch(/grant %s on schema private to %s%s/i);
    expect(rollbackSql).toMatch(/grant %s on function %s to %s%s/i);
    expect(rollbackSql).toMatch(/grant %s on table public\.module_registry to %s%s/i);

    // Must restore exact RLS flags (enable/disable + force/no force) and policy state
    expect(rollbackSql).toMatch(/drop policy if exists %I on public\.module_registry/i);
    expect(rollbackSql).toMatch(/create policy %I on public\.module_registry as %s for %s to %s/i);
    expect(rollbackSql).toMatch(/alter table public\.module_registry enable row level security;/i);
    expect(rollbackSql).toMatch(/alter table public\.module_registry disable row level security;/i);
    expect(rollbackSql).toMatch(/alter table public\.module_registry force row level security;/i);
    expect(rollbackSql).toMatch(/alter table public\.module_registry no force row level security;/i);
    expect(rollbackSql).toMatch(/drop table if exists private\._migration_0011_acl_snapshot;/i);
    expect(rollbackSql).not.toMatch(/\bdrop trigger\b/i);
    expect(rollbackSql).not.toMatch(/\bdrop function\b/i);
  });

  it('verifies PUBLIC privileges via aclexplode grantee OID 0 alongside anon, authenticated, and service_role checks', () => {
    // Must check PUBLIC via aclexplode + grantee = 0 for schema, functions, and table
    expect(verifySql).toMatch(/aclexplode\(coalesce\(n\.nspacl,\s*acldefault\('n',\s*n\.nspowner\)\)\)/i);
    expect(verifySql).toMatch(/aclexplode\(coalesce\(p\.proacl,\s*acldefault\('f',\s*p\.proowner\)\)\)/i);
    expect(verifySql).toMatch(/aclexplode\(coalesce\(c\.relacl,\s*acldefault\('r',\s*c\.relowner\)\)\)/i);
    expect(verifySql).toMatch(/grantee\s*=\s*0/i);

    // Must keep valid role-specific checks for anon, authenticated, service_role
    expect(verifySql).toMatch(/has_schema_privilege\('anon',\s*'private',\s*'USAGE'\)/i);
    expect(verifySql).toMatch(/has_schema_privilege\('authenticated',\s*'private',\s*'USAGE'\)/i);
    expect(verifySql).toMatch(/has_schema_privilege\('service_role',\s*'private',\s*'USAGE'\)/i);

    expect(verifySql).toMatch(
      /has_function_privilege\('anon',\s*to_regprocedure\('private\.is_workspace_member\(uuid\)'\),\s*'EXECUTE'\)/i
    );
    expect(verifySql).toMatch(
      /has_function_privilege\('authenticated',\s*to_regprocedure\('private\.is_workspace_member\(uuid\)'\),\s*'EXECUTE'\)/i
    );
    expect(verifySql).toMatch(
      /has_function_privilege\('service_role',\s*to_regprocedure\('private\.is_workspace_member\(uuid\)'\),\s*'EXECUTE'\)/i
    );

    expect(verifySql).toMatch(
      /has_table_privilege\('anon',\s*to_regclass\('public\.module_registry'\),\s*'SELECT'\)/i
    );
    expect(verifySql).toMatch(
      /has_table_privilege\('authenticated',\s*to_regclass\('public\.module_registry'\),\s*'SELECT'\)/i
    );
    expect(verifySql).toMatch(
      /has_table_privilege\('service_role',\s*to_regclass\('public\.module_registry'\),\s*'SELECT'\)/i
    );
    expect(verifySql).toMatch(/c\.relrowsecurity/i);
    expect(verifySql).toMatch(/from pg_trigger/i);
    expect(verifySql).toMatch(/from pg_policies/i);
  });

  it('documents equivalent effective privilege semantics and never modifies PostgreSQL system catalogs directly', () => {
    expect(rollbackRaw).toMatch(/equivalent effective privileges/i);
    expect(rollbackRaw).toMatch(/raw_acl.*acl_is_null/i);
    expect(rollbackRaw).toMatch(/does NOT modify PostgreSQL system catalogs/i);

    for (const sql of [migrationSql, rollbackSql]) {
      expect(sql).not.toMatch(/\b(update|delete|insert)\s+(?:from\s+|into\s+)?(?:pg_catalog\.)?(pg_proc|pg_namespace|pg_class|pg_authid|pg_roles)\b/i);
    }
  });

  it('passes static PostgreSQL SQL pattern validation across all supabase SQL scripts', () => {
    const sqlFiles = collectSqlFiles(SUPABASE_DIR);
    expect(sqlFiles.length).toBeGreaterThanOrEqual(11);

    for (const file of sqlFiles) {
      const execSql = fs.readFileSync(file, 'utf8').replace(/--.*$/gm, '');
      // PostgreSQL throws `role "public" does not exist` when passing 'public' to has_*_privilege()
      expect(execSql, `Invalid has_*_privilege('public', ...) in ${file}`).not.toMatch(
        /has_(?:schema|function|table|column|database|tablespace|type)_privilege\s*\(\s*'public'/i
      );
      // Never trust auth.jwt() -> user_metadata or query non-existent workspace_memberships
      expect(execSql, `Unsafe user_metadata reference in ${file}`).not.toMatch(/user_metadata/i);
      expect(execSql, `Non-existent workspace_memberships reference in ${file}`).not.toMatch(/workspace_memberships/i);
      // Any jsonb_array_elements_text(...) table function alias used as scalar must define a column alias: as alias(col)
      expect(execSql, `Missing column alias on jsonb_array_elements_text in ${file}`).not.toMatch(
        /jsonb_array_elements_text\([^)]+\)\s+as\s+[a-z_][a-z0-9_]*\s*(?!\()/i
      );
    }
  });
});

describe('Migration 0011 — Pre-migration baseline effective privilege & rollback verification', () => {
  type ObjKind = 'schema' | 'function' | 'table';
  interface AclEntry {
    grantee_oid: number; // 0 = PUBLIC
    grantee_name: string;
    privilege_type: string;
    is_grantable: boolean;
  }
  interface PolicyDef {
    policyname: string;
    cmd: string;
    roles: string[];
  }
  interface PgObjectState {
    kind: ObjKind;
    ownerName: string;
    ownerOid: number;
    rawAcl: AclEntry[] | null;
    rlsEnabled?: boolean;
    rlsForced?: boolean;
    policies?: PolicyDef[];
  }

  const ROLE_OIDS: Record<string, number> = {
    PUBLIC: 0,
    postgres: 10,
    anon: 16385,
    authenticated: 16386,
    service_role: 16387,
  };

  function aclDefault(kind: ObjKind, ownerName: string, ownerOid: number): AclEntry[] {
    if (kind === 'schema') {
      return [
        { grantee_oid: ownerOid, grantee_name: ownerName, privilege_type: 'USAGE', is_grantable: false },
        { grantee_oid: ownerOid, grantee_name: ownerName, privilege_type: 'CREATE', is_grantable: false },
      ];
    }
    if (kind === 'function') {
      return [
        { grantee_oid: 0, grantee_name: 'PUBLIC', privilege_type: 'EXECUTE', is_grantable: false },
        { grantee_oid: ownerOid, grantee_name: ownerName, privilege_type: 'EXECUTE', is_grantable: false },
      ];
    }
    return ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'].map((priv) => ({
      grantee_oid: ownerOid,
      grantee_name: ownerName,
      privilege_type: priv,
      is_grantable: false,
    }));
  }

  function aclExplode(state: PgObjectState): AclEntry[] {
    return state.rawAcl ?? aclDefault(state.kind, state.ownerName, state.ownerOid);
  }

  function hasEffectivePrivilege(state: PgObjectState, role: 'PUBLIC' | 'anon' | 'authenticated' | 'service_role', priv: string): boolean {
    const entries = aclExplode(state);
    if (role === 'PUBLIC') {
      return entries.some((e) => e.grantee_oid === 0 && e.privilege_type === priv);
    }
    // PostgreSQL roles inherit PUBLIC grants in addition to direct grants
    return entries.some(
      (e) => (e.grantee_oid === 0 || e.grantee_name === role) && e.privilege_type === priv
    );
  }

  function revokePrivileges(state: PgObjectState, roles: string[], privs?: string[]): void {
    const base = [...aclExplode(state)];
    const targetPrivs = privs ? new Set(privs) : null;
    const roleSet = new Set(roles);
    state.rawAcl = base.filter(
      (e) => !(roleSet.has(e.grantee_name) && (targetPrivs === null || targetPrivs.has(e.privilege_type)))
    );
  }

  function grantPrivileges(state: PgObjectState, roles: string[], privs: string[], grantable = false): void {
    const current = [...aclExplode(state)];
    for (const role of roles) {
      const oid = ROLE_OIDS[role];
      for (const priv of privs) {
        if (!current.some((e) => e.grantee_name === role && e.privilege_type === priv)) {
          current.push({
            grantee_oid: oid,
            grantee_name: role,
            privilege_type: priv,
            is_grantable: grantable,
          });
        }
      }
    }
    state.rawAcl = current;
  }

  function captureSnapshot(state: PgObjectState) {
    return {
      acl_is_null: state.rawAcl === null,
      acl_entries: aclExplode(state).filter((e) => e.grantee_oid !== state.ownerOid),
      rls_enabled: state.rlsEnabled ?? null,
      rls_forced: state.rlsForced ?? null,
      policies: [...(state.policies ?? [])],
      created_policy_name: null as string | null,
    };
  }

  function applySnapshotRollback(state: PgObjectState, snap: ReturnType<typeof captureSnapshot>): void {
    // 1. Revoke all non-owner grants (PUBLIC + all non-owner grantees)
    const nonOwnerRoles = Array.from(
      new Set(['PUBLIC', ...aclExplode(state).filter((e) => e.grantee_oid !== state.ownerOid).map((e) => e.grantee_name)])
    );
    revokePrivileges(state, nonOwnerRoles);

    // 2. Replay captured acl_entries via supported GRANT DDL (producing explicit non-NULL rawAcl)
    for (const entry of snap.acl_entries) {
      grantPrivileges(state, [entry.grantee_name], [entry.privilege_type], entry.is_grantable);
    }

    // 3. Restore policies & RLS flags on tables
    if (state.kind === 'table') {
      if (snap.created_policy_name) {
        state.policies = (state.policies ?? []).filter((p) => p.policyname !== snap.created_policy_name);
      }
      for (const orig of snap.policies) {
        if (!(state.policies ?? []).some((p) => p.policyname === orig.policyname)) {
          state.policies = [...(state.policies ?? []), orig];
        }
      }
      state.rlsEnabled = Boolean(snap.rls_enabled);
      state.rlsForced = Boolean(snap.rls_forced);
    }
  }

  it('restores equivalent effective EXECUTE permissions for private.handle_new_user() starting from NULL ACL', () => {
    const handleNewUser: PgObjectState = {
      kind: 'function',
      ownerName: 'postgres',
      ownerOid: ROLE_OIDS.postgres,
      rawAcl: null, // Original PostgreSQL default NULL proacl (PUBLIC has EXECUTE)
    };

    const preEffective = {
      PUBLIC: hasEffectivePrivilege(handleNewUser, 'PUBLIC', 'EXECUTE'),
      anon: hasEffectivePrivilege(handleNewUser, 'anon', 'EXECUTE'),
      authenticated: hasEffectivePrivilege(handleNewUser, 'authenticated', 'EXECUTE'),
      service_role: hasEffectivePrivilege(handleNewUser, 'service_role', 'EXECUTE'),
    };
    expect(preEffective).toEqual({ PUBLIC: true, anon: true, authenticated: true, service_role: true });

    const snap = captureSnapshot(handleNewUser);
    expect(snap.acl_is_null).toBe(true);
    expect(snap.acl_entries).toEqual([
      { grantee_oid: 0, grantee_name: 'PUBLIC', privilege_type: 'EXECUTE', is_grantable: false },
    ]);

    // Apply 0011: revoke all on function private.handle_new_user() from public, anon, authenticated
    revokePrivileges(handleNewUser, ['PUBLIC', 'anon', 'authenticated']);
    expect(hasEffectivePrivilege(handleNewUser, 'PUBLIC', 'EXECUTE')).toBe(false);
    expect(hasEffectivePrivilege(handleNewUser, 'anon', 'EXECUTE')).toBe(false);
    expect(hasEffectivePrivilege(handleNewUser, 'authenticated', 'EXECUTE')).toBe(false);

    // Apply rollback: restores equivalent effective permissions (rawAcl is now explicit non-null, not catalog-edited NULL)
    applySnapshotRollback(handleNewUser, snap);
    expect(handleNewUser.rawAcl).not.toBeNull();
    expect({
      PUBLIC: hasEffectivePrivilege(handleNewUser, 'PUBLIC', 'EXECUTE'),
      anon: hasEffectivePrivilege(handleNewUser, 'anon', 'EXECUTE'),
      authenticated: hasEffectivePrivilege(handleNewUser, 'authenticated', 'EXECUTE'),
      service_role: hasEffectivePrivilege(handleNewUser, 'service_role', 'EXECUTE'),
    }).toEqual(preEffective);
  });

  it('restores equivalent effective privileges for private schema, workspace helpers, and public.module_registry RLS/policies', () => {
    const privateSchema: PgObjectState = {
      kind: 'schema',
      ownerName: 'postgres',
      ownerOid: ROLE_OIDS.postgres,
      rawAcl: [
        { grantee_oid: ROLE_OIDS.postgres, grantee_name: 'postgres', privilege_type: 'USAGE', is_grantable: false },
        { grantee_oid: ROLE_OIDS.anon, grantee_name: 'anon', privilege_type: 'USAGE', is_grantable: false },
        { grantee_oid: ROLE_OIDS.authenticated, grantee_name: 'authenticated', privilege_type: 'USAGE', is_grantable: false },
      ],
    };

    const isMemberFn: PgObjectState = {
      kind: 'function',
      ownerName: 'postgres',
      ownerOid: ROLE_OIDS.postgres,
      rawAcl: null, // Default NULL proacl
    };

    const legacyRegistry: PgObjectState = {
      kind: 'table',
      ownerName: 'postgres',
      ownerOid: ROLE_OIDS.postgres,
      rawAcl: [
        { grantee_oid: ROLE_OIDS.anon, grantee_name: 'anon', privilege_type: 'SELECT', is_grantable: false },
        { grantee_oid: ROLE_OIDS.authenticated, grantee_name: 'authenticated', privilege_type: 'SELECT', is_grantable: false },
        { grantee_oid: ROLE_OIDS.authenticated, grantee_name: 'authenticated', privilege_type: 'INSERT', is_grantable: false },
      ],
      rlsEnabled: false,
      rlsForced: false,
      policies: [],
    };

    const schemaSnap = captureSnapshot(privateSchema);
    const fnSnap = captureSnapshot(isMemberFn);
    const tableSnap = captureSnapshot(legacyRegistry);

    // Apply 0011 hardening
    revokePrivileges(privateSchema, ['PUBLIC', 'anon']);
    grantPrivileges(privateSchema, ['authenticated', 'service_role'], ['USAGE']);
    revokePrivileges(isMemberFn, ['PUBLIC', 'anon']);
    grantPrivileges(isMemberFn, ['authenticated', 'service_role'], ['EXECUTE']);

    revokePrivileges(legacyRegistry, ['PUBLIC', 'anon']);
    revokePrivileges(legacyRegistry, ['authenticated'], ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']);
    grantPrivileges(legacyRegistry, ['authenticated'], ['SELECT']);
    grantPrivileges(legacyRegistry, ['service_role'], ['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    legacyRegistry.rlsEnabled = true;
    legacyRegistry.policies = [
      ...(legacyRegistry.policies ?? []),
      { policyname: 'legacy_module_registry_read_authenticated', cmd: 'SELECT', roles: ['authenticated'] },
    ];
    tableSnap.created_policy_name = 'legacy_module_registry_read_authenticated';

    // Confirm 0011 hardened state
    expect(hasEffectivePrivilege(privateSchema, 'anon', 'USAGE')).toBe(false);
    expect(hasEffectivePrivilege(privateSchema, 'authenticated', 'USAGE')).toBe(true);
    expect(hasEffectivePrivilege(privateSchema, 'service_role', 'USAGE')).toBe(true);
    expect(hasEffectivePrivilege(legacyRegistry, 'anon', 'SELECT')).toBe(false);
    expect(hasEffectivePrivilege(legacyRegistry, 'authenticated', 'INSERT')).toBe(false);
    expect(hasEffectivePrivilege(legacyRegistry, 'authenticated', 'SELECT')).toBe(true);

    // Rollback
    applySnapshotRollback(privateSchema, schemaSnap);
    applySnapshotRollback(isMemberFn, fnSnap);
    applySnapshotRollback(legacyRegistry, tableSnap);

    // Verify exact pre-migration effective privileges restored (no privilege escalation, no missing grants)
    expect(hasEffectivePrivilege(privateSchema, 'PUBLIC', 'USAGE')).toBe(false);
    expect(hasEffectivePrivilege(privateSchema, 'anon', 'USAGE')).toBe(true);
    expect(hasEffectivePrivilege(privateSchema, 'authenticated', 'USAGE')).toBe(true);
    expect(hasEffectivePrivilege(privateSchema, 'service_role', 'USAGE')).toBe(false);

    expect(hasEffectivePrivilege(isMemberFn, 'PUBLIC', 'EXECUTE')).toBe(true);
    expect(hasEffectivePrivilege(isMemberFn, 'anon', 'EXECUTE')).toBe(true);
    expect(hasEffectivePrivilege(isMemberFn, 'authenticated', 'EXECUTE')).toBe(true);

    expect(hasEffectivePrivilege(legacyRegistry, 'anon', 'SELECT')).toBe(true);
    expect(hasEffectivePrivilege(legacyRegistry, 'anon', 'INSERT')).toBe(false);
    expect(hasEffectivePrivilege(legacyRegistry, 'authenticated', 'SELECT')).toBe(true);
    expect(hasEffectivePrivilege(legacyRegistry, 'authenticated', 'INSERT')).toBe(true);
    expect(hasEffectivePrivilege(legacyRegistry, 'authenticated', 'DELETE')).toBe(false);
    expect(hasEffectivePrivilege(legacyRegistry, 'service_role', 'SELECT')).toBe(false);
    expect(legacyRegistry.rlsEnabled).toBe(false);
    expect(legacyRegistry.rlsForced).toBe(false);
    expect(legacyRegistry.policies).toEqual([]);
  });
});

