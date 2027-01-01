# Proposed Database Enhancements (Unapplied)

Files in `supabase/proposed/` are **not** active Supabase migrations and have **not** been applied to live project `zkqyiqnhigzpfaozygvj`.

- `0012_cloud_run_enhancements.sql`: Optional schema additions for persistent Web Push subscriptions (`core.push_subscriptions`) and Postgres-backed multi-instance rate limiting (`core.rate_limit_buckets`). Review with RLS audit tests before moving into `supabase/migrations/`.
