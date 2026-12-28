-- Yankho Life OS — Migration 0007: James Core Identity, Memory, Agent Runs, Decisions & Persistent Confirmations
-- PENDING — Do NOT apply automatically until migrations 0001–0002 compatibility and 0003–0006 are verified live.
-- Requires core.is_workspace_member(uuid) and core.has_workspace_role(uuid, text[]) from migration 0004.

do $$
begin
  if to_regprocedure('core.is_workspace_member(uuid)') is null then
    raise exception 'Migration 0007 aborted: core.is_workspace_member(uuid) missing. Apply migration 0004 first.';
  end if;
end $$;

create schema if not exists james;
revoke all on schema james from public, anon;
grant usage on schema james to authenticated;

-- 1. Persistent James identity, personality, and autonomy policy per workspace
create table if not exists james.identities (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  display_name text not null default 'James' check (char_length(display_name) between 1 and 80),
  role_summary text not null default 'Long-term personal AI companion and delegated Life OS executive.',
  personality_traits text[] not null default array['calm', 'direct', 'grounded', 'analytical', 'respectful'],
  communication_style text not null default 'concise_structured' check (communication_style in ('concise_structured','conversational','executive_brief','coaching')),
  autonomy_level text not null default 'advisory' check (autonomy_level in ('advisory','assisted','delegated_safe')),
  escalation_confidence_threshold numeric(3,2) not null default 0.70 check (escalation_confidence_threshold >= 0.00 and escalation_confidence_threshold <= 1.00),
  proactive_briefing_enabled boolean not null default true,
  proactive_briefing_time text not null default '07:30' check (proactive_briefing_time ~ '^\d{2}:\d{2}$'),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 2. Structured, user-controlled long-term memory with provenance and approval lifecycle
create table if not exists james.memories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category text not null check (category in (
    'profile_preference',
    'historical_fact',
    'goal_commitment',
    'decision',
    'ongoing_project',
    'approved_pattern',
    'contextual_observation'
  )),
  title text not null check (char_length(title) between 1 and 160),
  content text not null check (char_length(content) between 1 and 4000),
  provenance_type text not null check (provenance_type in ('user_stated','life_os_record','integration_record','agent_observation')),
  provenance_ref text,
  provenance_label text not null default '',
  confidence numeric(3,2) not null default 0.50 check (confidence >= 0.00 and confidence <= 1.00),
  approval_status text not null default 'proposed' check (approval_status in ('proposed','approved','rejected','archived')),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  superseded_by uuid references james.memories(id) on delete set null,
  expires_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_james_memories_ws_status on james.memories (workspace_id, approval_status, category);
create index if not exists idx_james_memories_ws_expires on james.memories (workspace_id, expires_at) where expires_at is not null;

-- 3. Persistent agent run history (separate from raw conversation logs)
create table if not exists james.agent_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  agent_role text not null,
  provider text not null,
  model text not null,
  prompt_summary text not null,
  context_sources jsonb not null default '[]'::jsonb,
  proposed_tool_count integer not null default 0,
  uncertainty_notes text[] not null default '{}',
  escalated_to_user boolean not null default false,
  status text not null check (status in ('completed','awaiting_confirmation','escalated','error')),
  error_message text,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default timezone('utc', now()),
  completed_at timestamptz
);

create index if not exists idx_james_runs_ws_time on james.agent_runs (workspace_id, created_at desc);

-- 4. Persistent decision & reasoning summary history
create table if not exists james.decisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  run_id uuid references james.agent_runs(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  rationale text not null,
  confidence numeric(3,2) not null default 0.50 check (confidence >= 0.00 and confidence <= 1.00),
  source_attributions jsonb not null default '[]'::jsonb,
  status text not null default 'recorded' check (status in ('recorded','approved','rejected','superseded')),
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_james_decisions_ws_time on james.decisions (workspace_id, created_at desc);

-- 5. Extend intelligence.pending_confirmations for persistent server-side execution tracking
alter table intelligence.pending_confirmations
  add column if not exists agent_run_id uuid references james.agent_runs(id) on delete set null,
  add column if not exists arguments_hash text,
  add column if not exists signature_mac text,
  add column if not exists required_roles text[] not null default array['owner','admin','member'],
  add column if not exists expires_at timestamptz,
  add column if not exists execution_status text not null default 'not_executed',
  add column if not exists execution_result jsonb,
  add column if not exists execution_error text,
  add column if not exists executed_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'chk_pending_conf_exec_status'
  ) then
    alter table intelligence.pending_confirmations
      add constraint chk_pending_conf_exec_status
      check (execution_status in ('not_executed','executing','succeeded','failed'));
  end if;
