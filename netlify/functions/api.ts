import serverless from 'serverless-http';
import { createApiApp, type CreateAppOptions } from '../../server/app.ts';

const FUNCTION_PREFIX = '/.netlify/functions/api';

export function normalizeNetlifyPath(rawPath: string): string {
  const input = (rawPath || '/').trim();
  let stripped = input;
  if (stripped === FUNCTION_PREFIX || stripped.startsWith(`${FUNCTION_PREFIX}/`)) {
    stripped = stripped.slice(FUNCTION_PREFIX.length) || '/';
  }
  if (!stripped.startsWith('/')) {
    stripped = `/${stripped}`;
  }
  if (stripped.startsWith('/api/') || stripped === '/api' || stripped.startsWith('/auth/callback')) {
    return stripped;
  }
  return `/api${stripped === '/' ? '/health' : stripped}`;
}

export interface NetlifyEventLike {
  path?: string;
  rawPath?: string;
  rawUrl?: string;
  httpMethod?: string;
  headers?: Record<string, string | undefined>;
  multiValueHeaders?: Record<string, string[] | undefined>;
  queryStringParameters?: Record<string, string | undefined> | null;
  multiValueQueryStringParameters?: Record<string, string[] | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export function createNetlifyHandler(options?: CreateAppOptions) {
  const app = createApiApp(options);
  const sls = serverless(app);

  return async (event: NetlifyEventLike, context: Record<string, unknown> = {}) => {
    const normalizedPath = normalizeNetlifyPath(event.rawPath || event.path || '/');
    let normalizedRawUrl = event.rawUrl;
    if (typeof event.rawUrl === 'string' && event.rawUrl.length > 0) {
      try {
        const parsed = new URL(event.rawUrl);
        parsed.pathname = normalizedPath;
        normalizedRawUrl = parsed.toString();
      } catch {
        normalizedRawUrl = event.rawUrl;
      }
    }

    const normalizedEvent = {
      ...event,
      path: normalizedPath,
      rawPath: normalizedPath,
      rawUrl: normalizedRawUrl,
    };

    return sls(normalizedEvent as never, context as never);
  };
}

export const handler = createNetlifyHandler();
