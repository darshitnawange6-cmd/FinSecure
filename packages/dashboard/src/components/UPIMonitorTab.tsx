import { useState, useEffect, useCallback, useMemo, type FormEvent } from 'react'
import {
  IndianRupee, Activity, AlertTriangle, ShieldAlert, ShieldCheck,
  RefreshCw, Play, RotateCcw, Sliders, Search, CheckCircle2,
  XCircle, Eye, Info, Loader2, ChevronDown, ChevronUp,
} from 'lucide-react'
import { apiFetch, extractApiErrorMessage } from '../lib/api'
import { formatDateTimeIST, formatIndianNumber, formatInrAmount, parseInrInput } from '../lib/formatters'

type UpiTxStatus = 'SUCCESS' | 'FLAGGED' | 'FAILED' | 'BLOCKED'
type UpiRiskClassification = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
type UpiRuleId =
  | 'largeTransaction'
  | 'dailyLimit'
  | 'repeatedShortWindow'
  | 'highFrequency'
  | 'flaggedRecipient'
  | 'multipleFailures'

interface UpiDetectionRuleResult {
  ruleId: UpiRuleId
  label: string
  enabled: boolean
  triggered: boolean
  weight: number
  severityFactor: number
  scoreAdded: number
  explanation: string
}

interface UpiRiskThresholds {
  medium: number
  high: number
  critical: number
}

interface UpiTransactionRecord {
  id: string
  reference: string
  isSimulated: true
  senderName: string
  senderUpiId: string
  receiverName: string
  receiverUpiId: string
  amountInr: number
  timestamp: number
  timestampIst: string
  status: UpiTxStatus
  rawRiskScore: number
  riskScore: number
  riskClassification: UpiRiskClassification
  suspicious: boolean
  reasons: string[]
  ruleResults: UpiDetectionRuleResult[]
  category: string
}

interface UpiMonitoringPolicy {
  maxTxAmountInr: number
  dailyLimitInr: number
  alertThreshold: number
  maxTxPerFrequencyWindow: number
  flaggedRecipients: string[]
  enabledRules: Record<UpiRuleId, boolean>
  ruleWeights: Record<UpiRuleId, number>
  riskThresholds: UpiRiskThresholds
}

interface UpiMonitorStats {
  totalMonitored: number
  totalSimulatedVolumeInr: number
  successCount: number
  failedCount: number
  suspiciousCount: number
  flaggedCount: number
  blockedCount: number
  highRiskAlertsCount: number
}

interface UpiOverviewResponse {
  simulated: boolean
  disclaimer: string
  stats: UpiMonitorStats
  policy: UpiMonitoringPolicy
  transactions: UpiTransactionRecord[]
}

const RULE_LABELS: { id: UpiRuleId; label: string }[] = [
  { id: 'largeTransaction', label: 'Large Transaction Limit' },
  { id: 'dailyLimit', label: 'Daily Spending Cap' },
  { id: 'repeatedShortWindow', label: 'Repeated Short-Window Transfers' },
  { id: 'highFrequency', label: 'Unusual Hourly Frequency' },
  { id: 'flaggedRecipient', label: 'Flagged Recipient Watchlist' },
  { id: 'multipleFailures', label: 'Multiple Failed Attempts' },
]

const STATUS_BADGE: Record<UpiTxStatus, string> = {
  SUCCESS: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  FLAGGED: 'bg-amber-50 text-amber-800 border-amber-200',
  FAILED: 'bg-slate-100 text-slate-700 border-slate-300',
  BLOCKED: 'bg-red-50 text-red-700 border-red-200',
}

const RISK_BADGE: Record<UpiRiskClassification, string> = {
  LOW: 'bg-emerald-100 text-emerald-800',
  MEDIUM: 'bg-amber-100 text-amber-800',
  HIGH: 'bg-orange-100 text-orange-800',
  CRITICAL: 'bg-red-100 text-red-800',
}

function getRiskBarColor(
  score: number,
  thresholds: UpiRiskThresholds = { medium: 30, high: 60, critical: 80 },
): string {
  if (score >= thresholds.critical) return 'bg-red-600'
  if (score >= thresholds.high) return 'bg-orange-500'
  if (score >= thresholds.medium) return 'bg-amber-500'
  return 'bg-emerald-500'
}

