import { roundTo } from './gcode';
import type { FilamentSpool, PrintHistoryEntry } from './types';

export const DEFAULT_PRINTER_AVG_WATTS = 165; // Typical FDM average draw (bed + hotend + steppers)
export const DEFAULT_ELECTRICITY_USD_PER_KWH = 0.16;
export const LOW_SPOOL_THRESHOLD_GRAMS = 150;

export interface PrintCostBreakdown {
  readonly filamentCostUsd: number;
  readonly electricityCostUsd: number;
  readonly totalCostUsd: number;
}

export function calculatePrintCost(
  filamentGrams: number,
  costPerKgUsd: number,
  durationSeconds: number = 0,
  electricityRatePerKwh: number = DEFAULT_ELECTRICITY_USD_PER_KWH,
  avgPowerWatts: number = DEFAULT_PRINTER_AVG_WATTS,
): PrintCostBreakdown {
  const safeGrams = Math.max(0, filamentGrams);
  const safeCostKg = Math.max(0, costPerKgUsd);
  const safeHours = Math.max(0, durationSeconds) / 3600;

  const filamentCostUsd = roundTo((safeGrams / 1000) * safeCostKg, 2);
  const kwhUsed = (avgPowerWatts / 1000) * safeHours;
  const electricityCostUsd = roundTo(kwhUsed * Math.max(0, electricityRatePerKwh), 2);
  const totalCostUsd = roundTo(filamentCostUsd + electricityCostUsd, 2);

  return {
    filamentCostUsd,
    electricityCostUsd,
    totalCostUsd,
  };
}

export function deductSpoolWeight(
  spools: readonly FilamentSpool[],
  spoolId: string,
  usedGrams: number,
): readonly FilamentSpool[] {
  const safeUsed = Math.max(0, usedGrams);
  return spools.map((spool) => {
    if (spool.id !== spoolId) return spool;
    return {
      ...spool,
      remainingGrams: roundTo(Math.max(0, spool.remainingGrams - safeUsed), 1),
    };
  });
}

export function isSpoolLow(spool: FilamentSpool): boolean {
  if (spool.remainingGrams <= LOW_SPOOL_THRESHOLD_GRAMS) return true;
  if (spool.initialGrams > 0 && spool.remainingGrams / spool.initialGrams < 0.18) return true;
  return false;
}

export interface SpoolInventorySummary {
  readonly spoolCount: number;
  readonly totalRemainingGrams: number;
  readonly totalCapacityGrams: number;
  readonly totalValueUsd: number;
  readonly lowSpoolCount: number;
}

export function summarizeSpools(spools: readonly FilamentSpool[]): SpoolInventorySummary {
  let totalRemainingGrams = 0;
  let totalCapacityGrams = 0;
  let totalValueUsd = 0;
  let lowSpoolCount = 0;

  for (const spool of spools) {
    totalRemainingGrams += Math.max(0, spool.remainingGrams);
    totalCapacityGrams += Math.max(0, spool.initialGrams);
    totalValueUsd += (Math.max(0, spool.remainingGrams) / 1000) * Math.max(0, spool.costPerKg);
    if (isSpoolLow(spool)) {
      lowSpoolCount += 1;
    }
  }

  return {
    spoolCount: spools.length,
    totalRemainingGrams: roundTo(totalRemainingGrams, 1),
    totalCapacityGrams: roundTo(totalCapacityGrams, 1),
    totalValueUsd: roundTo(totalValueUsd, 2),
    lowSpoolCount,
  };
}

export interface PrintHistorySummary {
  readonly totalPrints: number;
  readonly successCount: number;
  readonly failedCount: number;
  readonly canceledCount: number;
  readonly successRatePct: number;
  readonly totalFilamentGrams: number;
  readonly totalCostUsd: number;
  readonly totalPrintHours: number;
}

export function summarizePrintHistory(
  history: readonly PrintHistoryEntry[],
): PrintHistorySummary {
  let successCount = 0;
  let failedCount = 0;
  let canceledCount = 0;
  let totalFilamentGrams = 0;
  let totalCostUsd = 0;
  let totalSeconds = 0;

  for (const entry of history) {
    if (entry.status === 'success') successCount += 1;
    else if (entry.status === 'failed') failedCount += 1;
    else canceledCount += 1;

    totalFilamentGrams += Math.max(0, entry.filamentGrams);
    totalCostUsd += Math.max(0, entry.estimatedCost);
    totalSeconds += Math.max(0, entry.durationSeconds);
  }

  const totalPrints = history.length;
  const successRatePct = totalPrints > 0 ? Math.round((successCount / totalPrints) * 100) : 100;

  return {
    totalPrints,
    successCount,
    failedCount,
    canceledCount,
    successRatePct,
    totalFilamentGrams: roundTo(totalFilamentGrams, 1),
    totalCostUsd: roundTo(totalCostUsd, 2),
    totalPrintHours: roundTo(totalSeconds / 3600, 1),
  };
}
