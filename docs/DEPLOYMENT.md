# Deployment — Yankho Life OS

## Environment Variables
Copy `.env.example` and configure securely (never commit real secrets):
- **Browser-safe (`VITE_*`, baked into `dist/` at Vite build time)**:
  - `VITE_SUPABASE_URL` (`https://zkqyiqnhigzpfaozygvj.supabase.co`)
  - `VITE_SUPABASE_PUBLISHABLE_KEY` (preferred; legacy `VITE_SUPABASE_ANON_KEY` is also supported as fallback)
- **Server-only Supabase**:
  - `SUPABASE_URL`
  - `SUPABASE_PUBLISHABLE_KEY` (or legacy `SUPABASE_ANON_KEY`)
  - `SUPABASE_SERVICE_ROLE_KEY` (required when `NODE_ENV=production` for James, Integrations vault, OAuth states, workspace member lookup, and persistent confirmations)
- **Server-only Security, Origins & OAuth**:
  - `CREDENTIAL_ENCRYPTION_KEY` (minimum 32 chars / 64-hex AES-256-GCM key; required in production)
  - `SESSION_SECRET` (minimum 16 chars HMAC secret; required in production)
  - `GOOGLE_OAUTH_CLIENT_ID` & `GOOGLE_OAUTH_CLIENT_SECRET` (when enabling Google Calendar OAuth)
  - `APP_URL` (primary public HTTPS origin, e.g. your Cloud Run URL; on Netlify falls back to `URL` / `DEPLOY_PRIME_URL`)
  - `ALLOWED_APP_ORIGINS` (comma-separated allowlisted origins for multi-origin Cloud Run + Netlify + custom domain OAuth flows)
- **Server-only AI Providers**:
  - `GEMINI_API_KEY` (primary; optional `GEMINI_MODEL` defaulting to `gemini-helium` and `GEMINI_API_VERSION` defaulting to `v1beta`)
  - Optional secondary providers: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`
- **Background Jobs & Web Push (Optional)**:
  - `JOB_SCHEDULER_SECRET` (minimum 16 chars Bearer secret for Cloud Scheduler invoking `POST /api/jobs/run`)
  - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (required for `/api/push/subscribe` Web Push registration)

## Production Runtime Architecture
Yankho Life OS uses a **Vite 8 React SPA + Express 4 (`server/app.ts` / `server.ts`)** full-stack architecture:
- **`dist/` (Vite + Workbox PWA)**: Static frontend assets, service worker (`dist/sw.js`), and `manifest.webmanifest`.
- **`server/app.ts` + `server.ts` (Express 4 backend)**: Serves:
  - `/api/health` (liveness probe & sanitized AI/Supabase configuration booleans)
  - `/api/ready` (production readiness probe — returns `503` in `NODE_ENV=production` if required secrets are missing)
  - `/api/config/public` (public capability summary; never exposes raw keys)
  - `/api/ai/*`, `/api/james/*`, `/api/integrations/*`, `/auth/callback`, `/api/workspace/*`, `/api/jobs/*`, `/api/push/*`
  - Static `dist/` with explicit `Cache-Control` headers (`no-cache, no-store, must-revalidate` for `index.html`, `sw.js`, `manifest.webmanifest`; `immutable` for `/assets/*`) and `SIGTERM`/`SIGINT` graceful shutdown.
- **`netlify/functions/api.ts` + `netlify.toml`**: Bridges `createApiApp()` to Netlify Functions via `serverless-http`.

## Google Cloud Run Container Build & Startup
- **`Dockerfile`**: Multi-stage `node:22-slim` image:
  1. **Builder stage**: Accepts `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_SUPABASE_ANON_KEY` as Docker `--build-arg`s during `npm run build` so Vite embeds browser-safe public settings into `dist/`.
  2. **Runner stage**: Installs runtime `dependencies` only (`npm ci --omit=dev --ignore-scripts`), copies `dist/`, `server.ts`, `server/`, `package.json`, drops privileges to `USER node`, listens on `PORT` (`8080` default), and health-checks `/api/health`.
- **Single-instance vs multi-instance**: Default rate limiting (`RATE_LIMIT_STORE=memory`) and ephemeral push subscription registry operate per Cloud Run container instance (`max-instances=1` preserves exact single-instance consistency on low traffic; scale out after adopting `supabase/proposed/0012_cloud_run_enhancements.sql` or Redis).

## Local Verification Commands
- Development: `npm run dev` (`tsx server.ts` on `0.0.0.0:3000`)
- Type check: `npm run typecheck`
- Tests: `npm run test` (live DB round-trip tests only run when `LIVE_SUPABASE_TEST=1`, `TEST_SUPABASE_WORKSPACE_CONFIRMED=1`, and `TEST_SUPABASE_*` env vars are explicitly provided)
- Production build: `npm run build`
- Production boot: `NODE_ENV=production PORT=8080 node server.ts`
