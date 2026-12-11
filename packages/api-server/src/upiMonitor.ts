import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';

export type UpiTxStatus = 'SUCCESS' | 'FLAGGED' | 'FAILED' | 'BLOCKED';
export type UpiRiskClassification = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type UpiRuleId =
  | 'largeTransaction'
  | 'dailyLimit'
  | 'repeatedShortWindow'
  | 'highFrequency'
  | 'flaggedRecipient'
  | 'multipleFailures';

export interface UpiDetectionRuleResult {
  ruleId: UpiRuleId;
  label: string;
  enabled: boolean;
  triggered: boolean;
  weight: number;
  severityFactor: number;
  scoreAdded: number;
  explanation: string;
}

export interface UpiRiskThresholds {
  medium: number;
  high: number;
  critical: number;
}

export interface UpiTransactionRecord {
  id: string;
  reference: string;
  isSimulated: true;
  senderName: string;
  senderUpiId: string;
  receiverName: string;
  receiverUpiId: string;
  amountInr: number;
  timestamp: number;
  timestampIst: string;
  status: UpiTxStatus;
  rawRiskScore: number;
  riskScore: number;
  riskClassification: UpiRiskClassification;
  suspicious: boolean;
  reasons: string[];
  ruleResults: UpiDetectionRuleResult[];
  category: string;
}

export interface UpiMonitoringPolicy {
  maxTxAmountInr: number;
  dailyLimitInr: number;
  alertThreshold: number;
  shortRepeatWindowMs: number;
  frequencyWindowMs: number;
  maxTxPerFrequencyWindow: number;
  failureWindowMs: number;
  failureThreshold: number;
  flaggedRecipients: string[];
  enabledRules: Record<UpiRuleId, boolean>;
  ruleWeights: Record<UpiRuleId, number>;
  riskThresholds: UpiRiskThresholds;
}

export interface UpiSimulateInput {
  senderName: string;
  senderUpiId: string;
  receiverName: string;
  receiverUpiId: string;
  amountInr: number;
  category?: string;
  timestamp?: number;
  simulatedFailure?: boolean;
}

export interface UpiMonitorStats {
  totalMonitored: number;
  totalSimulatedVolumeInr: number;
  successCount: number;
  failedCount: number;
  suspiciousCount: number;
  flaggedCount: number;
  blockedCount: number;
  highRiskAlertsCount: number;
}

const istFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const istDateKeyFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function formatTimestampIst(timestamp: number): string {
  return `${istFormatter.format(new Date(timestamp))} IST`;
}

function getIstDayKey(timestamp: number): string {
  return istDateKeyFormatter.format(new Date(timestamp));
}

export function formatInrPlain(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function parseInrAmount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NaN;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/₹/g, '').replace(/\bINR\b/gi, '').replace(/[,\s]/g, '');
    if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) {
      return Number.NaN;
    }
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
}

export function createDefaultUpiPolicy(): UpiMonitoringPolicy {
  return {
    maxTxAmountInr: 50_000,
    dailyLimitInr: 1_50_000,
    alertThreshold: 30,
    shortRepeatWindowMs: 5 * 60 * 1000,
    frequencyWindowMs: 60 * 60 * 1000,
    maxTxPerFrequencyWindow: 5,
    failureWindowMs: 15 * 60 * 1000,
    failureThreshold: 2,
    flaggedRecipients: [
      'shadow.vendor@simpay',
      'alert.mule@demobank',
      'flagged.escrow@testupi',
    ],
    enabledRules: {
      largeTransaction: true,
      dailyLimit: true,
      repeatedShortWindow: true,
      highFrequency: true,
      flaggedRecipient: true,
      multipleFailures: true,
    },
    ruleWeights: {
      largeTransaction: 40,
      dailyLimit: 26,
      repeatedShortWindow: 36,
      highFrequency: 34,
      flaggedRecipient: 52,
      multipleFailures: 36,
    },
    riskThresholds: {
      medium: 30,
      high: 60,
      critical: 80,
    },
  };
}

