import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, Response } from 'express';

export interface SupabaseAuthUser {
  id: string;
  email: string;
  fullName: string;
  emailConfirmedAt: string;
}

export interface AuthenticatedRequest extends Request {
  user?: SupabaseAuthUser;
}

export interface AuthDiagnosticSummary {
  configured: boolean;
  missingVars: string[];
  urlValid: boolean;
  urlHost: string | null;
  keyFormat: 'sb_publishable' | 'jwt' | 'configured' | 'missing';
  hasViteFallbackVarsOnly: boolean;
  reason?: string;
}

class SupabaseAuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseAuthConfigError';
  }
}

let cachedClient: SupabaseClient | null = null;
let cachedEnvSignature = '';

function stripQuotesAndWhitespace(value: string | undefined): string {
  const trimmed = (value ?? '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function classifyKeyFormat(key: string): AuthDiagnosticSummary['keyFormat'] {
  if (!key) return 'missing';
  if (key.startsWith('sb_publishable_')) return 'sb_publishable';
  if (key.startsWith('eyJ')) return 'jwt';
  return 'configured';
}

export function getAuthDiagnosticSummary(): AuthDiagnosticSummary {
  const rawUrl = stripQuotesAndWhitespace(process.env.SUPABASE_URL).replace(/\/+$/, '');
  const rawKey = stripQuotesAndWhitespace(process.env.SUPABASE_ANON_KEY);

  const missingVars: string[] = [];
  if (!rawUrl) missingVars.push('SUPABASE_URL');
  if (!rawKey) missingVars.push('SUPABASE_ANON_KEY');

  const hasViteFallbackVarsOnly =
    missingVars.length > 0 &&
    Boolean(
      stripQuotesAndWhitespace(process.env.VITE_SUPABASE_URL) ||
        stripQuotesAndWhitespace(process.env.VITE_SUPABASE_ANON_KEY),
    );

  if (missingVars.length > 0) {
    return {
      configured: false,
      missingVars,
      urlValid: false,
      urlHost: null,
      keyFormat: classifyKeyFormat(rawKey),
      hasViteFallbackVarsOnly,
      reason: `Missing required environment variable(s): ${missingVars.join(', ')}`,
    };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return {
      configured: false,
      missingVars: [],
      urlValid: false,
      urlHost: null,
      keyFormat: classifyKeyFormat(rawKey),
      hasViteFallbackVarsOnly: false,
      reason: 'SUPABASE_URL is not a valid URL (expected https://<project>.supabase.co)',
    };
  }

  const isLocalHost = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLocalHost)) {
    return {
      configured: false,
      missingVars: [],
      urlValid: false,
      urlHost: parsedUrl.hostname,
      keyFormat: classifyKeyFormat(rawKey),
      hasViteFallbackVarsOnly: false,
      reason: `SUPABASE_URL must use https:// (found protocol ${parsedUrl.protocol})`,
    };
  }

  return {
    configured: true,
    missingVars: [],
    urlValid: true,
    urlHost: parsedUrl.hostname,
    keyFormat: classifyKeyFormat(rawKey),
    hasViteFallbackVarsOnly: false,
  };
}

export function logAuthStartupDiagnostics(): void {
  const summary = getAuthDiagnosticSummary();
  const hasUrl = !summary.missingVars.includes('SUPABASE_URL');
  const hasKey = !summary.missingVars.includes('SUPABASE_ANON_KEY');

  if (summary.configured) {
    console.log(
      `[FinSecure Auth] Startup check: authConfigured=true SUPABASE_URL=set (host=${summary.urlHost}) SUPABASE_ANON_KEY=set (format=${summary.keyFormat})`,
    );
    return;
  }

  console.error(
    `[FinSecure Auth] Startup check: authConfigured=false SUPABASE_URL=${hasUrl ? 'set' : 'missing'} SUPABASE_ANON_KEY=${hasKey ? 'set' : 'missing'} reason="${summary.reason}"`,
  );
  if (summary.hasViteFallbackVarsOnly) {
    console.error(
      '[FinSecure Auth] Detected VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY in environment, but the API requires SUPABASE_URL and SUPABASE_ANON_KEY.',
    );
  }
}

export function resetCachedSupabaseClient(): void {
  cachedClient = null;
  cachedEnvSignature = '';
}

function getSupabaseClient(): SupabaseClient {
  const supabaseUrl = stripQuotesAndWhitespace(process.env.SUPABASE_URL).replace(/\/+$/, '');
  const supabaseAnonKey = stripQuotesAndWhitespace(process.env.SUPABASE_ANON_KEY);
  const envSignature = `${supabaseUrl}::${supabaseAnonKey.length}`;

  if (cachedClient && cachedEnvSignature === envSignature) {
    return cachedClient;
  }

  const summary = getAuthDiagnosticSummary();
  if (!summary.configured) {
    throw new SupabaseAuthConfigError(
      summary.reason || 'SUPABASE_URL and SUPABASE_ANON_KEY must be configured in environment variables',
    );
  }

  cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  cachedEnvSignature = envSignature;

  return cachedClient;
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

function isSupabaseServiceOrKeyError(error: { name?: string; status?: number; message?: string }): boolean {
  if (isAuthRetryableFetchError(error)) return true;
  if (typeof error.status === 'number' && (error.status >= 500 || error.status === 0)) return true;
  const msg = (error.message || '').toLowerCase();
  if (msg.includes('invalid api key') || msg.includes('no api key found') || msg.includes('fetch failed')) {
    return true;
  }
  return false;
}

export type SupabaseClientProvider = () => Pick<SupabaseClient, 'auth'>;

export function createSupabaseAuthMiddleware(getClient: SupabaseClientProvider = getSupabaseClient) {
  return async function requireSupabaseAuth(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: 'Authorization Bearer token required' });
      return;
    }

    try {
      const supabase = getClient();
      const { data, error } = await supabase.auth.getUser(token);

      if (error) {
        if (isSupabaseServiceOrKeyError(error)) {
          console.error(
            `[FinSecure Auth] Upstream verification service error (name=${error.name || 'unknown'}, status=${error.status ?? 'none'}, msg=${error.message || 'unknown'})`,
          );
          res.status(503).json({ error: 'Authentication verification service unavailable' });
          return;
        }

        res.status(401).json({ error: 'Invalid or expired authentication token' });
        return;
      }

      if (!data.user) {
        res.status(401).json({ error: 'Invalid or expired authentication token' });
        return;
      }

      const userWithConfirm = data.user as typeof data.user & { confirmed_at?: string | null };
      const confirmedAt = data.user.email_confirmed_at || userWithConfirm.confirmed_at || null;

      if (!confirmedAt) {
        res.status(403).json({ error: 'Email verification required before accessing FinSecure APIs' });
        return;
      }

      const fullName =
        typeof data.user.user_metadata?.full_name === 'string'
          ? data.user.user_metadata.full_name
          : '';

      req.user = {
        id: data.user.id,
        email: data.user.email ?? '',
        fullName,
        emailConfirmedAt: confirmedAt,
      };

      next();
    } catch (err: unknown) {
      const errorObj = err as Error;
      if (err instanceof SupabaseAuthConfigError) {
        console.error(`[FinSecure Auth] Configuration error: ${errorObj.message}`);
      } else {
        console.error(
          `[FinSecure Auth] Unexpected verification error (name=${errorObj?.name || 'Error'}): ${errorObj?.message || 'unknown'}`,
        );
      }
      res.status(503).json({ error: 'Authentication verification service unavailable' });
    }
  };
}

export const requireSupabaseAuth = createSupabaseAuthMiddleware();
