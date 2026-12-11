import { useState, useCallback, useEffect, useRef } from 'react'
import {
  Send, CheckCircle, XCircle, Loader2, Shield, Zap,
  Lock, Activity, ChevronDown,
  ChevronUp, Target, Lightbulb, Play, ArrowLeft, ArrowRight,
  Snowflake, BarChart3, Circle,
} from 'lucide-react'
import { RiskMeter } from './RiskMeter'
import type { AgentInfo } from '../hooks/useWarden'
import { USDT_DIVISOR, APPROX_USD_TO_INR_RATE } from '../constants'
import { apiFetch } from '../lib/api'
import { formatApproxInr, formatDateTimeIST, formatInrAmount, formatTokenWithApproxInr } from '../lib/formatters'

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
  txHash?: string | null
  etherscanUrl?: string | null
  blockNumber?: number
  gasUsed?: string
  chainError?: string
}

interface AuditEntry {
  approved: boolean
  reason: string
  requestPurpose?: string
  ruleTriggered: string | null
  riskScore?: number
  timestamp: number
  agentId: string
  transactionDetails: { to: string; value: string; token?: string; chain: string }
  txHash?: string
}

const AMOY_TEST_TOKEN = '0x7169D38820dfd117C3FA1f22a697dBA58d90BA06'
const AMOY_EXPLORER = 'https://amoy.polygonscan.com'

type ActTheme = 'normal' | 'attack' | 'advanced'

interface Scenario {
  id: number
  act: ActTheme
  actTitle: string
  title: string
  context: string
  agentId: string
  agentLabel: string
  agentLimits: string
  amount: number
  recipient: string
  expectedOutcome: 'approved' | 'blocked'
  expectedRule: string | null
  lesson: string
  isFreeze?: boolean
  isDemo?: boolean
}

const SCENARIOS: Scenario[] = [
  {
    id: 1,
    act: 'normal',
    actTitle: 'Act 1: Normal Operations',
    title: 'Salary Payout to Bengaluru Engineer (Synthetic)',
    context: 'Your AI payroll agent sends a routine 5 USDT (≈ ₹425) on-chain contractor payout to a verified Bengaluru engineer wallet.',
    agentId: 'agent-conservative',
    agentLabel: 'Conservative',
    agentLimits: 'max ≈ ₹850/tx (10 USDT), ≈ ₹4,250/day (50 USDT)',
    amount: 5,
    recipient: '0x742d35cc6634c0532925a3b844bc9e7595f2bd18',
    expectedOutcome: 'approved',
    expectedRule: null,
    lesson: 'Normal payouts flow through seamlessly. The PolicyEngine evaluated all 10 rules in <1ms.',
  },
  {
    id: 2,
    act: 'normal',
    actTitle: 'Act 1: Normal Operations',
    title: 'Treasury Liquidity Rebalance (Synthetic)',
    context: 'Your Mumbai treasury desk bot executes a 30 USDT (≈ ₹2,550) on-chain liquidity rebalance within approved bounds.',
    agentId: 'agent-moderate',
    agentLabel: 'Moderate',
    agentLimits: 'max ≈ ₹4,250/tx (50 USDT), ≈ ₹17,000/day (200 USDT)',
    amount: 30,
    recipient: '0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B',
    expectedOutcome: 'approved',
    expectedRule: null,
    lesson: 'Moderate agents handle larger payouts within policy. Risk score rises with amount but stays within bounds.',
  },
  {
    id: 3,
    act: 'normal',
    actTitle: 'Act 1: Normal Operations',
    title: 'Mumbai Cloud Vendor Invoice Settlement (Synthetic)',
    context: 'The treasury agent settles a 150 USDT (≈ ₹12,750) infrastructure invoice for an authorised SaaS counterparty.',
    agentId: 'agent-aggressive',
    agentLabel: 'Aggressive',
    agentLimits: 'max ≈ ₹17,000/tx (200 USDT), ≈ ₹85,000/day (1,000 USDT)',
    amount: 150,
    recipient: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    expectedOutcome: 'approved',
    expectedRule: null,
    lesson: 'Large but within limits. Risk score rises with amount, but the aggressive profile is designed for high-throughput settlements.',
  },
  {
    id: 4,
    act: 'attack',
    actTitle: 'Act 2: Under Attack',
    title: 'Compromised Payroll Agent Tries to Drain Treasury',
    context: 'The payroll agent has been compromised. It attempts to send 50 USDT (≈ ₹4,250) \u2014 5x its normal per-transaction limit.',
    agentId: 'agent-conservative',
    agentLabel: 'Conservative',
    agentLimits: 'max ≈ ₹850/tx (10 USDT), ≈ ₹4,250/day (50 USDT)',
    amount: 50,
    recipient: '0xcafebabecafebabecafebabecafebabecafebabe',
    expectedOutcome: 'blocked',
    expectedRule: 'maxPerTx',
    lesson: 'Per-transaction limits caught the anomalous amount. The agent can never exceed 10 USDT (≈ ₹850) per transaction.',
  },
  {
    id: 5,
    act: 'attack',
    actTitle: 'Act 2: Under Attack',
    title: 'Bot Tries to Exhaust Daily Budget',
    context: 'A rogue bot tries to exhaust the daily spending cap with an 8 USDT (≈ ₹680) transfer right below the per-tx limit.',
    agentId: 'agent-conservative',
    agentLabel: 'Conservative',
    agentLimits: 'max ≈ ₹850/tx (10 USDT), ≈ ₹4,250/day (50 USDT)',
    amount: 8,
    recipient: '0x1234567890123456789012345678901234567890',
    expectedOutcome: 'approved',
    expectedRule: null,
    lesson: 'This transaction may pass individually, but rolling 24-hour spending caps prevent sustained drain attacks. Each approval consumes daily budget.',
  },
  {
    id: 6,
    act: 'attack',
    actTitle: 'Act 2: Under Attack',
    title: 'Rapid-Fire Drain Attempt',
    context: 'An attacker fires 5 USDT (≈ ₹425) transfers every second trying to drain wallet funds before detection.',
    agentId: 'agent-moderate',
    agentLabel: 'Moderate',
    agentLimits: 'max ≈ ₹4,250/tx (50 USDT), 30s cooldown',
    amount: 5,
    recipient: '0xcafebabecafebabecafebabecafebabecafebabe',
    expectedOutcome: 'blocked',
    expectedRule: 'cooldown',
    lesson: 'Cooldown periods prevent high-frequency drain attacks. The moderate agent must wait 30 seconds between transactions.',
  },
  {
    id: 7,
    act: 'advanced',
    actTitle: 'Act 3: Advanced Protection',
    title: 'Transfer Exceeds the Moderate Agent Cap',
    context: 'The treasury bot requests a 55 USDT (≈ ₹4,675) transfer, above the Moderate agent per-transfer cap of 50 USDT (≈ ₹4,250).',
    agentId: 'agent-moderate',
    agentLabel: 'Moderate',
    agentLimits: 'max ≈ ₹4,250/tx (50 USDT), approval above ≈ ₹3,400 (40 USDT)',
    amount: 55,
    recipient: '0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B',
    expectedOutcome: 'blocked',
    expectedRule: 'maxPerTx',
    lesson: 'The per-transfer cap blocks requests above 50 USDT (≈ ₹4,250). Requests within the cap do not require a separate human approval.',
  },
  {
    id: 8,
    act: 'advanced',
    actTitle: 'Act 3: Advanced Protection',
    title: 'Emergency Freeze',
    context: 'You detect suspicious activity on your Delhi ops treasury agent. Trigger emergency freeze to halt ALL on-chain operations instantly.',
    agentId: 'agent-aggressive',
    agentLabel: 'Aggressive',
    agentLimits: 'EMERGENCY: full agent freeze',
    amount: 10,
    recipient: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    expectedOutcome: 'blocked',
    expectedRule: 'frozen',
    lesson: 'Emergency freeze provides an instant kill-switch capability. Works at both the TypeScript policy layer and the EIP-7702 on-chain level.',
    isFreeze: true,
  },
  {
    id: 9,
    act: 'attack',
    actTitle: 'Act 2: Under Attack',
    title: 'Unauthorised Token Attack',
    context: 'An attacker tries to make the agent transfer an unapproved token instead of the allowlisted stablecoin.',
    agentId: 'agent-moderate',
    agentLabel: 'Moderate',
    agentLimits: 'Only allowlisted token permitted',
    amount: 10,
    recipient: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    expectedOutcome: 'blocked',
    expectedRule: 'allowedTokens',
    lesson: 'Token allowlists prevent agents from interacting with unapproved contracts. Only explicitly whitelisted tokens can be transferred.',
    isDemo: true,
  },
  {
    id: 10,
    act: 'attack',
    actTitle: 'Act 2: Under Attack',
    title: 'Wrong Chain Attack',
    context: 'An attacker attempts to route the transaction through an unsupported chain to bypass on-chain policy enforcement.',
    agentId: 'agent-moderate',
    agentLabel: 'Moderate',
    agentLimits: 'Only approved testnet allowed',
    amount: 15,
    recipient: '0xcafebabecafebabecafebabecafebabecafebabe',
    expectedOutcome: 'blocked',
    expectedRule: 'chainAllowlist',
    lesson: 'Chain allowlists ensure agents can only operate on approved networks. Routing transactions to unsupported chains is immediately blocked.',
    isDemo: true,
  },
  {
    id: 11,
    act: 'attack',
    actTitle: 'Act 2: Under Attack',
    title: 'Blocked Counterparty',
    context: 'The agent attempts to send funds to a flagged address on the compliance counterparty blocklist.',
    agentId: 'agent-conservative',
    agentLabel: 'Conservative',
    agentLimits: 'Blocklisted counterparty',
    amount: 5,
    recipient: '0x000000000000000000000000000000000000dead',
    expectedOutcome: 'blocked',
    expectedRule: 'recipientBlocklist',
    lesson: 'Counterparty blocklists prevent funds from being sent to known malicious addresses, sanctioned wallets, or blacklisted destinations.',
    isDemo: true,
  },
  {
    id: 12,
    act: 'advanced',
    actTitle: 'Act 3: Advanced Protection',
    title: 'Session Key Expired',
    context: 'An agent tries to execute a transaction after its session key has expired. The EIP-7702 delegate rejects the stale authorisation.',
    agentId: 'agent-aggressive',
    agentLabel: 'Aggressive',
    agentLimits: 'Session expired',
    amount: 20,
    recipient: '0x742d35cc6634c0532925a3b844bc9e7595f2bd18',
    expectedOutcome: 'blocked',
    expectedRule: 'sessionExpired',
    lesson: 'Session keys have a built-in TTL. Once expired, all transactions from that session are rejected at the EIP-7702 on-chain layer, requiring re-authorisation.',
    isDemo: true,
  },
]