export function classifyRiskScore(
  score: number,
  thresholds: UpiRiskThresholds = { medium: 30, high: 60, critical: 80 },
): UpiRiskClassification {
  if (score >= thresholds.critical) return 'CRITICAL';
  if (score >= thresholds.high) return 'HIGH';
  if (score >= thresholds.medium) return 'MEDIUM';
  return 'LOW';
}

function computeScaledScore(weight: number, severityFactor: number): number {
  const safeWeight = Math.max(0, Math.min(100, weight));
  const safeFactor = Math.max(0, Math.min(1, severityFactor));
  return Math.round(safeWeight * safeFactor);
}

export class UpiMonitoringEngine {
  private policy: UpiMonitoringPolicy;
  private transactions: UpiTransactionRecord[] = [];
  private seq = 1;

  constructor(initialPolicy?: Partial<UpiMonitoringPolicy>, seedBaseline = true) {
    const defaults = createDefaultUpiPolicy();
    this.policy = {
      ...defaults,
      ...initialPolicy,
      enabledRules: {
        ...defaults.enabledRules,
        ...initialPolicy?.enabledRules,
      },
      ruleWeights: {
        ...defaults.ruleWeights,
        ...initialPolicy?.ruleWeights,
      },
      riskThresholds: {
        ...defaults.riskThresholds,
        ...initialPolicy?.riskThresholds,
      },
      flaggedRecipients: Array.from(
        new Set(
          (initialPolicy?.flaggedRecipients ?? defaults.flaggedRecipients)
            .map((r) => r.trim().toLowerCase())
            .filter(Boolean),
        ),
      ),
    };

    if (seedBaseline) {
      this.seedDemoTransactions();
    }
  }

  private nextReference(timestamp: number): string {
    const dateCompact = getIstDayKey(timestamp).replace(/-/g, '');
    const serial = String(this.seq++).padStart(4, '0');
    return `DEMO-UPI-${dateCompact}-${serial}`;
  }

  private seedDemoTransactions(): void {
    const now = Date.now();
    this.recordTransaction({
      senderName: 'Aarav Sharma (Demo)',
      senderUpiId: 'aarav.sharma@demobank',
      receiverName: 'Bengaluru Cloud Ops (Demo)',
      receiverUpiId: 'blr.cloud@testupi',
      amountInr: 12_500,
      category: 'SaaS Invoice (Demo)',
      timestamp: now - 42 * 60 * 1000,
    });
    this.recordTransaction({
      senderName: 'Priya Nair (Demo)',
      senderUpiId: 'priya.nair@demobank',
      receiverName: 'Kiran Traders (Demo)',
      receiverUpiId: 'kiran.traders@simpay',
      amountInr: 2_450,
      category: 'Merchant Payout (Demo)',
      timestamp: now - 28 * 60 * 1000,
    });
    this.recordTransaction({
      senderName: 'Rohan Verma (Demo)',
      senderUpiId: 'rohan.verma@demobank',
      receiverName: 'Suspicious Vendor X (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 18_000,
      category: 'External Vendor (Demo)',
      timestamp: now - 14 * 60 * 1000,
    });
  }

  getPolicy(): UpiMonitoringPolicy {
    return {
      ...this.policy,
      enabledRules: { ...this.policy.enabledRules },
      ruleWeights: { ...this.policy.ruleWeights },
      riskThresholds: { ...this.policy.riskThresholds },
      flaggedRecipients: [...this.policy.flaggedRecipients],
    };
  }

