-- Yankho Life OS — Migration 0009: Activity Capture, Universal Timers, Revisions & Preferences
-- PENDING — Do NOT apply automatically until migrations 0001–0002 compatibility and 0003–0008 are verified live.
-- Security: strictly enforces workspace membership (core.is_workspace_member) AND per-user ownership
--           (user_id = auth.uid() on activity.records/preferences; edited_by = auth.uid() on activity.revisions)
--           against public.workspace_members (never user_metadata). activity.revisions is append-only.
--           Future sharing must use an explicit sharing grants table; workspace membership alone NEVER
--           grants access to another user's personal sleep, focus, or wellbeing records.
-- PostgREST: expose the `activity` schema in Supabase Dashboard -> Settings -> API -> Exposed schemas
--            after applying this migration so @supabase/supabase-js client.schema('activity') can query it.

do $$
begin
  if to_regclass('public.workspaces') is null then
    raise exception 'Migration 0009 aborted: public.workspaces missing. Verify migration 0001 first.';
  end if;
  if to_regclass('auth.users') is null then
    raise exception 'Migration 0009 aborted: auth.users missing.';
  end if;
  if to_regprocedure('core.is_workspace_member(uuid)') is null then
    raise exception 'Migration 0009 aborted: core.is_workspace_member(uuid) missing. Apply migration 0004 first.';
  end if;
  if to_regprocedure('core.set_updated_at()') is null then
    raise exception 'Migration 0009 aborted: core.set_updated_at() missing. Apply migration 0003 first.';
  end if;
end $$;

create schema if not exists activity;
revoke all on schema activity from public, anon;
grant usage on schema activity to authenticated;

-- 1. Shared Activity Ledger (Sleep, Study, Focus, Breaks, Exercise, Reading, Personal, Custom)
create table if not exists activity.records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  activity_type text not null check (
    activity_type in ('sleep','study','focus','break','exercise','reading','personal','custom')
  ),
  title text not null check (char_length(title) between 1 and 240),
  context_module text check (
    context_module is null or context_module in (
      'command-centre','goals','habits','academics','finance','projects','wellness',
      'career','relationships','knowledge','experiences','analytics','james','integrations','administration'
    )
  ),
  context_ref_id text,
  started_at timestamptz not null,
  ended_at timestamptz,
  duration_seconds integer not null default 0 check (duration_seconds >= 0 and duration_seconds <= 604800),
  status text not null default 'active' check (
    status in ('incomplete','active','paused','completed','discarded','corrected')
  ),
  capture_method text not null default 'timer' check (
    capture_method in ('timer','countdown','pomodoro','manual','quick_capture','imported','ai_proposed')
  ),
  source_class text not null default 'timer_derived' check (
    source_class in ('raw_user','timer_derived','imported_external','ai_proposed','user_corrected')
  ),
  quality_rating smallint check (quality_rating is null or quality_rating between 1 and 5),
  notes text not null default '',
  original_started_at timestamptz not null,
  original_ended_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  deleted_at timestamptz,
  constraint activity_records_time_order check (ended_at is null or ended_at >= started_at)
);

-- Efficient query / pagination / analytics indexes
create index if not exists idx_activity_records_ws_user_started
  on activity.records (workspace_id, user_id, started_at desc)
  where deleted_at is null;

create index if not exists idx_activity_records_ws_type_started
  on activity.records (workspace_id, activity_type, started_at desc)
  where deleted_at is null;

create index if not exists idx_activity_records_ws_context
  on activity.records (workspace_id, context_module, context_ref_id)
  where deleted_at is null and context_ref_id is not null;

create index if not exists idx_activity_records_active_timers
  on activity.records (workspace_id, user_id, status)
  where deleted_at is null and status in ('active','paused');

