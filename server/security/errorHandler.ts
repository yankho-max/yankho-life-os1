import type express from 'express';

const SECRET_ENV_NAMES = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CREDENTIAL_ENCRYPTION_KEY',
  'SESSION_SECRET',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'MICROSOFT_CLIENT_SECRET',
  'GITHUB_CLIENT_SECRET',
  'JOB_SCHEDULER_SECRET',
  'VAPID_PRIVATE_KEY',
] as const;

export function redactKnownSecrets(text: string): string {
  let out = text;
  for (const name of SECRET_ENV_NAMES) {
    const val = (process.env[name] || '').trim();
    if (val.length >= 6) {
      out = out.split(val).join('[REDACTED]');
    }
  }
  return out;
}

export function getErrorStatusCode(err: unknown, fallback = 500): number {
  const raw = (err as { statusCode?: unknown; status?: unknown })?.statusCode ??
    (err as { status?: unknown })?.status;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 400 && raw <= 599) {
    return raw;
  }
  return fallback;
}

/**
 * Sends sanitized JSON errors to clients.
 * Any >= 500 internal error never exposes raw err.message or stack traces to callers.
 */
export function sendSafeError(
  res: express.Response,
  err: unknown,
  fallbackClientMessage: string,
  logContext: string
): void {
  const status = getErrorStatusCode(err, 500);
  const rawMessage = err instanceof Error ? err.message : fallbackClientMessage;
  const redacted = redactKnownSecrets(rawMessage);

  if (status >= 500) {
    console.error(`[${logContext}] (${status}):`, redacted);
  }

  // Upstream provider / persistence errors (502 / 503) carry actionable configuration hints
  // that are already sanitized (e.g. missing key name), whereas generic 500s are masked.
  const clientMessage =
    status === 500 ? fallbackClientMessage : redacted.slice(0, 400) || fallbackClientMessage;

  const errorCode =
    typeof (err as { errorCode?: unknown })?.errorCode === 'string'
      ? ((err as { errorCode: string }).errorCode)
      : undefined;

  res.status(status).json({
    error: clientMessage,
    ...(errorCode ? { errorCode } : {}),
  });
}