  updatePolicy(updates: Partial<UpiMonitoringPolicy>): UpiMonitoringPolicy {
    const parsedMaxTx = parseInrAmount(updates.maxTxAmountInr);
    if (Number.isFinite(parsedMaxTx) && parsedMaxTx > 0 && parsedMaxTx <= 10_000_000) {
      this.policy.maxTxAmountInr = parsedMaxTx;
    }
    const parsedDailyLimit = parseInrAmount(updates.dailyLimitInr);
    if (Number.isFinite(parsedDailyLimit) && parsedDailyLimit > 0 && parsedDailyLimit <= 100_000_000) {
      this.policy.dailyLimitInr = parsedDailyLimit;
    }
    if (
      typeof updates.alertThreshold === 'number' &&
      Number.isFinite(updates.alertThreshold) &&
      updates.alertThreshold >= 1 &&
      updates.alertThreshold <= 100
    ) {
      this.policy.alertThreshold = Math.round(updates.alertThreshold);
    }
    if (
      typeof updates.maxTxPerFrequencyWindow === 'number' &&
      Number.isFinite(updates.maxTxPerFrequencyWindow) &&
      updates.maxTxPerFrequencyWindow >= 1 &&
      updates.maxTxPerFrequencyWindow <= 50
    ) {
      this.policy.maxTxPerFrequencyWindow = Math.round(updates.maxTxPerFrequencyWindow);
    }
    if (Array.isArray(updates.flaggedRecipients)) {
      this.policy.flaggedRecipients = Array.from(
        new Set(
          updates.flaggedRecipients
            .slice(0, 100)
            .map((r) => (typeof r === 'string' ? r.trim().toLowerCase() : ''))
            .filter((r) => r.includes('@') && r.length <= 120),
        ),
      );
    }
    if (updates.enabledRules && typeof updates.enabledRules === 'object') {
      for (const key of Object.keys(this.policy.enabledRules) as UpiRuleId[]) {
        if (typeof updates.enabledRules[key] === 'boolean') {
          this.policy.enabledRules[key] = updates.enabledRules[key];
        }
      }
    }
    if (updates.ruleWeights) {
      for (const [key, value] of Object.entries(updates.ruleWeights)) {
        if (
          key in this.policy.ruleWeights &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= 0 &&
          value <= 100
        ) {
          this.policy.ruleWeights[key as UpiRuleId] = Math.round(value);
        }
      }
    }
    if (updates.riskThresholds) {
      const nextThresholds = {
        medium: Number(updates.riskThresholds.medium ?? this.policy.riskThresholds.medium),
        high: Number(updates.riskThresholds.high ?? this.policy.riskThresholds.high),
        critical: Number(updates.riskThresholds.critical ?? this.policy.riskThresholds.critical),
      };
      if (
        Number.isFinite(nextThresholds.medium) &&
        Number.isFinite(nextThresholds.high) &&
        Number.isFinite(nextThresholds.critical) &&
        nextThresholds.medium > 0 &&
        nextThresholds.medium < nextThresholds.high &&
        nextThresholds.high < nextThresholds.critical &&
        nextThresholds.critical <= 100
      ) {
        this.policy.riskThresholds = {
          medium: Math.round(nextThresholds.medium),
          high: Math.round(nextThresholds.high),
          critical: Math.round(nextThresholds.critical),
        };
      }
    }
    return this.getPolicy();
  }

  getTransactions(): UpiTransactionRecord[] {
    return [...this.transactions].sort((a, b) => b.timestamp - a.timestamp);
  }

  getStats(): UpiMonitorStats {
    let totalSimulatedVolumeInr = 0;
    let successCount = 0;
    let failedCount = 0;
    let suspiciousCount = 0;
    let flaggedCount = 0;
    let blockedCount = 0;
    let highRiskAlertsCount = 0;

    for (const tx of this.transactions) {
      totalSimulatedVolumeInr += tx.amountInr;
      if (tx.status === 'SUCCESS') successCount += 1;
      if (tx.status === 'FAILED') failedCount += 1;
      if (tx.status === 'FLAGGED') flaggedCount += 1;
      if (tx.status === 'BLOCKED') blockedCount += 1;
      if (tx.suspicious) suspiciousCount += 1;
      if (tx.riskClassification === 'HIGH' || tx.riskClassification === 'CRITICAL') {
        highRiskAlertsCount += 1;
      }
    }

    return {
      totalMonitored: this.transactions.length,
      totalSimulatedVolumeInr,
      successCount,
      failedCount,
      suspiciousCount,
      flaggedCount,
      blockedCount,
      highRiskAlertsCount,
    };
  }

