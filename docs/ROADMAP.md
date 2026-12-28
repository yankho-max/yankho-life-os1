# Roadmap — Yankho Life OS

## Completed in Current Delivery
- App shell, responsive desktop/mobile navigation, dual Light/Dark themes, and canonical 15-module registry (`MODULE_REGISTRY` + `core.module_catalog` + `normalizeEnabledModules`).
- All domain modules (Command Centre, Goals, Habits, Academics, Finance, Projects, Wellness, Career, Relationships, Knowledge, Experiences, Analytics, James Core, Integrations, Administration) with IndexedDB offline caching, queued sync, conflict detection, and PWA installability.
- Activity Capture & Universal Timers (`activity.records`, append-only `activity.revisions`, `activity.preferences`) with cross-midnight splitting, timezone-safe corrections, and paginated cloud reads.
- James Core server persistence (`server/james/*`), HMAC confirmation tokens persisted in `intelligence.pending_confirmations`, AI orchestrator tool/role allowlists, and strict user ownership across memories, runs, decisions, and unified context.
- Integrations Centre (`server/integrations/*`) with Google Calendar OAuth 2.0 + PKCE `S256`, persistent single-use expiring `integrations.oauth_states`, AES-256-GCM encrypted `integrations.credential_vault`, incremental `syncToken` sync, safe disconnect/revocation, and audit events.
- Hardened SQL migrations `0003`–`0010` including reconciled `0004` security helpers and `0010` `service_role`-only vault privileges.

## Remaining Live / External Steps
1. Verify live `private` schema grants (via SQL query in `docs/DATABASE.md`) and verify PostgREST exposed schemas include `public, core, academics, finance, projects, wellness, life, knowledge, automation, intelligence, audit, james, integrations, activity`.
2. Provision production runtime secrets (`SUPABASE_SERVICE_ROLE_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `SESSION_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GEMINI_API_KEY`) on the server host.
3. Run `LIVE_SUPABASE_TEST=1 TEST_SUPABASE_* ... npm run test` against a dedicated test workspace to execute live round-trip and secondary-user RLS checks.
4. Implement remaining `planned` external connectors (`gmail`, `google_drive`, `google_contacts`, `microsoft_outlook`, `github`) once OAuth apps are approved.
