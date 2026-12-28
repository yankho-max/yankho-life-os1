-- Yankho Life OS — Migration 0008: Integrations Centre, Encrypted Credential Vault, Sync Cursors & Unified External Context
-- PENDING — Do NOT apply automatically until migrations 0001–0002 compatibility and 0003–0007 are verified live.
-- CRITICAL SECURITY GUARANTEE: integrations.credential_vault has ZERO browser/authenticated privileges (service_role only).

do $$
begin
  if to_regprocedure('core.is_workspace_member(uuid)') is null then
    raise exception 'Migration 0008 aborted: core.is_workspace_member(uuid) missing. Apply migration 0004 first.';
  end if;
end $$;

create schema if not exists integrations;
revoke all on schema integrations from public, anon;
grant usage on schema integrations to authenticated;

-- 1. Provider catalog
create table if not exists integrations.providers (
  id text primary key,
  display_name text not null,
  vendor text not null,
  category text not null,
  auth_type text not null default 'oauth2_pkce' check (auth_type in ('oauth2_pkce','oauth2_code')),
  read_scopes text[] not null default '{}',
  write_scopes text[] not null default '{}',
  implementation_status text not null check (implementation_status in ('implemented','planned')),
  webhook_supported boolean not null default false,
  documentation_url text not null default ''
);

insert into integrations.providers (id, display_name, vendor, category, auth_type, read_scopes, write_scopes, implementation_status, webhook_supported, documentation_url)
values
  ('google_calendar', 'Google Calendar', 'Google', 'Scheduling', 'oauth2_pkce',
   array['https://www.googleapis.com/auth/calendar.events.readonly'],
   array['https://www.googleapis.com/auth/calendar.events'],
   'implemented', true, 'https://developers.google.com/calendar/api/guides/overview'),
  ('gmail', 'Gmail', 'Google', 'Email', 'oauth2_pkce',
   array['https://www.googleapis.com/auth/gmail.readonly'],
   array['https://www.googleapis.com/auth/gmail.send'],
   'planned', true, 'https://developers.google.com/gmail/api/guides'),
  ('google_drive', 'Google Drive', 'Google', 'Documents', 'oauth2_pkce',
   array['https://www.googleapis.com/auth/drive.metadata.readonly'],
   array['https://www.googleapis.com/auth/drive.file'],
   'planned', true, 'https://developers.google.com/drive/api/guides/about-sdk'),
  ('google_contacts', 'Google Contacts', 'Google', 'People', 'oauth2_pkce',
   array['https://www.googleapis.com/auth/contacts.readonly'],
   array['https://www.googleapis.com/auth/contacts'],
   'planned', false, 'https://developers.google.com/people'),
  ('microsoft_outlook', 'Microsoft Outlook & Calendar', 'Microsoft', 'Email & Scheduling', 'oauth2_pkce',
   array['Calendars.Read','Mail.Read','offline_access'],
   array['Calendars.ReadWrite','Mail.Send'],
   'planned', true, 'https://learn.microsoft.com/en-us/graph/overview'),
  ('github', 'GitHub', 'GitHub', 'Engineering', 'oauth2_code',
   array['read:user','repo:status'],
   array['repo'],
   'planned', true, 'https://docs.github.com/en/apps/oauth-apps')
on conflict (id) do update set
  display_name = excluded.display_name,
  read_scopes = excluded.read_scopes,
  write_scopes = excluded.write_scopes,
  implementation_status = excluded.implementation_status,
  webhook_supported = excluded.webhook_supported;

-- 2. Connection metadata (NO secrets or raw tokens ever stored here)
create table if not exists integrations.connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider_id text not null references integrations.providers(id) on delete restrict,
  status text not null default 'disconnected' check (status in ('disconnected','connected','error','expired','revoked')),
  external_account_id text,
  external_account_label text,
  granted_scopes text[] not null default '{}',
  read_enabled boolean not null default true,
  write_enabled boolean not null default false,
  sync_enabled boolean not null default true,
  retention_days integer not null default 90 check (retention_days between 7 and 3650),
  health_status text not null default 'unknown' check (health_status in ('unknown','healthy','degraded','error')),
  last_sync_at timestamptz,
  last_sync_status text,
  last_error text,
  connected_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, provider_id)
);

