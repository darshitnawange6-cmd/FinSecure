import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.FINSECURE_DISABLE_AUTOSTART = 'true';

const PRODUCTION_ORIGINS = [
  'https://fin-secure-i15p.vercel.app',
  'https://fin-secure-i15p-git-main-darshitnawange6-cmd.vercel.app',
];

const { app, isOriginAllowed, parseAllowedOrigins } = await import('../src/index.js');

function sendRequest(
  port: number,
  path: string,
  method: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('Express CORS & Preflight Configuration', () => {
  let server: http.Server;
  let port = 0;

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        port = (server.address() as AddressInfo).port;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('parses comma-separated CORS_ORIGIN values with trimming and rejects wildcards', () => {
    const parsed = parseAllowedOrigins(
      ' https://fin-secure-i15p.vercel.app/ , https://fin-secure-i15p-git-main-darshitnawange6-cmd.vercel.app , * , https://custom.example.com/ ',
      false,
    );
    assert.ok(parsed.includes('https://fin-secure-i15p.vercel.app'));
    assert.ok(parsed.includes('https://fin-secure-i15p-git-main-darshitnawange6-cmd.vercel.app'));
    assert.ok(parsed.includes('https://custom.example.com'));
    assert.ok(!parsed.includes('*'));
  });

  it('allows both exact production origins and rejects untrusted origins', () => {
    for (const origin of PRODUCTION_ORIGINS) {
      assert.equal(isOriginAllowed(origin), true);
      assert.equal(isOriginAllowed(`${origin}/`), true);
    }
    assert.equal(isOriginAllowed('*'), false);
    assert.equal(isOriginAllowed('https://evil.example.com'), false);
    assert.equal(isOriginAllowed('https://fin-secure-i15p.vercel.app.evil.com'), false);
  });

  it('responds 204 to OPTIONS preflight on /api/agents, /api/stats, and /api/audit for both Vercel origins', async () => {
    for (const origin of PRODUCTION_ORIGINS) {
      for (const endpoint of ['/api/agents', '/api/stats', '/api/audit?limit=100']) {
        const res = await sendRequest(port, endpoint, 'OPTIONS', {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'Authorization, Content-Type',
        });

        assert.equal(res.status, 204);
        assert.equal(res.headers['access-control-allow-origin'], origin);
        assert.equal(res.headers['access-control-allow-credentials'], undefined);

        const allowMethods = String(res.headers['access-control-allow-methods'] || '');
        assert.ok(allowMethods.includes('GET'));
        assert.ok(allowMethods.includes('POST'));
        assert.ok(allowMethods.includes('OPTIONS'));

        const allowHeaders = String(res.headers['access-control-allow-headers'] || '');
        assert.ok(allowHeaders.includes('Authorization'));
        assert.ok(allowHeaders.includes('Content-Type'));
      }
    }
  });

  it('executes CORS before requireSupabaseAuth on GET endpoints for both Vercel origins', async () => {
    for (const origin of PRODUCTION_ORIGINS) {
      for (const endpoint of ['/api/agents', '/api/stats', '/api/audit?limit=100']) {
        const res = await sendRequest(port, endpoint, 'GET', {
          Origin: origin,
        });

        assert.equal(res.status, 401);
        assert.equal(res.headers['access-control-allow-origin'], origin);
        assert.deepEqual(JSON.parse(res.body), { error: 'Authorization Bearer token required' });
      }
    }
  });

  it('does not emit Access-Control-Allow-Origin for untrusted origins', async () => {
    const preflight = await sendRequest(port, '/api/agents', 'OPTIONS', {
      Origin: 'https://untrusted.example.com',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'Authorization',
    });
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);

    const getRes = await sendRequest(port, '/api/stats', 'GET', {
      Origin: 'https://untrusted.example.com',
    });
    assert.equal(getRes.status, 401);
    assert.equal(getRes.headers['access-control-allow-origin'], undefined);
  });

  it('serves GET /health with public status payload and CORS headers for both origins', async () => {
    for (const origin of PRODUCTION_ORIGINS) {
      const res = await sendRequest(port, '/health', 'GET', {
        Origin: origin,
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers['access-control-allow-origin'], origin);

      const json = JSON.parse(res.body) as Record<string, unknown>;
      assert.equal(json.status, 'ok');
      assert.equal(json.service, 'finsecure-api');
      assert.equal(json.network, 'polygon-amoy');
      assert.equal(json.chainId, 80002);
      assert.equal(typeof json.authConfigured, 'boolean');
      assert.equal(typeof json.corsEnvConfigured, 'boolean');
      assert.ok(Array.isArray(json.allowedOrigins));
    }
  });

  it('logs OPTIONS diagnostic info without exposing tokens or credentials', async () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));

    try {
      const secretBearer = 'Bearer secret_token_value_never_logged';
      await sendRequest(port, '/api/audit?limit=100', 'OPTIONS', {
        Origin: 'https://fin-secure-i15p-git-main-darshitnawange6-cmd.vercel.app',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization, Content-Type',
        Authorization: secretBearer,
      });

      const corsLog = logs.find((l) => l.includes('[FinSecure CORS] OPTIONS /api/audit?limit=100'));
      assert.ok(corsLog);
      assert.ok(corsLog.includes('origin=https://fin-secure-i15p-git-main-darshitnawange6-cmd.vercel.app'));
      assert.ok(corsLog.includes('matched=true'));
      assert.ok(corsLog.includes('allowedOrigins='));
      assert.ok(logs.every((l) => !l.includes('secret_token_value_never_logged')));
    } finally {
      console.log = origLog;
    }
  });
});
