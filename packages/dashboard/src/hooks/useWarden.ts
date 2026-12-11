import { useState, useEffect, useCallback, useRef } from 'react'
import { apiFetch, ApiRequestError, extractApiErrorMessage } from '../lib/api'

const BASE_POLL_MS = 5000
const BACKOFF_SCHEDULE_MS = [5000, 10000, 20000, 30000]
const MAX_AUTO_RETRIES = BACKOFF_SCHEDULE_MS.length

interface Stats {
  total: number
  approved: number
  blocked: number
  topBlockReasons: { rule: string; count: number }[]
}

interface AuditEntry {
  approved: boolean
  simulation?: boolean
  reason: string
  ruleTriggered: string | null
  riskScore?: number
  timestamp: number
  agentId: string
  transactionDetails: { to: string; value: string; token?: string; chain: string }
  txHash?: string
}

interface PolicyDecision {
  approved: boolean
  reason: string
  requestPurpose?: string
  approvalStatus?: 'pending' | 'approved' | 'rejected'
  approvalRequestId?: string
  ruleTriggered: string | null
  riskScore?: number
  timestamp: number
  agentId: string
  transactionDetails: { to: string; value: string; token?: string; chain: string }
  onChain?: boolean
  onChainApproved?: boolean | null
  txHash?: string | null
  etherscanUrl?: string | null
  blockNumber?: number
  gasUsed?: string
  chainError?: string
}

interface WalletInfo {
  address: string
  ethBalance: string
  usdtBalance: string
}

export interface ContractInfo {
  deployed: boolean
  address: string
  network: string
  version?: string | null
  etherscan?: string
}

export interface AgentInfo {
  id: string
  walletAddress: string | null
  frozen: boolean
  sessionKeyRevoked: boolean
  balance: { eth: string; usdt: string } | null
  onChainState: { valid: boolean; remainingBudget: string; remainingBudgetUsdt: string } | null
  spending: { spent: string; remaining: string; txCount: number }
  policy: Record<string, unknown>
}

interface ApiMode {
  mode: 'live' | 'simulated'
  rpcUrl: string
  policyDelegate: string | null
  network: string
  networkName?: string
  chainId?: number
  explorerUrl?: string
}

