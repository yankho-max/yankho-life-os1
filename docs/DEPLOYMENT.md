# Deployment — Yankho Life OS

## Environment Variables
Copy `.env.example` and configure securely (never commit real secrets):
- **Browser-safe (`VITE_*`)**:
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_ANON_KEY`
- **Server-only Supabase**:
  - `SUPABASE_URL`
  - `SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` (required when `NODE_ENV=production` for James, Integrations vault, OAuth states, and persistent confirmations)
- **Server-only Security & OAuth**:
  - `CREDENTIAL_ENCRYPTION_KEY` (minimum 32 chars / 64-hex AES-256-GCM key; required in production)
  - `SESSION_SECRET` (minimum 16 chars HMAC secret; required in production)
  - `GOOGLE_OAUTH_CLIENT_ID` & `GOOGLE_OAUTH_CLIENT_SECRET` (when enabling Google Calendar OAuth)
  - `APP_URL` (public base URL used for `/auth/callback` redirect URI and Origin validation)
- **Server-only AI Providers**:
  - `GEMINI_API_KEY` (optional `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`)

## Netlify / Static + Server Architecture
`netlify.toml` is preconfigured for the SPA + PWA frontend build:
- Build command: `npm run build`
- Publish directory: `dist`
- SPA redirect to `/index.html`

Because Yankho Intelligence, James persistence, OAuth callbacks (`/auth/callback`), and the encrypted credential vault require `server.ts` Express routes with server-side environment secrets, deploy `server.ts` on a Node-compatible host (or adapt API routes to serverless functions) when running `/api/*` and `/auth/callback`.

## Local / Container Runtime
- Development: `npm run dev` (`tsx server.ts` on `0.0.0.0:3000`)
- Type check: `npm run typecheck`
- Tests: `npm run test` (set `LIVE_SUPABASE_TEST=1` and `TEST_SUPABASE_*` to run live DB round-trip tests against a dedicated test workspace)
- Production build: `npm run build`
- Production server: `NODE_ENV=production npm start` (`node server.ts`, or `npx tsx server.ts` if running TS directly)
