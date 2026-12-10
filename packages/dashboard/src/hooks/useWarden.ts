import { useState, useEffect, useCallback } from 'react'
import { apiFetch } from '../lib/api'

interface Stats {
  total: number
  approved: number
  blocked: number
  topBlockReasons: { rule: string; count: number }[]
}

interface AuditEntry {
  approved: boolean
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

  const fetchData = useCallback(async () => {
    if (!enabled) return
    try {
      const [agentsRes, statsRes, logRes] = await Promise.all([
        apiFetch('/api/agents'),
        apiFetch(`/api/stats${selectedAgent ? `?agentId=${selectedAgent}` : ''}`),
        apiFetch(`/api/audit?limit=100${selectedAgent ? `&agentId=${selectedAgent}` : ''}`),
      ])

      if (!agentsRes.ok || !statsRes.ok || !logRes.ok) {
        throw new Error('API request failed')
      }

      const agentsData = await agentsRes.json() as AgentInfo[]
      setAgents(agentsData)
      setAgentIds(agentsData.map(a => a.id))
      setStats(await statsRes.json() as Stats)
      setAuditLog(await logRes.json() as AuditEntry[])
      setError(null)
      setLastUpdate(new Date())
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Unknown error'
      setError(message)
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

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    void fetchData()
    void fetchContractInfo()
    void fetchMode()
    const interval = setInterval(() => void fetchData(), 3000)
    return () => clearInterval(interval)
  }, [enabled, fetchData, fetchContractInfo, fetchMode])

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

  const simulateTransaction = async (agentId: string, amount: number, recipient: string): Promise<PolicyDecision> => {
    const endpoint = apiMode?.mode === 'live' ? '/api/execute-transfer' : '/api/simulate'
    const res = await apiFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, amount, recipient }),
    })
    const decision = await res.json() as Partial<PolicyDecision> & { error?: string }
    if (!res.ok && decision.approved === undefined) {
      throw new Error(decision.error || `Request failed with HTTP ${res.status}`)
    }
    await fetchData()
    return decision as PolicyDecision
  }

  return {
    agents, agentIds, stats, auditLog, loading, error, lastUpdate,
    walletInfo, contractInfo, apiMode,
    freezeAgent, unfreezeAgent, revokeSessionKey, updatePolicy, simulateTransaction,
    fetchWalletInfo, fetchContractInfo,
    refresh: fetchData,
    isLive: apiMode?.mode === 'live',
  }
}
