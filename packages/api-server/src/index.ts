import * as dotenv from 'dotenv';
dotenv.config({ path: '../../.env' });
import { randomUUID } from 'node:crypto';

import express from 'express';
import cors from 'cors';
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, formatEther, formatUnits, getAddress, isAddress, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygonAmoy } from 'viem/chains';
import { PolicyEngine, AuditLogger, EIP7702Manager } from '@aspect-warden/policy-engine';
import type { AgentPolicy, PolicyDecision, AuditEntry } from '@aspect-warden/policy-engine';
import {
  requireSupabaseAuth,
  getAuthDiagnosticSummary,
  logAuthStartupDiagnostics,
  type AuthenticatedRequest,
} from './supabaseAuth.js';
import { createUpiRouter } from './upiMonitor.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const USDT_ADDRESS = (process.env.AMOY_USDT_ADDRESS || process.env.SEPOLIA_USDT_ADDRESS || '0x7169D38820dfd117C3FA1f22a697dBA58d90BA06').toLowerCase();
const USDT_DECIMALS = 6;
const API_PORT = parseInt(process.env.PORT || process.env.API_PORT || '3001', 10);
const RPC_URL = process.env.RPC_URL || 'https://rpc-amoy.polygon.technology/';
const EXPLORER_URL = process.env.EXPLORER_URL || 'https://amoy.polygonscan.com';
const USDT_CONTRACT = process.env.AMOY_USDT_ADDRESS || process.env.SEPOLIA_USDT_ADDRESS || '0x7169D38820dfd117C3FA1f22a697dBA58d90BA06';
const NETWORK_SLUG = 'polygon-amoy';
const CHAIN_ID = 80002;
const POLICY_DELEGATE = process.env.POLICY_DELEGATE_ADDRESS || '';
const DEPLOYER_KEY = process.env.DEPLOYER_PRIVATE_KEY || '';

// Agent wallet addresses (from .env)
const AGENT_ADDRESSES: Record<string, string> = {
  'agent-conservative': process.env.AGENT_1_ADDRESS || '',
  'agent-moderate': process.env.AGENT_2_ADDRESS || '',
  'agent-aggressive': process.env.AGENT_3_ADDRESS || '',
};

function usdtUnits(amount: number): bigint {
  return BigInt(Math.round(amount * 10 ** USDT_DECIMALS));
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

const isLiveMode = !!(DEPLOYER_KEY && POLICY_DELEGATE);

// ---------------------------------------------------------------------------
// Blockchain clients
// ---------------------------------------------------------------------------

const publicClient = createPublicClient({
  chain: polygonAmoy,
  transport: http(RPC_URL, { timeout: 15000 }),
});

const erc20Abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);

// ---------------------------------------------------------------------------
// EIP-7702 Manager (real on-chain operations)
// ---------------------------------------------------------------------------

let eip7702: EIP7702Manager | null = null;

if (isLiveMode) {
  eip7702 = new EIP7702Manager({
    providerUrl: RPC_URL,
    policyDelegateAddress: POLICY_DELEGATE as `0x${string}`,
    privateKey: `0x${DEPLOYER_KEY}` as `0x${string}`,
  });
  console.log('[FinSecure API] Live mode — EIP-7702 manager initialized');
  console.log(`[FinSecure API] PolicyDelegate: ${POLICY_DELEGATE}`);
} else {
  console.log('[FinSecure API] Simulated mode — no DEPLOYER_PRIVATE_KEY or POLICY_DELEGATE_ADDRESS');
}

// ---------------------------------------------------------------------------
// Agent registry
// ---------------------------------------------------------------------------

interface AgentRuntime {
  engine: PolicyEngine;
  logger: AuditLogger;
  sessionKeyRevoked: boolean;
  frozen: boolean;
  walletAddress: string;
}

interface PendingSimulatedPayment {
  agentId: string;
  amount: bigint;
  recipient: string;
  purpose: string;
  requestedDecision: PolicyDecision;
}

const agents = new Map<string, AgentRuntime>();
const pendingSimulatedPayments = new Map<string, PendingSimulatedPayment>();

