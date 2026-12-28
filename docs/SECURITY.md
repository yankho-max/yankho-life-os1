# Security Model — Yankho Life OS

1. **Zero secrets in client bundle**:
   - Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are read on the client.
   - `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, and `ANTHROPIC_API_KEY` remain strictly server-side (`process.env`).
2. **Row Level Security & Authorization**:
   - Policies authorize strictly via `public.workspace_memberships` and `auth.uid()`.
   - User-editable JWT metadata (`user_metadata`) is never trusted for access control.
   - `SECURITY DEFINER` helper functions lock `search_path`.
3. **Yankho Intelligence Tool Enforcement**:
   - Server classifies every tool call (`write` / `sensitive`).
   - Client never executes AI-proposed mutations silently; every creation, financial entry, or deletion requires explicit user confirmation.
4. **Input & Rendering Safety**:
   - React text bindings prevent raw HTML injection.
   - External URLs in Knowledge module are validated to allow only `http:` and `https:` schemes.
   - `/api/ai/chat` validates provider ID, agent ID, prompt length, and history structure.
5. **Financial Integrity**:
   - All monetary values are stored and aggregated as integer minor units with explicit ISO-4217 currencies.
