import { useState, useEffect } from 'react'
import {
  Activity, TrendingUp, AlertTriangle, IndianRupee,
  CheckCircle, XCircle, Snowflake, Sun, Zap, Shield, Wallet,
  Sliders, Loader2, Check,
} from 'lucide-react'
import { USDT_DIVISOR, APPROX_USD_TO_INR_RATE } from '../constants'
import type { AgentInfo, ContractInfo } from '../hooks/useWarden'
import { formatApproxInr, formatDateTimeIST, formatTokenWithApproxInr } from '../lib/formatters'

function relativeTime(timestampMs: number): string {
  const diffMs = Date.now() - timestampMs
  const diffSec = Math.floor(diffMs / 1000)
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return `${Math.floor(diffHr / 24)}d ago`
}

interface AuditEntry {
  approved: boolean
  simulation?: boolean
  requestPurpose?: string
  reason: string
  ruleTriggered: string | null
  riskScore?: number
  timestamp: number
  agentId: string
  transactionDetails: { to: string; value: string; token?: string; chain: string }
  txHash?: string
}

interface WalletInfo {
  address: string
  ethBalance: string
  usdtBalance: string
}

interface Props {
  agents?: AgentInfo[]
  stats: { total: number; approved: number; blocked: number; topBlockReasons: { rule: string; count: number }[] } | null
  auditLog: AuditEntry[]
  loading?: boolean
  walletInfo: WalletInfo | null
  contractInfo: ContractInfo | null
  onFreeze: (agentId: string) => Promise<boolean>
  onUnfreeze: (agentId: string) => Promise<boolean>
  onSimulate: (agentId: string, amount: number, recipient: string) => Promise<unknown>
  onUpdatePolicy?: (agentId: string, policy: Record<string, unknown>) => Promise<boolean>
}

const AGENT_PROFILES = [
  { id: 'agent-conservative', name: 'Conservative', maxPerTx: 10, dailyLimit: 50, requireApprovalAbove: 10, cooldown: 60 },
  { id: 'agent-moderate', name: 'Moderate', maxPerTx: 50, dailyLimit: 200, requireApprovalAbove: 50, cooldown: 30 },
  { id: 'agent-aggressive', name: 'Aggressive', maxPerTx: 200, dailyLimit: 1000, requireApprovalAbove: 200, cooldown: 10 },
] as const

const DEFAULT_RECIPIENT = '0x742d35cc6634c0532925a3b844bc9e7595f2bd18'

const TRACKED_RULES = ['maxPerTx', 'dailyLimit', 'cooldown', 'requireApproval'] as const

function getSpendingColor(pct: number): string {
  if (pct < 50) return 'bg-emerald-500'
  if (pct < 80) return 'bg-amber-500'
  return 'bg-red-500'
}

function getRiskColor(score: number): string {
  if (score < 30) return 'text-emerald-600'
  if (score < 60) return 'text-amber-600'
  return 'text-red-600'
}

