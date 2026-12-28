-- Yankho Life OS — Migration 0010: Service-Role Access for Integrations Credential Vault & OAuth States
-- Hardens server-only privileges on integrations.credential_vault and integrations.oauth_states.
-- Browser roles (public, anon, authenticated) MUST have zero access to these tables;
-- only the backend service_role may read or mutate encrypted credentials and single-use OAuth states.
-- Reconciled with live Supabase migration 0010_service_role_credential_vault_access.

do $$
begin
  if to_regclass('integrations.credential_vault') is null then
    raise exception 'Migration 0010 aborted: integrations.credential_vault missing. Apply migration 0008 first.';
  end if;
  if to_regclass('integrations.oauth_states') is null then
    raise exception 'Migration 0010 aborted: integrations.oauth_states missing. Apply migration 0008 first.';
  end if;
end $$;

grant usage on schema integrations to service_role;

grant select, insert, update, delete
  on table integrations.credential_vault
  to service_role;

grant select, insert, update, delete
  on table integrations.oauth_states
  to service_role;

revoke all
  on table integrations.credential_vault, integrations.oauth_states
  from public, anon, authenticated;

alter table integrations.credential_vault enable row level security;
alter table integrations.oauth_states enable row level security;
