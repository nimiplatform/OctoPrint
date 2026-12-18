import { clamp, roundTo } from './gcode';
import type { ParsedGCode, PrinterState, ThermalPoint } from './types';

export const AMBIENT_TEMP_C = 23.5;
export const MAX_THERMAL_POINTS = 40;

export interface PrinterTickOutcome {
  readonly nextPrinter: PrinterState;
  readonly nextThermalPoint: ThermalPoint;
  readonly completedJob: boolean;
}

function approachTemp(
  actual: number,
  target: number,
  heatRatePerSec: number,
  coolRatePerSec: number,
  deltaSec: number,
  rippleSeed: number,
): number {
  const effectiveTarget = target > 0 ? target : AMBIENT_TEMP_C;
  const diff = effectiveTarget - actual;
  if (Math.abs(diff) <= 0.4) {
    const ripple = target > 0 ? Math.sin(rippleSeed) * 0.25 : 0;
    return roundTo(effectiveTarget + ripple, 1);
  }
  const maxStep = (diff > 0 ? heatRatePerSec : coolRatePerSec) * deltaSec;
  const step = Math.sign(diff) * Math.min(Math.abs(diff), maxStep);
  return roundTo(clamp(actual + step, AMBIENT_TEMP_C, 310), 1);
}

export function formatClockLabel(date: Date = new Date()): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

/**
 * Advances printer thermal curves and active print progress by one simulation tick.
 */
export function stepPrinterSimulation(
  printer: PrinterState,
  parsedJob: ParsedGCode | null,
  deltaSec: number = 1,
  tickCount: number = 0,
  now: Date = new Date(),
): PrinterTickOutcome {
  const nozzleActualC = approachTemp(
    printer.nozzleActualC,
    printer.nozzleTargetC,
    4.2,
    1.8,
    deltaSec,
    tickCount * 0.9,
  );
  const bedActualC = approachTemp(
    printer.bedActualC,
    printer.bedTargetC,
    1.6,
    0.7,
    deltaSec,
    tickCount * 0.55 + 1.1,
  );

  let nextStatus = printer.status;
  let progressPercent = printer.progressPercent;
  let currentLayer = printer.currentLayer;
  let elapsedSeconds = printer.elapsedSeconds;
  let posX = printer.posX;
  let posY = printer.posY;
  let posZ = printer.posZ;
  let posE = printer.posE;
  let totalPrintHours = printer.totalPrintHours;
  let completedJob = false;

  if (printer.status === 'printing' && parsedJob && parsedJob.layerCount > 0) {
    // Accelerate simulation cleanly (1 tick = ~2.4% scaled by speed override) so users can observe live printing
    const speedFactor = clamp(printer.speedPercent / 100, 0.3, 2.0);
    const deltaPct = 2.2 * speedFactor * deltaSec;
    const nextPct = Math.min(100, roundTo(progressPercent + deltaPct, 1));
    const estTotal = Math.max(60, parsedJob.estimatedSeconds);

    progressPercent = nextPct;
    elapsedSeconds = Math.round((nextPct / 100) * estTotal);
    const layerIdx = Math.min(
      parsedJob.layerCount,
      Math.max(1, Math.ceil((nextPct / 100) * parsedJob.layerCount)),
    );
    currentLayer = layerIdx;
    const layer = parsedJob.layers[layerIdx - 1];
    if (layer && layer.segments.length > 0) {
      const seg = layer.segments[layer.segments.length - 1]!;
      posX = roundTo(seg.x2, 2);
      posY = roundTo(seg.y2, 2);
      posZ = roundTo(layer.z, 2);
    }
    posE = roundTo((nextPct / 100) * parsedJob.filamentLengthMm * (printer.flowPercent / 100), 2);

    if (nextPct >= 100) {
      completedJob = true;
      nextStatus = 'operational';
      totalPrintHours = roundTo(totalPrintHours + estTotal / 3600, 2);
    }
  }

  const nextPrinter: PrinterState = {
    ...printer,
    status: nextStatus,
    nozzleActualC,
    bedActualC,
    progressPercent,
    currentLayer,
    elapsedSeconds,
    posX,
    posY,
    posZ,
    posE,
    totalPrintHours,
  };

  const nextThermalPoint: ThermalPoint = {
    label: formatClockLabel(now),
    nozzleActual: nozzleActualC,
    nozzleTarget: printer.nozzleTargetC,
    bedActual: bedActualC,
    bedTarget: printer.bedTargetC,
  };

  return {
    nextPrinter,
    nextThermalPoint,
    completedJob,
  };
}