-- 3. Encrypted credential vault (SERVICE-ROLE ONLY — ZERO browser client access)
create table if not exists integrations.credential_vault (
  connection_id uuid primary key references integrations.connections(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  access_token_enc text not null,
  refresh_token_enc text,
  encryption_iv text not null,
  encryption_tag text not null,
  key_version integer not null default 1,
  token_expires_at timestamptz,
  rotated_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- 4. Granular capability permission grants (read NEVER implies write)
create table if not exists integrations.permission_grants (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references integrations.connections(id) on delete cascade,
  capability text not null check (char_length(capability) between 2 and 80),
  granted boolean not null default false,
  requires_confirmation boolean not null default true,
  granted_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default timezone('utc', now()),
  unique (connection_id, capability)
);

-- 5. Incremental sync cursors (syncToken, pageToken, deltaLink)
create table if not exists integrations.sync_cursors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references integrations.connections(id) on delete cascade,
  resource_key text not null default 'primary',
  cursor_value text,
  last_synced_at timestamptz,
  last_status text,
  retry_count integer not null default 0,
  next_retry_at timestamptz,
  updated_at timestamptz not null default timezone('utc', now()),
  unique (connection_id, resource_key)
);

-- 6. Sync run history
create table if not exists integrations.sync_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references integrations.connections(id) on delete cascade,
  trigger_mode text not null check (trigger_mode in ('manual','background','webhook')),
  status text not null check (status in ('succeeded','partial','failed')),
  items_fetched integer not null default 0,
  items_upserted integer not null default 0,
  items_deleted integer not null default 0,
  conflicts integer not null default 0,
  error_message text,
  started_at timestamptz not null default timezone('utc', now()),
  completed_at timestamptz
);

-- 7. Normalized external source records with provenance & retention controls
create table if not exists integrations.external_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references integrations.connections(id) on delete cascade,
  provider_id text not null references integrations.providers(id) on delete restrict,
  external_id text not null,
  record_type text not null,
  title text not null,
  snippet text not null default '',
  source_url text not null default '',
  occurred_at timestamptz,
  ended_at timestamptz,
  source_updated_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  retention_expires_at timestamptz,
  fetched_at timestamptz not null default timezone('utc', now()),
  unique (connection_id, external_id)
);

create index if not exists idx_ext_records_ws_time on integrations.external_records (workspace_id, provider_id, occurred_at desc);

-- 8. Webhook subscription metadata
create table if not exists integrations.webhook_subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references integrations.connections(id) on delete cascade,
  channel_id text not null unique,
  resource_id text,
  verification_token_hash text not null,
  status text not null default 'active' check (status in ('active','expired','stopped')),
  expires_at timestamptz,
  created_at timestamptz not null default timezone('utc', now())
);

-- 9. Append-only integration audit events
create table if not exists integrations.audit_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid references integrations.connections(id) on delete set null,
  provider_id text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_int_audit_ws_time on integrations.audit_events (workspace_id, created_at desc);