export function useWarden(selectedAgent: string | null, enabled = true) {
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [agentIds, setAgentIds] = useState<string[]>([])
  const [stats, setStats] = useState<Stats | null>(null)
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lastUpdate, setLastUpdate] = useState<Date>(new Date())
  const [walletInfo, setWalletInfo] = useState<WalletInfo | null>(null)
  const [contractInfo, setContractInfo] = useState<ContractInfo | null>(null)
  const [apiMode, setApiMode] = useState<ApiMode | null>(null)
  const [pollingPaused, setPollingPaused] = useState(false)
  const [retryingInMs, setRetryingInMs] = useState<number | null>(null)
  const failureCountRef = useRef(0)
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearScheduledPoll = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const fetchData = useCallback(async (manualRetry = false): Promise<boolean> => {
    if (!enabled) return false
    if (manualRetry) {
      failureCountRef.current = 0
      setPollingPaused(false)
    }

    try {
      const [agentsRes, statsRes, logRes] = await Promise.all([
        apiFetch('/api/agents'),
        apiFetch(`/api/stats${selectedAgent ? `?agentId=${selectedAgent}` : ''}`),
        apiFetch(`/api/audit?limit=100${selectedAgent ? `&agentId=${selectedAgent}` : ''}`),
      ])

      const failedRes = [agentsRes, statsRes, logRes].find((r) => !r.ok)
      if (failedRes) {
        const msg = await extractApiErrorMessage(failedRes)
        const retryable = failedRes.status >= 500 || failedRes.status === 429
        throw new ApiRequestError(msg, { status: failedRes.status, retryable })
      }

      const agentsData = await agentsRes.json() as AgentInfo[]
      setAgents(agentsData)
      setAgentIds(agentsData.map(a => a.id))
      setStats(await statsRes.json() as Stats)
      setAuditLog(await logRes.json() as AuditEntry[])
      failureCountRef.current = 0
      setError(null)
      setPollingPaused(false)
      setRetryingInMs(null)
      setLastUpdate(new Date())
      return true
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Unknown error'
      const nonRetryable = e instanceof ApiRequestError && !e.retryable
      setError(message)
      if (nonRetryable) {
        failureCountRef.current = MAX_AUTO_RETRIES
        setPollingPaused(true)
        setRetryingInMs(null)
      } else {
        failureCountRef.current += 1
        if (failureCountRef.current > MAX_AUTO_RETRIES) {
          setPollingPaused(true)
          setRetryingInMs(null)
        }
      }
      return false
    } finally {
      setLoading(false)
    }
  }, [selectedAgent, enabled])

  const fetchContractInfo = useCallback(async () => {
    if (!enabled) return
    try {
      const res = await apiFetch('/api/contract-info')
      if (res.ok) setContractInfo(await res.json() as ContractInfo)
    } catch {}
  }, [enabled])

  const fetchMode = useCallback(async () => {
    if (!enabled) return
    try {
      const res = await apiFetch('/api/mode')
      if (res.ok) setApiMode(await res.json() as ApiMode)
    } catch {}
  }, [enabled])

  const fetchWalletInfo = useCallback(async (address: string) => {
    if (!enabled) return
    try {
      const res = await apiFetch(`/api/wallet-info?address=${encodeURIComponent(address)}`)
      if (res.ok) setWalletInfo(await res.json() as WalletInfo)
    } catch {}
  }, [enabled])

  const scheduleNextPoll = useCallback(() => {
    clearScheduledPoll()
    if (!enabled) return
    if (failureCountRef.current > MAX_AUTO_RETRIES) {
      setRetryingInMs(null)
      return
    }
    const delayMs =
      failureCountRef.current === 0
        ? BASE_POLL_MS
        : (BACKOFF_SCHEDULE_MS[Math.min(failureCountRef.current - 1, BACKOFF_SCHEDULE_MS.length - 1)] ?? 30000)
    if (failureCountRef.current > 0) {
      setRetryingInMs(delayMs)
    }
    pollTimerRef.current = setTimeout(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleNextPoll()
        return
      }
      await fetchData(false)
      scheduleNextPoll()
    }, delayMs)
  }, [clearScheduledPoll, enabled, fetchData])

  const retryNow = useCallback(async () => {
    clearScheduledPoll()
    setLoading(true)
    await fetchData(true)
    await Promise.all([fetchContractInfo(), fetchMode()])
    scheduleNextPoll()
  }, [clearScheduledPoll, fetchData, fetchContractInfo, fetchMode, scheduleNextPoll])

  useEffect(() => {
    if (!enabled) {
      clearScheduledPoll()
      setLoading(false)
      return
    }
    let cancelled = false
    const startPolling = async () => {
      await fetchData(false)
      await Promise.all([fetchContractInfo(), fetchMode()])
      if (!cancelled) scheduleNextPoll()
    }
    void startPolling()
    return () => {
      cancelled = true
      clearScheduledPoll()
    }
  }, [enabled, clearScheduledPoll, fetchData, fetchContractInfo, fetchMode, scheduleNextPoll])

  const freezeAgent = async (agentId: string) => {
    const res = await apiFetch('/api/freeze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId }),
    })
    if (res.ok) await fetchData()
    return res.ok
  }

  const unfreezeAgent = async (agentId: string) => {
    const res = await apiFetch('/api/unfreeze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId }),
    })
    if (res.ok) await fetchData()
    return res.ok
  }

  const revokeSessionKey = async (agentId: string) => {
    const res = await apiFetch('/api/revoke-session-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId }),
    })
    if (res.ok) await fetchData()
    return res.ok
  }

  const updatePolicy = async (agentId: string, policy: Record<string, unknown>) => {
    const res = await apiFetch('/api/policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, ...policy }),
    })
    if (res.ok) await fetchData()
    return res.ok
  }

  const simulateTransaction = async (agentId: string, amount: number, recipient: string, purpose?: string): Promise<PolicyDecision> => {
    // Simulator actions only evaluate policy. They must never submit a live transfer.
    const res = await apiFetch('/api/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, amount, recipient, purpose }),
    })
    const decision = await res.json() as Partial<PolicyDecision> & { error?: string }
    if (!res.ok && decision.approved === undefined) {
      throw new Error(decision.error || `Request failed with HTTP ${res.status}`)
    }
    await fetchData()
    return decision as PolicyDecision
  }

  const resolveSimulatedPayment = async (
    requestId: string,
    action: 'approve' | 'reject',
  ): Promise<PolicyDecision> => {
    const res = await apiFetch(`/api/simulated-payments/${encodeURIComponent(requestId)}/${action}`, {
      method: 'POST',
    })
    const decision = await res.json() as Partial<PolicyDecision> & { error?: string }
    if (!res.ok) throw new Error(decision.error || `Approval request failed with HTTP ${res.status}`)
    await fetchData()
    return decision as PolicyDecision
  }

  return {
    agents, agentIds, stats, auditLog, loading, error, lastUpdate,
    walletInfo, contractInfo, apiMode, pollingPaused, retryingInMs,
    freezeAgent, unfreezeAgent, revokeSessionKey, updatePolicy, simulateTransaction, resolveSimulatedPayment,
    fetchWalletInfo, fetchContractInfo, retryNow,
    refresh: fetchData,
    isLive: apiMode?.mode === 'live',
  }
}
