# Deployment — Yankho Life OS

## Environment Variables
Copy `.env.example` and configure securely (never commit real secrets):
- **Browser-safe (`VITE_*`, baked into `dist/` at Vite build time)**:
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_PUBLISHABLE_KEY` (preferred; legacy `VITE_SUPABASE_ANON_KEY` is also supported as fallback)
- **Server-only Supabase**:
  - `SUPABASE_URL`
  - `SUPABASE_PUBLISHABLE_KEY` (or legacy `SUPABASE_ANON_KEY`)
  - `SUPABASE_SERVICE_ROLE_KEY` (required when `NODE_ENV=production` for James, Integrations vault, OAuth states, and persistent confirmations)
- **Server-only Security & OAuth**:
  - `CREDENTIAL_ENCRYPTION_KEY` (minimum 32 chars / 64-hex AES-256-GCM key; required in production)
  - `SESSION_SECRET` (minimum 16 chars HMAC secret; required in production)
  - `GOOGLE_OAUTH_CLIENT_ID` & `GOOGLE_OAUTH_CLIENT_SECRET` (when enabling Google Calendar OAuth)
  - `APP_URL` (public base URL used for `/auth/callback` redirect URI and Origin validation; on Netlify falls back to `URL` / `DEPLOY_PRIME_URL`)
- **Server-only AI Providers**:
  - `GEMINI_API_KEY` (optional `GEMINI_MODEL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`)

## Production Runtime Architecture & Hosting Audit
Yankho Life OS uses a **Vite 8 React SPA + Express 4 (`server/app.ts` / `server.ts`)** full-stack architecture:
- **`dist/` (Vite + Workbox PWA)**: Static frontend assets, service worker (`dist/sw.js`), and web manifest.
- **`server/app.ts` + `server.ts` (Express 4 backend)**: Serves `/api/health`, `/api/config/public`, `/api/ai/*`, `/api/james/*`, `/api/integrations/*`, `/auth/callback`, and static `dist/` when `NODE_ENV=production`.
- **`netlify/functions/api.ts` + `netlify.toml`**: Bridges Express `createApiApp()` to Netlify Functions via `serverless-http` (`node_bundler = "esbuild"`) and force-redirects `/api/*` and `/auth/callback` before the SPA `/* -> /index.html` fallback.

### Netlify Production Checklist
1. Configure browser build variables in Netlify (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`) and trigger a clean build (**Clear cache and deploy site**) so Vite injects them into `dist/`.
2. Configure server runtime variables in Netlify (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `GEMINI_API_KEY`, plus optional `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_OAUTH_*`).
3. Alternatively, run `NODE_ENV=production npm start` (`node server.ts` on **Node v22+**) on any Node host (Cloud Run, Railway, Fly.io, Render).

### Production Runtime Requirements & Operational Controls
- **Native Node v22 TypeScript boot**: `npm start` executes `node server.ts` directly in Node strip-only TS mode (constructor parameter properties are avoided across `server/` so Node v22+ boots without transpile steps).
- **Fail-closed production checks**: `NODE_ENV=production` rejects requests with `503` if `SUPABASE_SERVICE_ROLE_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, or `SESSION_SECRET` are missing or invalid.
- **Session & OAuth cookies**: OAuth state nonce cookies automatically set `Secure` and `SameSite=None` when `APP_URL` uses HTTPS or `NODE_ENV=production`, and `SameSite=Lax` for local HTTP development.
- **Rate limiting & logging**: Sliding-window rate limiters guard `/api/ai/*` (including `/api/ai/confirm`), `/api/james/*`, `/api/integrations/*`, and `/auth/callback` with bounded bucket storage (`MAX_RATE_BUCKETS = 2000`), while `500` errors log internally without leaking stack traces or secret material to clients.

## Local / Container Runtime
- Development: `npm run dev` (`tsx server.ts` on `0.0.0.0:3000`)
- Type check: `npm run typecheck`
- Tests: `npm run test` (set `LIVE_SUPABASE_TEST=1`, `TEST_SUPABASE_WORKSPACE_CONFIRMED=1`, and `TEST_SUPABASE_*` to run live DB round-trip tests against a dedicated test workspace)
- Production build: `npm run build`
- Production server: `NODE_ENV=production npm start` (`node server.ts` on Node v22+)