function createAgents(): void {
  const profiles = [
    {
      id: 'agent-conservative',
      maxPerTx: 10, dailyLimit: 50, requireApprovalAbove: 8, cooldownMs: 60_000,
      anomaly: { maxTxPerHour: 5, maxRecipientsPerHour: 3, largeTransactionPct: 40 },
    },
    {
      id: 'agent-moderate',
      maxPerTx: 50, dailyLimit: 200, requireApprovalAbove: 40, cooldownMs: 30_000,
      anomaly: { maxTxPerHour: 10, maxRecipientsPerHour: 5, largeTransactionPct: 50 },
    },
    {
      id: 'agent-aggressive',
      maxPerTx: 200, dailyLimit: 1000, requireApprovalAbove: 150, cooldownMs: 10_000,
      anomaly: { maxTxPerHour: 20, maxRecipientsPerHour: 10, largeTransactionPct: 60 },
    },
  ];

  for (const p of profiles) {
    const policy: AgentPolicy = {
      agentId: p.id,
      maxPerTx: usdtUnits(p.maxPerTx),
      dailyLimit: usdtUnits(p.dailyLimit),
      requireApprovalAbove: usdtUnits(p.requireApprovalAbove),
      allowedTokens: [USDT_ADDRESS],
      blockedTokens: [],
      allowedRecipients: [],
      blockedRecipients: [],
      allowedChains: [NETWORK_SLUG],
      cooldownMs: p.cooldownMs,
      anomalyDetection: p.anomaly,
    };

    agents.set(p.id, {
      engine: new PolicyEngine(policy),
      logger: new AuditLogger(),
      sessionKeyRevoked: false,
      frozen: false,
      walletAddress: AGENT_ADDRESSES[p.id] || '',
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers: on-chain queries
// ---------------------------------------------------------------------------

async function getAgentBalance(address: string): Promise<{ eth: string; usdt: string } | null> {
  if (!address) return null;
  try {
    const [ethBal, usdtBal] = await Promise.all([
      publicClient.getBalance({ address: address as `0x${string}` }),
      publicClient.readContract({
        address: USDT_CONTRACT as `0x${string}`, abi: erc20Abi,
        functionName: 'balanceOf', args: [address as `0x${string}`],
      }),
    ]);
    return { eth: formatEther(ethBal), usdt: formatUnits(usdtBal, 6) };
  } catch {
    return null;
  }
}

async function getOnChainSessionKeyState(agentAddress: string) {
  if (!eip7702 || !agentAddress) return null;
  try {
    const [valid, budget] = await Promise.all([
      eip7702.isSessionKeyValid(agentAddress as `0x${string}`),
      eip7702.getRemainingBudget(agentAddress as `0x${string}`),
    ]);
    return { valid, remainingBudget: budget.toString(), remainingBudgetUsdt: formatUnits(budget, 6) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------

// Keep the deployed Vercel origins trusted even when Render's CORS_ORIGIN
// value is missing or stale. Additional trusted origins come from CORS_ORIGIN.
const PRODUCTION_ORIGINS = [
  'https://fin-secure-i15p.vercel.app',
  'https://fin-secure-i15p-git-main-darshitnawange6-cmd.vercel.app',
];
const LOCAL_DEV_ORIGINS = ['http://localhost:3002', 'http://127.0.0.1:3002', 'http://[::1]:3002'];

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!trimmed || trimmed === '*') return '';
  return trimmed.replace(/\/+$/, '');
}

export function parseAllowedOrigins(rawCorsOrigin: string | undefined, includeLocalDev = false): string[] {
  // Render accepts a comma-separated list; normalize each entry before matching.
  const explicitOrigins = (rawCorsOrigin || '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

  return Array.from(
    new Set<string>([
      ...PRODUCTION_ORIGINS,
      ...explicitOrigins,
      ...(includeLocalDev ? LOCAL_DEV_ORIGINS : []),
    ]),
  );
}

export function getAllowedOrigins(): string[] {
  return parseAllowedOrigins(process.env.CORS_ORIGIN, process.env.NODE_ENV !== 'production');
}

const LOCAL_DEV_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  if (getAllowedOrigins().includes(normalized)) return true;
  if (process.env.NODE_ENV !== 'production' && LOCAL_DEV_ORIGIN_RE.test(normalized)) {
    return true;
  }
  return false;
}

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
export const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    callback(null, isOriginAllowed(origin));
  },
  // FinSecure uses Authorization Bearer tokens (Supabase Auth), not cookies.
  credentials: false,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  optionsSuccessStatus: 204,
  maxAge: 86400,
};

app.use((req, _res, next) => {
  if (req.method === 'OPTIONS') {
    const incomingOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const allowedOrigins = getAllowedOrigins();
    const matched = isOriginAllowed(incomingOrigin);
    console.log(
      `[FinSecure CORS] OPTIONS ${req.originalUrl} origin=${incomingOrigin || '(none)'} matched=${matched} corsEnvSet=${Boolean(process.env.CORS_ORIGIN?.trim())} allowedOrigins=${JSON.stringify(allowedOrigins)}`,
    );
  }
  next();
});
// CORS must run before parsing, rate limiting, authentication, and API routes so
// browser preflights are answered without requiring an Authorization token.
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '1mb' }));

// Lightweight per-IP rate limiting for API routes (preserves 3s polling while blocking abuse)
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const READ_LIMIT_PER_MIN = 240;
const WRITE_LIMIT_PER_MIN = 60;

function apiRateLimiter(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const now = Date.now();
  const isWrite = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  const limit = isWrite ? WRITE_LIMIT_PER_MIN : READ_LIMIT_PER_MIN;
  const key = `${req.ip || 'unknown'}:${isWrite ? 'write' : 'read'}`;

  if (rateLimitBuckets.size > 5000) {
    for (const [k, b] of rateLimitBuckets.entries()) {
      if (b.resetAt <= now) rateLimitBuckets.delete(k);
    }
  }

  let bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitBuckets.set(key, bucket);
  }

  bucket.count += 1;
  if (bucket.count > limit) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  next();
}

