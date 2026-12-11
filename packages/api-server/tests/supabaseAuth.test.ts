import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { NextFunction, Response } from 'express';
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import {
  createSupabaseAuthMiddleware,
  getAuthDiagnosticSummary,
  logAuthStartupDiagnostics,
  resetCachedSupabaseClient,
  type AuthenticatedRequest,
} from '../src/supabaseAuth.js';

function createMockRes() {
  const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

describe('Supabase Auth Middleware — Error Classification & Token Verification', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetCachedSupabaseClient();
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_ANON_KEY;
  });

  afterEach(() => {
    resetCachedSupabaseClient();
    process.env = { ...savedEnv };
  });

  it('returns 401 when Authorization Bearer header is missing', async () => {
    const middleware = createSupabaseAuthMiddleware();
    const req = { headers: {} } as AuthenticatedRequest;
    const { res, state } = createMockRes();
    let calledNext = false;

    await middleware(req, res, (() => { calledNext = true; }) as NextFunction);

    assert.equal(calledNext, false);
    assert.equal(state.statusCode, 401);
    assert.deepEqual(state.body, { error: 'Authorization Bearer token required' });
  });

  it('returns 503 when SUPABASE_URL or SUPABASE_ANON_KEY is missing', async () => {
    process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
    const summary = getAuthDiagnosticSummary();
    assert.equal(summary.configured, false);
    assert.deepEqual(summary.missingVars, ['SUPABASE_URL', 'SUPABASE_ANON_KEY']);
    assert.equal(summary.hasViteFallbackVarsOnly, true);

    const middleware = createSupabaseAuthMiddleware();
    const req = { headers: { authorization: 'Bearer some.jwt.token' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();

    await middleware(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
    assert.deepEqual(state.body, { error: 'Authentication verification service unavailable' });
  });

  it('returns 503 when SUPABASE_URL uses invalid scheme or malformed URL', async () => {
    process.env.SUPABASE_URL = 'not-a-valid-url';
    process.env.SUPABASE_ANON_KEY = 'sb_publishable_example';
    const summary = getAuthDiagnosticSummary();
    assert.equal(summary.configured, false);
    assert.equal(summary.urlValid, false);

    const middleware = createSupabaseAuthMiddleware();
    const req = { headers: { authorization: 'Bearer some.jwt.token' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();

    await middleware(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
    assert.deepEqual(state.body, { error: 'Authentication verification service unavailable' });
  });

  it('returns 503 when Supabase client reports AuthRetryableFetchError (network outage)', async () => {
    const middleware = createSupabaseAuthMiddleware(() => ({
      auth: {
        async getUser() {
          return { data: { user: null }, error: new AuthRetryableFetchError('fetch failed', 0) };
        },
      } as never,
    }));

    const req = { headers: { authorization: 'Bearer valid.looking.jwt' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();

    await middleware(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
    assert.deepEqual(state.body, { error: 'Authentication verification service unavailable' });
  });

  it('returns 503 when Supabase rejects the server API key (Invalid API key)', async () => {
    const middleware = createSupabaseAuthMiddleware(() => ({
      auth: {
        async getUser() {
          return { data: { user: null }, error: new AuthApiError('Invalid API key', 401, undefined) };
        },
      } as never,
    }));

    const req = { headers: { authorization: 'Bearer valid.looking.jwt' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();

    await middleware(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
    assert.deepEqual(state.body, { error: 'Authentication verification service unavailable' });
  });

  it('returns 401 when Supabase rejects an invalid or expired user JWT', async () => {
    const middleware = createSupabaseAuthMiddleware(() => ({
      auth: {
        async getUser() {
          return { data: { user: null }, error: new AuthApiError('invalid JWT', 403, undefined) };
        },
      } as never,
    }));

    const req = { headers: { authorization: 'Bearer expired.or.bad.jwt' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();

    await middleware(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.deepEqual(state.body, { error: 'Invalid or expired authentication token' });
  });

  it('returns 403 when user email is not verified', async () => {
    const middleware = createSupabaseAuthMiddleware(() => ({
      auth: {
        async getUser() {
          return {
            data: {
              user: {
                id: 'user-1',
                email: 'user@example.com',
                email_confirmed_at: null,
                user_metadata: { full_name: 'Test User' },
              },
            },
            error: null,
          };
        },
      } as never,
    }));

    const req = { headers: { authorization: 'Bearer unverified.jwt' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();

    await middleware(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 403);
    assert.deepEqual(state.body, { error: 'Email verification required before accessing FinSecure APIs' });
  });

  it('attaches authenticated user and calls next() for verified Supabase users', async () => {
    const middleware = createSupabaseAuthMiddleware(() => ({
      auth: {
        async getUser() {
          return {
            data: {
              user: {
                id: 'user-verified-1',
                email: 'verified@example.com',
                email_confirmed_at: '2026-12-10T10:00:00Z',
                user_metadata: { full_name: 'Aarav Test' },
              },
            },
            error: null,
          };
        },
      } as never,
    }));

    const req = { headers: { authorization: 'Bearer valid.jwt' } } as AuthenticatedRequest;
    const { res, state } = createMockRes();
    let calledNext = false;

    await middleware(req, res, (() => { calledNext = true; }) as NextFunction);

    assert.equal(calledNext, true);
    assert.equal(state.statusCode, 200);
    assert.deepEqual(req.user, {
      id: 'user-verified-1',
      email: 'verified@example.com',
      fullName: 'Aarav Test',
      emailConfirmedAt: '2026-12-10T10:00:00Z',
    });
  });

  it('logs startup auth diagnostic status cleanly without exposing secret values', () => {
    const logs: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => logs.push(args.map(String).join(' '));

    try {
      logAuthStartupDiagnostics();
      const secretKey = 'sb_publishable_secret_value_should_never_log';
      process.env.SUPABASE_URL = 'https://pvjlhrcrcqxwgpatvzzk.supabase.co';
      process.env.SUPABASE_ANON_KEY = secretKey;
      logAuthStartupDiagnostics();

      assert.ok(logs.some((l) => l.includes('authConfigured=false SUPABASE_URL=missing SUPABASE_ANON_KEY=missing')));
      assert.ok(logs.some((l) => l.includes('authConfigured=true SUPABASE_URL=set (host=pvjlhrcrcqxwgpatvzzk.supabase.co) SUPABASE_ANON_KEY=set (format=sb_publishable)')));
      assert.ok(logs.every((l) => !l.includes(secretKey)));
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  });
});