  recordTransaction(input: UpiSimulateInput): UpiTransactionRecord {
    const timestamp = input.timestamp ?? Date.now();
    const senderUpi = input.senderUpiId.trim().toLowerCase();
    const receiverUpi = input.receiverUpiId.trim().toLowerCase();
    const amountInr = Math.round(input.amountInr * 100) / 100;
    const todayKey = getIstDayKey(timestamp);

    // Deduplicate signals by ruleId so identical/duplicate signals are never double-counted
    const evaluatedSignals = new Map<UpiRuleId, UpiDetectionRuleResult>();
    const registerSignal = (result: UpiDetectionRuleResult) => {
      if (!evaluatedSignals.has(result.ruleId)) {
        evaluatedSignals.set(result.ruleId, result);
      }
    };

    // 1. Unusually large transaction compared with configured maxTxAmountInr
    const largeEnabled = this.policy.enabledRules.largeTransaction;
    const largeWeight = this.policy.ruleWeights.largeTransaction;
    const amountRatio = amountInr / this.policy.maxTxAmountInr;
    const isLarge = largeEnabled && amountInr > this.policy.maxTxAmountInr;
    const largeFactor = isLarge
      ? 0.72 + 0.28 * Math.min(1, (amountRatio - 1) / 2)
      : 0;
    const largeScore = isLarge ? computeScaledScore(largeWeight, largeFactor) : 0;
    registerSignal({
      ruleId: 'largeTransaction',
      label: 'Large Transaction Limit',
      enabled: largeEnabled,
      triggered: isLarge,
      weight: largeWeight,
      severityFactor: Math.round(largeFactor * 100) / 100,
      scoreAdded: largeScore,
      explanation: !largeEnabled
        ? 'Rule disabled by operator policy.'
        : isLarge
          ? `Amount ${formatInrPlain(amountInr)} is ${amountRatio.toFixed(2)}x the ${formatInrPlain(this.policy.maxTxAmountInr)} cap (+${largeScore}/${largeWeight} pts).`
          : `Amount ${formatInrPlain(amountInr)} is within ${formatInrPlain(this.policy.maxTxAmountInr)} single-tx cap.`,
    });

    // 2. Daily simulated spending limit
    const dailyEnabled = this.policy.enabledRules.dailyLimit;
    const dailyWeight = this.policy.ruleWeights.dailyLimit;
    const spentTodayInr = this.transactions
      .filter(
        (tx) =>
          tx.senderUpiId === senderUpi &&
          getIstDayKey(tx.timestamp) === todayKey &&
          tx.status !== 'FAILED' &&
          tx.status !== 'BLOCKED',
      )
      .reduce((sum, tx) => sum + tx.amountInr, 0);
    const projectedDailyInr = spentTodayInr + amountInr;
    const exceedsDaily = dailyEnabled && projectedDailyInr > this.policy.dailyLimitInr;
    const dailyOverageRatio = exceedsDaily
      ? (projectedDailyInr - this.policy.dailyLimitInr) / this.policy.dailyLimitInr
      : 0;
    const dailyFactor = exceedsDaily
      ? 0.65 + 0.35 * Math.min(1, dailyOverageRatio)
      : 0;
    const dailyScore = exceedsDaily ? computeScaledScore(dailyWeight, dailyFactor) : 0;
    registerSignal({
      ruleId: 'dailyLimit',
      label: 'Daily Simulated Spending Cap',
      enabled: dailyEnabled,
      triggered: exceedsDaily,
      weight: dailyWeight,
      severityFactor: Math.round(dailyFactor * 100) / 100,
      scoreAdded: dailyScore,
      explanation: !dailyEnabled
        ? 'Rule disabled by operator policy.'
        : exceedsDaily
          ? `Projected daily spend ${formatInrPlain(projectedDailyInr)} exceeds ${formatInrPlain(this.policy.dailyLimitInr)} IST cap (+${dailyScore}/${dailyWeight} pts).`
          : `Projected daily spend ${formatInrPlain(projectedDailyInr)} within ${formatInrPlain(this.policy.dailyLimitInr)} daily limit.`,
    });

    // 3. Repeated transactions to the same recipient within short period
    const repeatEnabled = this.policy.enabledRules.repeatedShortWindow;
    const repeatWeight = this.policy.ruleWeights.repeatedShortWindow;
    const recentSameRecipient = this.transactions.filter(
      (tx) =>
        tx.senderUpiId === senderUpi &&
        tx.receiverUpiId === receiverUpi &&
        timestamp - tx.timestamp >= 0 &&
        timestamp - tx.timestamp <= this.policy.shortRepeatWindowMs,
    );
    const isRepeated = repeatEnabled && recentSameRecipient.length >= 1;
    const repeatFactor = isRepeated
      ? 0.84 + 0.16 * Math.min(1, (recentSameRecipient.length - 1) / 3)
      : 0;
    const repeatScore = isRepeated ? computeScaledScore(repeatWeight, repeatFactor) : 0;
    registerSignal({
      ruleId: 'repeatedShortWindow',
      label: 'Repeated Short-Window Transfer',
      enabled: repeatEnabled,
      triggered: isRepeated,
      weight: repeatWeight,
      severityFactor: Math.round(repeatFactor * 100) / 100,
      scoreAdded: repeatScore,
      explanation: !repeatEnabled
        ? 'Rule disabled by operator policy.'
        : isRepeated
          ? `${recentSameRecipient.length} prior transfer(s) to ${receiverUpi} within ${Math.round(this.policy.shortRepeatWindowMs / 60000)} min window (+${repeatScore}/${repeatWeight} pts).`
          : `No recent repeated transfers to ${receiverUpi}.`,
    });

    // 4. Unusual transaction frequency
    const freqEnabled = this.policy.enabledRules.highFrequency;
    const freqWeight = this.policy.ruleWeights.highFrequency;
    const recentSenderCount = this.transactions.filter(
      (tx) =>
        tx.senderUpiId === senderUpi &&
        timestamp - tx.timestamp >= 0 &&
        timestamp - tx.timestamp <= this.policy.frequencyWindowMs,
    ).length;
    const isHighFreq = freqEnabled && recentSenderCount >= this.policy.maxTxPerFrequencyWindow;
    const freqExcess = isHighFreq ? recentSenderCount - this.policy.maxTxPerFrequencyWindow : 0;
    const freqFactor = isHighFreq
      ? 0.88 + 0.12 * Math.min(1, freqExcess / 4)
      : 0;
    const freqScore = isHighFreq ? computeScaledScore(freqWeight, freqFactor) : 0;
    registerSignal({
      ruleId: 'highFrequency',
      label: 'Unusual Transaction Frequency',
      enabled: freqEnabled,
      triggered: isHighFreq,
      weight: freqWeight,
      severityFactor: Math.round(freqFactor * 100) / 100,
      scoreAdded: freqScore,
      explanation: !freqEnabled
        ? 'Rule disabled by operator policy.'
        : isHighFreq
          ? `${recentSenderCount + 1} transactions from ${senderUpi} within ${Math.round(this.policy.frequencyWindowMs / 60000)} min (threshold: ${this.policy.maxTxPerFrequencyWindow}, +${freqScore}/${freqWeight} pts).`
          : `Frequency ${recentSenderCount + 1}/${this.policy.maxTxPerFrequencyWindow} within normal hourly bounds.`,
    });

    // 5. Transactions to simulated flagged recipients
    const flaggedEnabled = this.policy.enabledRules.flaggedRecipient;
    const flaggedWeight = this.policy.ruleWeights.flaggedRecipient;
    const watchlistSet = new Set(this.policy.flaggedRecipients.map((h) => h.toLowerCase()));
    const isFlaggedRecipient = flaggedEnabled && watchlistSet.has(receiverUpi);
    const flaggedFactor = isFlaggedRecipient ? 1 : 0;
    const flaggedScore = isFlaggedRecipient ? computeScaledScore(flaggedWeight, flaggedFactor) : 0;
    registerSignal({
      ruleId: 'flaggedRecipient',
      label: 'Flagged Recipient Watchlist',
      enabled: flaggedEnabled,
      triggered: isFlaggedRecipient,
      weight: flaggedWeight,
      severityFactor: flaggedFactor,
      scoreAdded: flaggedScore,
      explanation: !flaggedEnabled
        ? 'Rule disabled by operator policy.'
        : isFlaggedRecipient
          ? `Recipient ${receiverUpi} matches simulated risk watchlist (+${flaggedScore}/${flaggedWeight} pts).`
          : `Recipient ${receiverUpi} is not on the simulated watchlist.`,
    });

    // 6. Multiple failed transactions
    const failEnabled = this.policy.enabledRules.multipleFailures;
    const failWeight = this.policy.ruleWeights.multipleFailures;
    const recentFailures = this.transactions.filter(
      (tx) =>
        tx.senderUpiId === senderUpi &&
        tx.status === 'FAILED' &&
        timestamp - tx.timestamp >= 0 &&
        timestamp - tx.timestamp <= this.policy.failureWindowMs,
    ).length;
    const hasMultipleFailures = failEnabled && recentFailures >= this.policy.failureThreshold;
    const failExcess = hasMultipleFailures ? recentFailures - this.policy.failureThreshold : 0;
    const failFactor = hasMultipleFailures
      ? 0.84 + 0.16 * Math.min(1, failExcess / 3)
      : 0;
    const failScore = hasMultipleFailures ? computeScaledScore(failWeight, failFactor) : 0;
    registerSignal({
      ruleId: 'multipleFailures',
      label: 'Multiple Failed Attempts',
      enabled: failEnabled,
      triggered: hasMultipleFailures,
      weight: failWeight,
      severityFactor: Math.round(failFactor * 100) / 100,
      scoreAdded: failScore,
      explanation: !failEnabled
        ? 'Rule disabled by operator policy.'
        : hasMultipleFailures
          ? `${recentFailures} failed transactions from ${senderUpi} in the last ${Math.round(this.policy.failureWindowMs / 60000)} min (+${failScore}/${failWeight} pts).`
          : `${recentFailures} recent failed attempt(s) below alert threshold (${this.policy.failureThreshold}).`,
    });

    const ruleResults = Array.from(evaluatedSignals.values());
    const rawRiskScore = ruleResults.reduce((sum, r) => sum + r.scoreAdded, 0);
    const riskScore = Math.max(0, Math.min(100, Math.round(rawRiskScore)));
    const riskClassification = classifyRiskScore(riskScore, this.policy.riskThresholds);
    const triggeredReasons = ruleResults.filter((r) => r.triggered).map((r) => r.explanation);

    let status: UpiTxStatus;
    if (input.simulatedFailure) {
      status = 'FAILED';
      triggeredReasons.unshift('Simulated payment rail failure (DEMO).');
    } else if (
      riskScore >= this.policy.riskThresholds.critical ||
      (isFlaggedRecipient && isLarge)
    ) {
      status = 'BLOCKED';
    } else if (riskScore >= this.policy.alertThreshold || triggeredReasons.length > 0) {
      status = 'FLAGGED';
    } else {
      status = 'SUCCESS';
    }

    const suspicious =
      status === 'FLAGGED' ||
      status === 'BLOCKED' ||
      riskScore >= this.policy.alertThreshold;

    const record: UpiTransactionRecord = {
      id: randomUUID(),
      reference: this.nextReference(timestamp),
      isSimulated: true,
      senderName: input.senderName.trim(),
      senderUpiId: senderUpi,
      receiverName: input.receiverName.trim(),
      receiverUpiId: receiverUpi,
      amountInr,
      timestamp,
      timestampIst: formatTimestampIst(timestamp),
      status,
      rawRiskScore,
      riskScore,
      riskClassification,
      suspicious,
      reasons:
        triggeredReasons.length > 0
          ? triggeredReasons
          : ['All enabled synthetic UPI monitoring checks passed.'],
      ruleResults,
      category: input.category || 'Synthetic Transfer (Demo)',
    };

    this.transactions.push(record);
    if (this.transactions.length > 2000) {
      this.transactions.splice(0, this.transactions.length - 2000);
    }
    return record;
  }

