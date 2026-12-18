import { describe, expect, it } from 'vitest';
import {
  exportHistoryCsv,
  exportSpoolsCsv,
  exportWorkspaceJson,
  importHistoryCsv,
  importWorkspaceJson,
} from '../portability';
import {
  calculatePrintCost,
  deductSpoolWeight,
  isSpoolLow,
  summarizePrintHistory,
  summarizeSpools,
} from '../spools';
import { createStarterWorkspace } from '../starterData';

describe('Spool inventory, cost calculation & JSON/CSV portability', () => {
  it('computes filament + electricity cost and deducts spool remaining grams safely', () => {
    const cost = calculatePrintCost(100, 25, 7200, 0.2, 200);
    // 100g @ $25/kg = $2.50; 2h * 0.2 kW * $0.20/kWh = $0.08 -> $2.58
    expect(cost.filamentCostUsd).toBe(2.5);
    expect(cost.electricityCostUsd).toBe(0.08);
    expect(cost.totalCostUsd).toBe(2.58);

    const workspace = createStarterWorkspace();
    const afterDeduct = deductSpoolWeight(workspace.spools, 'spool-pla-emerald', 42.5);
    expect(afterDeduct[0]?.remainingGrams).toBe(700);

    // Clamps cleanly at 0 when over-deducted
    const clamped = deductSpoolWeight(workspace.spools, 'spool-tpu-cobalt', 500);
    const tpu = clamped.find((s) => s.id === 'spool-tpu-cobalt')!;
    expect(tpu.remainingGrams).toBe(0);
    expect(isSpoolLow(tpu)).toBe(true);

    const summary = summarizeSpools(workspace.spools);
    expect(summary.spoolCount).toBe(4);
    expect(summary.lowSpoolCount).toBe(1);
    expect(summary.totalRemainingGrams).toBeGreaterThan(2000);

    const histSummary = summarizePrintHistory(workspace.history);
    expect(histSummary.totalPrints).toBe(4);
    expect(histSummary.successCount).toBe(3);
    expect(histSummary.failedCount).toBe(1);
    expect(histSummary.successRatePct).toBe(75);
  });

  it('round-trips full workspace JSON and rejects malformed payloads', () => {
    const starter = createStarterWorkspace();
    const json = exportWorkspaceJson(starter);
    const restored = importWorkspaceJson(json, starter);

    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.counts.spools).toBe(starter.spools.length);
      expect(restored.counts.history).toBe(starter.history.length);
      expect(restored.counts.profiles).toBe(starter.profiles.length);
      expect(restored.workspace.spools[0]?.name).toBe('Signal Emerald PLA');
    }

    const badSyntax = importWorkspaceJson('{ not valid json', starter);
    expect(badSyntax.ok).toBe(false);

    const emptyObj = importWorkspaceJson('{}', starter);
    expect(emptyObj.ok).toBe(false);
  });

  it('exports and re-imports RFC 4180 CSV with quoted commas and notes intact', () => {
    const starter = createStarterWorkspace();
    const customHistory = [
      {
        ...starter.history[0]!,
        notes: 'Measured 30.01mm, clean "first layer" grip',
      },
      ...starter.history.slice(1),
    ];

    const csv = exportHistoryCsv(customHistory);
    expect(csv).toContain('"Measured 30.01mm, clean ""first layer"" grip"');

    const imported = importHistoryCsv(csv);
    expect(imported).toHaveLength(customHistory.length);
    expect(imported[0]?.notes).toBe('Measured 30.01mm, clean "first layer" grip');
    expect(imported[0]?.filamentGrams).toBe(14.2);

    const spoolsCsv = exportSpoolsCsv(starter.spools);
    expect(spoolsCsv.split('\n')).toHaveLength(starter.spools.length + 1);
    expect(spoolsCsv).toContain('Signal Emerald PLA');
  });
});
