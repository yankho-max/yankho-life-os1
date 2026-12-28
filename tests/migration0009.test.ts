import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/0009_activity_capture_and_timers.sql'),
  'utf8'
);

describe('Migration 0009 security and schema contract audit', () => {
  it('references public.workspace_members indirectly via core.is_workspace_member and checks all dependencies', () => {
    const executableSql = sql.replace(/--.*$/gm, '');
    expect(executableSql).toContain("to_regclass('public.workspaces')");
    expect(executableSql).toContain("to_regclass('auth.users')");
    expect(executableSql).toContain("to_regprocedure('core.is_workspace_member(uuid)')");
    expect(executableSql).toContain("to_regprocedure('core.set_updated_at()')");
    expect(executableSql).toContain('core.is_workspace_member(workspace_id)');
    expect(executableSql).not.toMatch(/workspace_memberships/i);
    expect(executableSql).not.toMatch(/user_metadata/i);
  });

  it('enables RLS and revokes public/anon/authenticated defaults on all activity tables', () => {
    expect(sql).toContain('revoke all on schema activity from public, anon');
    expect(sql).toContain('grant usage on schema activity to authenticated');
    expect(sql).toMatch(/revoke all on table[\s\S]*?activity\.records[\s\S]*?activity\.revisions[\s\S]*?activity\.preferences[\s\S]*?from public, anon, authenticated/i);
    expect(sql).toContain('alter table activity.records enable row level security');
    expect(sql).toContain('alter table activity.revisions enable row level security');
    expect(sql).toContain('alter table activity.preferences enable row level security');
  });

  it('enforces strict per-user ownership on SELECT, INSERT, UPDATE, and DELETE across all activity tables', () => {
    // activity.records: all 4 verbs require workspace membership AND user_id = auth.uid()
    expect(sql).toMatch(
      /create policy act_records_select on activity\.records[\s\S]*?for select to authenticated[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_records_insert on activity\.records[\s\S]*?for insert to authenticated[\s\S]*?with check \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_records_update on activity\.records[\s\S]*?for update to authenticated[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\)[\s\S]*?with check \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_records_delete on activity\.records[\s\S]*?for delete to authenticated[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );

    // activity.revisions: append-only, strict edited_by = auth.uid() + parent activity ownership check
    expect(sql).toMatch(
      /create policy act_revisions_select on activity\.revisions[\s\S]*?for select to authenticated[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and edited_by = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_revisions_insert on activity\.revisions[\s\S]*?for insert to authenticated[\s\S]*?edited_by = auth\.uid\(\)[\s\S]*?from activity\.records ar[\s\S]*?ar\.id = activity\.revisions\.activity_id[\s\S]*?ar\.workspace_id = activity\.revisions\.workspace_id[\s\S]*?ar\.user_id = auth\.uid\(\)/i
    );
    expect(sql).toContain('grant select, insert on table activity.revisions to authenticated');
    expect(sql).not.toMatch(/grant[^;]*(update|delete)[^;]*on table activity\.revisions/i);
    expect(sql).not.toMatch(/create policy[^;]*on activity\.revisions[^;]*for (update|delete|all)/i);

    // activity.preferences: all 4 verbs require workspace membership AND user_id = auth.uid()
    expect(sql).toMatch(
      /create policy act_prefs_select on activity\.preferences[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_prefs_insert on activity\.preferences[\s\S]*?with check \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_prefs_update on activity\.preferences[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\)[\s\S]*?with check \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
    expect(sql).toMatch(
      /create policy act_prefs_delete on activity\.preferences[\s\S]*?using \(core\.is_workspace_member\(workspace_id\) and user_id = auth\.uid\(\)\);/i
    );
  });

  it('includes performance indexes for pagination, type analytics, revisions, and active timers', () => {
    expect(sql).toContain('idx_activity_records_ws_user_started');
    expect(sql).toContain('idx_activity_records_ws_type_started');
    expect(sql).toContain('idx_activity_records_active_timers');
    expect(sql).toContain('idx_activity_revisions_ws_activity');
    expect(sql).toContain('idx_activity_revisions_ws_editor_created');
  });
});
