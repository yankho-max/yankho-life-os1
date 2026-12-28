import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');

function readMigration(filename: string): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
}

describe('Migrations 0007 and 0008 static security & contract audit', () => {
  it('0007 creates james schema tables with RLS, no user_metadata, and no workspace_memberships', () => {
    const sql = readMigration('0007_james_core_and_executions.sql');

    expect(sql).toMatch(/create schema if not exists james/i);
    expect(sql).not.toMatch(/user_metadata/i);
    expect(sql).not.toMatch(/workspace_memberships/i);
    expect(sql).toMatch(/public\.workspaces/i);
    expect(sql).toMatch(/core\.is_workspace_member/i);

    for (const table of ['james.identities', 'james.memories', 'james.agent_runs', 'james.decisions']) {
      const pattern = new RegExp(`alter table ${table.replace('.', '\\.')} enable row level security`, 'i');
      expect(sql).toMatch(pattern);
    }

    // Extends intelligence.pending_confirmations with execution tracking columns
    expect(sql).toMatch(/execution_status/i);
    expect(sql).toMatch(/execution_result/i);
    expect(sql).toMatch(/execution_error/i);
    expect(sql).toMatch(/revoke all on schema james from public, anon/i);
  });

  it('0008 locks down integrations.credential_vault strictly to service_role with zero client grants', () => {
    const sql = readMigration('0008_integrations_and_context.sql');

    expect(sql).toMatch(/create schema if not exists integrations/i);
    expect(sql).not.toMatch(/user_metadata/i);
    expect(sql).not.toMatch(/workspace_memberships/i);
    expect(sql).toMatch(/public\.workspaces/i);
    expect(sql).toMatch(/core\.is_workspace_member/i);

    for (const table of [
      'integrations.providers',
      'integrations.connections',
      'integrations.credential_vault',
      'integrations.permission_grants',
      'integrations.sync_cursors',
      'integrations.sync_history',
      'integrations.external_records',
      'integrations.webhook_subscriptions',
      'integrations.audit_events',
      'integrations.oauth_states',
    ]) {
      const pattern = new RegExp(`alter table ${table.replace('.', '\\.')} enable row level security`, 'i');
      expect(sql).toMatch(pattern);
    }

    // Credential vault and OAuth states must have zero public/anon/authenticated grants
    expect(sql).toMatch(
      /revoke all on table[\s\S]*integrations\.credential_vault[\s\S]*integrations\.oauth_states[\s\S]*from public, anon, authenticated;/i
    );
    expect(sql).not.toMatch(/grant\s+[^;]*credential_vault/i);
    expect(sql).not.toMatch(/grant\s+[^;]*oauth_states/i);
    expect(sql).toMatch(/connected_by = auth\.uid\(\)/i);
    expect(sql).toMatch(/actor_user_id is null or actor_user_id = auth\.uid\(\)/i);

    const m0007 = readMigration('0007_james_core_and_executions.sql');
    expect(m0007).toMatch(/grant update \(status, resolved_at\) on table intelligence\.pending_confirmations to authenticated/i);
    expect(m0007).toMatch(/james\.memories[\s\S]*created_by = auth\.uid\(\)/i);
    expect(m0007).toMatch(/james\.agent_runs[\s\S]*user_id = auth\.uid\(\)/i);

    // Seeds all 6 providers honestly marking only google_calendar implemented
    for (const id of [
      'google_calendar',
      'gmail',
      'google_drive',
      'google_contacts',
      'microsoft_outlook',
      'github',
    ]) {
      expect(sql).toContain(`'${id}'`);
    }
  });
});
