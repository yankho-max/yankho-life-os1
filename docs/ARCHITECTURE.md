# Architecture — Yankho Life OS

Yankho Life OS is built as a **modular monolith**:

- **Client (`src/`)**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Recharts, Lucide icons.
  - `src/types/os.ts`: Canonical typed domain models across all 13 modules.
  - `src/lib/modules.ts`: 13-module registry catalog driving sidebar, mobile drawer, and enable/disable toggles.
  - `src/lib/money.ts`: Strict integer minor-unit arithmetic and ISO currency formatting (`USD`, `GBP`, `EUR`, `MWK`, `ZAR`).
  - `src/lib/calculations.ts`: Pure calculations for habit streaks, weighted academic scores, GPA, notifications, and CSV export.
  - `src/lib/idb.ts`: IndexedDB persistence engine (`yankho_life_os_v1`) with graceful memory fallback.
  - `src/lib/sync.ts`: Offline operation queue with idempotency keys, coalescing, retry backoff, and conflict detection.
  - `src/lib/supabase.ts`: Public-key Supabase client wrapper.
  - `src/lib/store.tsx`: Unified `OSProvider` managing state, auth session, mutations, audit logging, and sync queue.
  - `src/modules/*`: 13 cohesive module views.
- **Server (`server.ts`, `server/ai/`)**: Express API + Vite dev middleware.
  - `/api/health`: Non-secret readiness check.
  - `/api/config/public`: Exposes public Supabase URL + boolean flags only.
  - `/api/ai/chat`: Yankho Intelligence orchestrator with provider-independent adapters (`GeminiAdapter` using `@google/genai`, `OpenAIAdapter`, `AnthropicAdapter`).
- **Database (`supabase/migrations/`)**: Versioned PostgreSQL migrations extending `0001` and `0002` with domain schemas, strict constraints, RLS helpers, and audit triggers.
