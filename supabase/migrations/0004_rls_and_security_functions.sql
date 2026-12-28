-- Yankho Life OS — Migration 0004: Row Level Security & Authorization Helpers
-- Security principle:
--   1. Never trust auth.jwt() -> user_metadata for authorization.
--   2. Authorize strictly via public.workspace_memberships using auth.uid().
--   3. Lock search_path on SECURITY DEFINER helpers.

create or replace function core.is_workspace_member(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, core, pg_temp
as $$
  select exists (
    select 1
    from public.workspace_memberships wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = auth.uid()
  );
$$;

create or replace function core.has_workspace_role(target_workspace_id uuid, allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, core, pg_temp
as $$
  select exists (
    select 1
    from public.workspace_memberships wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = auth.uid()
      and wm.role = any (allowed_roles)
  );
$$;

revoke all on function core.is_workspace_member(uuid) from public;
grant execute on function core.is_workspace_member(uuid) to authenticated;

revoke all on function core.has_workspace_role(uuid, text[]) from public;
grant execute on function core.has_workspace_role(uuid, text[]) to authenticated;

-- Enable RLS and attach workspace-scoped least-privilege policies
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'core.workspace_settings',
    'core.idempotency_keys',
    'academics.courses',
    'academics.assessments',
    'finance.accounts',
    'finance.transactions',
    'finance.budgets',
    'projects.items',
    'wellness.checkins',
    'life.career_items',
    'life.relationships',
    'life.experiences',
    'knowledge.notes',
    'automation.rules'
  ] loop
    execute format('alter table %s enable row level security', tbl);
    execute format('drop policy if exists ws_select on %s', tbl);
    execute format('drop policy if exists ws_insert on %s', tbl);
    execute format('drop policy if exists ws_update on %s', tbl);
    execute format('drop policy if exists ws_delete on %s', tbl);

    execute format(
      'create policy ws_select on %s for select to authenticated using (core.is_workspace_member(workspace_id))',
      tbl
    );
    execute format(
      'create policy ws_insert on %s for insert to authenticated with check (core.is_workspace_member(workspace_id))',
      tbl
    );
    execute format(
      'create policy ws_update on %s for update to authenticated using (core.is_workspace_member(workspace_id)) with check (core.is_workspace_member(workspace_id))',
      tbl
    );
    execute format(
      'create policy ws_delete on %s for delete to authenticated using (core.has_workspace_role(workspace_id, array[''owner'',''admin'']))',
      tbl
    );
  end loop;
end $$;