app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

function handleHealthCheck(_req: express.Request, res: express.Response): void {
  const authSummary = getAuthDiagnosticSummary();
  res.json({
    status: 'ok',
    service: 'finsecure-api',
    mode: isLiveMode ? 'live' : 'simulated',
    network: NETWORK_SLUG,
    networkName: 'Polygon Amoy',
    chainId: CHAIN_ID,
    authConfigured: authSummary.configured,
    corsEnvConfigured: Boolean(process.env.CORS_ORIGIN?.trim()),
    allowedOrigins: getAllowedOrigins(),
    commit: process.env.RENDER_GIT_COMMIT || null,
    timestamp: new Date().toISOString(),
  });
}

app.get('/health', handleHealthCheck);
app.use('/api', apiRateLimiter);
app.get('/api/health', handleHealthCheck);
app.use('/api', requireSupabaseAuth);
app.use('/api/upi', createUpiRouter());

// -- GET /api/auth/me --------------------------------------------------------

app.get('/api/auth/me', (req: AuthenticatedRequest, res) => {
  res.json({
    authenticated: true,
    user: req.user,
  });
});

// -- GET /api/mode -----------------------------------------------------------

app.get('/api/mode', (_req, res) => {
  res.json({
    mode: isLiveMode ? 'live' : 'simulated',
    rpcUrl: RPC_URL,
    policyDelegate: POLICY_DELEGATE || null,
    network: NETWORK_SLUG,
    networkName: 'Polygon Amoy',
    chainId: CHAIN_ID,
    explorerUrl: EXPLORER_URL,
  });
});

// -- GET /api/agents (enhanced with balances) --------------------------------

app.get('/api/agents', async (_req, res) => {
  const result = [];
  for (const [id, agent] of agents.entries()) {
    const balance = agent.walletAddress ? await getAgentBalance(agent.walletAddress) : null;
    const onChain = agent.walletAddress ? await getOnChainSessionKeyState(agent.walletAddress) : null;
    const spending = agent.engine.getSpendingStatus();

    result.push({
      id,
      walletAddress: agent.walletAddress || null,
      frozen: agent.frozen,
      sessionKeyRevoked: agent.sessionKeyRevoked,
      balance,
      onChainState: onChain,
      spending: JSON.parse(JSON.stringify(spending, bigintReplacer)),
      policy: JSON.parse(JSON.stringify(agent.engine.getPolicy(), bigintReplacer)),
    });
  }
  res.json(result);
});

// -- GET /api/stats ----------------------------------------------------------

app.get('/api/stats', (req, res) => {
  const agentId = req.query.agentId as string | undefined;

  if (agentId) {
    const agent = agents.get(agentId);
    if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }
    res.json(agent.logger.getStats(agentId));
    return;
  }

  let total = 0, approved = 0, blocked = 0;
  const reasonCounts = new Map<string, number>();
  for (const agent of agents.values()) {
    const stats = agent.logger.getStats();
    total += stats.total; approved += stats.approved; blocked += stats.blocked;
    for (const r of stats.topBlockReasons) {
      reasonCounts.set(r.rule, (reasonCounts.get(r.rule) ?? 0) + r.count);
    }
  }
  res.json({
    total, approved, blocked,
    topBlockReasons: Array.from(reasonCounts.entries())
      .map(([rule, count]) => ({ rule, count })).sort((a, b) => b.count - a.count),
  });
});

// -- GET /api/audit ----------------------------------------------------------

app.get('/api/audit', (req, res) => {
  const parsedLimit = parseInt(req.query.limit as string, 10);
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(500, parsedLimit) : 100;
  const agentId = req.query.agentId as string | undefined;
  const approvedParam = req.query.approved as string | undefined;
  let approvedFilter: boolean | undefined;
  if (approvedParam === 'true') approvedFilter = true;
  else if (approvedParam === 'false') approvedFilter = false;

  if (agentId) {
    const agent = agents.get(agentId);
    if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }
    const entries = agent.logger.getEntries({ agentId, approved: approvedFilter, limit });
    res.set('Content-Type', 'application/json');
    res.send(JSON.stringify(entries, bigintReplacer));
    return;
  }

  const allEntries: AuditEntry[] = [];
  for (const agent of agents.values()) {
    allEntries.push(...agent.logger.getEntries({ approved: approvedFilter }));
  }
  allEntries.sort((a, b) => b.timestamp - a.timestamp);
  res.set('Content-Type', 'application/json');
  res.send(JSON.stringify(allEntries.slice(0, limit), bigintReplacer));
});

// -- POST /api/freeze (on-chain if live) -------------------------------------