end $$;

-- 6. Least-privilege grants & RLS
revoke all on table james.identities, james.memories, james.agent_runs, james.decisions from public, anon, authenticated;
grant select, insert, update on table james.identities to authenticated;
grant select, insert, update, delete on table james.memories to authenticated;
grant select, insert on table james.agent_runs to authenticated;
grant select, insert, update on table james.decisions to authenticated;

alter table james.identities enable row level security;
alter table james.memories enable row level security;
alter table james.agent_runs enable row level security;
alter table james.decisions enable row level security;

drop policy if exists james_ident_select on james.identities;
create policy james_ident_select on james.identities
  for select to authenticated using (core.is_workspace_member(workspace_id));
drop policy if exists james_ident_insert on james.identities;
create policy james_ident_insert on james.identities
  for insert to authenticated with check (core.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists james_ident_update on james.identities;
create policy james_ident_update on james.identities
  for update to authenticated
  using (core.has_workspace_role(workspace_id, array['owner','admin']))
  with check (core.has_workspace_role(workspace_id, array['owner','admin']));

-- Lock down authenticated UPDATE on intelligence.pending_confirmations so clients cannot tamper with
-- signature_mac, arguments_hash, payload, or server execution tracking columns.
revoke update on table intelligence.pending_confirmations from authenticated;
grant update (status, resolved_at) on table intelligence.pending_confirmations to authenticated;

drop policy if exists james_mem_select on james.memories;
create policy james_mem_select on james.memories
  for select to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid());
drop policy if exists james_mem_insert on james.memories;
create policy james_mem_insert on james.memories
  for insert to authenticated with check (core.is_workspace_member(workspace_id) and created_by = auth.uid());
drop policy if exists james_mem_update on james.memories;
create policy james_mem_update on james.memories
  for update to authenticated
  using (core.is_workspace_member(workspace_id) and created_by = auth.uid())
  with check (core.is_workspace_member(workspace_id) and created_by = auth.uid());
drop policy if exists james_mem_delete on james.memories;
create policy james_mem_delete on james.memories
  for delete to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid());

drop policy if exists james_runs_select on james.agent_runs;
create policy james_runs_select on james.agent_runs
  for select to authenticated using (core.is_workspace_member(workspace_id) and user_id = auth.uid());
drop policy if exists james_runs_insert on james.agent_runs;
create policy james_runs_insert on james.agent_runs
  for insert to authenticated with check (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists james_dec_select on james.decisions;
create policy james_dec_select on james.decisions
  for select to authenticated using (core.is_workspace_member(workspace_id) and created_by = auth.uid());
drop policy if exists james_dec_insert on james.decisions;
create policy james_dec_insert on james.decisions
  for insert to authenticated with check (core.is_workspace_member(workspace_id) and created_by = auth.uid());
drop policy if exists james_dec_update on james.decisions;
create policy james_dec_update on james.decisions
  for update to authenticated
  using (core.is_workspace_member(workspace_id) and created_by = auth.uid())
  with check (core.is_workspace_member(workspace_id) and created_by = auth.uid());

-- updated_at triggers
drop trigger if exists trg_set_updated_at on james.identities;
create trigger trg_set_updated_at before update on james.identities for each row execute function core.set_updated_at();
drop trigger if exists trg_set_updated_at on james.memories;
create trigger trg_set_updated_at before update on james.memories for each row execute function core.set_updated_at();
drop trigger if exists trg_set_updated_at on james.decisions;
create trigger trg_set_updated_at before update on james.decisions for each row execute function core.set_updated_at();
