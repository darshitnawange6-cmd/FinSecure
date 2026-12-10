import { createClient, type SupabaseClient } from '@supabase/supabase-js';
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

let cachedClient: SupabaseClient | null = null;

function getSupabaseClient(): SupabaseClient {
  if (cachedClient) return cachedClient;

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY must be configured in environment variables');
  }

  cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return cachedClient;
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

export async function requireSupabaseAuth(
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
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser(token);

    if (error || !data.user) {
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
    console.error('[FinSecure Auth] Supabase token verification error:', (err as Error).message);
    res.status(500).json({ error: 'Authentication verification service unavailable' });
  }
}
