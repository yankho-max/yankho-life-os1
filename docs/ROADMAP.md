# Roadmap — Yankho Life OS

## Completed in Current Delivery
- App shell, responsive desktop/mobile navigation, dual Light/Dark themes, and canonical 15-module catalogue (`core.module_catalog` verified live + `MODULE_REGISTRY` + `normalizeEnabledModules`), cleanly superseding the legacy 13-entry `public.module_registry` table.
- All domain modules (Command Centre, Goals, Habits, Academics, Finance, Projects, Wellness, Career, Relationships, Knowledge, Experiences, Analytics, James Core, Integrations, Administration) with IndexedDB offline caching, queued sync, conflict detection, and PWA installability.
- Activity Capture & Universal Timers (`activity.records`, append-only `activity.revisions`, `activity.preferences`) with cross-midnight splitting, timezone-safe corrections, and paginated cloud reads.
- James Core server persistence (`server/james/*`), HMAC confirmation tokens persisted in `intelligence.pending_confirmations`, AI orchestrator tool/role allowlists, and strict user ownership across memories, runs, decisions, and unified context.
- Integrations Centre (`server/integrations/*`) with Google Calendar OAuth 2.0 + PKCE `S256`, persistent single-use expiring `integrations.oauth_states`, AES-256-GCM encrypted `integrations.credential_vault`, incremental `syncToken` sync, safe disconnect/revocation, and audit events.
- Migrations `0001`–`0010` applied live across 44 RLS-enabled application tables, plus corrective migration `0011_private_schema_and_legacy_registry_hardening.sql` prepared for approval.

## Remaining Live / External Steps
1. Review and apply `0011_private_schema_and_legacy_registry_hardening.sql` (hardening `private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`, and legacy `public.module_registry`).
2. Provision production runtime secrets (`SUPABASE_SERVICE_ROLE_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `SESSION_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GEMINI_API_KEY`) on the server host.
3. Execute `tests/supabaseLive.integration.test.ts` against dedicated test accounts and a dedicated test workspace following `docs/LIVE_TESTING.md` (**live tests remain pending until executed**).
4. Implement remaining `planned` external connectors (`gmail`, `google_drive`, `google_contacts`, `microsoft_outlook`, `github`) once OAuth apps are approved.