  runScenario(
    scenario:
      | 'normal'
      | 'large_amount'
      | 'repeated_short'
      | 'high_frequency'
      | 'flagged_recipient'
      | 'multiple_failures',
  ): UpiTransactionRecord[] {
    const now = Date.now();
    switch (scenario) {
      case 'normal':
        return [
          this.recordTransaction({
            senderName: 'Ananya Deshmukh (Demo)',
            senderUpiId: 'ananya.d@demobank',
            receiverName: 'FreshMart Groceries (Demo)',
            receiverUpiId: 'freshmart@simpay',
            amountInr: 1_850,
            category: 'Retail Purchase (Demo)',
            timestamp: now,
          }),
        ];

      case 'large_amount':
        return [
          this.recordTransaction({
            senderName: 'Aarav Sharma (Demo)',
            senderUpiId: 'aarav.sharma@demobank',
            receiverName: 'Apex Electronics (Demo)',
            receiverUpiId: 'apex.elec@simpay',
            amountInr: Math.max(this.policy.maxTxAmountInr + 35_000, 85_000),
            category: 'High-Value Purchase (Demo)',
            timestamp: now,
          }),
        ];

      case 'repeated_short':
        return [
          this.recordTransaction({
            senderName: 'Vikram Patel (Demo)',
            senderUpiId: 'vikram.patel@demobank',
            receiverName: 'QuickPay Merchant (Demo)',
            receiverUpiId: 'quickpay.merchant@testupi',
            amountInr: 9_500,
            category: 'Merchant Payout (Demo)',
            timestamp: now - 30_000,
          }),
          this.recordTransaction({
            senderName: 'Vikram Patel (Demo)',
            senderUpiId: 'vikram.patel@demobank',
            receiverName: 'QuickPay Merchant (Demo)',
            receiverUpiId: 'quickpay.merchant@testupi',
            amountInr: 9_500,
            category: 'Merchant Payout (Demo)',
            timestamp: now,
          }),
        ];

      case 'high_frequency': {
        const created: UpiTransactionRecord[] = [];
        const burstCount = this.policy.maxTxPerFrequencyWindow + 1;
        for (let i = 0; i < burstCount; i++) {
          created.push(
            this.recordTransaction({
              senderName: 'Velocity Bot (Demo)',
              senderUpiId: 'velocity.bot@demobank',
              receiverName: `Demo Counterparty ${i + 1} (Demo)`,
              receiverUpiId: `counterparty.${i + 1}@simpay`,
              amountInr: 1_500 + i * 250,
              category: 'Velocity Burst (Demo)',
              timestamp: now - (burstCount - 1 - i) * 20_000,
            }),
          );
        }
        return created;
      }

      case 'flagged_recipient':
        return [
          this.recordTransaction({
            senderName: 'Neha Kulkarni (Demo)',
            senderUpiId: 'neha.k@demobank',
            receiverName: 'Flagged Mule Account (Demo)',
            receiverUpiId: this.policy.flaggedRecipients[0] || 'shadow.vendor@simpay',
            amountInr: 24_000,
            category: 'Watchlist Hit (Demo)',
            timestamp: now,
          }),
        ];

      case 'multiple_failures':
        return [
          this.recordTransaction({
            senderName: 'Karthik Iyer (Demo)',
            senderUpiId: 'karthik.iyer@demobank',
            receiverName: 'Metro Utilities (Demo)',
            receiverUpiId: 'metro.util@testupi',
            amountInr: 4_200,
            category: 'Utility Bill (Demo)',
            timestamp: now - 180_000,
            simulatedFailure: true,
          }),
          this.recordTransaction({
            senderName: 'Karthik Iyer (Demo)',
            senderUpiId: 'karthik.iyer@demobank',
            receiverName: 'Metro Utilities (Demo)',
            receiverUpiId: 'metro.util@testupi',
            amountInr: 4_200,
            category: 'Utility Bill (Demo)',
            timestamp: now - 90_000,
            simulatedFailure: true,
          }),
          this.recordTransaction({
            senderName: 'Karthik Iyer (Demo)',
            senderUpiId: 'karthik.iyer@demobank',
            receiverName: 'Metro Utilities (Demo)',
            receiverUpiId: 'metro.util@testupi',
            amountInr: 14_500,
            category: 'Retry After Failures (Demo)',
            timestamp: now,
          }),
        ];
    }
  }

