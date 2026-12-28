import { createClient } from '@supabase/supabase-js';

export interface VerifiedPrincipal {
  userId: string;
  email: string | null;
  workspaceId: string;
  role: string;
}

export interface AuthCheckFailure {
  ok: false;
  status: number;
  error: string;
}

export interface AuthCheckSuccess {
  ok: true;
  principal: VerifiedPrincipal;
}

export type AuthCheckResult = AuthCheckSuccess | AuthCheckFailure;

export type RequestAuthenticator = (input: {
  authorizationHeader: string | undefined;
  workspaceId: string;
}) => Promise<AuthCheckResult>;

export interface ServerSupabaseVerifierConfig {
  url: string;
  key: string;
  keySource: 'publishable' | 'anon' | 'missing';
  configured: boolean;
}

export function resolveServerSupabaseVerifierConfig(
  env: Record<string, string | undefined> = process.env
): ServerSupabaseVerifierConfig {
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim();
  const publishable = (env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  const anon = (env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();
  const key = publishable || anon;
  const keySource: ServerSupabaseVerifierConfig['keySource'] = publishable
    ? 'publishable'
    : anon
    ? 'anon'
    : 'missing';

  return {
    url,
    key,
    keySource,
    configured: Boolean(url && key),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extractBearerToken(header: string | undefined): string | null {
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+([^\s]+)$/i);
  return match ? match[1] : null;
}

export const verifySupabaseWorkspaceAuth: RequestAuthenticator = async ({
  authorizationHeader,
  workspaceId,
}) => {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required. Provide a valid Supabase Bearer token.' };
  }

  if (!workspaceId || !UUID_RE.test(workspaceId)) {
    return { ok: false, status: 400, error: 'A valid workspaceId UUID is required.' };
  }

  const verifier = resolveServerSupabaseVerifierConfig();
  if (!verifier.configured) {
    return {
      ok: false,
      status: 503,
      error:
        'Server authentication verifier is not configured (missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY).',
    };
  }

  // Scope client to the caller's JWT so RLS enforces workspace isolation directly.
  const client = createClient(verifier.url, verifier.key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data: userData, error: userError } = await client.auth.getUser(token);
  if (userError || !userData?.user?.id) {
    return { ok: false, status: 401, error: 'Invalid or expired authentication token.' };
  }

  const userId = userData.user.id;
  // Authorize strictly via live table public.workspace_members — never user_metadata.
  const { data: members, error: memberError } = await client
    .from('workspace_members')
    .select('workspace_id, role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .limit(1);

  if (memberError) {
    return {
      ok: false,
      status: 403,
      error: `Workspace authorization failed: ${memberError.message}`,
    };
  }

  const membership = Array.isArray(members) ? members[0] : null;
  if (!membership || membership.workspace_id !== workspaceId) {
    return {
      ok: false,
      status: 403,
      error: 'Access denied: caller is not a member of the requested workspace.',
    };
  }

  return {
    ok: true,
    principal: {
      userId,
      email: userData.user.email ?? null,
      workspaceId,
      role: typeof membership.role === 'string' ? membership.role : 'member',
    },
  };
};
