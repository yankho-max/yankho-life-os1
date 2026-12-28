# Changelog — Yankho Life OS

## 1.0.0 — 2026-12-27
- Migrated imported single-file static foundation (`index.html`) into a full-stack modular monolith (React 19, TypeScript, Vite 8, Tailwind CSS v4, Express).
- Implemented all 13 persistent modules backed by IndexedDB with optional sample starter workspace loader.
- Added minor-unit multi-currency financial ledger with CSV export.
- Added real Recharts analytics computed strictly from stored workspace records.
- Added server-side Yankho Intelligence orchestrator with Gemini (`@google/genai`), OpenAI, and Anthropic adapters plus confirmation-gated tool execution.
- Authored versioned Supabase SQL migrations `0003`–`0006` preserving `0001` and `0002`.
- Added PWA support (`vite-plugin-pwa`, manifest, PNG icons, install prompt, offline indicator).
- Added Vitest unit tests, Netlify deployment config, and full `docs/` suite.