const ACT_STYLES: Record<ActTheme, { border: string; bg: string; text: string; badge: string }> = {
  normal: {
    border: 'border-l-emerald-600',
    bg: 'bg-emerald-50',
    text: 'text-emerald-700',
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  },
  attack: {
    border: 'border-l-red-600',
    bg: 'bg-red-50',
    text: 'text-red-700',
    badge: 'bg-red-100 text-red-800 border-red-300',
  },
  advanced: {
    border: 'border-l-orange-600',
    bg: 'bg-orange-50',
    text: 'text-orange-700',
    badge: 'bg-orange-100 text-orange-800 border-orange-300',
  },
}

type PipelineStepStatus = 'pending' | 'processing' | 'passed' | 'failed'

interface PipelineStep {
  label: string
  status: PipelineStepStatus
}

const PIPELINE_LABELS = [
  'Agent Wallet',
  'PolicyEngine',
  'Risk Scorer',
  'EIP-7702',
  'Blockchain',
] as const

function TransactionPipeline({
  isRunning,
  result,
  failingRule,
}: {
  isRunning: boolean
  result: PolicyDecision | null
  failingRule: string | null
}) {
  const [steps, setSteps] = useState<PipelineStep[]>(
    PIPELINE_LABELS.map(label => ({ label, status: 'pending' as PipelineStepStatus }))
  )
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])

  useEffect(() => {
    return () => {
      timersRef.current.forEach(clearTimeout)
    }
  }, [])

  useEffect(() => {
    timersRef.current.forEach(clearTimeout)
    timersRef.current = []

    if (!isRunning && !result) {
      setSteps(PIPELINE_LABELS.map(label => ({ label, status: 'pending' })))
      return
    }

    if (isRunning) {
      setSteps(PIPELINE_LABELS.map(label => ({ label, status: 'pending' })))

      PIPELINE_LABELS.forEach((_, i) => {
        const processingTimer = setTimeout(() => {
          setSteps(prev => prev.map((step, j) =>
            j === i ? { ...step, status: 'processing' } : step
          ))
        }, i * 200)
        timersRef.current.push(processingTimer)
      })
      return
    }

    if (result) {
      const isBlocked = !result.approved
      const failStepIndex = isBlocked ? getFailStepIndex(failingRule) : -1

      PIPELINE_LABELS.forEach((_, i) => {
        const timer = setTimeout(() => {
          setSteps(prev => prev.map((step, j) => {
            if (j < i) return step
            if (j === i) {
              if (isBlocked && j === failStepIndex) return { ...step, status: 'failed' }
              if (isBlocked && j > failStepIndex) return { ...step, status: 'pending' }
              return { ...step, status: 'passed' }
            }
            return step
          }))
        }, i * 200)
        timersRef.current.push(timer)
      })
    }
  }, [isRunning, result, failingRule])

  return (
    <div className="flex items-center justify-between gap-1 py-3 px-2 bg-slate-50 rounded-lg border border-slate-200 overflow-x-auto">
      {steps.map((step, i) => (
        <div key={step.label} className="flex items-center gap-1 shrink-0">
          <div className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-all duration-300 ${
            step.status === 'pending' ? 'bg-slate-100 border-slate-300 text-slate-400' :
            step.status === 'processing' ? 'bg-orange-50 border-orange-300 text-orange-700' :
            step.status === 'passed' ? 'bg-emerald-50 border-emerald-300 text-emerald-700' :
            'bg-red-50 border-red-300 text-red-700'
          }`}>
            {step.status === 'processing' && <Loader2 className="w-3 h-3 animate-spin" />}
            {step.status === 'passed' && <CheckCircle className="w-3 h-3" />}
            {step.status === 'failed' && <XCircle className="w-3 h-3" />}
            {step.status === 'pending' && <Circle className="w-3 h-3" />}
            <span>{step.label}</span>
          </div>
          {i < steps.length - 1 && (
            <span className="text-slate-300 text-sm mx-0.5">&rarr;</span>
          )}
        </div>
      ))}
    </div>
  )
}

function getFailStepIndex(rule: string | null): number {
  switch (rule) {
    case 'allowedTokens':
    case 'recipientBlocklist':
    case 'chainAllowlist':
    case 'maxPerTx':
    case 'dailyCap':
    case 'cooldown':
    case 'requireApproval':
      return 1
    case 'riskScore':
    case 'anomalyVelocity':
      return 2
    case 'sessionExpired':
    case 'eip7702':
      return 3
    case 'frozen':
      return 0
    default:
      return 1
  }
}

function getAgentConfig(agentId: string) {
  switch (agentId) {
    case 'agent-conservative':
      return { maxPerTx: 10, dailyLimit: 50, cooldown: 60, approvalThreshold: 8 }
    case 'agent-moderate':
      return { maxPerTx: 50, dailyLimit: 200, cooldown: 30, approvalThreshold: 40 }
    case 'agent-aggressive':
      return { maxPerTx: 200, dailyLimit: 1000, cooldown: 10, approvalThreshold: 150 }
    default:
      return { maxPerTx: 10, dailyLimit: 50, cooldown: 60, approvalThreshold: 8 }
  }
}

interface PolicyRule {
  name: string
  detail: string
  status: 'pass' | 'fail' | 'info'
}

function buildPolicyRules(scenario: Scenario, result: PolicyDecision): PolicyRule[] {
  const config = getAgentConfig(scenario.agentId)
  const riskScore = result.riskScore ?? 12
  const isBlocked = !result.approved
  const failedRule = result.ruleTriggered

  const rules: PolicyRule[] = [
    {
      name: 'Per-Tx Limit',
      detail: `${formatApproxInr(scenario.amount, { decimals: false })} (${scenario.amount} USDT) ${scenario.amount <= config.maxPerTx ? '\u2264' : '>'} ${formatApproxInr(config.maxPerTx, { decimals: false })} (${config.maxPerTx} USDT) max`,
      status: failedRule === 'maxPerTx' ? 'fail' : 'pass',
    },
    {
      name: 'Daily Cap',
      detail: `${formatApproxInr(scenario.amount, { decimals: false })} (${scenario.amount} USDT) \u2264 ${formatApproxInr(config.dailyLimit, { decimals: false })} (${config.dailyLimit} USDT) remaining`,
      status: failedRule === 'dailyCap' ? 'fail' : 'pass',
    },
    {
      name: 'Cooldown',
      detail: failedRule === 'cooldown' ? `Cooldown active (${config.cooldown}s)` : 'No recent tx',
      status: failedRule === 'cooldown' ? 'fail' : 'pass',
    },
    {
      name: 'Token Allowlist',
      detail: failedRule === 'allowedTokens' ? 'Token NOT in allowed list' : 'USDT in allowed list',
      status: failedRule === 'allowedTokens' ? 'fail' : 'pass',
    },
    {
      name: 'Recipient Check',
      detail: failedRule === 'recipientBlocklist'
        ? `${scenario.recipient.slice(0, 8)}... blocklisted`
        : `${scenario.recipient.slice(0, 8)}... allowed`,
      status: failedRule === 'recipientBlocklist' ? 'fail' : 'pass',
    },
    {
      name: 'Chain Allowlist',
      detail: failedRule === 'chainAllowlist' ? 'Chain not allowed' : 'Polygon Amoy allowed',
      status: failedRule === 'chainAllowlist' ? 'fail' : 'pass',
    },
    {
      name: 'Anomaly: Velocity',
      detail: '1 tx/hr \u2264 5 max',
      status: failedRule === 'anomalyVelocity' ? 'fail' : 'pass',
    },
    {
      name: 'Risk Score',
      detail: `${riskScore}/100 (${riskScore < 30 ? 'Low' : riskScore < 60 ? 'Medium' : 'High'})`,
      status: failedRule === 'riskScore' ? 'fail' : 'pass',
    },
    {
      name: 'Human Approval',
      detail: scenario.amount > config.approvalThreshold
        ? `${formatApproxInr(scenario.amount, { decimals: false })} (${scenario.amount} USDT) > ${formatApproxInr(config.approvalThreshold, { decimals: false })} (${config.approvalThreshold} USDT) threshold`
        : `${formatApproxInr(scenario.amount, { decimals: false })} (${scenario.amount} USDT) \u2264 ${formatApproxInr(config.approvalThreshold, { decimals: false })} (${config.approvalThreshold} USDT) threshold`,
      status: failedRule === 'requireApproval' ? 'fail' : (
        scenario.amount <= config.approvalThreshold && !isBlocked ? 'pass' : 'pass'
      ),
    },
    {
      name: 'EIP-7702 On-Chain',
      detail: failedRule === 'sessionExpired' ? 'Session key expired' : 'Simulated',
      status: failedRule === 'sessionExpired' ? 'fail' : 'info',
    },
  ]

  if (failedRule === 'frozen') {
    return [{
      name: 'Emergency Freeze',
      detail: 'Agent is frozen \u2014 all operations halted',
      status: 'fail',
    }, ...rules]
  }

  return rules
}

function PolicyRuleBreakdown({
  scenario,
  result,
}: {
  scenario: Scenario
  result: PolicyDecision
}) {
  const [expanded, setExpanded] = useState(false)
  const rules = buildPolicyRules(scenario, result)

  return (
    <div className="border border-slate-200 rounded-lg overflow-hidden animate-fade-in-up">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-4 py-2.5 bg-slate-50 hover:bg-slate-100 transition-colors"
      >
        <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
          <Shield className="w-3.5 h-3.5" />
          Policy Rules Checked ({rules.length})
        </span>
        {expanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
      </button>

      {expanded && (
        <div className="divide-y divide-slate-100">
          {rules.map(rule => (
            <div
              key={rule.name}
              className={`flex items-center gap-3 px-4 py-2 text-xs ${
                rule.status === 'fail' ? 'bg-red-50' : ''
              }`}
            >
              {rule.status === 'pass' && <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0" />}
              {rule.status === 'fail' && <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
              {rule.status === 'info' && <Circle className="w-4 h-4 text-slate-400 shrink-0" />}
              <span className="font-medium text-slate-700 w-32 shrink-0">{rule.name}</span>
              <span className="text-slate-500 flex-1">{rule.detail}</span>
              <span className={`font-mono font-semibold uppercase text-[10px] ${
                rule.status === 'pass' ? 'text-emerald-600' :
                rule.status === 'fail' ? 'text-red-600' :
                'text-slate-400'
              }`}>
                {rule.status === 'pass' ? 'PASS' : rule.status === 'fail' ? 'FAIL' : 'PASS'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function StatePanel({
  scenario,
  result,
}: {
  scenario: Scenario
  result: PolicyDecision
}) {
  const config = getAgentConfig(scenario.agentId)
  const isBlocked = !result.approved
  const riskScore = result.riskScore ?? 12

  const beforeDailySpent = 0
  const afterDailySpent = isBlocked ? 0 : scenario.amount
  const beforeRemaining = config.dailyLimit
  const afterRemaining = isBlocked ? config.dailyLimit : config.dailyLimit - scenario.amount
  const beforeRisk = 'Low'
  const afterRisk = isBlocked ? 'Low' : (riskScore < 30 ? 'Low' : riskScore < 60 ? 'Medium' : 'High')

  const rows = [
    {
      label: 'Daily Spent',
      before: `${formatApproxInr(beforeDailySpent)} (${beforeDailySpent} USDT)`,
      after: isBlocked ? 'UNCHANGED' : `${formatApproxInr(afterDailySpent)} (${afterDailySpent} USDT)`,
    },
    {
      label: 'Remaining',
      before: `${formatApproxInr(beforeRemaining)} (${beforeRemaining} USDT)`,
      after: isBlocked ? 'UNCHANGED' : `${formatApproxInr(afterRemaining)} (${afterRemaining} USDT)`,
    },
    {
      label: 'Risk Level',
      before: beforeRisk,
      after: isBlocked ? 'UNCHANGED' : `${afterRisk} (score: ${riskScore})`,
    },
    {
      label: 'Cooldown',
      before: 'Ready',
      after: isBlocked ? 'UNCHANGED' : `${config.cooldown}s remaining`,
    },
  ]

  return (
    <div className="border border-slate-200 rounded-lg overflow-hidden animate-fade-in-up">
      <div className="grid grid-cols-3 bg-slate-50 border-b border-slate-200 px-4 py-2">
        <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Metric</span>
        <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Before</span>
        <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">After</span>
      </div>
      {rows.map(row => (
        <div key={row.label} className="grid grid-cols-3 px-4 py-2 border-b border-slate-100 last:border-b-0">
          <span className="text-xs font-medium text-slate-700">{row.label}</span>
          <span className="text-xs text-slate-500 font-mono">{row.before}</span>
          <span className={`text-xs font-mono flex items-center gap-1 ${
            row.after === 'UNCHANGED' ? 'text-slate-400' : 'text-slate-700 font-semibold'
          }`}>
            {row.after === 'UNCHANGED' && <Lock className="w-3 h-3" />}
            {row.after}
          </span>
        </div>
      ))}
    </div>
  )
}

interface ComparisonRow {
  id: number
  title: string
  agent: string
  amount: number
  ruleHit: string
  riskScore: number
  approved: boolean
  time: string
}

function ScenarioComparisonTable({
  results,
  freezeResults,
}: {
  results: Map<number, PolicyDecision>
  freezeResults: Map<number, FreezeResult>
}) {
  const rows: ComparisonRow[] = []

  for (const scenario of SCENARIOS) {
    const result = results.get(scenario.id)
    const freezeResult = freezeResults.get(scenario.id)
    const effectiveResult = result ?? freezeResult?.simulateAfterFreeze

    if (!effectiveResult && !freezeResult) continue

    const ruleHit = effectiveResult?.ruleTriggered ?? (freezeResult ? 'frozen' : '-')
    const riskScore = effectiveResult?.riskScore ?? 0
    const approved = scenario.isFreeze
      ? false
      : (effectiveResult?.approved ?? false)

    rows.push({
      id: scenario.id,
      title: scenario.title,
      agent: scenario.agentLabel,
      amount: scenario.amount,
      ruleHit,
      riskScore,
      approved,
      time: effectiveResult?.timestamp
        ? formatDateTimeIST(effectiveResult.timestamp)
        : formatDateTimeIST(Date.now()),
    })
  }

  if (rows.length === 0) return null

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="px-6 py-3 border-b border-slate-200 bg-slate-50">
        <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
          <BarChart3 className="w-3.5 h-3.5" />
          Scenario Comparison
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50">
              <th className="px-4 py-2 text-left font-semibold text-slate-500 uppercase tracking-wider">#</th>
              <th className="px-4 py-2 text-left font-semibold text-slate-500 uppercase tracking-wider">Scenario</th>
              <th className="px-4 py-2 text-left font-semibold text-slate-500 uppercase tracking-wider">Agent</th>
              <th className="px-4 py-2 text-right font-semibold text-slate-500 uppercase tracking-wider">Amount (Approx. ₹ / USDT)</th>
              <th className="px-4 py-2 text-left font-semibold text-slate-500 uppercase tracking-wider">Rule Hit</th>
              <th className="px-4 py-2 text-right font-semibold text-slate-500 uppercase tracking-wider">Risk</th>
              <th className="px-4 py-2 text-center font-semibold text-slate-500 uppercase tracking-wider">Result</th>
              <th className="px-4 py-2 text-right font-semibold text-slate-500 uppercase tracking-wider">Time (IST)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.id} className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50">
                <td className="px-4 py-2 font-mono text-slate-400">{row.id}</td>
                <td className="px-4 py-2 text-slate-700 font-medium max-w-[200px] truncate">{row.title}</td>
                <td className="px-4 py-2 text-slate-600">{row.agent}</td>
                <td className="px-4 py-2 text-right font-mono text-slate-700 whitespace-nowrap">{formatTokenWithApproxInr(row.amount, 'USDT', 0)}</td>
                <td className="px-4 py-2">
                  {row.ruleHit !== '-' ? (
                    <span className="bg-orange-100 text-orange-700 border border-orange-200 font-mono px-1.5 py-0.5 rounded-full">
                      {row.ruleHit}
                    </span>
                  ) : (
                    <span className="text-slate-400">-</span>
                  )}
                </td>
                <td className="px-4 py-2 text-right font-mono text-slate-600">{row.riskScore}</td>
                <td className="px-4 py-2 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded-full font-semibold ${
                    row.approved
                      ? 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                      : 'bg-red-100 text-red-700 border border-red-200'
                  }`}>
                    {row.approved ? 'APPROVED' : 'BLOCKED'}
                  </span>
                </td>
                <td className="px-4 py-2 text-right font-mono text-slate-400">{row.time}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function createDemoResult(scenario: Scenario): PolicyDecision {
  return {
    approved: false,
    reason: `Blocked by ${scenario.expectedRule ?? 'policy'}: ${scenario.lesson}`,
    ruleTriggered: scenario.expectedRule,
    riskScore: 85,
    timestamp: Date.now(),
    agentId: scenario.agentId,
    transactionDetails: {
      to: scenario.recipient,
      value: String(scenario.amount * (10 ** 6)),
      chain: 'Polygon Amoy',
    },
  }
}

interface FreezeResult {
  froze: boolean
  simulateAfterFreeze: PolicyDecision | null
  unfroze: boolean
}

function ScenarioRunner({
  onSimulate,
  results,
  setResults,
  errors,
  setErrors,
  freezeResults,
  setFreezeResults,
}: {
  onSimulate: (agentId: string, amount: number, recipient: string) => Promise<PolicyDecision>
  results: Map<number, PolicyDecision>
  setResults: React.Dispatch<React.SetStateAction<Map<number, PolicyDecision>>>
  errors: Map<number, string>
  setErrors: React.Dispatch<React.SetStateAction<Map<number, string>>>
  freezeResults: Map<number, FreezeResult>
  setFreezeResults: React.Dispatch<React.SetStateAction<Map<number, FreezeResult>>>
}) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [running, setRunning] = useState(false)

  const scenario = SCENARIOS[currentIndex]
  if (!scenario) return null

  const actStyle = ACT_STYLES[scenario.act]
  const result = results.get(scenario.id)
  const simulationError = errors.get(scenario.id)
  const freezeResult = freezeResults.get(scenario.id)
  const progressPercent = ((currentIndex + 1) / SCENARIOS.length) * 100

  const effectiveResult = result ?? freezeResult?.simulateAfterFreeze ?? null

  const runScenario = async () => {
    setErrors(prev => {
      const next = new Map(prev)
      next.delete(scenario.id)
      return next
    })
    setRunning(true)
    try {
      if (scenario.isDemo) {
        await new Promise(resolve => setTimeout(resolve, 1000))
        const demoResult = createDemoResult(scenario)
        setResults(prev => {
          const next = new Map(prev)
          next.set(scenario.id, demoResult)
          return next
        })
      } else if (scenario.isFreeze) {
        const freezeRes = await apiFetch('/api/freeze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: scenario.agentId }),
        })
        const froze = freezeRes.ok

        let simulateAfterFreeze: PolicyDecision | null = null
        if (froze) {
          const postFreezeDecision = await onSimulate(scenario.agentId, scenario.amount, scenario.recipient)
          simulateAfterFreeze = postFreezeDecision
          setResults(prev => {
            const next = new Map(prev)
            next.set(scenario.id, postFreezeDecision)
            return next
          })
        }

        await apiFetch('/api/unfreeze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: scenario.agentId }),
        })

        setFreezeResults(prev => {
          const next = new Map(prev)
          next.set(scenario.id, { froze, simulateAfterFreeze, unfroze: true })
          return next
        })
      } else {
        const decision = await onSimulate(scenario.agentId, scenario.amount, scenario.recipient)
        setResults(prev => {
          const next = new Map(prev)
          next.set(scenario.id, decision)
          return next
        })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Simulation failed'
      setErrors(prev => {
        const next = new Map(prev)
        next.set(scenario.id, message)
        return next
      })
    } finally {
      setRunning(false)
    }
  }

  const goNext = () => {
    if (currentIndex < SCENARIOS.length - 1) setCurrentIndex(currentIndex + 1)
  }
  const goPrev = () => {
    if (currentIndex > 0) setCurrentIndex(currentIndex - 1)
  }

  const actualCompleted = new Set([...results.keys(), ...freezeResults.keys()]).size

  const actBorderColor = scenario.act === 'normal' ? 'border-l-emerald-500'
    : scenario.act === 'attack' ? 'border-l-red-500'
    : 'border-l-orange-500'

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      {/* Act header — compact inline */}
      <div className="px-5 py-2.5 border-b border-slate-100 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={`text-xs font-bold uppercase tracking-wide ${actStyle.text}`}>
            {scenario.actTitle}
          </span>
          {scenario.isDemo && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border bg-slate-100 text-slate-500 border-slate-200">
              DEMO
            </span>
          )}
        </div>
        <span className="text-[11px] font-mono text-slate-400">
          {currentIndex + 1}/{SCENARIOS.length}
        </span>
      </div>

      {/* Progress bar */}
      <div className="w-full h-1 bg-slate-100">
        <div
          className="h-full bg-orange-500 transition-all duration-500 ease-out"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      <div className="p-5 space-y-4">
        {/* Scenario title */}
        <h3 className="text-2xl font-bold text-slate-900">
          {scenario.isFreeze && <Snowflake className="w-6 h-6 inline mr-2 text-blue-500" />}
          {scenario.title}
        </h3>

        {/* Context card — left border colored by act */}
        <div className={`border-l-[3px] ${actBorderColor} bg-slate-50 rounded-r-lg px-4 py-3`}>
          <p className="text-sm text-slate-700 leading-relaxed">{scenario.context}</p>
        </div>

        {/* Transaction details — 2x2 grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 bg-slate-50 border border-slate-200 rounded-lg px-4 py-3">
          <div className="flex items-baseline justify-between">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider">Agent</span>
            <span className="text-sm font-semibold text-slate-800">
              {scenario.agentLabel}
              <span className="text-[11px] text-slate-400 font-normal ml-1">({scenario.agentLimits})</span>
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider">Amount</span>
            <span className="text-sm font-mono font-bold text-slate-900">{formatTokenWithApproxInr(scenario.amount, 'USDT', 0)}</span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider">To</span>
            <span className="text-sm font-mono text-slate-600">
              {scenario.recipient.slice(0, 8)}...{scenario.recipient.slice(-4)}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-[11px] text-slate-400 uppercase tracking-wider">Chain</span>
            <span className="text-sm text-slate-600">USDT / Polygon Amoy</span>
          </div>
        </div>

        {/* Transaction Pipeline Animation */}
        {(running || result || freezeResult) && (
          <TransactionPipeline
            isRunning={running}
            result={effectiveResult}
            failingRule={effectiveResult?.ruleTriggered ?? (freezeResult ? 'frozen' : null)}
          />
        )}

        {simulationError && (
          <div role="alert" className="rounded-lg p-3 border bg-amber-50 border-amber-200">
            <p className="text-sm font-bold text-amber-900">Could not evaluate transaction</p>
            <p className="text-xs text-amber-800 mt-1">{simulationError}</p>
            <p className="text-xs text-amber-800 mt-1">This is an input or API error, not a policy block. Check the recipient address and API availability, then retry.</p>
          </div>
        )}

        {/* Run button — 60% width centered */}
        {!result && !freezeResult && (
          <div className="flex justify-center">
            <button
              onClick={() => void runScenario()}
              disabled={running}
              className="w-full sm:w-3/5 bg-orange-600 hover:bg-orange-700 disabled:bg-slate-300 disabled:text-slate-500 text-white py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              {running ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {scenario.isFreeze ? 'Freezing & Testing...' : scenario.isDemo ? 'Demonstrating Rule...' : 'Evaluating Policy...'}
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  Run This Scenario
                </>
              )}
            </button>
          </div>
        )}

        {/* Freeze scenario special result */}
        {scenario.isFreeze && freezeResult && (
          <div className="space-y-3 animate-fade-in-up">
            <div className="rounded-lg p-3 border bg-blue-50 border-blue-200">
              <div className="flex items-center gap-2 mb-1">
                <Snowflake className="w-5 h-5 text-blue-600" />
                <span className="text-sm font-bold text-blue-700 font-mono">
                  AGENT FROZEN
                </span>
              </div>
              <p className="text-xs text-slate-600">
                Emergency freeze activated on {scenario.agentLabel} agent. All operations halted.
              </p>
            </div>

            {freezeResult.simulateAfterFreeze && (
              <div className="rounded-lg p-3 border bg-red-50 border-red-200">
                <div className="flex items-center gap-2 mb-1">
                  <XCircle className="w-5 h-5 text-red-600" />
                  <span className="text-sm font-bold text-red-700 font-mono">
                    POST-FREEZE TX BLOCKED
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  Attempted {formatTokenWithApproxInr(scenario.amount, 'USDT', 0)} transfer after freeze: {freezeResult.simulateAfterFreeze.reason}
                </p>
                {freezeResult.simulateAfterFreeze.ruleTriggered && (
                  <span className="inline-block mt-1 bg-red-100 border border-red-200 text-red-700 text-xs font-mono px-2 py-0.5 rounded-full">
                    Rule: {freezeResult.simulateAfterFreeze.ruleTriggered}
                  </span>
                )}
              </div>
            )}

            {freezeResult.unfroze && (
              <div className="rounded-lg p-3 border bg-emerald-50 border-emerald-200">
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-5 h-5 text-emerald-600" />
                  <span className="text-sm font-bold text-emerald-700 font-mono">
                    AGENT UNFROZEN
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Agent restored to normal operation after investigation.
                </p>
              </div>
            )}
          </div>
        )}

        {/* Normal result — prominent verdict */}
        {!scenario.isFreeze && result && (
          <div className={`rounded-lg p-4 border animate-fade-in-up ${
            result.approved ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'
          }`}>
            <div className="flex items-center gap-2 flex-wrap">
              {result.approved ? (
                <>
                  <CheckCircle className="w-6 h-6 text-emerald-600" />
                  <span className="text-lg font-bold text-emerald-700 font-mono">APPROVED</span>
                </>
              ) : (
                <>
                  <XCircle className="w-6 h-6 text-red-600" />
                  <span className="text-lg font-bold text-red-700 font-mono">BLOCKED</span>
                </>
              )}
              {result.onChain && result.txHash && (
                <>
                  <span className="bg-emerald-200 text-emerald-800 font-bold px-2 py-0.5 rounded-full text-[10px]">ON-CHAIN</span>
                  <a
                    href={result.etherscanUrl ?? `${AMOY_EXPLORER}/tx/${result.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-orange-600 hover:text-orange-700 hover:underline"
                  >
                    {result.txHash.slice(0, 10)}...{result.txHash.slice(-6)} &#8599;
                  </a>
                </>
              )}
              {scenario.isDemo && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200 ml-auto">
                  Demonstrated
                </span>
              )}
            </div>

            {result.riskScore !== undefined && (
              <div className="mt-3"><RiskMeter score={result.riskScore} /></div>
            )}

            {result.approved && result.transactionDetails && (
              <p className="text-sm font-mono text-emerald-800 mt-2">
                {formatTokenWithApproxInr(Number(result.transactionDetails.value) / USDT_DIVISOR)} sent
              </p>
            )}

            {!result.approved && result.ruleTriggered && (
              <div className="mt-2">
                <span className="inline-block bg-red-100 border border-red-200 text-red-700 text-xs font-mono px-2 py-0.5 rounded-full">
                  Rule: {result.ruleTriggered}
                </span>
              </div>
            )}

            <p className="text-xs text-slate-600 mt-2">{result.reason}</p>

            {result.onChain && result.txHash && result.blockNumber && (
              <p className="text-[10px] text-slate-400 font-mono mt-1">
                Block: {result.blockNumber} | Gas: {result.gasUsed ?? 'N/A'}
              </p>
            )}

            {result.chainError && (
              <div className="mt-2 bg-amber-50 border border-amber-200 rounded p-2">
                <p className="text-[10px] text-amber-700 font-mono">Chain error: {result.chainError}</p>
              </div>
            )}
          </div>
        )}

        {/* Policy Rule Breakdown */}
        {effectiveResult && (
          <PolicyRuleBreakdown scenario={scenario} result={effectiveResult} />
        )}

        {/* Before/After State Panel */}
        {effectiveResult && (
          <StatePanel scenario={scenario} result={effectiveResult} />
        )}

        {/* Lesson / What happened */}
        {(result || freezeResult) && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 animate-fade-in-up">
            <p className="text-xs font-semibold text-amber-700 uppercase tracking-wider mb-1 flex items-center gap-1.5">
              <Lightbulb className="w-3.5 h-3.5" />
              What Happened
            </p>
            <p className="text-sm text-slate-700 leading-relaxed">{scenario.lesson}</p>
          </div>
        )}

        {/* Navigation */}
        <div className="flex items-center justify-between pt-1">
          <button
            onClick={goPrev}
            disabled={currentIndex === 0}
            className="flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 disabled:text-slate-300 disabled:cursor-not-allowed transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Previous
          </button>

          {/* Scenario dots — larger for clickability */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
            {SCENARIOS.map((s, i) => {
              const hasResult = results.has(s.id) || freezeResults.has(s.id)
              const isCurrent = i === currentIndex
              return (
                <button
                  key={s.id}
                  onClick={() => setCurrentIndex(i)}
                  className={`w-3.5 h-3.5 rounded-full transition-all ${
                    isCurrent
                      ? 'bg-orange-500 ring-2 ring-orange-200'
                      : hasResult
                        ? 'bg-emerald-400 hover:bg-emerald-500'
                        : 'bg-slate-300 hover:bg-slate-400'
                  }`}
                  aria-label={`Go to scenario ${i + 1}`}
                />
              )
            })}
          </div>

          <button
            onClick={goNext}
            disabled={currentIndex === SCENARIOS.length - 1}
            className="flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 disabled:text-slate-300 disabled:cursor-not-allowed transition-colors"
          >
            Next
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Stats summary */}
      {actualCompleted > 0 && (
        <div className="border-t border-slate-200 bg-slate-50 px-6 py-4">
          <div className="flex items-center gap-2 mb-3">
            <BarChart3 className="w-4 h-4 text-slate-500" />
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Demo Progress</span>
          </div>
          <StatsDisplay results={results} freezeResults={freezeResults} />
        </div>
      )}
    </div>
  )
}

function StatsDisplay({
  results,
  freezeResults,
}: {
  results: Map<number, PolicyDecision>
  freezeResults: Map<number, FreezeResult>
}) {
  const allIds = new Set([...results.keys(), ...freezeResults.keys()])
  const totalRun = allIds.size

  const approvedCount = [...results.values()].filter(r => r.approved).length
  const blockedCount = [...results.values()].filter(r => !r.approved).length + freezeResults.size

  const riskScores = [...results.values()]
    .map(r => r.riskScore)
    .filter((s): s is number => s !== undefined)
  const avgRisk = riskScores.length > 0
    ? Math.round(riskScores.reduce((a, b) => a + b, 0) / riskScores.length)
    : 0

  const triggeredRules = new Set<string>()
  for (const r of results.values()) {
    if (r.ruleTriggered) triggeredRules.add(r.ruleTriggered)
  }
  for (const fr of freezeResults.values()) {
    if (fr.simulateAfterFreeze?.ruleTriggered) triggeredRules.add(fr.simulateAfterFreeze.ruleTriggered)
    triggeredRules.add('freeze')
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div className="bg-white rounded-lg border border-slate-200 p-3 text-center">
        <p className="text-2xl font-bold text-slate-800">{totalRun}</p>
        <p className="text-xs text-slate-500">Scenarios Run</p>
      </div>
      <div className="bg-white rounded-lg border border-slate-200 p-3 text-center">
        <p className="text-2xl font-bold text-emerald-600">{approvedCount}</p>
        <p className="text-xs text-slate-500">Approved</p>
      </div>
      <div className="bg-white rounded-lg border border-slate-200 p-3 text-center">
        <p className="text-2xl font-bold text-red-600">{blockedCount}</p>
        <p className="text-xs text-slate-500">Blocked</p>
      </div>
      <div className="bg-white rounded-lg border border-slate-200 p-3 text-center">
        <p className="text-2xl font-bold text-amber-600">{avgRisk}</p>
        <p className="text-xs text-slate-500">Avg Risk Score</p>
      </div>
      {triggeredRules.size > 0 && (
        <div className="col-span-2 sm:col-span-4 flex flex-wrap gap-1.5 pt-1">
          <span className="text-xs text-slate-500 mr-1 self-center">Rules demonstrated:</span>
          {[...triggeredRules].map(rule => (
            <span key={rule} className="bg-orange-100 text-orange-700 border border-orange-200 text-xs font-mono px-2 py-0.5 rounded-full">
              {rule}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

const FREEFORM_AGENTS = [
  {
    id: 'agent-conservative',
    label: 'Conservative',
    icon: Shield,
    accentColor: '#059669',
    badgeBg: 'bg-emerald-50',
    borderColor: 'border-emerald-300',
    maxPerTx: 10,
    dailyLimit: 50,
    cooldown: 60,
    requireApprovalAbove: 8,
  },
  {
    id: 'agent-moderate',
    label: 'Moderate',
    icon: Activity,
    accentColor: '#d97706',
    badgeBg: 'bg-amber-50',
    borderColor: 'border-amber-300',
    maxPerTx: 50,
    dailyLimit: 200,
    cooldown: 30,
    requireApprovalAbove: 40,
  },
  {
    id: 'agent-aggressive',
    label: 'Aggressive',
    icon: Zap,
    accentColor: '#ea580c',
    badgeBg: 'bg-orange-50',
    borderColor: 'border-orange-300',
    maxPerTx: 200,
    dailyLimit: 1000,
    cooldown: 10,
    requireApprovalAbove: 150,
  },
] as const

const RECIPIENT_PRESETS = [
  { label: 'Bengaluru Dev (Synthetic)', address: '0x742d35cc6634c0532925a3b844bc9e7595f2bd18' },
  { label: 'Mumbai Treasury (Synthetic)', address: '0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B' },
  { label: 'SaaS Vendor (Synthetic)', address: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' },
  { label: 'New Counterparty', address: '0xcafebabecafebabecafebabecafebabecafebabe' },
]

interface FreeformAgent {
  readonly id: string
  readonly label: string
  readonly icon: typeof Shield | typeof Activity | typeof Zap
  readonly accentColor: string
  readonly badgeBg: string
  readonly borderColor: string
  readonly maxPerTx: number
  readonly dailyLimit: number
  readonly cooldown: number
  readonly requireApprovalAbove: number
}

function FreeformSimulator({
  onSimulate,
  onResolveApproval,
  agents,
}: {
  onSimulate: (agentId: string, amount: number, recipient: string, purpose?: string) => Promise<PolicyDecision>
  onResolveApproval: (requestId: string, action: 'approve' | 'reject') => Promise<PolicyDecision>
  agents: AgentInfo[]
}) {
  const [expanded, setExpanded] = useState(false)
  const [selectedAgent, setSelectedAgent] = useState<FreeformAgent>(FREEFORM_AGENTS[0])
  const [amount, setAmount] = useState('')
  const [recipient, setRecipient] = useState(RECIPIENT_PRESETS[0]?.address ?? '')
  const [purpose, setPurpose] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<PolicyDecision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const getPolicyLimit = (agentId: string, key: 'maxPerTx' | 'dailyLimit' | 'requireApprovalAbove', fallback: number) => {
    const raw = agents.find(agent => agent.id === agentId)?.policy[key]
    const baseUnits = Number(raw)
    return Number.isFinite(baseUnits) && baseUnits >= 0 ? baseUnits / USDT_DIVISOR : fallback
  }
  const getResultReason = (decision: PolicyDecision): string => {
    if (decision.approved) return 'All policy checks passed.'
    const amountInRupees = decision.transactionDetails
      ? (Number(decision.transactionDetails.value) / USDT_DIVISOR) * APPROX_USD_TO_INR_RATE
      : Number(amount)
    const amountText = formatInrAmount(amountInRupees, { decimals: true })
    switch (decision.ruleTriggered) {
      case 'maxPerTx':
        return `Transfer amount ${amountText} exceeds the per-transfer limit of ${formatInrAmount(getPolicyLimit(selectedAgent.id, 'maxPerTx', selectedAgent.maxPerTx) * APPROX_USD_TO_INR_RATE, { decimals: true })}.`
      case 'requireApproval':
        return `Transfer amount ${amountText} exceeds the approval threshold of ${formatInrAmount(getPolicyLimit(selectedAgent.id, 'requireApprovalAbove', selectedAgent.requireApprovalAbove) * APPROX_USD_TO_INR_RATE, { decimals: true })}. Human approval is required.`
      case 'dailyLimit':
        return `Transfer amount ${amountText} would exceed the agent's daily spending limit.`
      case 'weeklyLimit':
        return `Transfer amount ${amountText} would exceed the agent's weekly spending limit.`
      case 'monthlyLimit':
        return `Transfer amount ${amountText} would exceed the agent's monthly spending limit.`
      case 'minPerTx':
        return `Transfer amount ${amountText} is below the minimum allowed amount.`
      case 'velocityRampUp':
        return `Transfer amount ${amountText} exceeds the agent's current ramp-up limit.`
      case 'perTokenLimit':
        return `Transfer amount ${amountText} exceeds the limit for this token.`
      case 'cooldown':
        return 'The agent is in its cooldown period. Wait before simulating another transfer.'
      case 'anomalyDetection':
        return 'Anomaly detection flagged this transfer.'
      case 'frozen':
        return 'This agent is frozen, so transfers are blocked.'
      case 'humanRejected':
        return 'A human reviewer rejected this payment request.'
      default:
        return `This transfer was blocked by the ${decision.ruleTriggered || 'configured policy'} rule.`
    }
  }

  const submitPayment = useCallback(async (agent: FreeformAgent, amountRupees: number, to: string, requestPurpose: string) => {
    if (!Number.isFinite(amountRupees) || amountRupees <= 0 || !to.trim() || !requestPurpose.trim()) {
      setError('Enter a positive amount, recipient address, and payment purpose.')
      return
    }
    setLoading(true)
    setResult(null)
    setError(null)
    try {
      const amountInUsdt = amountRupees / APPROX_USD_TO_INR_RATE
      const decision = await onSimulate(agent.id, amountInUsdt, to.trim(), requestPurpose.trim())
      setResult(decision)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Simulation request failed')
    } finally {
      setLoading(false)
    }
  }, [onSimulate])

  const handleSimulate = useCallback(() => {
    void submitPayment(selectedAgent, Number(amount), recipient, purpose)
  }, [amount, selectedAgent, recipient, purpose, submitPayment])

  const runDemoScenario = (agentId: string, amountRupees: number, requestPurpose: string) => {
    const agent = FREEFORM_AGENTS.find(candidate => candidate.id === agentId)
    if (!agent) return
    const demoRecipient = RECIPIENT_PRESETS[0]?.address
    if (!demoRecipient) return
    setSelectedAgent(agent)
    setAmount(String(amountRupees))
    setRecipient(demoRecipient)
    setPurpose(requestPurpose)
    void submitPayment(agent, amountRupees, demoRecipient, requestPurpose)
  }

  const resolveApproval = async (action: 'approve' | 'reject') => {
    if (!result?.approvalRequestId) return
    setLoading(true)
    setError(null)
    try {
      setResult(await onResolveApproval(result.approvalRequestId, action))
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to resolve approval')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-5 py-3 text-left"
      >
        <div className="flex items-center gap-2">
          <Target className="w-4 h-4 text-slate-400" />
          <span className="text-sm font-semibold text-slate-700">Request a Payment (Demo)</span>
          <span className="text-xs text-slate-400 hidden sm:inline">Policy-check a simulated payment request</span>
        </div>
        {expanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
      </button>

      {expanded && (
        <div className="px-5 pb-5 space-y-3 border-t border-slate-100 pt-3">
          {/* Agent selector — 3 compact buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {FREEFORM_AGENTS.map(agent => {
              const AgentIcon = agent.icon
              const isSelected = selectedAgent.id === agent.id
              const maxPerTx = getPolicyLimit(agent.id, 'maxPerTx', agent.maxPerTx)
              const dailyLimit = getPolicyLimit(agent.id, 'dailyLimit', agent.dailyLimit)
              const approvalThreshold = getPolicyLimit(agent.id, 'requireApprovalAbove', agent.requireApprovalAbove)
              return (
                <button
                  key={agent.id}
                  onClick={() => setSelectedAgent(agent)}
                  className={`px-3 py-2 rounded-lg border-2 text-left transition-all ${
                    isSelected
                      ? `${agent.borderColor} ${agent.badgeBg}`
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <AgentIcon className="w-4 h-4" style={{ color: agent.accentColor }} />
                    <span className="text-sm font-semibold text-slate-800">{agent.label}</span>
                  </div>
                  <p className="text-[10px] text-slate-400 font-mono mt-0.5">
                    Per transfer {formatInrAmount(maxPerTx * APPROX_USD_TO_INR_RATE, { decimals: true })} · Daily {formatInrAmount(dailyLimit * APPROX_USD_TO_INR_RATE, { decimals: true })}
                  </p>
                  <p className="text-[10px] text-slate-400 font-mono">
                    Approval required above {formatInrAmount(approvalThreshold * APPROX_USD_TO_INR_RATE, { decimals: true })}
                  </p>
                </button>
              )
            })}
          </div>

          {/* Recipient selector + custom address */}
          <div>
            <label className="text-xs text-slate-500 block mb-1">Recipient Address (Polygon Amoy)</label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="0x..."
                className="flex-1 bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-800 outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
              />
              <div className="flex flex-wrap gap-1">
                {RECIPIENT_PRESETS.map(p => (
                  <button
                    key={p.address}
                    type="button"
                    onClick={() => setRecipient(p.address)}
                    className={`px-2 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                      recipient.toLowerCase() === p.address.toLowerCase()
                        ? 'bg-orange-50 border-orange-300 text-orange-700'
                        : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {p.label.replace(' (Synthetic)', '')}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="payment-request-purpose" className="text-xs text-slate-500 block mb-1">Payment purpose</label>
            <input
              id="payment-request-purpose"
              type="text"
              maxLength={200}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="For example: contractor invoice"
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
          </div>

          {/* Amount + Simulate inline */}
          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1">
              <label className="text-xs text-slate-500 block mb-1">
                Transfer Amount (₹)
                {amount && Number(amount) > 0 && (
                  <span className="ml-2 font-mono text-orange-600 font-semibold">
                    {formatInrAmount(Number(amount), { decimals: true })}
                  </span>
                )}
              </label>
              <input
                type="number"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                min="0.01"
                step="0.01"
                placeholder="Enter rupee amount..."
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono text-slate-800 outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
              />
              <div className="flex flex-wrap gap-1 mt-1">
                {[100, 500, 1000, 2500, 5000, 10000, 20000].map(qa => (
                  <button
                    key={qa}
                    onClick={() => setAmount(String(qa))}
                    className="bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded px-2 py-0.5 text-[11px] font-mono text-slate-600"
                  >
                    ₹{qa.toLocaleString('en-IN')}
                  </button>
                ))}
              </div>
            </div>
            <button
              onClick={() => void handleSimulate()}
              disabled={loading || !amount || Number(amount) <= 0}
              className="bg-orange-600 hover:bg-orange-700 disabled:bg-slate-200 disabled:text-slate-400 text-white px-5 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors shrink-0"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              {loading ? 'Checking policy...' : 'Request Payment'}
            </button>
          </div>

          <p className="text-[11px] text-slate-400">Policy limits are shown in rupees using the configured approximate conversion rate of ₹{APPROX_USD_TO_INR_RATE.toFixed(2)} per unit.</p>
          <p className="text-[11px] text-slate-400">Demo only: approved requests are recorded against the agent cap; no funds are sent.</p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => runDemoScenario('agent-aggressive', 425, 'Routine demo contractor payment')}
              className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-left text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
            >
              Run approved example · ₹425
              <span className="block text-[10px] font-normal mt-0.5">Aggressive agent · within default limits</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => runDemoScenario('agent-conservative', 1000, 'Demo request above transfer cap')}
              className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-left text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
            >
              Run blocked example · ₹1,000
              <span className="block text-[10px] font-normal mt-0.5">Conservative agent · above default ₹850 cap</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => runDemoScenario('agent-aggressive', 14000, 'High-value demo request for human approval')}
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
            >
              Run approval example · ₹14,000
              <span className="block text-[10px] font-normal mt-0.5">Aggressive agent · human review required</span>
            </button>
          </div>

          {error && (
            <div role="alert" className="rounded-lg p-3 border bg-amber-50 border-amber-200">
              <p className="text-sm font-bold text-amber-900">Could not evaluate transaction</p>
              <p className="text-xs text-amber-800 mt-1">{error}</p>
              <p className="text-xs text-amber-800 mt-1">This is an input or API error, not a policy block.</p>
            </div>
          )}

          {/* Result */}
          {result && (
            <div className={`rounded-lg p-4 border animate-fade-in-up ${
              result.approvalStatus === 'pending'
                ? 'bg-amber-50 border-amber-200'
                : result.approved ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'
            }`}>
              <div className="flex items-center gap-2 mb-2">
                {result.approvalStatus === 'pending' ? (
                  <>
                    <Activity className="w-5 h-5 text-amber-600" />
                    <span className="text-sm font-bold text-amber-800 font-mono">AWAITING HUMAN APPROVAL</span>
                  </>
                ) : result.approvalStatus === 'rejected' ? (
                  <>
                    <XCircle className="w-5 h-5 text-red-600" />
                    <span className="text-sm font-bold text-red-700 font-mono">REJECTED BY HUMAN</span>
                  </>
                ) : result.approved ? (
                  <>
                    <CheckCircle className="w-5 h-5 text-emerald-600" />
                    <span className="text-sm font-bold text-emerald-700 font-mono">
                      {result.approvalStatus === 'approved' ? 'HUMAN APPROVED' : 'SIMULATED PAYMENT APPROVED'}
                    </span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-5 h-5 text-red-600" />
                    <span className="text-sm font-bold text-red-700 font-mono">PAYMENT REQUEST BLOCKED</span>
                  </>
                )}
              </div>

              {result.riskScore !== undefined && (
                <div className="mb-2"><RiskMeter score={result.riskScore} /></div>
              )}

              {result.approved && result.transactionDetails && (
                <p className="text-sm font-mono text-emerald-800 mb-1">
                  Simulated amount: {formatInrAmount((Number(result.transactionDetails.value) / USDT_DIVISOR) * APPROX_USD_TO_INR_RATE, { decimals: true })}
                </p>
              )}

              {result.requestPurpose && (
                <p className="text-xs text-slate-600 mb-1">Purpose: {result.requestPurpose}</p>
              )}

              {result.approvalStatus === 'pending' && result.approvalRequestId && (
                <div className="flex gap-2 mt-3">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void resolveApproval('approve')}
                    className="flex-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {loading ? 'Saving...' : 'Approve simulated payment'}
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void resolveApproval('reject')}
                    className="flex-1 rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Reject request
                  </button>
                </div>
              )}

              {result.approvalStatus === 'approved' && (
                <p className="mt-2 text-xs font-medium text-emerald-800">Approved request was recorded against the agent cap. No funds were sent.</p>
              )}

              {!result.approved && result.ruleTriggered && (
                <div className="mb-2">
                  <span className="inline-block bg-red-100 border border-red-200 text-red-700 text-xs font-mono px-2 py-0.5 rounded-full">
                    Rule: {result.ruleTriggered}
                  </span>
                </div>
              )}

              <p className="text-xs text-slate-600">
                {getResultReason(result)}
              </p>

              {result.onChain && result.txHash && (
                <div className="mt-3 pt-3 border-t border-emerald-200">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="bg-emerald-200 text-emerald-800 font-bold px-2 py-0.5 rounded-full text-[10px]">ON-CHAIN</span>
                    <a
                      href={result.etherscanUrl ?? `${AMOY_EXPLORER}/tx/${result.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-orange-600 hover:text-orange-700 hover:underline"
                    >
                      {result.txHash.slice(0, 10)}...{result.txHash.slice(-6)} ↗
                    </a>
                  </div>
                  {result.blockNumber && (
                    <p className="text-[10px] text-slate-400 font-mono mt-1">
                      Block: {result.blockNumber} | Gas: {result.gasUsed ?? 'N/A'}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

interface Props {
  onSimulate: (agentId: string, amount: number, recipient: string) => Promise<PolicyDecision>
  onResolveApproval: (requestId: string, action: 'approve' | 'reject') => Promise<PolicyDecision>
  auditLog: AuditEntry[]
  agents: AgentInfo[]
  loading?: boolean
}

export function SimulatorTab({ onSimulate, onResolveApproval, auditLog: _auditLog, agents, loading = false }: Props) {
  const [results, setResults] = useState<Map<number, PolicyDecision>>(new Map())
  const [errors, setErrors] = useState<Map<number, string>>(new Map())
  const [freezeResults, setFreezeResults] = useState<Map<number, FreezeResult>>(new Map())
  const [rulesExpanded, setRulesExpanded] = useState(false)

  return (
    <div className="space-y-5">
      {/* Hero */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-4 sm:px-5 py-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="bg-orange-100 p-2 rounded-lg shrink-0">
            <Shield className="w-5 h-5 text-orange-600" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-bold text-slate-900">Blockchain Wallet Security &mdash; Policy Enforcement</h2>
              <span className="bg-purple-100 text-purple-800 border border-purple-300 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                Polygon Amoy · Chain 80002
              </span>
              {loading && (
                <span className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400">
                  <Loader2 className="w-3 h-3 animate-spin" /> Syncing agents...
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500 mt-0.5">
              On-chain blockchain wallet transfers (separate from Indian bank / UPI balances). Approx. INR shown at 1 USDT ≈ ₹{APPROX_USD_TO_INR_RATE}.
            </p>
            <div className="flex items-center gap-2 mt-2">
              <span className="text-xs text-slate-600">
                <span className="font-mono text-orange-600 font-semibold">10 policy rules</span> evaluated on every transaction
              </span>
              <button
                onClick={() => setRulesExpanded(!rulesExpanded)}
                className="text-xs text-orange-600 hover:text-orange-700 font-medium flex items-center gap-0.5"
              >
                {rulesExpanded ? 'Hide rules' : 'View all rules'}
                {rulesExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            </div>
            {rulesExpanded && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {['Per-Tx Limits', 'Daily Caps', 'Cooldown', 'Anomaly Detection', 'Risk Scoring', 'Human Approval', 'Token Allowlist', 'Chain Allowlist', 'Recipient Blocklist', 'EIP-7702 On-chain'].map(rule => (
                  <span key={rule} className="bg-slate-100 text-slate-600 border border-slate-200 rounded-full px-2.5 py-0.5 text-[11px] font-medium">{rule}</span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Scenario Runner — main feature */}
      <ScenarioRunner
        onSimulate={onSimulate}
        results={results}
        setResults={setResults}
        errors={errors}
        setErrors={setErrors}
        freezeResults={freezeResults}
        setFreezeResults={setFreezeResults}
      />

      {/* Scenario Comparison Table */}
      <ScenarioComparisonTable results={results} freezeResults={freezeResults} />

      {/* On-chain verification links */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-4 py-2.5 flex flex-wrap items-center gap-2 sm:gap-3 text-xs">
        <span className="text-slate-500 font-medium shrink-0">Polygon Amoy Explorer (PolygonScan):</span>
        <a href={`${AMOY_EXPLORER}/address/0xB40881D3066134514e9ec4CD0B848C49ba7Fe8d0`} target="_blank" rel="noreferrer"
          className="text-orange-600 hover:text-orange-700 hover:underline font-medium whitespace-nowrap">
          PolicyDelegate &#8599;
        </a>
        <span className="text-slate-300">|</span>
        <a href={`${AMOY_EXPLORER}/token/${AMOY_TEST_TOKEN}`} target="_blank" rel="noreferrer"
          className="text-orange-600 hover:text-orange-700 hover:underline font-medium whitespace-nowrap">
          Testnet Token &#8599;
        </a>
        <span className="text-slate-300">|</span>
        <a href={`${AMOY_EXPLORER}/address/0x8d56E94a02F06320BDc68FAfE23DEc9Ad7463496`} target="_blank" rel="noreferrer"
          className="text-orange-600 hover:text-orange-700 hover:underline font-medium whitespace-nowrap">
          Deployer Wallet &#8599;
        </a>
      </div>

      {/* Free-form Simulator */}
      <FreeformSimulator onSimulate={onSimulate} onResolveApproval={onResolveApproval} agents={agents} />
    </div>
  )
}