app.post('/api/freeze', async (req, res) => {
  const { agentId } = req.body;
  if (!agentId) { res.status(400).json({ error: 'agentId is required' }); return; }
  const agent = agents.get(agentId);
  if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }

  let txHash: string | null = null;
  if (eip7702) {
    try {
      txHash = await eip7702.freeze();
      console.log(`[ACTION] Agent ${agentId} frozen ON-CHAIN: ${txHash}`);
    } catch (e: unknown) {
      console.error(`[ACTION] On-chain freeze failed, falling back to local:`, (e as Error).message);
    }
  }

  agent.frozen = true;
  console.log(`[ACTION] Agent ${agentId} frozen${txHash ? ' (on-chain)' : ' (local only)'}`);
  res.json({ success: true, onChain: !!txHash, txHash });
});

// -- POST /api/unfreeze (on-chain if live) -----------------------------------

app.post('/api/unfreeze', async (req, res) => {
  const { agentId } = req.body;
  if (!agentId) { res.status(400).json({ error: 'agentId is required' }); return; }
  const agent = agents.get(agentId);
  if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }

  let txHash: string | null = null;
  if (eip7702) {
    try {
      txHash = await eip7702.unfreeze();
      console.log(`[ACTION] Agent ${agentId} unfrozen ON-CHAIN: ${txHash}`);
    } catch (e: unknown) {
      console.error(`[ACTION] On-chain unfreeze failed, falling back to local:`, (e as Error).message);
    }
  }

  agent.frozen = false;
  console.log(`[ACTION] Agent ${agentId} unfrozen${txHash ? ' (on-chain)' : ' (local only)'}`);
  res.json({ success: true, onChain: !!txHash, txHash });
});

// -- POST /api/create-session-key (on-chain) ---------------------------------

app.post('/api/create-session-key', async (req, res) => {
  const { agentId, maxPerTx, dailyLimit, validForSeconds, cooldownSeconds } = req.body;
  if (!agentId) { res.status(400).json({ error: 'agentId is required' }); return; }
  const agent = agents.get(agentId);
  if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }
  if (!agent.walletAddress) { res.status(400).json({ error: 'Agent has no wallet address configured' }); return; }
  if (!isAddress(agent.walletAddress)) { res.status(400).json({ error: 'Configured agent wallet address is invalid' }); return; }
  if (!eip7702) { res.status(500).json({ error: 'Live mode not configured (need DEPLOYER_PRIVATE_KEY + POLICY_DELEGATE_ADDRESS)' }); return; }

  const safeMaxPerTx = typeof maxPerTx === 'number' && Number.isFinite(maxPerTx) && maxPerTx > 0 && maxPerTx <= 1_000_000 ? maxPerTx : 100;
  const safeDailyLimit = typeof dailyLimit === 'number' && Number.isFinite(dailyLimit) && dailyLimit > 0 && dailyLimit <= 10_000_000 ? dailyLimit : 500;
  const safeValidFor = typeof validForSeconds === 'number' && Number.isFinite(validForSeconds) && validForSeconds > 0 && validForSeconds <= 365 * 86400 ? Math.round(validForSeconds) : 86400;
  const safeCooldown = typeof cooldownSeconds === 'number' && Number.isFinite(cooldownSeconds) && cooldownSeconds >= 0 && cooldownSeconds <= 86400 ? Math.round(cooldownSeconds) : 60;

  try {
    const txHash = await eip7702.createSessionKey({
      agentAddress: agent.walletAddress as `0x${string}`,
      maxPerTx: usdtUnits(safeMaxPerTx),
      dailyLimit: usdtUnits(safeDailyLimit),
      validForSeconds: safeValidFor,
      cooldownSeconds: safeCooldown,
    });
    agent.sessionKeyRevoked = false;
    res.json({ success: true, txHash, agentAddress: agent.walletAddress });
  } catch (e: unknown) {
    res.status(500).json({ error: (e as Error).message?.slice(0, 300) });
  }
});

// -- POST /api/revoke-session-key (on-chain if live) -------------------------

app.post('/api/revoke-session-key', async (req, res) => {
  const { agentId } = req.body;
  if (!agentId) { res.status(400).json({ error: 'agentId is required' }); return; }
  const agent = agents.get(agentId);
  if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }

  let txHash: string | null = null;
  if (eip7702 && agent.walletAddress) {
    try {
      txHash = await eip7702.revokeSessionKey(agent.walletAddress as `0x${string}`);
      console.log(`[ACTION] Session key revoked ON-CHAIN for ${agentId}: ${txHash}`);
    } catch (e: unknown) {
      console.error(`[ACTION] On-chain revoke failed:`, (e as Error).message);
    }
  }

  agent.sessionKeyRevoked = true;
  res.json({ success: true, onChain: !!txHash, txHash });
});

// -- GET /api/session-keys (on-chain read) -----------------------------------

