-- Yankho Life OS — Migration 0003: Domain Schemas & Relational Tables
-- Target Supabase project: zkqyiqnhigzpfaozygvj (eu-west-1)
-- Preserves 0001_life_os_core_foundation and 0002_core_indexes_and_policy_hardening.
-- Compatibility guardrails: verify public.workspaces exists before creating FKs.

do $$
begin
  if to_regclass('public.workspaces') is null then
    raise exception 'Migration 0003 aborted: public.workspaces does not exist. Verify migration 0001 first.';
  end if;
end $$;

create extension if not exists pgcrypto;

create schema if not exists core;
create schema if not exists life;
create schema if not exists finance;
create schema if not exists academics;
create schema if not exists projects;
create schema if not exists wellness;
create schema if not exists knowledge;
create schema if not exists intelligence;
create schema if not exists automation;
create schema if not exists audit;

-- Lock down default PUBLIC privileges on newly created schemas
revoke all on schema core, life, finance, academics, projects, wellness, knowledge, intelligence, automation, audit from public, anon;
grant usage on schema core, life, finance, academics, projects, wellness, knowledge, intelligence, automation, audit to authenticated;

-- Shared updated_at trigger helper
create or replace function core.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

-- CORE: workspace settings
create table if not exists core.workspace_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  workspace_name text not null default 'Yankho Life OS' check (char_length(workspace_name) between 1 and 120),
  default_currency char(3) not null default 'USD' check (default_currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'UTC',
  theme_preference text not null default 'dark' check (theme_preference in ('dark', 'light', 'system')),
  owner_display_name text not null default 'Owner' check (char_length(owner_display_name) between 1 and 120),
  enabled_modules text[] not null default array[
    'command-centre','goals','habits','academics','finance','projects',
    'wellness','career','relationships','knowledge','experiences','analytics',
    'james','integrations','administration'
  ],
  updated_at timestamptz not null default timezone('utc', now())
);

-- Ensure workspace_name exists if an earlier copy of 0003 was already tested
alter table core.workspace_settings
  add column if not exists workspace_name text not null default 'Yankho Life OS';

-- CORE: idempotency keys for offline sync deduplication
create table if not exists core.idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  key text not null check (char_length(key) between 1 and 240),
  operation text not null check (operation in ('upsert','delete')),
  entity_table text not null check (char_length(entity_table) between 1 and 80),
  entity_id uuid,
  response_status integer not null default 200,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, key)
);

-- ACADEMICS
create table if not exists academics.courses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  code text not null check (char_length(code) between 1 and 24),
  title text not null check (char_length(title) between 1 and 160),
  term text not null default 'Current Term',
  credits numeric(4,1) not null default 3.0 check (credits >= 0 and credits <= 40),
  instructor text not null default '',
  target_grade numeric(5,2) not null default 85 check (target_grade >= 0 and target_grade <= 100),
  current_score numeric(5,2) check (current_score is null or (current_score >= 0 and current_score <= 100)),
  status text not null default 'active' check (status in ('active','completed','planned','dropped')),
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  deleted_at timestamptz
);

create table if not exists academics.assessments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  course_id uuid not null references academics.courses(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  kind text not null default 'assignment' check (kind in ('assignment','exam','quiz','project','lab')),
  due_date date,
  weight_percent numeric(5,2) not null default 0 check (weight_percent >= 0 and weight_percent <= 100),
  score numeric(5,2) check (score is null or (score >= 0 and score <= 100)),
  status text not null default 'pending' check (status in ('pending','in_progress','submitted','graded')),
  notes text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  deleted_at timestamptz
);

-- FINANCE (strict integer minor units + explicit ISO-4217 currency)
create table if not exists finance.accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  account_type text not null default 'checking' check (account_type in ('checking','savings','cash','mobile_money','investment','credit')),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  opening_balance_minor bigint not null default 0,
  institution text not null default '',
  is_archived boolean not null default false,
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists finance.transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid references finance.accounts(id) on delete set null,
  tx_type text not null check (tx_type in ('income','expense','transfer')),
  category text not null check (char_length(category) between 1 and 64),
  description text not null check (char_length(description) between 1 and 240),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  occurred_on date not null default current_date,
  notes text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  deleted_at timestamptz
);