-- 10. Persistent single-use OAuth 2.0 + PKCE state records (SERVICE-ROLE ONLY — ZERO browser client access)
create table if not exists integrations.oauth_states (
  state text primary key,
  nonce_hash text not null,
  code_verifier text not null,
  provider_id text not null references integrations.providers(id) on delete restrict,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  include_write_scope boolean not null default false,
  expires_at timestamptz not null,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_int_oauth_states_expires on integrations.oauth_states (expires_at);

-- Least-privilege table grants
revoke all on table
  integrations.providers,
  integrations.connections,
  integrations.credential_vault,
  integrations.permission_grants,
  integrations.sync_cursors,
  integrations.sync_history,
  integrations.external_records,
  integrations.webhook_subscriptions,
  integrations.audit_events,
  integrations.oauth_states
from public, anon, authenticated;

-- Browser clients: read providers, manage connection metadata/permissions/records strictly scoped to workspace
grant select on table integrations.providers to authenticated;
grant select, insert, update, delete on table integrations.connections to authenticated;
grant select, insert, update, delete on table integrations.permission_grants to authenticated;
grant select on table integrations.sync_cursors, integrations.sync_history, integrations.external_records, integrations.webhook_subscriptions to authenticated;
grant select, insert on table integrations.audit_events to authenticated;
-- NOTE: NO grants whatsoever on integrations.credential_vault or integrations.oauth_states for public, anon, or authenticated!

alter table integrations.providers enable row level security;
alter table integrations.connections enable row level security;
alter table integrations.credential_vault enable row level security;
alter table integrations.permission_grants enable row level security;
alter table integrations.sync_cursors enable row level security;
alter table integrations.sync_history enable row level security;
alter table integrations.external_records enable row level security;
alter table integrations.webhook_subscriptions enable row level security;
alter table integrations.audit_events enable row level security;
alter table integrations.oauth_states enable row level security;

drop policy if exists int_providers_read on integrations.providers;
create policy int_providers_read on integrations.providers for select to authenticated using (true);

drop policy if exists int_conn_select on integrations.connections;
create policy int_conn_select on integrations.connections for select to authenticated
  using (core.has_workspace_role(workspace_id, array['owner','admin']) or (core.is_workspace_member(workspace_id) and connected_by = auth.uid()));
drop policy if exists int_conn_write on integrations.connections;
create policy int_conn_write on integrations.connections for all to authenticated
  using (core.has_workspace_role(workspace_id, array['owner','admin']))
  with check (core.has_workspace_role(workspace_id, array['owner','admin']));

drop policy if exists int_grants_select on integrations.permission_grants;
create policy int_grants_select on integrations.permission_grants for select to authenticated
  using (
    core.has_workspace_role(workspace_id, array['owner','admin'])
    or (
      core.is_workspace_member(workspace_id)
      and exists (
        select 1 from integrations.connections c
        where c.id = integrations.permission_grants.connection_id
          and c.connected_by = auth.uid()
      )
    )
  );
drop policy if exists int_grants_write on integrations.permission_grants;
create policy int_grants_write on integrations.permission_grants for all to authenticated
  using (core.has_workspace_role(workspace_id, array['owner','admin']))
  with check (core.has_workspace_role(workspace_id, array['owner','admin']));

drop policy if exists int_cursors_select on integrations.sync_cursors;
create policy int_cursors_select on integrations.sync_cursors for select to authenticated
  using (
    core.has_workspace_role(workspace_id, array['owner','admin'])
    or (
      core.is_workspace_member(workspace_id)
      and exists (
        select 1 from integrations.connections c
        where c.id = integrations.sync_cursors.connection_id
          and c.connected_by = auth.uid()
      )
    )
  );
drop policy if exists int_history_select on integrations.sync_history;
create policy int_history_select on integrations.sync_history for select to authenticated
  using (
    core.has_workspace_role(workspace_id, array['owner','admin'])
    or (
      core.is_workspace_member(workspace_id)
      and exists (
        select 1 from integrations.connections c
        where c.id = integrations.sync_history.connection_id
          and c.connected_by = auth.uid()
      )
    )
  );
drop policy if exists int_records_select on integrations.external_records;
create policy int_records_select on integrations.external_records for select to authenticated
  using (
    core.has_workspace_role(workspace_id, array['owner','admin'])
    or (
      core.is_workspace_member(workspace_id)
      and exists (
        select 1 from integrations.connections c
        where c.id = integrations.external_records.connection_id
          and c.connected_by = auth.uid()
      )
    )
  );
drop policy if exists int_webhooks_select on integrations.webhook_subscriptions;
create policy int_webhooks_select on integrations.webhook_subscriptions for select to authenticated
  using (
    core.has_workspace_role(workspace_id, array['owner','admin'])
    or (
      core.is_workspace_member(workspace_id)
      and exists (
        select 1 from integrations.connections c
        where c.id = integrations.webhook_subscriptions.connection_id
          and c.connected_by = auth.uid()
      )
    )
  );

drop policy if exists int_audit_select on integrations.audit_events;
create policy int_audit_select on integrations.audit_events for select to authenticated using (core.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists int_audit_insert on integrations.audit_events;
create policy int_audit_insert on integrations.audit_events for insert to authenticated
  with check (core.is_workspace_member(workspace_id) and (actor_user_id is null or actor_user_id = auth.uid()));

-- updated_at triggers
drop trigger if exists trg_set_updated_at on integrations.connections;
create trigger trg_set_updated_at before update on integrations.connections for each row execute function core.set_updated_at();
drop trigger if exists trg_set_updated_at on integrations.credential_vault;
create trigger trg_set_updated_at before update on integrations.credential_vault for each row execute function core.set_updated_at();
drop trigger if exists trg_set_updated_at on integrations.sync_cursors;
create trigger trg_set_updated_at before update on integrations.sync_cursors for each row execute function core.set_updated_at();