app.get('/api/session-keys', async (_req, res) => {
  if (!eip7702) { res.json({ live: false, keys: [] }); return; }

  try {
    const keyList = await eip7702.getSessionKeyList();
    const keys = await Promise.all(keyList.map(async (addr: Address) => {
      const [valid, budget] = await Promise.all([
        eip7702!.isSessionKeyValid(addr),
        eip7702!.getRemainingBudget(addr),
      ]);
      return { address: addr, valid, remainingBudget: formatUnits(budget, 6) };
    }));
    res.json({ live: true, keys });
  } catch (e: unknown) {
    res.status(500).json({ error: (e as Error).message?.slice(0, 200) });
  }
});

// -- GET /api/agent/:id/on-chain-status --------------------------------------

app.get('/api/agent/:id/on-chain-status', async (req, res) => {
  const agent = agents.get(req.params.id);
  if (!agent) { res.status(404).json({ error: 'Agent not found' }); return; }

  const balance = agent.walletAddress ? await getAgentBalance(agent.walletAddress) : null;
  const onChain = agent.walletAddress ? await getOnChainSessionKeyState(agent.walletAddress) : null;

  let contractPolicy = null;
  if (eip7702) {
    try { contractPolicy = await eip7702.getPolicy(); } catch {}
  }

  res.json({
    id: req.params.id,
    walletAddress: agent.walletAddress || null,
    mode: isLiveMode ? 'live' : 'simulated',
    balance,
    onChainState: onChain,
    contractPolicy: contractPolicy ? JSON.parse(JSON.stringify(contractPolicy, bigintReplacer)) : null,
    localPolicy: JSON.parse(JSON.stringify(agent.engine.getPolicy(), bigintReplacer)),
    spending: JSON.parse(JSON.stringify(agent.engine.getSpendingStatus(), bigintReplacer)),
  });
});

// -- POST /api/policy --------------------------------------------------------

app.post('/api/policy', (req, res) => {
  const { agentId, ...updates } = req.body ?? {};
  if (typeof agentId !== 'string' || !agentId) { res.status(400).json({ error: 'agentId is required' }); return; }
  const agent = agents.get(agentId);
  if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }

  const policyUpdates: Partial<AgentPolicy> = {};
  if (updates.maxPerTx !== undefined) {
    if (typeof updates.maxPerTx !== 'number' || !Number.isFinite(updates.maxPerTx) || updates.maxPerTx <= 0 || updates.maxPerTx > 1_000_000) {
      res.status(400).json({ error: 'maxPerTx must be a positive number up to 1,000,000 USDT' }); return;
    }
    policyUpdates.maxPerTx = usdtUnits(updates.maxPerTx);
  }
  if (updates.dailyLimit !== undefined) {
    if (typeof updates.dailyLimit !== 'number' || !Number.isFinite(updates.dailyLimit) || updates.dailyLimit <= 0 || updates.dailyLimit > 10_000_000) {
      res.status(400).json({ error: 'dailyLimit must be a positive number up to 10,000,000 USDT' }); return;
    }
    policyUpdates.dailyLimit = usdtUnits(updates.dailyLimit);
  }
  if (updates.requireApprovalAbove !== undefined) {
    if (typeof updates.requireApprovalAbove !== 'number' || !Number.isFinite(updates.requireApprovalAbove) || updates.requireApprovalAbove < 0 || updates.requireApprovalAbove > 1_000_000) {
      res.status(400).json({ error: 'requireApprovalAbove must be between 0 and 1,000,000 USDT' }); return;
    }
    policyUpdates.requireApprovalAbove = usdtUnits(updates.requireApprovalAbove);
  }
  if (updates.cooldownMs !== undefined) {
    if (typeof updates.cooldownMs !== 'number' || !Number.isFinite(updates.cooldownMs) || updates.cooldownMs < 0 || updates.cooldownMs > 86_400_000) {
      res.status(400).json({ error: 'cooldownMs must be between 0 and 86,400,000 ms' }); return;
    }
    policyUpdates.cooldownMs = Math.round(updates.cooldownMs);
  }
  if (updates.blockedRecipients !== undefined) {
    if (!Array.isArray(updates.blockedRecipients) || updates.blockedRecipients.length > 100) {
      res.status(400).json({ error: 'blockedRecipients must be an array of at most 100 addresses' }); return;
    }
    const normalized: string[] = [];
    for (const raw of updates.blockedRecipients) {
      const addr = typeof raw === 'string' ? raw.trim() : '';
      if (!addr) continue;
      if (!isAddress(addr)) {
        res.status(400).json({ error: `Invalid blockedRecipient address: ${addr}` }); return;
      }
      normalized.push(addr.toLowerCase());
    }
    policyUpdates.blockedRecipients = Array.from(new Set(normalized));
  }
  if (updates.allowedRecipients !== undefined) {
    if (!Array.isArray(updates.allowedRecipients) || updates.allowedRecipients.length > 100) {
      res.status(400).json({ error: 'allowedRecipients must be an array of at most 100 addresses' }); return;
    }
    const normalized: string[] = [];
    for (const raw of updates.allowedRecipients) {
      const addr = typeof raw === 'string' ? raw.trim() : '';
      if (!addr) continue;
      if (!isAddress(addr)) {
        res.status(400).json({ error: `Invalid allowedRecipient address: ${addr}` }); return;
      }
      normalized.push(addr.toLowerCase());
    }
    policyUpdates.allowedRecipients = Array.from(new Set(normalized));
  }

  agent.engine.updatePolicy(policyUpdates);
  res.json({ success: true, policy: JSON.parse(JSON.stringify(agent.engine.getPolicy(), bigintReplacer)) });
});