create table if not exists finance.budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category text not null check (char_length(category) between 1 and 64),
  period_month char(7) not null check (period_month ~ '^\d{4}-\d{2}$'),
  limit_minor bigint not null check (limit_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, category, period_month, currency)
);

-- PROJECTS
create table if not exists projects.items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  domain text not null default 'personal' check (domain in ('personal','business','academic','community')),
  status text not null default 'planning' check (status in ('planning','active','paused','completed','archived')),
  priority text not null default 'medium' check (priority in ('low','medium','high','critical')),
  progress_percent integer not null default 0 check (progress_percent between 0 and 100),
  budget_minor bigint not null default 0 check (budget_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  target_date date,
  summary text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  deleted_at timestamptz
);

-- WELLNESS
create table if not exists wellness.checkins (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  logged_on date not null default current_date,
  sleep_hours numeric(3,1) not null default 0 check (sleep_hours >= 0 and sleep_hours <= 24),
  mood smallint not null check (mood between 1 and 5),
  energy smallint not null check (energy between 1 and 5),
  movement_minutes integer not null default 0 check (movement_minutes >= 0 and movement_minutes <= 1440),
  hydration_liters numeric(3,1) not null default 0 check (hydration_liters >= 0 and hydration_liters <= 20),
  notes text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, logged_on, created_by)
);

-- LIFE (career, relationships, experiences)
create table if not exists life.career_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null default 'opportunity' check (kind in ('opportunity','skill','milestone','interview')),
  title text not null check (char_length(title) between 1 and 160),
  organization text not null default '',
  status text not null default 'tracking' check (status in ('tracking','applied','interviewing','offer','completed','archived')),
  target_date date,
  notes text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists life.relationships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  circle text not null default 'friend' check (circle in ('family','mentor','friend','academic','professional','community')),
  cadence_days integer not null default 30 check (cadence_days between 1 and 365),
  last_contacted_on date,
  contact_hint text not null default '',
  notes text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists life.experiences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  category text not null default 'milestone' check (category in ('milestone','travel','event','reflection','creative')),
  occurred_on date not null default current_date,
  location text not null default '',
  rating smallint check (rating is null or (rating between 1 and 5)),
  notes text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- KNOWLEDGE
create table if not exists knowledge.notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  kind text not null default 'note' check (kind in ('note','book','article','course','reference')),
  tags text[] not null default '{}',
  source_url text not null default '',
  content text not null default '',
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  deleted_at timestamptz
);

-- AUTOMATION
create table if not exists automation.rules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  trigger_event text not null check (char_length(trigger_event) between 1 and 80),
  action_summary text not null check (char_length(action_summary) between 1 and 240),
  is_enabled boolean not null default true,
  last_run_at timestamptz,
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- Indexes for workspace-scoped queries
create index if not exists idx_idempotency_ws_time on core.idempotency_keys (workspace_id, created_at desc);
create index if not exists idx_academics_courses_ws on academics.courses (workspace_id, status) where deleted_at is null;
create index if not exists idx_academics_assessments_ws_due on academics.assessments (workspace_id, due_date) where deleted_at is null;
create index if not exists idx_finance_tx_ws_date on finance.transactions (workspace_id, occurred_on desc) where deleted_at is null;
create index if not exists idx_finance_tx_ws_category on finance.transactions (workspace_id, category) where deleted_at is null;
create index if not exists idx_projects_items_ws_status on projects.items (workspace_id, status) where deleted_at is null;
create index if not exists idx_wellness_checkins_ws_date on wellness.checkins (workspace_id, logged_on desc);
create index if not exists idx_life_career_ws_status on life.career_items (workspace_id, status);
create index if not exists idx_life_relationships_ws on life.relationships (workspace_id, circle);
create index if not exists idx_life_experiences_ws_date on life.experiences (workspace_id, occurred_on desc);
create index if not exists idx_knowledge_notes_ws on knowledge.notes (workspace_id, updated_at desc) where deleted_at is null;
create index if not exists idx_knowledge_notes_tags on knowledge.notes using gin (tags);
create index if not exists idx_automation_rules_ws on automation.rules (workspace_id, is_enabled);

-- Attach updated_at triggers
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'core.workspace_settings',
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
    execute format('drop trigger if exists trg_set_updated_at on %s', tbl);
    execute format(
      'create trigger trg_set_updated_at before update on %s for each row execute function core.set_updated_at()',
      tbl
    );
  end loop;
end $$;
