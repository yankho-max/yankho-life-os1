export interface RateLimitPolicy {
  name: string;
  windowMs: number;
  maxRequests: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxBuckets: number;

  constructor(maxBuckets = 2500) {
    this.maxBuckets = maxBuckets;
  }

  check(key: string, policy: RateLimitPolicy, nowMs = Date.now()): RateLimitCheckResult {
    const namespacedKey = `${policy.name}:${key}`;

    if (this.buckets.size >= this.maxBuckets) {
      for (const [k, list] of this.buckets.entries()) {
        const fresh = list.filter((t) => nowMs - t < policy.windowMs);
        if (fresh.length === 0) {
          this.buckets.delete(k);
        } else {
          this.buckets.set(k, fresh);
        }
      }
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (!oldestKey) break;
        this.buckets.delete(oldestKey);
      }
    }

    const timestamps = (this.buckets.get(namespacedKey) ?? []).filter(
      (t) => nowMs - t < policy.windowMs
    );

    if (timestamps.length >= policy.maxRequests) {
      this.buckets.set(namespacedKey, timestamps);
      const oldest = timestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + policy.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    timestamps.push(nowMs);
    this.buckets.set(namespacedKey, timestamps);
    return {
      allowed: true,
      remaining: Math.max(0, policy.maxRequests - timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.buckets.clear();
  }
}

export const RATE_LIMIT_POLICIES = {
  aiChat: { name: 'ai_chat', windowMs: 60_000, maxRequests: 30 },
  aiConfirm: { name: 'ai_confirm', windowMs: 60_000, maxRequests: 30 },
  jamesApi: { name: 'james_api', windowMs: 60_000, maxRequests: 90 },
  integrationsRead: { name: 'integrations_read', windowMs: 60_000, maxRequests: 60 },
  integrationsMutate: { name: 'integrations_mutate', windowMs: 60_000, maxRequests: 25 },
  oauthCallback: { name: 'oauth_callback', windowMs: 60_000, maxRequests: 30 },
  workspaceApi: { name: 'workspace_api', windowMs: 60_000, maxRequests: 40 },
  jobsApi: { name: 'jobs_api', windowMs: 60_000, maxRequests: 20 },
  pushApi: { name: 'push_api', windowMs: 60_000, maxRequests: 30 },
} as const satisfies Record<string, RateLimitPolicy>;

export function resolveRateLimitMode(): 'memory' {
  // Single Cloud Run instance / Netlify Function default; kept explicit for diagnostics & future Redis swap.
  return 'memory';
}
