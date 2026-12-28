# Deployment — Yankho Life OS

## Environment Variables
Copy `.env.example` and configure securely (never commit real secrets):
- `VITE_SUPABASE_URL` (public)
- `VITE_SUPABASE_ANON_KEY` (public anon key)
- `GEMINI_API_KEY` (server-only)
- `OPENAI_API_KEY` (optional server-only)
- `ANTHROPIC_API_KEY` (optional server-only)

## Netlify Deployment (Frontend SPA + PWA)
`netlify.toml` is preconfigured:
- Build command: `npm run build`
- Publish directory: `dist`
- SPA redirect to `/index.html`
- Security headers and immutable asset caching

Note: To use the server-side `/api/ai/chat` endpoint on Netlify, deploy the handler as a Netlify Function or host the Node/Express runtime (`server.ts`) on a Node-compatible host.

## Local / Container Runtime
- Development: `npm run dev` (`tsx server.ts` on `0.0.0.0:3000`)
- Production build: `npm run build`
- Production server: `NODE_ENV=production npm start`