-- 2. Append-only Activity Revision Audit Log (preserves originals across manual corrections)
create table if not exists activity.revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  activity_id uuid not null references activity.records(id) on delete cascade,
  edited_by uuid not null references auth.users(id) on delete cascade,
  reason text not null default '' check (char_length(reason) <= 500),
  previous_snapshot jsonb not null,
  next_snapshot jsonb not null,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_activity_revisions_ws_activity
  on activity.revisions (workspace_id, activity_id, created_at desc);

create index if not exists idx_activity_revisions_ws_editor_created
  on activity.revisions (workspace_id, edited_by, created_at desc);

-- 3. Per-user, per-workspace timer & goal preferences
create table if not exists activity.preferences (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  timezone text not null default 'UTC',
  sleep_target_minutes integer not null default 480 check (sleep_target_minutes between 120 and 900),
  study_daily_target_minutes integer not null default 180 check (study_daily_target_minutes between 0 and 960),
  pomodoro_work_minutes integer not null default 25 check (pomodoro_work_minutes between 5 and 120),
  pomodoro_break_minutes integer not null default 5 check (pomodoro_break_minutes between 1 and 60),
  pomodoro_long_break_minutes integer not null default 15 check (pomodoro_long_break_minutes between 5 and 90),
  prevent_duplicate_active boolean not null default true,
  alerts_enabled boolean not null default false,
  sound_enabled boolean not null default false,
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (workspace_id, user_id)
);

-- Least-privilege table grants
revoke all on table
  activity.records,
  activity.revisions,
  activity.preferences
from public, anon, authenticated;

grant select, insert, update, delete on table activity.records to authenticated;
grant select, insert on table activity.revisions to authenticated;
grant select, insert, update, delete on table activity.preferences to authenticated;

-- Enable RLS
alter table activity.records enable row level security;
alter table activity.revisions enable row level security;
alter table activity.preferences enable row level security;

-- RLS policies: activity.records (strict owner-only; workspace membership alone never grants access)
drop policy if exists act_records_select on activity.records;
create policy act_records_select on activity.records
  for select to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists act_records_insert on activity.records;
create policy act_records_insert on activity.records
  for insert to authenticated
  with check (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists act_records_update on activity.records;
create policy act_records_update on activity.records
  for update to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid())
  with check (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists act_records_delete on activity.records;
create policy act_records_delete on activity.records
  for delete to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid());

-- RLS policies: activity.revisions (append-only, strict owner-only: SELECT + INSERT only)
drop policy if exists act_revisions_select on activity.revisions;
create policy act_revisions_select on activity.revisions
  for select to authenticated
  using (core.is_workspace_member(workspace_id) and edited_by = auth.uid());

drop policy if exists act_revisions_insert on activity.revisions;
create policy act_revisions_insert on activity.revisions
  for insert to authenticated
  with check (
    core.is_workspace_member(workspace_id)
    and edited_by = auth.uid()
    and exists (
      select 1
      from activity.records ar
      where ar.id = activity.revisions.activity_id
        and ar.workspace_id = activity.revisions.workspace_id
        and ar.user_id = auth.uid()
    )
  );

-- RLS policies: activity.preferences (user-owned per workspace)
drop policy if exists act_prefs_select on activity.preferences;
create policy act_prefs_select on activity.preferences
  for select to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists act_prefs_insert on activity.preferences;
create policy act_prefs_insert on activity.preferences
  for insert to authenticated
  with check (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists act_prefs_update on activity.preferences;
create policy act_prefs_update on activity.preferences
  for update to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid())
  with check (core.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists act_prefs_delete on activity.preferences;
create policy act_prefs_delete on activity.preferences
  for delete to authenticated
  using (core.is_workspace_member(workspace_id) and user_id = auth.uid());

-- updated_at triggers
drop trigger if exists trg_set_updated_at on activity.records;
create trigger trg_set_updated_at
  before update on activity.records
  for each row execute function core.set_updated_at();

drop trigger if exists trg_set_updated_at on activity.preferences;
create trigger trg_set_updated_at
  before update on activity.preferences
  for each row execute function core.set_updated_at();
