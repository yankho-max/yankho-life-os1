# Live Integration Testing Procedure — Yankho Life OS

Target Supabase project: `zkqyiqnhigzpfaozygvj` (`eu-west-1`, `https://zkqyiqnhigzpfaozygvj.supabase.co`).

**Live tests remain pending until executed against dedicated test accounts in a dedicated test workspace.**

## Safety Rules
- **Never run live tests against personal/production user accounts or workspaces.** Create two dedicated test users (`test-owner` and `test-member`) and one dedicated empty test workspace (`TEST_WORKSPACE_ID`) via Supabase Auth & SQL Editor.
- **Explicit production-workspace guard**: `TEST_WORKSPACE_ID` must be an explicit UUID (the suite refuses auto-resolved workspaces), AND either `TEST_SUPABASE_WORKSPACE_CONFIRMED=1` must be set or the workspace name in `core.workspace_settings` must clearly contain `test`, `sandbox`, `staging`, or `qa`.
- **Never paste passwords, `SERVICE_ROLE` keys, or real OAuth tokens into chat, source code, or commits.** Export them strictly in your local shell environment (`LIVE_SUPABASE_TEST=1`) only for the duration of the test command.
- `tests/supabaseLive.integration.test.ts` tags synthetic rows with a per-run `testRunId`, tracks exact IDs/state tokens created per table (including `activity.records`, `activity.revisions`, `james.memories`, `integrations.connections`, `integrations.credential_vault`, `integrations.oauth_states`, `intelligence.pending_confirmations`, `james.agent_runs`, and `james.decisions`), snapshots and restores `activity.preferences`, and isolates each cleanup table call in `afterAll()` so partial failures never abort cleanup or delete unrelated workspace/user rows.

## Prerequisites (One-Time Setup in Dedicated Test Workspace)
1. Create two dedicated test accounts in **Supabase Auth → Users** (no real personal data):
   - Primary test user (`owner` of the dedicated test workspace)
   - Secondary test user (`member` of the dedicated test workspace, for cross-user RLS verification)
2. Create one dedicated test workspace row in `public.workspaces` and insert both users into `public.workspace_members` (`owner` and `member`).
3. Confirm migrations `0001`–`0010` are applied (and optionally test `0011` in staging first) and PostgREST exposed schemas include:
   `public, core, academics, finance, projects, wellness, life, knowledge, automation, intelligence, audit, james, integrations, activity`

## Running the Live Integration Suite Locally
Run from your local terminal without writing secrets to disk:

```bash
LIVE_SUPABASE_TEST=1 \
TEST_SUPABASE_WORKSPACE_CONFIRMED=1 \
TEST_SUPABASE_URL="https://zkqyiqnhigzpfaozygvj.supabase.co" \
TEST_SUPABASE_ANON_KEY="<anon-key>" \
TEST_SUPABASE_EMAIL="<dedicated-test-owner-email>" \
TEST_SUPABASE_PASSWORD="<dedicated-test-owner-password>" \
TEST_WORKSPACE_ID="<dedicated-test-workspace-uuid>" \
TEST_SECONDARY_SUPABASE_EMAIL="<dedicated-test-member-email>" \
TEST_SECONDARY_SUPABASE_PASSWORD="<dedicated-test-member-password>" \
TEST_SUPABASE_SERVICE_ROLE_KEY="<service-role-key>" \
npx vitest run tests/supabaseLive.integration.test.ts
```

> If `TEST_SUPABASE_SERVICE_ROLE_KEY` is omitted, only the read-only canonical catalog / `workspace_settings` / vault-denial check runs; all write tests creating append-only `core.idempotency_keys` or `activity.revisions` (and server-side `james.*`/`integrations.*`/`intelligence.*` records) skip safely so zero test data is left behind.


## Verified Matrix Covered by `tests/supabaseLive.integration.test.ts`
1. **Authenticated Supabase reads & writes**: `public.tasks`, `public.daily_plans`, `public.goals`, `public.habits`, `public.habit_entries` push, pull, update, conflict detection (`409` / stale timestamp), idempotency key deduplication, and deletion.
2. **Cross-user isolation**: Secondary workspace member sees `0` rows from primary user's `activity.records`, `activity.revisions`, and `james.memories`.
3. **Activity records & revisions**: Push + paginated `fetchActivityPage` & `fetchActivityRevisionsPage` + `activity.preferences` + rejection of `UPDATE` on append-only `activity.revisions`.
4. **Workspace settings & canonical 15-module loading**: `core.workspace_settings` normalization and `fetchCanonicalModuleCatalog` against live `core.module_catalog` (all 15 slugs including `james` and `integrations`), plus confirming unauthenticated `anon` restrictions.
5. **James memory ownership & persistence**: Authenticated CRUD on `james.memories` + secondary user isolation + `SupabaseJamesStore` persistence across fresh client instances.
6. **Integration connection & OAuth-state persistence**: `SupabaseIntegrationsStore` connection upsert and `SupabaseOAuthStateStore` single-use creation, cross-instance consumption, replay rejection, and cleanup.
7. **Credential vault isolation**: Authenticated `anon`/`jwt` role denied on `integrations.credential_vault` and `integrations.oauth_states`, while `service_role` `SupabaseIntegrationsStore` encrypts/decrypts synthetic dummy tokens via AES-256-GCM.
8. **Persistent confirmations & replay protection**: `issueConfirmationToken` and `resolveConfirmationToken` persisted across fresh `SupabaseJamesStore` instances, rejecting replay resolution on an already-resolved confirmation.