// -- POST /api/simulate (with optional on-chain validation) ------------------

app.post('/api/simulate', async (req, res) => {
  const { agentId, amount, recipient, purpose } = req.body ?? {};
  if (typeof agentId !== 'string' || !agentId || amount === undefined || typeof recipient !== 'string' || !recipient) {
    res.status(400).json({ error: 'agentId, amount, and recipient are required' }); return;
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
    res.status(400).json({ error: 'amount must be a positive number up to 1,000,000 USDT' }); return;
  }
  if (!isAddress(recipient)) {
    res.status(400).json({ error: 'recipient must be a valid EVM address' }); return;
  }
  if (purpose !== undefined && (typeof purpose !== 'string' || purpose.trim().length > 200)) {
    res.status(400).json({ error: 'purpose must be text up to 200 characters' }); return;
  }
  const requestPurpose = typeof purpose === 'string' && purpose.trim()
    ? purpose.trim()
    : 'Policy simulation';
  const agent = agents.get(agentId);
  if (!agent) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }

  if (agent.frozen) {
    const frozenDecision: PolicyDecision = {
      approved: false, simulation: true, requestPurpose, reason: 'Agent is frozen — all transactions blocked',
      ruleTriggered: 'frozen', timestamp: Date.now(), agentId,
      transactionDetails: { to: recipient, value: usdtUnits(amount), token: USDT_ADDRESS, chain: NETWORK_SLUG },
    };
    agent.logger.log(frozenDecision);
    res.set('Content-Type', 'application/json');
    res.send(JSON.stringify(frozenDecision, bigintReplacer));
    return;
  }

  const value = usdtUnits(amount);
  const decision = agent.engine.evaluate(recipient, value, USDT_ADDRESS, NETWORK_SLUG);
  const simulationDecision: PolicyDecision = { ...decision, simulation: true, requestPurpose };

  if (simulationDecision.ruleTriggered === 'requireApproval') {
    const approvalRequestId = randomUUID();
    const pendingDecision: PolicyDecision = {
      ...simulationDecision,
      approvalStatus: 'pending',
      approvalRequestId,
    };
    pendingSimulatedPayments.set(approvalRequestId, {
      agentId,
      amount: value,
      recipient,
      purpose: requestPurpose,
      requestedDecision: pendingDecision,
    });
    res.set('Content-Type', 'application/json');
    res.send(JSON.stringify(pendingDecision, bigintReplacer));
    return;
  }

  // On-chain double-check if live
  let onChainApproved: boolean | null = null;
  if (eip7702 && agent.walletAddress && decision.approved) {
    try {
      onChainApproved = await eip7702.validateOnChain(
        agent.walletAddress as `0x${string}`,
        recipient as `0x${string}`,
        value,
      );
    } catch {
      onChainApproved = null; // RPC error, can't verify
    }
  }

  // Simulated approvals update the demo spending/cooldown state and every
  // decision is audited, so the dashboard can show simulation activity and cap use.
  agent.logger.log(simulationDecision);
  if (simulationDecision.approved) agent.engine.recordTransaction(value, recipient);

  res.set('Content-Type', 'application/json');
  res.send(JSON.stringify({ ...simulationDecision, onChainApproved }, bigintReplacer));
});

app.post('/api/simulated-payments/:requestId/approve', (req, res) => {
  const pending = pendingSimulatedPayments.get(req.params.requestId);
  if (!pending) { res.status(404).json({ error: 'Pending payment request not found' }); return; }
  const agent = agents.get(pending.agentId);
  if (!agent) { res.status(404).json({ error: 'Agent not found' }); return; }
  if (agent.frozen) {
    res.status(409).json({ error: 'Agent is frozen; this payment cannot be approved' }); return;
  }

  const decision = agent.engine.evaluate(
    pending.recipient,
    pending.amount,
    USDT_ADDRESS,
    NETWORK_SLUG,
    { humanApprovalGranted: true },
  );
  if (!decision.approved) {
    res.status(409).json({ error: decision.reason, ruleTriggered: decision.ruleTriggered }); return;
  }

  const approvedDecision: PolicyDecision = {
    ...decision,
    approved: true,
    simulation: true,
    requestPurpose: pending.purpose,
    approvalStatus: 'approved',
    approvalRequestId: req.params.requestId,
    reason: 'Human approved; all other policy checks passed',
  };
  agent.engine.recordTransaction(pending.amount, pending.recipient);
  agent.logger.log(approvedDecision);
  pendingSimulatedPayments.delete(req.params.requestId);
  res.send(JSON.stringify(approvedDecision, bigintReplacer));
});