export function LiveDashboardTab({
  agents = [],
  stats,
  auditLog,
  loading = false,
  walletInfo: _walletInfo,
  contractInfo: _contractInfo,
  onFreeze,
  onUnfreeze,
  onSimulate,
  onUpdatePolicy,
}: Props) {
  const [frozenAgents, setFrozenAgents] = useState<Set<string>>(new Set())
  const [actionInProgress, setActionInProgress] = useState<string | null>(null)
  const [simulationFeedback, setSimulationFeedback] = useState<{ agentId: string; message: string; success: boolean } | null>(null)
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null)
  const [maxPerTxDraft, setMaxPerTxDraft] = useState('')
  const [dailyLimitDraft, setDailyLimitDraft] = useState('')
  const [requireApprovalDraft, setRequireApprovalDraft] = useState('')
  const [cooldownDraft, setCooldownDraft] = useState('')
  const [blockedRecipientsDraft, setBlockedRecipientsDraft] = useState('')
  const [policyNotice, setPolicyNotice] = useState<string | null>(null)
  const [policyError, setPolicyError] = useState<string | null>(null)
  const [savingPolicy, setSavingPolicy] = useState(false)

  useEffect(() => {
    if (agents.length === 0) return
    setFrozenAgents(new Set(agents.filter(a => a.frozen).map(a => a.id)))
  }, [agents])

  const getAgentPolicyLimits = (profile: (typeof AGENT_PROFILES)[number]) => {
    const live = agents.find(a => a.id === profile.id)?.policy
    const parseUnits = (val: unknown, fallback: number) => {
      const n = Number(val)
      return Number.isFinite(n) && n >= 0 ? n / USDT_DIVISOR : fallback
    }
    const cooldownMs = Number(live?.cooldownMs)
    const blockedRecipients = Array.isArray(live?.blockedRecipients)
      ? live.blockedRecipients.map(String)
      : []
    return {
      maxPerTx: parseUnits(live?.maxPerTx, profile.maxPerTx),
      dailyLimit: parseUnits(live?.dailyLimit, profile.dailyLimit),
      requireApprovalAbove: parseUnits(live?.requireApprovalAbove, profile.requireApprovalAbove),
      cooldownSec: Number.isFinite(cooldownMs) && cooldownMs >= 0 ? Math.round(cooldownMs / 1000) : profile.cooldown,
      blockedRecipients,
    }
  }

  const openPolicyEditor = (profile: (typeof AGENT_PROFILES)[number]) => {
    const limits = getAgentPolicyLimits(profile)
    setEditingAgentId(prev => (prev === profile.id ? null : profile.id))
    setMaxPerTxDraft(String(limits.maxPerTx * APPROX_USD_TO_INR_RATE))
    setDailyLimitDraft(String(limits.dailyLimit * APPROX_USD_TO_INR_RATE))
    setRequireApprovalDraft(String(limits.requireApprovalAbove * APPROX_USD_TO_INR_RATE))
    setCooldownDraft(String(limits.cooldownSec))
    setBlockedRecipientsDraft(limits.blockedRecipients.join(', '))
    setPolicyError(null)
    setPolicyNotice(null)
  }

  const handleSaveAgentPolicy = async (agentId: string) => {
    if (!onUpdatePolicy) return
    const maxPerTxRupees = Number(maxPerTxDraft)
    const dailyLimitRupees = Number(dailyLimitDraft)
    const requireApprovalRupees = Number(requireApprovalDraft)
    const cooldownSec = Number(cooldownDraft)
    if (!Number.isFinite(maxPerTxRupees) || maxPerTxRupees <= 0 || !Number.isFinite(dailyLimitRupees) || dailyLimitRupees <= 0 || !Number.isFinite(requireApprovalRupees) || requireApprovalRupees < 0) {
      setPolicyError('Transfer and daily limits must be positive rupee amounts. Approval threshold must be zero or more.')
      return
    }
    if (!Number.isFinite(cooldownSec) || cooldownSec < 0) {
      setPolicyError('Cooldown must be 0 or more seconds.')
      return
    }
    const blockedRecipients = blockedRecipientsDraft
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)

    setSavingPolicy(true)
    setPolicyError(null)
    setPolicyNotice(null)
    try {
      const ok = await onUpdatePolicy(agentId, {
        maxPerTx: maxPerTxRupees / APPROX_USD_TO_INR_RATE,
        dailyLimit: dailyLimitRupees / APPROX_USD_TO_INR_RATE,
        requireApprovalAbove: requireApprovalRupees / APPROX_USD_TO_INR_RATE,
        cooldownMs: Math.round(cooldownSec * 1000),
        blockedRecipients,
      })
      if (!ok) throw new Error('Failed to save agent policy')
      setPolicyNotice(`Updated limits & recipient restrictions for ${agentId}.`)
      setEditingAgentId(null)
    } catch (err: unknown) {
      setPolicyError(err instanceof Error ? err.message : 'Unable to save agent policy')
    } finally {
      setSavingPolicy(false)
    }
  }

  const agentEntries = (agentId: string) => auditLog.filter(e => e.agentId === agentId)

  const todayStart = new Date().setHours(0, 0, 0, 0)

  const agentSpending = (agentId: string): number =>
    agentEntries(agentId)
      .filter(e => e.approved && e.timestamp >= todayStart)
      .reduce((sum, e) => sum + Number(e.transactionDetails.value) / USDT_DIVISOR, 0)

  const agentApproved = (agentId: string): number =>
    agentEntries(agentId).filter(e => e.approved).length

  const agentBlocked = (agentId: string): number =>
    agentEntries(agentId).filter(e => !e.approved).length

  const agentAvgRisk = (agentId: string): number => {
    const entries = agentEntries(agentId)
    if (entries.length === 0) return 0
    return entries.reduce((sum, e) => sum + (e.riskScore ?? 0), 0) / entries.length
  }

  const agentLastAction = (agentId: string): number | null => {
    const entries = agentEntries(agentId)
    if (entries.length === 0) return null
    return Math.max(...entries.map(e => e.timestamp))
  }

  const handleFreeze = async (agentId: string) => {
    setActionInProgress(agentId)
    const ok = await onFreeze(agentId)
    if (ok) setFrozenAgents(prev => new Set(prev).add(agentId))
    setActionInProgress(null)
  }

  const handleUnfreeze = async (agentId: string) => {
    setActionInProgress(agentId)
    const ok = await onUnfreeze(agentId)
    if (ok) {
      setFrozenAgents(prev => {
        const next = new Set(prev)
        next.delete(agentId)
        return next
      })
    }
    setActionInProgress(null)
  }

  const handleSimulateQuick = async (agentId: string) => {
    setActionInProgress(agentId)
    setSimulationFeedback(null)
    try {
      const result = await onSimulate(agentId, 5, DEFAULT_RECIPIENT) as {
        approved?: boolean
        ruleTriggered?: string | null
      }
      setSimulationFeedback({
        agentId,
        success: Boolean(result.approved),
        message: result.approved
          ? '5 USDT simulated, recorded, and counted toward the daily cap.'
          : `Simulation recorded as blocked${result.ruleTriggered ? ` by ${result.ruleTriggered}` : ''}.`,
      })
    } catch (err: unknown) {
      setSimulationFeedback({
        agentId,
        success: false,
        message: err instanceof Error ? err.message : 'Simulation request failed.',
      })
    } finally {
      setActionInProgress(null)
    }
  }

  const handleFreezeAll = async () => {
    setActionInProgress('all')
    for (const profile of AGENT_PROFILES) {
      await onFreeze(profile.id)
    }
    setFrozenAgents(new Set(AGENT_PROFILES.map(p => p.id)))
    setActionInProgress(null)
  }

  const ruleHeatmap = (): Map<string, Map<string, number>> => {
    const map = new Map<string, Map<string, number>>()
    for (const rule of TRACKED_RULES) {
      map.set(rule, new Map<string, number>())
    }
    for (const entry of auditLog) {
      if (entry.ruleTriggered && map.has(entry.ruleTriggered)) {
        const ruleMap = map.get(entry.ruleTriggered)!
        ruleMap.set(entry.agentId, (ruleMap.get(entry.agentId) ?? 0) + 1)
      }
    }
    return map
  }

  const heatmap = ruleHeatmap()

  const heatmapMax = (() => {
    let max = 1
    for (const ruleMap of heatmap.values()) {
      for (const count of ruleMap.values()) {
        if (count > max) max = count
      }
    }
    return max
  })()

  const approvalRate = stats && stats.total > 0
    ? ((stats.approved / stats.total) * 100).toFixed(1)
    : '0'

  const avgRisk = auditLog.length > 0
    ? (auditLog.reduce((sum, e) => sum + (e.riskScore ?? 0), 0) / auditLog.length).toFixed(0)
    : '0'

  const totalVolume = auditLog
    .filter(e => e.approved)
    .reduce((sum, e) => sum + Number(e.transactionDetails.value) / USDT_DIVISOR, 0)

  const agentChartData = AGENT_PROFILES.map(p => {
    const entries = agentEntries(p.id)
    const approved = entries.filter(e => e.approved).reduce((s, e) => s + Number(e.transactionDetails.value) / USDT_DIVISOR, 0)
    const blocked = entries.filter(e => !e.approved).reduce((s, e) => s + Number(e.transactionDetails.value) / USDT_DIVISOR, 0)
    return { name: p.name, approved, blocked }
  })

  const maxChartValue = Math.max(1, ...agentChartData.map(d => d.approved + d.blocked))

  if (loading && agents.length === 0 && auditLog.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-10 flex items-center justify-center gap-2 text-sm text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
        Loading Polygon Amoy agent telemetry...
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Wallet vs Bank/UPI Distinction Banner */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-start sm:items-center gap-2.5 text-xs text-slate-700">
          <div className="p-1.5 rounded-lg bg-purple-50 text-purple-700 shrink-0">
            <Wallet className="w-4 h-4" />
          </div>
          <span>
            <strong className="text-slate-900">Agent Management · Polygon Amoy (Chain 80002):</strong>{' '}
            Manage autonomous agent spending caps, recipient blocklists, and emergency freeze controls. Approx. INR reflects 1 USDT ≈ ₹{APPROX_USD_TO_INR_RATE} (separate from UPI/bank balances).
          </span>
        </div>
        <span className="text-[11px] font-mono text-slate-400 shrink-0">
          IST (Asia/Kolkata)
        </span>
      </div>

      {policyNotice && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-3 text-xs sm:text-sm flex items-center gap-2">
          <Check className="w-4 h-4 text-emerald-600 shrink-0" />
          {policyNotice}
        </div>
      )}

      {policyError && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-3 text-xs sm:text-sm flex items-center gap-2">
          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
          {policyError}
        </div>
      )}

      {/* Section A: Agent Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {AGENT_PROFILES.map(profile => {
          const limits = getAgentPolicyLimits(profile)
          const isFrozen = frozenAgents.has(profile.id)
          const spent = agentSpending(profile.id)
          const spendPct = Math.min((spent / limits.dailyLimit) * 100, 100)
          const approved = agentApproved(profile.id)
          const blocked = agentBlocked(profile.id)
          const avgRiskVal = agentAvgRisk(profile.id)
          const lastTs = agentLastAction(profile.id)
          const busy = actionInProgress === profile.id
          const isEditing = editingAgentId === profile.id

          return (
            <div key={profile.id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 sm:p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  {isFrozen ? (
                    <Snowflake className="w-4 h-4 text-blue-500" />
                  ) : (
                    <span className="relative flex h-2.5 w-2.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                    </span>
                  )}
                  <span className={`text-xs font-mono font-bold ${isFrozen ? 'text-blue-600' : 'text-emerald-600'}`}>
                    {isFrozen ? 'FROZEN' : 'ACTIVE'}
                  </span>
                </div>
                {onUpdatePolicy ? (
                  <button
                    type="button"
                    onClick={() => openPolicyEditor(profile)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
                  >
                    <Sliders className="w-3 h-3" />
                    {isEditing ? 'Close' : 'Configure'}
                  </button>
                ) : (
                  <Shield className="w-4 h-4 text-slate-300" />
                )}
              </div>

              <h3 className="text-sm font-semibold text-slate-900">{profile.name}</h3>
              <p className="text-xs text-slate-400 font-mono mb-4">{profile.id}</p>

              {/* Daily Spending Bar */}
              <div className="mb-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs text-slate-500">Daily Spending</span>
                  <span className="text-xs font-mono text-slate-700 text-right">
                    {formatApproxInr(spent)} / {formatApproxInr(limits.dailyLimit, { decimals: false })}
                  </span>
                </div>
                <p className="text-[10px] font-mono text-slate-400 text-right mb-1">
                  Tracked usage in rupees · approximate conversion
                </p>
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-700 ease-out ${getSpendingColor(spendPct)}${spendPct >= 80 ? ' animate-pulse' : ''}`}
                    style={{ width: `${spendPct}%` }}
                  />
                </div>
              </div>

              {/* Stats */}
              <div className="grid grid-cols-2 gap-2 mb-3 text-xs">
                <div className="bg-slate-50 rounded-lg p-2">
                  <span className="text-slate-400">Today</span>
                  <p className="font-mono text-slate-700">
                    <span className="text-emerald-600">{approved}</span>
                    {' / '}
                    <span className="text-red-600">{blocked}</span>
                  </p>
                </div>
                <div className="bg-slate-50 rounded-lg p-2">
                  <span className="text-slate-400">Avg Risk</span>
                  <p className={`font-mono font-semibold ${getRiskColor(avgRiskVal)}`}>
                    {avgRiskVal.toFixed(0)}
                  </p>
                </div>
              </div>

              {/* Last Action */}
              <p className="text-xs text-slate-400 mb-3 font-mono">
                {lastTs ? `Last action: ${relativeTime(lastTs)}` : 'No activity yet'}
              </p>

              {/* Policy Summary */}
              <div className="bg-slate-50 rounded-lg p-2.5 mb-4 space-y-1">
                <p className="text-xs text-slate-600 font-mono">
                  Per transfer {formatApproxInr(limits.maxPerTx, { decimals: false })} | Daily {formatApproxInr(limits.dailyLimit, { decimals: false })} | Approval above {formatApproxInr(limits.requireApprovalAbove, { decimals: false })}
                </p>
                <p className="text-[10px] text-slate-400 font-mono">
                  {limits.cooldownSec}s cooldown · Blocked recipients: {limits.blockedRecipients.length}
                </p>
              </div>

              {isEditing && (
                <div className="mb-4 p-3 rounded-lg border border-orange-200 bg-orange-50/40 space-y-2">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div>
                      <label className="block text-[10px] text-slate-600 mb-0.5">Max/transfer (₹)</label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={maxPerTxDraft}
                        onChange={(e) => setMaxPerTxDraft(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-600 mb-0.5">Daily cap (₹)</label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={dailyLimitDraft}
                        onChange={(e) => setDailyLimitDraft(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-600 mb-0.5">Approval above (₹)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={requireApprovalDraft}
                        onChange={(e) => setRequireApprovalDraft(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-600 mb-0.5">Cooldown (s)</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={cooldownDraft}
                        onChange={(e) => setCooldownDraft(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-600 mb-0.5">Blocked Recipients (comma-separated 0x addresses)</label>
                    <input
                      type="text"
                      value={blockedRecipientsDraft}
                      onChange={(e) => setBlockedRecipientsDraft(e.target.value)}
                      placeholder="0xBad..., 0x..."
                      className="w-full px-2 py-1 rounded border border-slate-300 bg-white text-xs font-mono"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveAgentPolicy(profile.id)}
                    disabled={savingPolicy}
                    className="w-full py-1.5 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    {savingPolicy ? 'Saving...' : 'Save Agent Policy'}
                  </button>
                </div>
              )}

              {/* Actions */}
              <div className="flex gap-2">
                {isFrozen ? (
                  <button
                    onClick={() => void handleUnfreeze(profile.id)}
                    disabled={busy}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Sun className="w-3 h-3" />
                    Unfreeze
                  </button>
                ) : (
                  <button
                    onClick={() => void handleFreeze(profile.id)}
                    disabled={busy}
                    className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Snowflake className="w-3 h-3" />
                    Freeze
                  </button>
                )}
                <button
                  onClick={() => void handleSimulateQuick(profile.id)}
                  disabled={busy}
                  className="flex-1 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-200 disabled:text-slate-400 text-white py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
                >
                  {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                  {busy ? 'Simulating...' : 'Simulate Tx'}
                </button>
              </div>
              {simulationFeedback?.agentId === profile.id && (
                <p className={`mt-2 text-[11px] ${simulationFeedback.success ? 'text-emerald-700' : 'text-amber-700'}`} role="status">
                  {simulationFeedback.message}
                </p>
              )}
            </div>
          )
        })}
      </div>

      {/* Section B: Stats Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center gap-4">
          <div className="flex-shrink-0 rounded-lg p-2.5 bg-blue-50">
            <Activity className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <p className="text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {stats?.total ?? 0}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Total Transactions</p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center gap-4">
          <div className="flex-shrink-0 rounded-lg p-2.5 bg-emerald-50">
            <TrendingUp className="w-5 h-5 text-emerald-600" />
          </div>
          <div>
            <p className="text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {approvalRate}%
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Approval Rate</p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center gap-4">
          <div className="flex-shrink-0 rounded-lg p-2.5 bg-amber-50">
            <AlertTriangle className="w-5 h-5 text-amber-600" />
          </div>
          <div>
            <p className="text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {avgRisk}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Avg Risk Score</p>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center gap-4">
          <div className="flex-shrink-0 rounded-lg p-2.5 bg-orange-50">
            <IndianRupee className="w-5 h-5 text-orange-600" />
          </div>
          <div>
            <p className="text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {formatApproxInr(totalVolume)}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Approx. Volume (INR eq.)</p>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">{totalVolume.toFixed(2)} USDT on-chain</p>
          </div>
        </div>
      </div>

      {/* Section C: Two-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Transaction Feed */}
        <div className="lg:col-span-8 bg-white rounded-xl border border-slate-200 shadow-sm p-6">
          <h2 className="text-sm font-semibold text-slate-900 uppercase mb-4 tracking-wider">
            Live Transaction Feed
          </h2>
          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {[...auditLog].sort((a, b) => b.timestamp - a.timestamp).slice(0, 30).map((entry, i) => {
              const agentName = AGENT_PROFILES.find(p => p.id === entry.agentId)?.name ?? entry.agentId
              return (
                <div
                  key={`${entry.timestamp}-${i}`}
                  className={`p-3 rounded-lg border transition-colors ${
                    entry.approved
                      ? 'border-emerald-200 bg-emerald-50/50 hover:bg-emerald-50'
                      : 'border-red-200 bg-red-50/50 hover:bg-red-50'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.approved ? (
                        <CheckCircle className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-red-600 flex-shrink-0" />
                      )}
                      <span className="text-xs font-semibold font-mono text-slate-700">{agentName}</span>
                      {entry.simulation && (
                        <span className="bg-slate-100 border border-slate-200 text-slate-500 px-1.5 py-0.5 rounded text-[10px] font-mono">
                          SIMULATED
                        </span>
                      )}
                      <span className="text-xs font-mono text-slate-800 font-semibold">
                        {formatTokenWithApproxInr(Number(entry.transactionDetails.value) / USDT_DIVISOR)}
                      </span>
                      <span className="text-xs font-mono text-slate-400">
                        {entry.transactionDetails.to.slice(0, 8)}...
                      </span>
                      {entry.requestPurpose && (
                        <span className="text-xs text-slate-500">{entry.requestPurpose}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.riskScore !== undefined && (
                        <span className={`text-xs font-mono font-semibold ${getRiskColor(entry.riskScore)}`}>
                          R:{entry.riskScore}
                        </span>
                      )}
                      {entry.ruleTriggered && (
                        <span className="bg-slate-100 border border-slate-200 text-slate-600 px-1.5 py-0.5 rounded text-xs font-mono">
                          {entry.ruleTriggered}
                        </span>
                      )}
                      <span className="text-xs text-slate-400 font-mono">
                        {formatDateTimeIST(entry.timestamp)}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })}
            {auditLog.length === 0 && (
              <div className="text-center text-slate-400 py-8 text-sm">
                No transactions yet. Use the Wallet Security tab or click Simulate Tx above.
              </div>
            )}
          </div>
        </div>

        {/* Right: Heatmap + Emergency Controls */}
        <div className="lg:col-span-4 space-y-6">
          {/* Policy Rule Heatmap */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
            <h2 className="text-sm font-semibold text-slate-900 uppercase mb-4 tracking-wider">
              Rule Trigger Heatmap
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-100">
                    <th className="text-left py-2 pr-2 text-slate-500 font-medium">Rule</th>
                    {AGENT_PROFILES.map(p => (
                      <th key={p.id} className="text-center py-2 px-1 text-slate-500 font-medium">
                        {p.name.slice(0, 4)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {TRACKED_RULES.map(rule => {
                    const ruleMap = heatmap.get(rule)
                    return (
                      <tr key={rule} className="border-b border-slate-50">
                        <td className="py-2 pr-2 font-mono text-slate-700">{rule}</td>
                        {AGENT_PROFILES.map(p => {
                          const count = ruleMap?.get(p.id) ?? 0
                          const intensity = count > 0 ? Math.max(0.15, count / heatmapMax) : 0
                          return (
                            <td key={p.id} className="text-center py-2 px-1">
                              <span
                                className={`inline-flex items-center justify-center w-8 h-6 rounded font-mono text-xs font-bold ${
                                  count > 0 ? 'text-red-800' : 'text-slate-300'
                                }`}
                                style={count > 0 ? { backgroundColor: `rgba(239, 68, 68, ${intensity})` } : undefined}
                              >
                                {count > 0 ? count : '\u25CB'}
                              </span>
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Emergency Controls */}
          <div className="bg-white rounded-xl border border-red-200 shadow-sm p-6">
            <h2 className="text-sm font-semibold text-red-700 uppercase mb-4 tracking-wider flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              Emergency Controls
            </h2>

            <button
              onClick={() => void handleFreezeAll()}
              disabled={actionInProgress === 'all'}
              className="w-full bg-red-600 hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-400 text-white py-4 rounded-lg text-sm font-bold flex items-center justify-center gap-2 transition-colors mb-4 ring-2 ring-red-300 ring-offset-1 shadow-lg shadow-red-100"
            >
              <Snowflake className="w-5 h-5" />
              {actionInProgress === 'all' ? 'Freezing All Agents...' : 'FREEZE ALL AGENTS'}
            </button>

            <div className="space-y-2">
              {AGENT_PROFILES.map(profile => {
                const isFrozen = frozenAgents.has(profile.id)
                return (
                  <div key={profile.id} className="flex items-center justify-between py-2 px-3 bg-slate-50 rounded-lg">
                    <div className="flex items-center gap-2">
                      {isFrozen ? (
                        <Snowflake className="w-3.5 h-3.5 text-blue-500" />
                      ) : (
                        <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                      )}
                      <span className="text-xs font-mono text-slate-700">{profile.name}</span>
                    </div>
                    <button
                      onClick={() => void (isFrozen ? handleUnfreeze(profile.id) : handleFreeze(profile.id))}
                      disabled={actionInProgress !== null}
                      className={`text-xs font-medium px-3 py-1 rounded transition-colors ${
                        isFrozen
                          ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200'
                          : 'bg-blue-100 text-blue-700 hover:bg-blue-200'
                      } disabled:opacity-50`}
                    >
                      {isFrozen ? 'Unfreeze' : 'Freeze'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Section D: Spending Chart (CSS-only) */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wider">
            Spending by Agent — Approx. INR (from On-Chain USDT)
          </h2>
          <span className="text-[11px] font-mono text-slate-400">
            1 USDT ≈ ₹{APPROX_USD_TO_INR_RATE}
          </span>
        </div>
        {auditLog.length > 0 ? (
          <div className="space-y-4">
            {agentChartData.map(agent => (
              <div key={agent.name}>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-mono text-slate-700">{agent.name}</span>
                  <span className="text-xs font-mono text-slate-500">
                    <span className="text-emerald-600">{formatApproxInr(agent.approved)}</span>
                    {' / '}
                    <span className="text-red-600">{formatApproxInr(agent.blocked)}</span>
                    <span className="text-slate-400 ml-1">
                      ({agent.approved.toFixed(1)} / {agent.blocked.toFixed(1)} USDT)
                    </span>
                  </span>
                </div>
                <div className="flex h-5 w-full bg-slate-100 rounded overflow-hidden">
                  <div
                    className="bg-emerald-500 transition-all duration-500"
                    style={{ width: `${(agent.approved / maxChartValue) * 100}%` }}
                  />
                  <div
                    className="bg-red-400 transition-all duration-500"
                    style={{ width: `${(agent.blocked / maxChartValue) * 100}%` }}
                  />
                </div>
              </div>
            ))}
            <div className="flex items-center gap-4 mt-2">
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 bg-emerald-500 rounded" />
                <span className="text-xs text-slate-500">Approved</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 bg-red-400 rounded" />
                <span className="text-xs text-slate-500">Blocked</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-center h-[120px] text-slate-400 text-sm text-center px-4">
            No chart data yet. Use the Wallet Security tab to generate transactions.
          </div>
        )}
      </div>
    </div>
  )
}
