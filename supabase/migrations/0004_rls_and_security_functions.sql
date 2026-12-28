-- Yankho Life OS — Migration 0004: Row Level Security & Authorization Helpers
-- Reconciled with live migration: 0004_rls_and_security_functions_corrected
-- Security principles:
--   1. Never trust auth.jwt() -> user_metadata for authorization.
--   2. Authorize strictly via live table public.workspace_members using auth.uid().
--   3. Lock search_path on SECURITY DEFINER helpers.
--   4. Explicit least-privilege GRANT/REVOKE on all domain tables.
--   5. Qualify column/parameter references and prefix PL/pgSQL locals with v_ to avoid ambiguity.

do $$
declare
  v_missing_cols text;
begin
  if to_regclass('public.workspace_members') is null then
    raise exception 'Migration 0004 aborted: public.workspace_members does not exist. Confirm live schema from migration 0001.';
  end if;

  select string_agg(req.col, ', ')
  into v_missing_cols
  from (values ('workspace_id'), ('user_id'), ('role')) as req(col)
  where not exists (
    select 1
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'workspace_members'
      and c.column_name = req.col
  );

  if v_missing_cols is not null then
    raise exception 'Migration 0004 aborted: public.workspace_members is missing expected column(s): %', v_missing_cols;
  end if;
end $$;

create or replace function core.is_workspace_member(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, core, pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = is_workspace_member.target_workspace_id
      and wm.user_id = auth.uid()
  );
$$;

create or replace function core.has_workspace_role(target_workspace_id uuid, allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, core, pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = has_workspace_role.target_workspace_id
      and wm.user_id = auth.uid()
      and wm.role::text = any (has_workspace_role.allowed_roles)
  );
$$;

revoke all on function core.is_workspace_member(uuid) from public, anon;
grant execute on function core.is_workspace_member(uuid) to authenticated;

revoke all on function core.has_workspace_role(uuid, text[]) from public, anon;
grant execute on function core.has_workspace_role(uuid, text[]) to authenticated;

-- Enable RLS, apply least-privilege grants, and attach workspace-scoped policies
do $$
declare
  tbl text;
  v_has_created_by boolean;
  v_schema_name text;
  v_table_name text;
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
    v_schema_name := split_part(tbl, '.', 1);
    v_table_name := split_part(tbl, '.', 2);

    select exists (
      select 1
      from information_schema.columns c
      where c.table_schema = v_schema_name
        and c.table_name = v_table_name
        and c.column_name = 'created_by'
    ) into v_has_created_by;

    execute format('revoke all on table %s from public, anon', tbl);
    if tbl = 'core.idempotency_keys' then
      execute format('grant select, insert on table %s to authenticated', tbl);
    else
      execute format('grant select, insert, update, delete on table %s to authenticated', tbl);
    end if;

    execute format('alter table %s enable row level security', tbl);
    execute format('drop policy if exists ws_select on %s', tbl);
    execute format('drop policy if exists ws_insert on %s', tbl);
    execute format('drop policy if exists ws_update on %s', tbl);
    execute format('drop policy if exists ws_delete on %s', tbl);

    if tbl = 'core.workspace_settings' then
      -- Shared workspace configuration: members can read, only owner/admin can modify
      execute format(
        'create policy ws_select on %s for select to authenticated using (core.is_workspace_member(workspace_id))',
        tbl
      );
      execute format(
        'create policy ws_insert on %s for insert to authenticated with check (core.has_workspace_role(workspace_id, array[''owner'',''admin'']))',
        tbl
      );
      execute format(
        'create policy ws_update on %s for update to authenticated using (core.has_workspace_role(workspace_id, array[''owner'',''admin''])) with check (core.has_workspace_role(workspace_id, array[''owner'',''admin'']))',
        tbl
      );
      execute format(
        'create policy ws_delete on %s for delete to authenticated using (core.has_workspace_role(workspace_id, array[''owner'',''admin'']))',
        tbl
      );
    elsif tbl = 'core.idempotency_keys' then
      -- Append-only per-user idempotency ledger
      execute format(
        'create policy ws_select on %s for select to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid())',
        tbl
      );
      execute format(
        'create policy ws_insert on %s for insert to authenticated with check (core.is_workspace_member(workspace_id) and created_by = auth.uid())',
        tbl
      );
    elsif v_has_created_by then
      -- Personal Life OS domain tables (finance, wellness, academics, life, knowledge, projects, automation):
      -- Workspace membership alone never grants access to another user's private records.
      execute format(
        'create policy ws_select on %s for select to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid())',
        tbl
      );
      execute format(
        'create policy ws_insert on %s for insert to authenticated with check (core.is_workspace_member(workspace_id) and created_by = auth.uid())',
        tbl
      );
      execute format(
        'create policy ws_update on %s for update to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid()) with check (core.is_workspace_member(workspace_id) and created_by = auth.uid())',
        tbl
      );
      execute format(
        'create policy ws_delete on %s for delete to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid())',
        tbl
      );
    end if;
  end loop;
end $$;