export function UPIMonitorTab() {
  const [overview, setOverview] = useState<UpiOverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [statusFilter, setStatusFilter] = useState<'ALL' | UpiTxStatus>('ALL')
  const [riskFilter, setRiskFilter] = useState<'ALL' | UpiRiskClassification>('ALL')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null)

  const [showCustomForm, setShowCustomForm] = useState(false)
  const [senderName, setSenderName] = useState('Aarav Sharma (Demo)')
  const [senderUpiId, setSenderUpiId] = useState('aarav.sharma@demobank')
  const [receiverName, setReceiverName] = useState('Kiran Traders (Demo)')
  const [receiverUpiId, setReceiverUpiId] = useState('kiran.traders@simpay')
  const [amountInr, setAmountInr] = useState('5,000')
  const [simulatedFailure, setSimulatedFailure] = useState(false)

  // Policy draft state
  const [maxTxDraft, setMaxTxDraft] = useState('50,000')
  const [dailyLimitDraft, setDailyLimitDraft] = useState('1,50,000')
  const [alertThresholdDraft, setAlertThresholdDraft] = useState('30')
  const [maxFreqDraft, setMaxFreqDraft] = useState('5')
  const [mediumThresholdDraft, setMediumThresholdDraft] = useState('30')
  const [highThresholdDraft, setHighThresholdDraft] = useState('60')
  const [criticalThresholdDraft, setCriticalThresholdDraft] = useState('80')
  const [rulesDraft, setRulesDraft] = useState<Record<UpiRuleId, boolean>>({
    largeTransaction: true,
    dailyLimit: true,
    repeatedShortWindow: true,
    highFrequency: true,
    flaggedRecipient: true,
    multipleFailures: true,
  })
  const [weightsDraft, setWeightsDraft] = useState<Record<UpiRuleId, number>>({
    largeTransaction: 40,
    dailyLimit: 26,
    repeatedShortWindow: 36,
    highFrequency: 34,
    flaggedRecipient: 52,
    multipleFailures: 36,
  })

  const syncPolicyDraft = (policy: UpiMonitoringPolicy) => {
    setMaxTxDraft(new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(policy.maxTxAmountInr))
    setDailyLimitDraft(new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(policy.dailyLimitInr))
    setAlertThresholdDraft(String(policy.alertThreshold))
    setMaxFreqDraft(String(policy.maxTxPerFrequencyWindow))
    setMediumThresholdDraft(String(policy.riskThresholds.medium))
    setHighThresholdDraft(String(policy.riskThresholds.high))
    setCriticalThresholdDraft(String(policy.riskThresholds.critical))
    setRulesDraft({ ...policy.enabledRules })
    setWeightsDraft({ ...policy.ruleWeights })
  }

  const fetchOverview = useCallback(async () => {
    try {
      const res = await apiFetch('/api/upi/overview')
      if (!res.ok) {
        const message = await extractApiErrorMessage(res, 'Failed to load UPI monitor data')
        throw new Error(message)
      }
      const data = (await res.json()) as UpiOverviewResponse
      setOverview(data)
      syncPolicyDraft(data.policy)
      setError(null)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load UPI simulation')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchOverview()
  }, [fetchOverview])

  const filteredTransactions = useMemo(() => {
    const list = overview?.transactions ?? []
    const q = searchQuery.trim().toLowerCase()
    return list.filter((tx) => {
      if (statusFilter !== 'ALL' && tx.status !== statusFilter) return false
      if (riskFilter !== 'ALL' && tx.riskClassification !== riskFilter) return false
      if (q) {
        const hay = `${tx.reference} ${tx.senderName} ${tx.senderUpiId} ${tx.receiverName} ${tx.receiverUpiId} ${tx.category}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [overview?.transactions, statusFilter, riskFilter, searchQuery])

  const selectedTx = useMemo(() => {
    const list = overview?.transactions ?? []
    if (selectedTxId) {
      const found = list.find((t) => t.id === selectedTxId)
      if (found) return found
    }
    return filteredTransactions[0] ?? list[0] ?? null
  }, [overview?.transactions, filteredTransactions, selectedTxId])

  const runScenario = async (
    scenario:
      | 'normal'
      | 'large_amount'
      | 'repeated_short'
      | 'high_frequency'
      | 'flagged_recipient'
      | 'multiple_failures',
    label: string,
  ) => {
    setBusyAction(scenario)
    setError(null)
    setNotice(null)
    try {
      const res = await apiFetch('/api/upi/simulate-scenario', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario }),
      })
      const body = (await res.json().catch(() => ({}))) as {
        created?: UpiTransactionRecord[]
        error?: string
      }
      if (!res.ok) throw new Error(body.error || 'Scenario simulation failed')
      await fetchOverview()
      const last = body.created?.[body.created.length - 1]
      if (last) setSelectedTxId(last.id)
      setNotice(`Simulated "${label}" (${body.created?.length ?? 1} synthetic record(s)).`)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Simulation failed')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCustomSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const parsedAmountInr = parseInrInput(amountInr)
    if (!Number.isFinite(parsedAmountInr) || parsedAmountInr <= 0 || parsedAmountInr > 10_000_000) {
      setError('Transaction Amount (₹) must be a valid INR amount between ₹1 and ₹1,00,00,000.')
      return
    }

    setBusyAction('custom')
    setError(null)
    setNotice(null)
    try {
      const res = await apiFetch('/api/upi/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderName,
          senderUpiId,
          receiverName,
          receiverUpiId,
          amountInr: parsedAmountInr,
          simulatedFailure,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as {
        transaction?: UpiTransactionRecord
        error?: string
      }
      if (!res.ok || !body.transaction) {
        throw new Error(body.error || 'Failed to simulate synthetic transaction')
      }
      await fetchOverview()
      setSelectedTxId(body.transaction.id)
      setNotice(
        `Simulated ${body.transaction.reference} for ${formatInrAmount(body.transaction.amountInr)} (${body.transaction.status} · DEMO INR).`,
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Simulation failed')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSavePolicy = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const parsedMaxTx = parseInrInput(maxTxDraft)
    const parsedDailyLimit = parseInrInput(dailyLimitDraft)
    if (!Number.isFinite(parsedMaxTx) || parsedMaxTx <= 0 || !Number.isFinite(parsedDailyLimit) || parsedDailyLimit <= 0) {
      setError('Max Tx Amount (₹) and Daily Limit (₹) must be positive INR amounts.')
      return
    }

    const medium = Number(mediumThresholdDraft)
    const high = Number(highThresholdDraft)
    const critical = Number(criticalThresholdDraft)
    if (!(medium > 0 && medium < high && high < critical && critical <= 100)) {
      setError('Classification thresholds must satisfy 0 < MEDIUM < HIGH < CRITICAL <= 100.')
      return
    }

    setBusyAction('policy')
    setError(null)
    setNotice(null)
    try {
      const res = await apiFetch('/api/upi/policy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          maxTxAmountInr: parsedMaxTx,
          dailyLimitInr: parsedDailyLimit,
          alertThreshold: Number(alertThresholdDraft),
          maxTxPerFrequencyWindow: Number(maxFreqDraft),
          enabledRules: rulesDraft,
          ruleWeights: weightsDraft,
          riskThresholds: { medium, high, critical },
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(body.error || 'Failed to update monitoring policy')
      await fetchOverview()
      setNotice('UPI monitoring policy, rule weights, and thresholds updated.')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save policy')
    } finally {
      setBusyAction(null)
    }
  }

  const handleReset = async () => {
    setBusyAction('reset')
    setError(null)
    setNotice(null)
    try {
      const res = await apiFetch('/api/upi/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepPolicy: false }),
      })
      if (!res.ok) throw new Error('Failed to reset simulation')
      await fetchOverview()
      setSelectedTxId(null)
      setNotice('UPI monitoring simulation reset to baseline demo records.')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reset failed')
    } finally {
      setBusyAction(null)
    }
  }

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-10 flex items-center justify-center gap-2 text-sm text-slate-600">
        <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
        Loading synthetic UPI monitor...
      </div>
    )
  }

  const stats = overview?.stats ?? {
    totalMonitored: 0,
    totalSimulatedVolumeInr: 0,
    successCount: 0,
    failedCount: 0,
    suspiciousCount: 0,
    flaggedCount: 0,
    blockedCount: 0,
    highRiskAlertsCount: 0,
  }

  return (
    <div className="space-y-6">
      {/* Synthetic Simulation & Separation Banner */}
      <div className="bg-amber-50 border-2 border-amber-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <Info className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-mono font-bold uppercase px-2 py-0.5 rounded bg-amber-200 text-amber-900">
                DEMO / SIMULATED
              </span>
              <h2 className="text-sm font-bold text-amber-950">
                Synthetic UPI Transaction Monitoring Simulation
              </h2>
            </div>
            <p className="text-xs text-amber-900 mt-1">
              Off-chain risk simulation using fictional <span className="font-mono">@demobank</span> / <span className="font-mono">@simpay</span> identities only. No bank accounts, UPI PINs, OTPs, or live payment rails are connected, and these simulated UPI checks are <strong>not</strong> enforced by on-chain smart contracts.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void fetchOverview()}
          disabled={busyAction !== null}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-xs font-semibold text-amber-900 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-3 text-sm flex items-center gap-2">
          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
          {error}
        </div>
      )}

      {notice && (
        <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-3 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          {notice}
        </div>
      )}

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-5 flex items-center gap-3.5 sm:gap-4">
          <div className="rounded-lg p-2.5 bg-orange-50 text-orange-600 shrink-0">
            <IndianRupee className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xl sm:text-2xl font-bold font-mono text-slate-900 tracking-tight truncate">
              {formatInrAmount(stats.totalSimulatedVolumeInr)}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Total Simulated Volume</p>
            <p className="text-[10px] font-mono text-amber-700 mt-0.5">DEMO INR (Off-Chain)</p>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-5 flex items-center gap-3.5 sm:gap-4">
          <div className="rounded-lg p-2.5 bg-blue-50 text-blue-600 shrink-0">
            <Activity className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xl sm:text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {stats.totalMonitored}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Transactions Monitored</p>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">
              {stats.successCount} ok · {stats.failedCount} failed
            </p>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-5 flex items-center gap-3.5 sm:gap-4">
          <div className="rounded-lg p-2.5 bg-amber-50 text-amber-600 shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xl sm:text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {stats.suspiciousCount}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Suspicious Transactions</p>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">
              {stats.flaggedCount} flagged · {stats.blockedCount} blocked
            </p>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-5 flex items-center gap-3.5 sm:gap-4">
          <div className="rounded-lg p-2.5 bg-red-50 text-red-600 shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xl sm:text-2xl font-bold font-mono text-slate-900 tracking-tight">
              {stats.highRiskAlertsCount}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">High-Risk Alerts</p>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">HIGH &amp; CRITICAL scores</p>
          </div>
        </div>
      </div>

      {/* Simulation Controls & Configurable Policy */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Simulation Controls */}
        <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
                <Play className="w-4 h-4 text-orange-600" />
                Synthetic Simulation Controls
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                  DEMO DATA
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Trigger normal or suspicious synthetic INR transactions to test risk scoring.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleReset()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Simulation
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {[
              { id: 'normal', label: 'Normal Transfer', style: 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800' },
              { id: 'large_amount', label: 'Large Amount', style: 'border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900' },
              { id: 'repeated_short', label: 'Repeated Burst', style: 'border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900' },
              { id: 'high_frequency', label: 'High Frequency', style: 'border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-900' },
              { id: 'flagged_recipient', label: 'Flagged Recipient', style: 'border-red-200 bg-red-50 hover:bg-red-100 text-red-800' },
              { id: 'multiple_failures', label: 'Multiple Failures', style: 'border-red-200 bg-red-50 hover:bg-red-100 text-red-800' },
            ].map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() =>
                  void runScenario(
                    btn.id as
                      | 'normal'
                      | 'large_amount'
                      | 'repeated_short'
                      | 'high_frequency'
                      | 'flagged_recipient'
                      | 'multiple_failures',
                    btn.label,
                  )
                }
                disabled={busyAction !== null}
                className={`px-3 py-2.5 rounded-lg border text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5 ${btn.style}`}
              >
                {busyAction === btn.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {btn.label}
              </button>
            ))}
          </div>

          {/* Collapsible Custom Synthetic Generator */}
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setShowCustomForm((prev) => !prev)}
              className="flex items-center justify-between w-full text-xs font-semibold text-slate-700 hover:text-orange-600 cursor-pointer"
            >
              <span>Custom Synthetic Transfer (Fictional @demobank IDs only)</span>
              {showCustomForm ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showCustomForm && (
              <form onSubmit={handleCustomSubmit} className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Sender Display Name</label>
                  <input
                    type="text"
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Fictional Sender UPI ID</label>
                  <input
                    type="text"
                    value={senderUpiId}
                    onChange={(e) => setSenderUpiId(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Receiver Display Name</label>
                  <input
                    type="text"
                    value={receiverName}
                    onChange={(e) => setReceiverName(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Fictional Receiver UPI ID</label>
                  <input
                    type="text"
                    value={receiverUpiId}
                    onChange={(e) => setReceiverUpiId(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="upi-custom-amount" className="block text-[11px] text-slate-500 mb-1">
                    Transaction Amount (₹)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-600 pointer-events-none">
                      ₹
                    </span>
                    <input
                      id="upi-custom-amount"
                      type="text"
                      inputMode="decimal"
                      placeholder="₹5,000"
                      value={amountInr}
                      onChange={(e) => setAmountInr(e.target.value)}
                      className="w-full pl-7 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                      required
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 mt-1.5">
                    <span className="text-[10px] font-mono text-slate-400">
                      {Number.isFinite(parseInrInput(amountInr)) && parseInrInput(amountInr) > 0
                        ? `Amount: ${formatInrAmount(parseInrInput(amountInr))} (INR)`
                        : 'Enter amount in INR (e.g. ₹5,000 or 1,00,000)'}
                    </span>
                    <div className="flex items-center gap-1">
                      {[500, 5000, 100000].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setAmountInr(formatIndianNumber(preset).replace(/\.00$/, ''))}
                          className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-orange-50 hover:border-orange-200 text-[10px] font-mono text-slate-600 cursor-pointer"
                        >
                          {formatInrAmount(preset)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="flex items-end justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer pb-1.5">
                    <input
                      type="checkbox"
                      checked={simulatedFailure}
                      onChange={(e) => setSimulatedFailure(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Simulate rail failure
                  </label>
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                  >
                    {busyAction === 'custom' ? 'Simulating...' : 'Simulate Tx'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>

        {/* Configurable Monitoring Policy */}
        <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 shadow-sm p-6">
          <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2 mb-3">
            <Sliders className="w-4 h-4 text-orange-600" />
            Monitoring Policy (Simulated)
          </h3>

          <form onSubmit={handleSavePolicy} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="upi-max-tx-inr" className="block text-[11px] text-slate-500 mb-1">
                  Max Tx Amount (₹)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-600 pointer-events-none">
                    ₹
                  </span>
                  <input
                    id="upi-max-tx-inr"
                    type="text"
                    inputMode="decimal"
                    placeholder="50,000"
                    value={maxTxDraft}
                    onChange={(e) => setMaxTxDraft(e.target.value)}
                    className="w-full pl-7 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="upi-daily-limit-inr" className="block text-[11px] text-slate-500 mb-1">
                  Daily Limit (₹)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-600 pointer-events-none">
                    ₹
                  </span>
                  <input
                    id="upi-daily-limit-inr"
                    type="text"
                    inputMode="decimal"
                    placeholder="1,50,000"
                    value={dailyLimitDraft}
                    onChange={(e) => setDailyLimitDraft(e.target.value)}
                    className="w-full pl-7 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Alert Threshold (0-100)</label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={alertThresholdDraft}
                  onChange={(e) => setAlertThresholdDraft(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Max Tx / Hour</label>
                <input
                  type="number"
                  min="1"
                  value={maxFreqDraft}
                  onChange={(e) => setMaxFreqDraft(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100">
              <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2">
                Classification Thresholds (0–100)
              </p>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] text-slate-500 mb-0.5">MEDIUM ≥</label>
                  <input
                    type="number"
                    min="1"
                    max="97"
                    value={mediumThresholdDraft}
                    onChange={(e) => setMediumThresholdDraft(e.target.value)}
                    className="w-full px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-500 mb-0.5">HIGH ≥</label>
                  <input
                    type="number"
                    min="2"
                    max="98"
                    value={highThresholdDraft}
                    onChange={(e) => setHighThresholdDraft(e.target.value)}
                    className="w-full px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-500 mb-0.5">CRITICAL ≥</label>
                  <input
                    type="number"
                    min="3"
                    max="100"
                    value={criticalThresholdDraft}
                    onChange={(e) => setCriticalThresholdDraft(e.target.value)}
                    className="w-full px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between mb-2">
                <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  Detection Rules &amp; Max Weights
                </p>
                <span className="text-[10px] font-mono text-slate-400">Weight (0–100)</span>
              </div>
              <div className="space-y-1.5">
                {RULE_LABELS.map((rule) => (
                  <div key={rule.id} className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rulesDraft[rule.id]}
                        onChange={(e) =>
                          setRulesDraft((prev) => ({ ...prev, [rule.id]: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-orange-600"
                      />
                      {rule.label}
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      aria-label={`${rule.label} max weight`}
                      value={weightsDraft[rule.id]}
                      onChange={(e) =>
                        setWeightsDraft((prev) => ({
                          ...prev,
                          [rule.id]: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                        }))
                      }
                      className="w-16 px-2 py-0.5 rounded border border-slate-300 text-xs font-mono text-right"
                    />
                  </div>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={busyAction !== null}
              className="w-full py-2 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
            >
              {busyAction === 'policy' ? 'Saving Policy...' : 'Save Monitoring Policy'}
            </button>
          </form>
        </div>
      </div>

      {/* Transaction History + Detail View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Transaction History Table */}
        <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                Simulated UPI Transaction History
              </h3>
              <span className="text-xs font-mono text-slate-400">
                {filteredTransactions.length} shown
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search reference, name, @demobank..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono outline-none focus:border-orange-500"
                />
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | UpiTxStatus)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="SUCCESS">SUCCESS</option>
                <option value="FLAGGED">FLAGGED</option>
                <option value="FAILED">FAILED</option>
                <option value="BLOCKED">BLOCKED</option>
              </select>

              <select
                value={riskFilter}
                onChange={(e) => setRiskFilter(e.target.value as 'ALL' | UpiRiskClassification)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono bg-white"
              >
                <option value="ALL">All Risk Levels</option>
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
                <option value="CRITICAL">CRITICAL</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="text-left py-2.5 px-3 font-semibold text-slate-500 uppercase">Reference</th>
                  <th className="text-left py-2.5 px-3 font-semibold text-slate-500 uppercase">Counterparties</th>
                  <th className="text-right py-2.5 px-3 font-semibold text-slate-500 uppercase">Amount</th>
                  <th className="text-center py-2.5 px-3 font-semibold text-slate-500 uppercase">Risk</th>
                  <th className="text-center py-2.5 px-3 font-semibold text-slate-500 uppercase">Status</th>
                  <th className="text-center py-2.5 px-3 font-semibold text-slate-500 uppercase">Inspect</th>
                </tr>
              </thead>
              <tbody>
                {filteredTransactions.map((tx) => {
                  const isSelected = selectedTx?.id === tx.id
                  return (
                    <tr
                      key={tx.id}
                      onClick={() => setSelectedTxId(tx.id)}
                      className={`border-b border-slate-100 cursor-pointer transition-colors ${
                        isSelected ? 'bg-orange-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-2.5 px-3 font-mono">
                        <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 mr-1">
                          DEMO
                        </span>
                        <span className="text-slate-700 font-semibold block mt-0.5">{tx.reference}</span>
                        <span className="text-[10px] text-slate-400 block">{formatDateTimeIST(tx.timestamp)}</span>
                      </td>
                      <td className="py-2.5 px-3">
                        <p className="font-semibold text-slate-800">{tx.senderName}</p>
                        <p className="font-mono text-[10px] text-slate-400">{tx.senderUpiId}</p>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          → <span className="font-semibold text-slate-700">{tx.receiverName}</span>{' '}
                          <span className="font-mono text-slate-400">({tx.receiverUpiId})</span>
                        </p>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                        {formatInrAmount(tx.amountInr)}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded font-mono font-bold text-[10px] ${RISK_BADGE[tx.riskClassification]}`}>
                          {tx.riskScore} · {tx.riskClassification}
                        </span>
                        <div className="w-16 h-1.5 bg-slate-100 rounded-full overflow-hidden mx-auto mt-1">
                          <div
                            className={`h-full ${getRiskBarColor(tx.riskScore, overview?.policy.riskThresholds)}`}
                            style={{ width: `${tx.riskScore}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded border font-mono font-semibold text-[10px] ${STATUS_BADGE[tx.status]}`}>
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedTxId(tx.id)
                          }}
                          className="p-1.5 rounded hover:bg-slate-200 text-slate-600 cursor-pointer"
                          aria-label={`Inspect ${tx.reference}`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
                {filteredTransactions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="text-center text-slate-400 py-10 text-sm">
                      <p>No simulated UPI transactions match the current filters.</p>
                      {(statusFilter !== 'ALL' || riskFilter !== 'ALL' || searchQuery) && (
                        <button
                          type="button"
                          onClick={() => {
                            setStatusFilter('ALL')
                            setRiskFilter('ALL')
                            setSearchQuery('')
                          }}
                          className="mt-2 inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                        >
                          Clear Filters
                        </button>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Transaction Detail View */}
        <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 shadow-sm p-6">
          <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider mb-4 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-orange-600" />
            Transaction Risk Inspection
          </h3>

          {selectedTx ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-slate-800">{selectedTx.reference}</span>
                  <span className={`px-2 py-0.5 rounded border font-mono font-bold text-[10px] ${STATUS_BADGE[selectedTx.status]}`}>
                    {selectedTx.status} · DEMO
                  </span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-2xl font-extrabold font-mono text-slate-900">
                    {formatInrAmount(selectedTx.amountInr)}
                  </span>
                  <span className={`px-2 py-0.5 rounded font-mono font-bold text-xs ${RISK_BADGE[selectedTx.riskClassification]}`}>
                    Risk {selectedTx.riskScore}/100 ({selectedTx.riskClassification})
                  </span>
                </div>
                <p className="text-xs font-mono text-slate-500">
                  {formatDateTimeIST(selectedTx.timestamp)}
                </p>
                <div className="pt-2 border-t border-slate-200 text-xs space-y-1">
                  <p>
                    <span className="text-slate-500">From:</span>{' '}
                    <span className="font-semibold text-slate-800">{selectedTx.senderName}</span>{' '}
                    <span className="font-mono text-slate-500">({selectedTx.senderUpiId})</span>
                  </p>
                  <p>
                    <span className="text-slate-500">To:</span>{' '}
                    <span className="font-semibold text-slate-800">{selectedTx.receiverName}</span>{' '}
                    <span className="font-mono text-slate-500">({selectedTx.receiverUpiId})</span>
                  </p>
                  <p className="font-mono text-[11px] text-slate-500 pt-1">
                    Weighted score: raw sum {selectedTx.rawRiskScore} → clamped {selectedTx.riskScore}/100
                  </p>
                </div>
              </div>

              <div>
                <p className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Primary Reasons
                </p>
                <ul className="space-y-1 text-xs text-slate-700 bg-slate-50 rounded-lg border border-slate-200 p-3">
                  {selectedTx.reasons.map((reason, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span className="text-orange-600 font-bold">•</span>
                      <span>{reason}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <p className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Weighted Rule Contributions
                </p>
                <div className="space-y-2">
                  {selectedTx.ruleResults.map((rule) => (
                    <div
                      key={rule.ruleId}
                      className={`p-2.5 rounded-lg border text-xs ${
                        rule.triggered
                          ? 'bg-red-50 border-red-200 text-red-900'
                          : 'bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold flex items-center gap-1.5">
                          {rule.triggered ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          )}
                          {rule.label}
                        </span>
                        <span className="font-mono text-[10px] font-bold">
                          {!rule.enabled
                            ? 'DISABLED'
                            : rule.triggered
                              ? `+${rule.scoreAdded} / ${rule.weight} pts`
                              : `0 / ${rule.weight} pts`}
                        </span>
                      </div>
                      <p className="text-[11px] mt-1 opacity-90">{rule.explanation}</p>
                    </div>
                  ))}
                </div>
              </div>

              <p className="text-[11px] text-slate-400 font-mono border-t border-slate-100 pt-3">
                Simulated off-chain risk evaluation only. Not enforced by blockchain smart contracts.
              </p>
            </div>
          ) : (
            <div className="text-center py-12 text-sm text-slate-400">
              Select any simulated UPI transaction to inspect its deterministic risk breakdown.
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
