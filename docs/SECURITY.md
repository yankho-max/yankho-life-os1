# Security Model — Yankho Life OS

1. **Zero secrets in client bundle or public config**:
   - Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (or legacy `VITE_SUPABASE_ANON_KEY`) are embedded into the Vite browser bundle (`src/`).
   - `GET /api/config/public` and `GET /api/ready` return boolean readiness indicators only; raw Supabase keys, service-role keys, AI API keys, encryption keys, and secrets are never serialized into responses or logs (`redactKnownSecrets()`).
2. **HTTP Security Headers & Rate Limiting (`server/app.ts`)**:
   - Sets `Content-Security-Policy` (allowing AI Studio iframe preview `frame-ancestors`, HTTPS/WSS Supabase origins, Google Fonts, and Workbox service worker), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and HTTPS-conditional `Strict-Transport-Security`.
   - Bounded `SlidingWindowRateLimiter` protects `/api/ai/*`, `/api/james/*`, `/api/integrations/*`, `/auth/callback`, `/api/workspace/*`, `/api/jobs/*`, and `/api/push/*` with `429` + `Retry-After`.
   - Generic `500` server errors mask internal messages/stack traces via `sendSafeError()`.
3. **Row Level Security & Ownership Isolation (All 44 Application Tables RLS-Enabled)**:
   - Workspace access authorizes strictly via `public.workspace_members` and `auth.uid()`.
   - User-editable JWT metadata (`user_metadata`) is never trusted for access control.
   - `SECURITY DEFINER` helper functions lock `search_path` and qualify column/parameter references.
   - Personal tables (`activity.*`, `james.memories`, `james.agent_runs`, `james.decisions`, `intelligence.execution_logs`) require strict user ownership both in live PostgreSQL RLS (`0001`–`0010`) and in `service_role` backend queries (`JamesRepository`, `buildUnifiedContext`).
   - Workspace membership endpoints (`/api/workspace/members`) enforce `owner`/`admin` RBAC and prevent demoting or removing the last workspace owner (`409`).
4. **Private Schema & Legacy Registry Privilege Hardening (`0011`, Prepared)**:
   - Foundation helpers originating from `0001`/`0002` (`private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`) are hardened in `supabase/migrations/0011_private_schema_and_legacy_registry_hardening.sql` (not yet applied to live production; see `docs/MIGRATION_RECONCILIATION.md`).
5. **Vault, OAuth Multi-Origin & Production Fail-Closed Persistence**:
   - `integrations.credential_vault` and `integrations.oauth_states` are inaccessible to `public`, `anon`, and `authenticated` roles and granted solely to `service_role` (`0008`, `0010`).
   - OAuth refresh/access tokens are encrypted at rest with AES-256-GCM (`CREDENTIAL_ENCRYPTION_KEY`) using independent random IVs per encrypted field (`encryptTokenSet`).
   - OAuth flows enforce PKCE `S256`, single-use expiring records in `integrations.oauth_states`, HttpOnly `SameSite=None; Secure` browser-bound nonce cookie validation, and `APP_URL` + `ALLOWED_APP_ORIGINS` origin validation.
   - In `NODE_ENV=production`, `getJamesRepository()`, `getIntegrationsStore()`, `getOAuthStateStore()`, `encryptTokenSet()`, and `issueConfirmationToken()` fail closed (`503` / throw) when required production secrets are missing.
6. **Scheduled Jobs & Confirmation Gates**:
   - `/api/jobs/*` accepts either a constant-time verified `JOB_SCHEDULER_SECRET` (`>= 16` chars) Bearer token or an authenticated workspace `owner`/`admin` Supabase JWT.
   - AI write/sensitive tools remain strictly behind HMAC-SHA256 expiring confirmation tokens (`intelligence.pending_confirmations`).
7. **Backup Integrity, Rendering & Financial Safety**:
   - v2 JSON backups include a SHA-256 checksum verified on import; merge imports resolve collisions non-destructively using timestamps.
   - React bindings prevent raw HTML injection; external Knowledge URLs are restricted to `http:` and `https:`.
   - Monetary amounts use integer minor units (`bigint`) with explicit ISO-417 currency codes.