app.post('/api/simulated-payments/:requestId/reject', (req, res) => {
  const pending = pendingSimulatedPayments.get(req.params.requestId);
  if (!pending) { res.status(404).json({ error: 'Pending payment request not found' }); return; }
  const rejectedDecision: PolicyDecision = {
    ...pending.requestedDecision,
    approved: false,
    approvalStatus: 'rejected',
    ruleTriggered: 'humanRejected',
    reason: 'Human reviewer rejected this simulated payment request',
  };
  const agent = agents.get(pending.agentId);
  agent?.logger.log(rejectedDecision);
  pendingSimulatedPayments.delete(req.params.requestId);
  res.send(JSON.stringify(rejectedDecision, bigintReplacer));
});

// -- GET /api/wallet-info ----------------------------------------------------

app.get('/api/wallet-info', async (req, res) => {
  const address = req.query.address as string;
  if (!address || !isAddress(address)) { res.status(400).json({ error: 'Valid EVM address required' }); return; }
  try {
    const [ethBalance, usdtBalance] = await Promise.all([
      publicClient.getBalance({ address: address as `0x${string}` }),
      publicClient.readContract({
        address: USDT_CONTRACT as `0x${string}`, abi: erc20Abi,
        functionName: 'balanceOf', args: [address as `0x${string}`],
      }),
    ]);
    res.json({
      address, ethBalance: formatEther(ethBalance), usdtBalance: formatUnits(usdtBalance, 6),
      network: NETWORK_SLUG, chainId: CHAIN_ID, usdtContract: USDT_CONTRACT, policyDelegate: POLICY_DELEGATE || null,
    });
  } catch (e: unknown) {
    res.status(500).json({ error: (e as Error).message?.slice(0, 200) });
  }
});

// -- GET /api/contract-info --------------------------------------------------

app.get('/api/contract-info', async (_req, res) => {
  if (!POLICY_DELEGATE) { res.json({ deployed: false, message: 'POLICY_DELEGATE_ADDRESS not set' }); return; }
  try {
    const code = await publicClient.getCode({ address: POLICY_DELEGATE as `0x${string}` });
    let version: string | null = null;
    if (eip7702) {
      try { version = await eip7702.getContractVersion(); } catch {}
    }
    res.json({
      deployed: code !== undefined && code !== '0x',
      address: POLICY_DELEGATE, network: NETWORK_SLUG, networkName: 'Polygon Amoy', chainId: CHAIN_ID, version,
      explorerUrl: `${EXPLORER_URL}/address/${POLICY_DELEGATE}`,
      etherscan: `${EXPLORER_URL}/address/${POLICY_DELEGATE}`,
      usdtAddress: USDT_CONTRACT,
    });
  } catch (e: unknown) {
    res.status(500).json({ error: (e as Error).message?.slice(0, 200) });
  }
});

// -- GET /api/faucet-info ----------------------------------------------------

app.get('/api/faucet-info', (_req, res) => {
  res.json({
    method: '_giveMeATokens(uint256)', contract: USDT_CONTRACT,
    maxPerCall: '1000 USDT',
    etherscanWrite: `${EXPLORER_URL}/address/${USDT_CONTRACT}#writeContract`,
  });
});

// ---------------------------------------------------------------------------
// Real on-chain transfer
// ---------------------------------------------------------------------------

const transferAbi = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);

