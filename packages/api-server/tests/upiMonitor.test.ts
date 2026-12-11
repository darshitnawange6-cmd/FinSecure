import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UpiMonitoringEngine, formatInrPlain, formatTimestampIst, parseInrAmount } from '../src/upiMonitor.js';

describe('UpiMonitoringEngine — Deterministic Weighted Risk Scoring', () => {
  it('assigns low score (0 / LOW) to normal synthetic transactions', () => {
    const engine = new UpiMonitoringEngine({}, false);
    const ts = Date.UTC(2026, 11, 10, 12, 30, 0); // 18:00:00 IST
    const tx = engine.recordTransaction({
      senderName: 'Aarav Sharma (Demo)',
      senderUpiId: 'aarav.sharma@demobank',
      receiverName: 'Kiran Traders (Demo)',
      receiverUpiId: 'kiran.traders@simpay',
      amountInr: 2500,
      timestamp: ts,
    });

    assert.equal(tx.isSimulated, true);
    assert.match(tx.reference, /^DEMO-UPI-20261210-0001$/);
    assert.equal(tx.timestampIst, formatTimestampIst(ts));
    assert.match(tx.timestampIst, /10\/12\/2026, 18:00:00 IST$/);
    assert.equal(tx.status, 'SUCCESS');
    assert.equal(tx.riskScore, 0);
    assert.equal(tx.riskClassification, 'LOW');
    assert.equal(tx.suspicious, false);
  });

  it('produces moderate proportional scores for single moderate signals', () => {
    const engine1 = new UpiMonitoringEngine({ maxTxAmountInr: 50_000, dailyLimitInr: 500_000 }, false);
    const smallOverage = engine1.recordTransaction({
      senderName: 'Priya Nair (Demo)',
      senderUpiId: 'priya.nair@demobank',
      receiverName: 'Apex Vendor (Demo)',
      receiverUpiId: 'apex@simpay',
      amountInr: 60_000, // 1.2x cap
      timestamp: Date.now(),
    });

    const engine2 = new UpiMonitoringEngine({ maxTxAmountInr: 50_000, dailyLimitInr: 500_000 }, false);
    const largeOverage = engine2.recordTransaction({
      senderName: 'Priya Nair (Demo)',
      senderUpiId: 'priya.nair@demobank',
      receiverName: 'Apex Vendor (Demo)',
      receiverUpiId: 'apex@simpay',
      amountInr: 140_000, // 2.8x cap
      timestamp: Date.now(),
    });

    assert.equal(smallOverage.riskClassification, 'MEDIUM');
    assert.equal(largeOverage.riskClassification, 'MEDIUM');
    assert.equal(smallOverage.status, 'FLAGGED');
    assert.ok(smallOverage.riskScore >= 30 && smallOverage.riskScore < 60);
    assert.ok(largeOverage.riskScore > smallOverage.riskScore, 'Larger overage must produce a higher deterministic score');
  });

  it('increases score across multiple independent signals without fixing high-risk at 85', () => {
    const now = Date.now();

    // Signal 1: flagged recipient only
    const e1 = new UpiMonitoringEngine({}, false);
    const flaggedOnly = e1.recordTransaction({
      senderName: 'Neha (Demo)',
      senderUpiId: 'neha@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 10_000,
      timestamp: now,
    });

    // Signal 2: flagged recipient + repeated short window
    const e2 = new UpiMonitoringEngine({}, false);
    e2.recordTransaction({
      senderName: 'Neha (Demo)',
      senderUpiId: 'neha@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 10_000,
      timestamp: now - 30_000,
    });
    const flaggedAndRepeated = e2.recordTransaction({
      senderName: 'Neha (Demo)',
      senderUpiId: 'neha@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 10_000,
      timestamp: now,
    });

    // Signal 3: flagged recipient + large overage + daily limit breach -> clamped at 100
    const e3 = new UpiMonitoringEngine({}, false);
    const extremeCombo = e3.recordTransaction({
      senderName: 'Neha (Demo)',
      senderUpiId: 'neha@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 200_000,
      timestamp: now,
    });

    assert.ok(flaggedAndRepeated.riskScore > flaggedOnly.riskScore);
    assert.notEqual(flaggedAndRepeated.riskScore, 85);
    assert.ok(extremeCombo.riskScore > flaggedAndRepeated.riskScore);
    assert.equal(extremeCombo.riskScore, 100);
    assert.ok(extremeCombo.rawRiskScore > 100);
    assert.equal(extremeCombo.riskClassification, 'CRITICAL');
    assert.equal(extremeCombo.status, 'BLOCKED');
  });

  it('produces identical scores for identical inputs and policy settings', () => {
    const fixedTs = Date.UTC(2026, 11, 10, 10, 0, 0);
    const input = {
      senderName: 'Vikram Patel (Demo)',
      senderUpiId: 'vikram@demobank',
      receiverName: 'QuickPay (Demo)',
      receiverUpiId: 'quickpay@testupi',
      amountInr: 72_000,
      timestamp: fixedTs,
    };

    const eA = new UpiMonitoringEngine({}, false);
    const eB = new UpiMonitoringEngine({}, false);
    const txA = eA.recordTransaction(input);
    const txB = eB.recordTransaction(input);

    assert.equal(txA.riskScore, txB.riskScore);
    assert.equal(txA.riskClassification, txB.riskClassification);
    assert.deepEqual(txA.ruleResults, txB.ruleResults);
  });

  it('prevents duplicate watchlist signals from being counted multiple times', () => {
    const engine = new UpiMonitoringEngine(
      {
        flaggedRecipients: [
          'shadow.vendor@simpay',
          'SHADOW.VENDOR@SIMPAY',
          'shadow.vendor@simpay',
        ],
      },
      false,
    );

    assert.equal(engine.getPolicy().flaggedRecipients.length, 1);

    const tx = engine.recordTransaction({
      senderName: 'Rohan (Demo)',
      senderUpiId: 'rohan@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 15_000,
      timestamp: Date.now(),
    });

    const flaggedRules = tx.ruleResults.filter((r) => r.ruleId === 'flaggedRecipient');
    assert.equal(flaggedRules.length, 1);
    assert.equal(tx.riskScore, engine.getPolicy().ruleWeights.flaggedRecipient);
  });

  it('always keeps scores bounded within [0, 100] and detects frequency & failures', () => {
    const engine = new UpiMonitoringEngine(
      { maxTxPerFrequencyWindow: 3, failureThreshold: 2 },
      false,
    );
    const base = Date.now();

    for (let i = 0; i < 3; i++) {
      engine.recordTransaction({
        senderName: 'Burst User (Demo)',
        senderUpiId: 'burst@demobank',
        receiverName: `Shop ${i} (Demo)`,
        receiverUpiId: `shop${i}@simpay`,
        amountInr: 1_000,
        timestamp: base + i * 10_000,
        simulatedFailure: i < 2,
      });
    }

    const combined = engine.recordTransaction({
      senderName: 'Burst User (Demo)',
      senderUpiId: 'burst@demobank',
      receiverName: 'Flagged (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 250_000,
      timestamp: base + 30_000,
    });

    assert.ok(combined.riskScore >= 0 && combined.riskScore <= 100);
    assert.equal(combined.riskScore, 100);
    assert.equal(combined.ruleResults.find((r) => r.ruleId === 'highFrequency')?.triggered, true);
    assert.equal(combined.ruleResults.find((r) => r.ruleId === 'multipleFailures')?.triggered, true);
    assert.equal(combined.status, 'BLOCKED');
  });

  it('uses configurable ruleWeights, riskThresholds, and enabledRules toggles', () => {
    const engine = new UpiMonitoringEngine({}, false);
    engine.updatePolicy({
      ruleWeights: {
        largeTransaction: 25,
        dailyLimit: 15,
        repeatedShortWindow: 15,
        highFrequency: 15,
        flaggedRecipient: 20,
        multipleFailures: 10,
      },
      riskThresholds: {
        medium: 15,
        high: 40,
        critical: 75,
      },
    });

    const tx = engine.recordTransaction({
      senderName: 'Custom Policy (Demo)',
      senderUpiId: 'custom@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 90_000,
      timestamp: Date.now(),
    });

    // 20 (flagged) + scaled largeTransaction (~21) = 41 -> HIGH under custom threshold (40)
    assert.ok(tx.riskScore >= 40 && tx.riskScore < 50);
    assert.equal(tx.riskClassification, 'HIGH');

    engine.updatePolicy({
      enabledRules: {
        largeTransaction: false,
        dailyLimit: false,
        repeatedShortWindow: false,
        highFrequency: false,
        flaggedRecipient: false,
        multipleFailures: false,
      },
    });

    const cleared = engine.recordTransaction({
      senderName: 'Custom Policy (Demo)',
      senderUpiId: 'custom@demobank',
      receiverName: 'Watchlist (Demo)',
      receiverUpiId: 'shadow.vendor@simpay',
      amountInr: 90_000,
      timestamp: Date.now() + 1000,
    });
    assert.equal(cleared.riskScore, 0);
    assert.equal(cleared.riskClassification, 'LOW');
    assert.equal(cleared.status, 'SUCCESS');
  });

  it('parses, formats, and scores custom ₹500, ₹5,000, and ₹1,00,000 INR transactions consistently', () => {
    assert.equal(parseInrAmount('₹500'), 500);
    assert.equal(parseInrAmount('₹5,000'), 5000);
    assert.equal(parseInrAmount('₹1,00,000'), 100000);
    assert.equal(parseInrAmount('1,00,000'), 100000);
    assert.ok(Number.isNaN(parseInrAmount('invalid')));

    assert.equal(formatInrPlain(500), '₹500');
    assert.equal(formatInrPlain(5000), '₹5,000');
    assert.equal(formatInrPlain(100000), '₹1,00,000');

    const engine = new UpiMonitoringEngine({}, false);
    const ts = Date.UTC(2026, 11, 11, 4, 0, 0); // 09:30:00 IST

    const tx500 = engine.recordTransaction({
      senderName: 'Aarav Sharma (Demo)',
      senderUpiId: 'aarav.inr@demobank',
      receiverName: 'Chai Point (Demo)',
      receiverUpiId: 'chaipoint@simpay',
      amountInr: parseInrAmount('₹500'),
      timestamp: ts,
    });
    assert.equal(tx500.amountInr, 500);
    assert.equal(tx500.status, 'SUCCESS');
    assert.equal(tx500.riskScore, 0);
    assert.equal(tx500.riskClassification, 'LOW');

    const tx5000 = engine.recordTransaction({
      senderName: 'Aarav Sharma (Demo)',
      senderUpiId: 'aarav.inr@demobank',
      receiverName: 'Kiran Traders (Demo)',
      receiverUpiId: 'kiran.traders@simpay',
      amountInr: parseInrAmount('₹5,000'),
      timestamp: ts + 10 * 60_000,
    });
    assert.equal(tx5000.amountInr, 5000);
    assert.equal(tx5000.status, 'SUCCESS');
    assert.equal(tx5000.riskScore, 0);
    assert.equal(tx5000.riskClassification, 'LOW');

    const tx1Lakh = engine.recordTransaction({
      senderName: 'Aarav Sharma (Demo)',
      senderUpiId: 'aarav.inr@demobank',
      receiverName: 'ElectroMart (Demo)',
      receiverUpiId: 'electromart@simpay',
      amountInr: parseInrAmount('₹1,00,000'),
      timestamp: ts + 20 * 60_000,
    });
    assert.equal(tx1Lakh.amountInr, 100000);
    assert.equal(tx1Lakh.status, 'FLAGGED');
    assert.equal(tx1Lakh.riskClassification, 'MEDIUM');
    assert.equal(tx1Lakh.riskScore, 34);
    assert.ok(tx1Lakh.reasons.some((r) => r.includes('₹1,00,000') && r.includes('₹50,000')));

    const txSecond1Lakh = engine.recordTransaction({
      senderName: 'Aarav Sharma (Demo)',
      senderUpiId: 'aarav.inr@demobank',
      receiverName: 'TravelDesk (Demo)',
      receiverUpiId: 'traveldesk@simpay',
      amountInr: parseInrAmount('1,00,000'),
      timestamp: ts + 30 * 60_000,
    });
    assert.equal(txSecond1Lakh.amountInr, 100000);
    assert.equal(txSecond1Lakh.status, 'FLAGGED');
    assert.ok(txSecond1Lakh.riskScore > tx1Lakh.riskScore);
    assert.equal(txSecond1Lakh.ruleResults.find((r) => r.ruleId === 'dailyLimit')?.triggered, true);
    assert.ok(txSecond1Lakh.reasons.some((r) => r.includes('₹1,50,000')));
    assert.equal(engine.getStats().totalSimulatedVolumeInr, 205500);
  });
});
