# Security Model — Yankho Life OS

1. **Zero secrets in client bundle**:
   - Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (or legacy `VITE_SUPABASE_ANON_KEY`) are exposed to the browser bundle (`src/`).
   - `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `SESSION_SECRET`, and OAuth client secrets (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, etc.) remain strictly server-side (`process.env`).
2. **Row Level Security & Ownership Isolation (All 44 Application Tables RLS-Enabled)**:
   - Workspace access authorizes strictly via `public.workspace_members` and `auth.uid()`.
   - User-editable JWT metadata (`user_metadata`) is never trusted for access control.
   - `SECURITY DEFINER` helper functions lock `search_path` and qualify column/parameter references.
   - Personal tables (`activity.*`, `james.memories`, `james.agent_runs`, `james.decisions`, `intelligence.execution_logs`) require strict user ownership (`user_id = auth.uid()` / `created_by = auth.uid()` / `edited_by = auth.uid()`), both in live PostgreSQL RLS (`0001`–`0010`) and in `service_role` backend queries (`JamesRepository`, `buildUnifiedContext`).
3. **Private Schema & Legacy Registry Privilege Hardening (`0011`, Prepared)**:
   - Foundation helpers originating from `0001`/`0002` (`private.handle_new_user()`, `private.is_workspace_member(uuid)`, `private.is_workspace_admin(uuid)`) are hardened in `0011_private_schema_and_legacy_registry_hardening.sql`: `PUBLIC` and `anon` privileges revoked, `authenticated` schema `USAGE` and `EXECUTE` preserved on the two RLS helper functions, `handle_new_user()` restricted to trigger usage, and legacy 13-entry `public.module_registry` locked to `SELECT`-only for `authenticated`.
4. **Vault, OAuth & Production Fail-Closed Persistence**:
   - `integrations.credential_vault` and `integrations.oauth_states` are inaccessible to `public`, `anon`, and `authenticated` roles and granted solely to `service_role` (`0008`, `0010`).
   - OAuth refresh/access tokens are encrypted at rest with AES-256-GCM (`CREDENTIAL_ENCRYPTION_KEY`) using independent random IVs per encrypted field (`encryptTokenSet`).
   - OAuth flows enforce PKCE `S256`, single-use expiring records in `integrations.oauth_states`, HttpOnly `SameSite=None; Secure` browser-bound nonce cookie validation, and `APP_URL` origin checks.
   - In `NODE_ENV=production`, `getJamesRepository()`, `getIntegrationsStore()`, `getOAuthStateStore()`, `encryptTokenSet()`, and `issueConfirmationToken()` fail closed (`503` / throw) when Supabase service-role credentials, `CREDENTIAL_ENCRYPTION_KEY`, or `SESSION_SECRET` are missing—never silently falling back to in-memory stores.
5. **Yankho Intelligence Tool Enforcement**:
   - Server classifies every tool call (`write` / `sensitive`) and issues HMAC-SHA256 signed, expiring single-use confirmations persisted in `intelligence.pending_confirmations`.
   - Approval (`/api/ai/confirm`) is separated from execution and never claims execution succeeded unless executed server-side.
6. **Input, Rendering & Financial Safety**:
   - React bindings prevent raw HTML injection; external Knowledge URLs are restricted to `http:` and `https:`.
   - Monetary amounts use integer minor units (`bigint`) with explicit ISO-4217 currency codes.
