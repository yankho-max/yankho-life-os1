-- Yankho Life OS — Migration 0005: Audit Trails & Yankho Intelligence Logs
-- Requires migrations 0003 and 0004 (uses core.is_workspace_member / core.has_workspace_role).

do $$
begin
  if to_regprocedure('core.is_workspace_member(uuid)') is null then
    raise exception 'Migration 0005 aborted: core.is_workspace_member(uuid) missing. Apply migration 0004 first.';
  end if;
end $$;

create table if not exists audit.events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_schema text not null,
  entity_table text not null,
  entity_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_audit_events_ws_time on audit.events (workspace_id, created_at desc);

create table if not exists intelligence.execution_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  agent_role text not null,
  provider text not null,
  model text not null,
  prompt_summary text not null,
  tool_calls jsonb not null default '[]'::jsonb,
  status text not null check (status in ('completed','awaiting_confirmation','cancelled','error')),
  error_message text,
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists intelligence.pending_confirmations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  requested_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tool_name text not null,
  sensitivity text not null check (sensitivity in ('write','sensitive','destructive')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired')),
  resolved_at timestamptz,
  created_at timestamptz not null default timezone('utc', now())
);

-- Least-privilege table grants (append-only audit and execution logs)
revoke all on table audit.events from public, anon, authenticated;
grant select, insert on table audit.events to authenticated;

revoke all on table intelligence.execution_logs from public, anon, authenticated;
grant select, insert on table intelligence.execution_logs to authenticated;

revoke all on table intelligence.pending_confirmations from public, anon, authenticated;
grant select, insert, update on table intelligence.pending_confirmations to authenticated;

alter table audit.events enable row level security;
alter table intelligence.execution_logs enable row level security;
alter table intelligence.pending_confirmations enable row level security;

drop policy if exists audit_select on audit.events;
create policy audit_select on audit.events
  for select to authenticated
  using (core.has_workspace_role(workspace_id, array['owner','admin']));

drop policy if exists audit_insert on audit.events;
create policy audit_insert on audit.events
  for insert to authenticated
  with check (core.is_workspace_member(workspace_id) and (actor_user_id is null or actor_user_id = auth.uid()));

drop policy if exists intel_logs_select on intelligence.execution_logs;
create policy intel_logs_select on intelligence.execution_logs
  for select to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists intel_logs_insert on intelligence.execution_logs;
create policy intel_logs_insert on intelligence.execution_logs
  for insert to authenticated
  with check (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists intel_confirm_select on intelligence.pending_confirmations;
create policy intel_confirm_select on intelligence.pending_confirmations
  for select to authenticated
  using (core.is_workspace_member(workspace_id) and requested_by = auth.uid());

drop policy if exists intel_confirm_insert on intelligence.pending_confirmations;
create policy intel_confirm_insert on intelligence.pending_confirmations
  for insert to authenticated
  with check (
    core.is_workspace_member(workspace_id)
    and requested_by = auth.uid()
    and status = 'pending'
  );

drop policy if exists intel_confirm_update on intelligence.pending_confirmations;
create policy intel_confirm_update on intelligence.pending_confirmations
  for update to authenticated
  using (
    core.is_workspace_member(workspace_id)
    and requested_by = auth.uid()
    and status = 'pending'
  )
  with check (
    core.is_workspace_member(workspace_id)
    and requested_by = auth.uid()
    and status in ('approved','rejected','expired')
  );

-- Safe audit trigger: uses to_jsonb() so tables keyed by workspace_id (no id column) do not fail
create or replace function audit.record_change()
returns trigger
language plpgsql
security definer
set search_path = audit, pg_catalog, pg_temp
as $$
declare
  new_doc jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) else null end;
  old_doc jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) else null end;
  target_ws uuid;
  target_id text;
begin
  target_ws := coalesce(
    (new_doc->>'workspace_id')::uuid,
    (old_doc->>'workspace_id')::uuid
  );
  target_id := coalesce(
    new_doc->>'id',
    old_doc->>'id',
    target_ws::text
  );
  insert into audit.events (workspace_id, actor_user_id, action, entity_schema, entity_table, entity_id)
  values (target_ws, auth.uid(), tg_op, tg_table_schema, tg_table_name, coalesce(target_id, 'unknown'));
  return coalesce(new, old);
end;
$$;

revoke all on function audit.record_change() from public, anon;

drop trigger if exists trg_audit_finance_tx on finance.transactions;
create trigger trg_audit_finance_tx
  after insert or update or delete on finance.transactions
  for each row execute function audit.record_change();

drop trigger if exists trg_audit_workspace_settings on core.workspace_settings;
create trigger trg_audit_workspace_settings
  after update on core.workspace_settings
  for each row execute function audit.record_change();
