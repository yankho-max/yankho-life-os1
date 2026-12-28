import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/0009_activity_capture_and_timers.sql'),
  'utf8'
);

describe('Migration 0009 security and schema contract audit', () => {
  it('references public.workspace_members indirectly via core.is_workspace_member and never uses user_metadata or workspace_memberships', () => {
    const executableSql = sql.replace(/--.*$/gm, '');
    expect(executableSql).toContain("to_regprocedure('core.is_workspace_member(uuid)')");
    expect(executableSql).toContain('core.is_workspace_member(workspace_id)');
    expect(executableSql).not.toMatch(/workspace_memberships/i);
    expect(executableSql).not.toMatch(/user_metadata/i);
  });

  it('enables RLS and revokes public/anon/authenticated defaults on all activity tables', () => {
    expect(sql).toContain('revoke all on schema activity from public, anon');
    expect(sql).toMatch(/revoke all on table[\s\S]*?activity\.records[\s\S]*?activity\.revisions[\s\S]*?activity\.preferences[\s\S]*?from public, anon, authenticated/i);
    expect(sql).toContain('alter table activity.records enable row level security');
    expect(sql).toContain('alter table activity.revisions enable row level security');
    expect(sql).toContain('alter table activity.preferences enable row level security');
  });

  it('enforces user_id ownership on writes and keeps activity.revisions append-only', () => {
    expect(sql).toContain('user_id = auth.uid()');
    expect(sql).toContain('edited_by = auth.uid()');
    expect(sql).toContain('grant select, insert on table activity.revisions to authenticated');
    expect(sql).not.toMatch(/grant[^;]*(update|delete)[^;]*on table activity\.revisions/i);
    expect(sql).not.toMatch(/create policy[^;]*on activity\.revisions[^;]*for (update|delete|all)/i);
  });

  it('includes performance indexes for pagination, type analytics, and active timers', () => {
    expect(sql).toContain('idx_activity_records_ws_user_started');
    expect(sql).toContain('idx_activity_records_ws_type_started');
    expect(sql).toContain('idx_activity_records_active_timers');
    expect(sql).toContain('idx_activity_revisions_ws_activity');
  });
});
