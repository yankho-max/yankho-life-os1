-- Yankho Life OS — Migration 0006: Complete 15-Module Registry Catalog
-- Safe to re-run; upserts metadata in core.module_catalog without altering existing public.modules rows.

create schema if not exists core;
grant usage on schema core to authenticated;

create table if not exists core.module_catalog (
  slug text primary key,
  name text not null,
  description text not null,
  category text not null,
  sort_order integer not null,
  is_core boolean not null default false
);

revoke all on table core.module_catalog from public, anon, authenticated;
grant select on table core.module_catalog to authenticated;

alter table core.module_catalog enable row level security;

drop policy if exists catalog_read_authenticated on core.module_catalog;
create policy catalog_read_authenticated on core.module_catalog
  for select to authenticated
  using (true);

insert into core.module_catalog (slug, name, description, category, sort_order, is_core)
values
  ('command-centre', 'Command Centre', 'Daily overview, priorities, deadlines, and live execution summary.', 'Core', 1, true),
  ('goals', 'Goals', 'Define ambitions, milestones, and long-horizon outcomes.', 'Core', 2, true),
  ('habits', 'Habits', 'Build daily consistency, streaks, and routine discipline.', 'Core', 3, true),
  ('academics', 'Academics', 'Manage courses, assessments, deadlines, and weighted GPA.', 'Core', 4, true),
  ('finance', 'Finance', 'Track accounts, minor-unit transactions, budgets, and reports.', 'Core', 5, true),
  ('projects', 'Projects', 'Manage personal projects, businesses, and execution milestones.', 'Core', 6, true),
  ('wellness', 'Wellness', 'Log sleep, mood, energy, movement, and hydration.', 'Life', 7, false),
  ('career', 'Career', 'Track opportunities, skills, interviews, and milestones.', 'Life', 8, false),
  ('relationships', 'Relationships', 'Maintain important connections and follow-up cadence.', 'Life', 9, false),
  ('knowledge', 'Knowledge', 'Organise notes, references, readings, and tagged learning.', 'Life', 10, false),
  ('experiences', 'Experiences', 'Record trips, milestones, events, and reflections.', 'Life', 11, false),
  ('analytics', 'Analytics', 'Cross-module trends calculated from stored records.', 'System', 12, true),
  ('james', 'James Core', 'Identity, autonomy, long-term memory, approvals, runs, and context inspector.', 'System', 13, true),
  ('integrations', 'Integrations', 'External OAuth providers, read/write permissions, sync health, and audit log.', 'System', 14, true),
  ('administration', 'Administration', 'Workspace settings, module registry, sync queue, backups, and audit logs.', 'System', 15, true)
on conflict (slug) do update set
  name = excluded.name,
  description = excluded.description,
  category = excluded.category,
  sort_order = excluded.sort_order,
  is_core = excluded.is_core;