app.post('/api/execute-transfer', async (req, res) => {
  const { agentId, amount, recipient } = req.body ?? {};
  if (typeof agentId !== 'string' || !agentId || amount === undefined || typeof recipient !== 'string' || !recipient) {
    res.status(400).json({ error: 'agentId, amount, and recipient required' }); return;
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
    res.status(400).json({ error: 'amount must be a positive number up to 1,000,000 USDT' }); return;
  }
  if (!isAddress(recipient)) {
    res.status(400).json({ error: 'recipient must be a valid EVM address' }); return;
  }
  if (!DEPLOYER_KEY) { res.status(500).json({ error: 'DEPLOYER_PRIVATE_KEY not configured' }); return; }

  const runtime = agents.get(agentId);
  if (!runtime) { res.status(404).json({ error: `Agent ${agentId} not found` }); return; }

  if (runtime.frozen) {
    const frozenDecision: PolicyDecision = {
      approved: false, reason: 'Agent is frozen — all transactions blocked',
      ruleTriggered: 'frozen', timestamp: Date.now(), agentId,
      transactionDetails: { to: recipient, value: usdtUnits(amount), token: USDT_CONTRACT, chain: NETWORK_SLUG },
    };
    runtime.logger.log(frozenDecision);
    res.json(JSON.parse(JSON.stringify({ ...frozenDecision, onChain: false, txHash: null }, bigintReplacer)));
    return;
  }

  const value = usdtUnits(amount);
  const decision = runtime.engine.evaluate(recipient, value, USDT_CONTRACT, NETWORK_SLUG);

  if (!decision.approved) {
    runtime.logger.log(decision);
    res.json(JSON.parse(JSON.stringify({ ...decision, onChain: false, txHash: null }, bigintReplacer)));
    return;
  }

  // On-chain double-check
  let onChainApproved: boolean | null = null;
  if (eip7702 && runtime.walletAddress) {
    try {
      onChainApproved = await eip7702.validateOnChain(
        runtime.walletAddress as `0x${string}`,
        recipient as `0x${string}`,
        value,
      );
      if (onChainApproved === false) {
        const blocked: PolicyDecision = {
          ...decision, approved: false,
          reason: 'Blocked by on-chain PolicyDelegate (EIP-7702)',
          ruleTriggered: 'onChainPolicy',
        };
        runtime.logger.log(blocked);
        res.json(JSON.parse(JSON.stringify({ ...blocked, onChain: false, txHash: null, onChainApproved: false }, bigintReplacer)));
        return;
      }
    } catch {}
  }

  try {
    const account = privateKeyToAccount(`0x${DEPLOYER_KEY}` as `0x${string}`);
    const walletClient = createWalletClient({
      account, chain: polygonAmoy, transport: http(RPC_URL, { timeout: 30000 }),
    });

    const data = encodeFunctionData({
      abi: transferAbi, functionName: 'transfer',
      args: [getAddress(recipient), value],
    });

    const hash = await walletClient.sendTransaction({
      to: USDT_CONTRACT as `0x${string}`, data, chain: polygonAmoy,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });

    runtime.engine.recordTransaction(value, recipient);
    runtime.logger.log(decision);

    res.json(JSON.parse(JSON.stringify({
      ...decision, onChain: true, txHash: hash, onChainApproved,
      blockNumber: Number(receipt.blockNumber), gasUsed: receipt.gasUsed.toString(),
      explorerUrl: `${EXPLORER_URL}/tx/${hash}`,
      etherscanUrl: `${EXPLORER_URL}/tx/${hash}`,
    }, bigintReplacer)));
  } catch (e: unknown) {
    const err = e as Error & { shortMessage?: string };
    runtime.engine.recordTransaction(value, recipient);
    runtime.logger.log(decision);
    res.status(500).json({
      ...JSON.parse(JSON.stringify(decision, bigintReplacer)),
      onChain: false, txHash: null, chainError: err.shortMessage || err.message?.slice(0, 200),
    });
  }
});

// -- GET /api/erc8004-status -------------------------------------------------

app.get('/api/erc8004-status', async (_req, res) => {
  const identityRegistry = process.env.ERC8004_IDENTITY_REGISTRY;
  const reputationRegistry = process.env.ERC8004_REPUTATION_REGISTRY;

  if (!identityRegistry || !reputationRegistry) {
    res.json({ configured: false, identityRegistry: identityRegistry || 'not set', reputationRegistry: reputationRegistry || 'not set' });
    return;
  }

  try {
    const [identityCode, reputationCode] = await Promise.all([
      publicClient.getCode({ address: identityRegistry as `0x${string}` }),
      publicClient.getCode({ address: reputationRegistry as `0x${string}` }),
    ]);
    res.json({
      configured: true,
      identityRegistry: { address: identityRegistry, deployed: identityCode !== undefined && identityCode !== '0x', explorer: `${EXPLORER_URL}/address/${identityRegistry}` },
      reputationRegistry: { address: reputationRegistry, deployed: reputationCode !== undefined && reputationCode !== '0x', explorer: `${EXPLORER_URL}/address/${reputationRegistry}` },
      standard: 'ERC-8004',
    });
  } catch (e: unknown) {
    res.status(500).json({ error: (e as Error).message?.slice(0, 200) });
  }
});

// ---------------------------------------------------------------------------
// Error handler & Boot
// ---------------------------------------------------------------------------

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[FinSecure API] Unhandled error:', err.message);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal server error' });
});

createAgents();

if (process.env.FINSECURE_DISABLE_AUTOSTART !== 'true') {
  app.listen(API_PORT, '0.0.0.0', () => {
    const agentIds = Array.from(agents.keys()).join(', ');
    console.log(`[FinSecure API] Server running on 0.0.0.0:${API_PORT}`);
    console.log(`[FinSecure API] Mode: ${isLiveMode ? 'LIVE (Polygon Amoy)' : 'SIMULATED (Polygon Amoy)'}`);
    console.log(`[FinSecure API] Agents: ${agentIds}`);
    logAuthStartupDiagnostics();
    console.log(
      `[FinSecure CORS] Startup check: corsEnvSet=${Boolean(process.env.CORS_ORIGIN?.trim())} allowedOrigins=${JSON.stringify(getAllowedOrigins())} commit=${process.env.RENDER_GIT_COMMIT || 'local'}`,
    );
    if (isLiveMode) {
      console.log(`[FinSecure API] PolicyDelegate: ${POLICY_DELEGATE}`);
      console.log(`[FinSecure API] Deployer: ${privateKeyToAccount(`0x${DEPLOYER_KEY}` as `0x${string}`).address}`);
    }
  });
}
