# Roadmap — Yankho Life OS

## Completed in Current Delivery
- Stage 1: Workspace inspection, Vite/React/TS/Tailwind v4 migration, environment verification.
- Stage 2: Modular app shell, responsive Sidebar & Mobile bottom navigation, dual theme, Supabase Auth client wiring.
- Stage 3: Functional persistent Command Centre, Goals, Habits, Academics, Finance, Projects, and Analytics.
- Stage 4: Yankho Intelligence server orchestrator, Gemini/OpenAI/Anthropic adapters, tool registry, confirmation gates, execution logs.
- Stage 5: Functional persistent Wellness, Career, Relationships, Knowledge, Experiences, and Administration modules.
- Stage 6: IndexedDB offline store, queued ops with idempotency keys, conflict detection, PWA manifest/icons/install prompt, offline banner.
- Stage 7: TypeScript strict checks, Vitest unit tests, production build, Netlify config, full documentation suite.

## Next Steps Requiring Live Credentials / External Actions
1. Configure `VITE_SUPABASE_ANON_KEY` in environment secrets and apply migrations `0003`–`0006` to `zkqyiqnhigzpfaozygvj`.
2. Wire live Supabase table push/pull inside `retrySyncQueue` and Supabase Realtime channels once migrations are applied and PostgREST schemas are exposed.
3. Configure `GEMINI_API_KEY` (and optional OpenAI/Anthropic keys) in server secrets to activate live LLM calls in Yankho Intelligence.
4. Connect and push repository to `yankho-max/yankho-life-os1` on GitHub and deploy to Netlify.
5. Add automated Playwright E2E and Supabase RLS pgTAP tests against staging.
