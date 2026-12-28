# Testing — Yankho Life OS

Run the suite locally:

```bash
npm run typecheck
npm run test
npm run build
```

## Automated Coverage
- `tests/money.test.ts`: Minor-unit parsing, formatting, currency-isolated aggregation, net balance computation.
- `tests/calculations.test.ts`: Habit streak logic (including yesterday grace window), 7-day completion rate, weighted academic score, credit-weighted GPA, CSV escaping.
- `tests/sync.test.ts`: Sync queue idempotency deduplication, entity coalescing, exponential retry backoff, remote conflict detection.
- `tests/intelligence.test.ts`: Permission classification and confirmation-gate enforcement for every tool.

## Not Yet Executed Against Live Cloud
- Supabase Auth & RLS integration tests (pgTAP / live project) require live credentials for `zkqyiqnhigzpfaozygvj`.
- Live LLM provider calls require `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY` in server secrets.