  reset(keepPolicy = false): void {
    if (!keepPolicy) {
      this.policy = createDefaultUpiPolicy();
    }
    this.transactions = [];
    this.seq = 1;
    this.seedDemoTransactions();
  }
}

export function createUpiRouter(engine = new UpiMonitoringEngine()): Router {
  const router = Router();

  router.get('/overview', (_req: Request, res: Response) => {
    res.json({
      simulated: true,
      disclaimer:
        'Synthetic UPI monitoring simulation (DEMO data only). Not connected to live banks, UPI rails, or on-chain smart contracts.',
      stats: engine.getStats(),
      policy: engine.getPolicy(),
      transactions: engine.getTransactions(),
    });
  });

  router.post('/simulate', (req: Request, res: Response) => {
    const {
      senderName,
      senderUpiId,
      receiverName,
      receiverUpiId,
      amountInr,
      category,
      simulatedFailure,
    } = req.body ?? {};

    if (
      typeof senderName !== 'string' ||
      !senderName.trim() ||
      typeof senderUpiId !== 'string' ||
      !senderUpiId.includes('@') ||
      typeof receiverName !== 'string' ||
      !receiverName.trim() ||
      typeof receiverUpiId !== 'string' ||
      !receiverUpiId.includes('@')
    ) {
      res.status(400).json({
        error: 'senderName, senderUpiId, receiverName, and receiverUpiId (with @ handle) are required',
      });
      return;
    }

    const parsedAmount = parseInrAmount(amountInr);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 10_000_000) {
      res.status(400).json({ error: 'amountInr must be a positive INR amount up to ₹1,00,00,000' });
      return;
    }

    const tx = engine.recordTransaction({
      senderName,
      senderUpiId,
      receiverName,
      receiverUpiId,
      amountInr: parsedAmount,
      category: typeof category === 'string' ? category : undefined,
      simulatedFailure: Boolean(simulatedFailure),
    });

    res.status(201).json({
      transaction: tx,
      stats: engine.getStats(),
    });
  });

  router.post('/simulate-scenario', (req: Request, res: Response) => {
    const { scenario } = req.body ?? {};
    const allowed = new Set([
      'normal',
      'large_amount',
      'repeated_short',
      'high_frequency',
      'flagged_recipient',
      'multiple_failures',
    ]);

    if (typeof scenario !== 'string' || !allowed.has(scenario)) {
      res.status(400).json({ error: 'Invalid simulation scenario' });
      return;
    }

    const created = engine.runScenario(
      scenario as
        | 'normal'
        | 'large_amount'
        | 'repeated_short'
        | 'high_frequency'
        | 'flagged_recipient'
        | 'multiple_failures',
    );

    res.status(201).json({
      created,
      stats: engine.getStats(),
    });
  });

  router.post('/policy', (req: Request, res: Response) => {
    const updated = engine.updatePolicy(req.body ?? {});
    res.json({
      success: true,
      policy: updated,
    });
  });

  router.post('/reset', (req: Request, res: Response) => {
    const keepPolicy = Boolean(req.body?.keepPolicy);
    engine.reset(keepPolicy);
    res.json({
      success: true,
      stats: engine.getStats(),
      policy: engine.getPolicy(),
      transactions: engine.getTransactions(),
    });
  });

  return router;
}
