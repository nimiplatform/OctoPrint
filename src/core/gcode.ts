import type {
  GCodeBoundingBox,
  GCodeLayer,
  GCodeSegment,
  MaterialType,
  ParsedGCode,
} from './types';

export const MATERIAL_DENSITIES: Readonly<Record<MaterialType, number>> = Object.freeze({
  PLA: 1.24,
  PETG: 1.27,
  ABS: 1.04,
  TPU: 1.21,
});

export const DEFAULT_FILAMENT_DIAMETER_MM = 1.75;

export function roundTo(value: number, decimals: number = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeMaterial(raw: string | undefined, fallback: MaterialType = 'PLA'): MaterialType {
  if (!raw) return fallback;
  const upper = raw.trim().toUpperCase();
  if (upper.includes('PETG')) return 'PETG';
  if (upper.includes('ABS') || upper.includes('ASA')) return 'ABS';
  if (upper.includes('TPU') || upper.includes('FLEX')) return 'TPU';
  if (upper.includes('PLA')) return 'PLA';
  return fallback;
}

export function computeFilamentWeightGrams(
  filamentLengthMm: number,
  material: MaterialType = 'PLA',
  diameterMm: number = DEFAULT_FILAMENT_DIAMETER_MM,
): number {
  if (filamentLengthMm <= 0 || diameterMm <= 0) return 0;
  const radiusMm = diameterMm / 2;
  const areaMm2 = Math.PI * radiusMm * radiusMm;
  const volumeCm3 = (areaMm2 * filamentLengthMm) / 1000;
  const density = MATERIAL_DENSITIES[material] ?? MATERIAL_DENSITIES.PLA;
  return roundTo(volumeCm3 * density, 2);
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

interface LayerBucket {
  z: number;
  segments: GCodeSegment[];
  extrudeDistanceMm: number;
  travelDistanceMm: number;
  filamentMm: number;
  lineStart: number;
  lineEnd: number;
  sampleLines: string[];
  hasExtrusion: boolean;
}

function parseGCodeParams(tokens: readonly string[]): Record<string, number> {
  const params: Record<string, number> = {};
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.length < 2) continue;
    const letter = token[0]!.toUpperCase();
    const num = Number.parseFloat(token.slice(1));
    if (Number.isFinite(num)) {
      params[letter] = num;
    }
  }
  return params;
}

function stripComments(rawLine: string): { code: string; comment: string } {
  const semiIdx = rawLine.indexOf(';');
  const withoutSemi = semiIdx === -1 ? rawLine : rawLine.slice(0, semiIdx);
  const semiComment = semiIdx === -1 ? '' : rawLine.slice(semiIdx + 1).trim();
  const code = withoutSemi.replace(/\([^)]*\)/g, '').trim();
  return { code, comment: semiComment };
}

export interface ParseGCodeOptions {
  readonly material?: MaterialType;
  readonly filamentDiameterMm?: number;
}

/**
 * Parses real Marlin/Klipper `.gcode` text into structured layers, exact Z heights,
 * bounding box, extrusion length & gram weight, travel vs extrusion distance, and
 * estimated print duration.
 */
export function parseGCode(source: string, options: ParseGCodeOptions = {}): ParsedGCode {
  const rawLines = source.split(/\r?\n/);

  let material: MaterialType = options.material ?? 'PLA';
  let filamentDiameterMm = options.filamentDiameterMm ?? DEFAULT_FILAMENT_DIAMETER_MM;
  let materialExplicit = options.material !== undefined;

  let absXYZ = true;
  let absE = true;

  let curX = 0;
  let curY = 0;
  let curZ = 0;
  let curE = 0;
  let feedRate = 1800; // mm/min

  // Retraction-neutral filament accounting per E-origin segment
  let committedFilamentMm = 0;
  let currentPeakE = 0;
  let currentNetE = 0;

  let totalExtrudeDistanceMm = 0;
  let totalTravelDistanceMm = 0;
  let estimatedSeconds = 0;
  let totalMoves = 0;

  let maxNozzleTempC = 0;
  let maxBedTempC = 0;
  let maxFanPercent = 0;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const buckets = new Map<number, LayerBucket>();

  const getBucket = (zVal: number, lineNum: number): LayerBucket => {
    const zKey = Math.round(zVal * 100) / 100;
    let bucket = buckets.get(zKey);
    if (!bucket) {
      bucket = {
        z: zKey,
        segments: [],
        extrudeDistanceMm: 0,
        travelDistanceMm: 0,
        filamentMm: 0,
        lineStart: lineNum,
        lineEnd: lineNum,
        sampleLines: [],
        hasExtrusion: false,
      };
      buckets.set(zKey, bucket);
    }
    bucket.lineEnd = lineNum;
    return bucket;
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = rawLines[i]!;
    const { code, comment } = stripComments(rawLine);

    if (comment) {
      if (!materialExplicit) {
        const matMatch = /\b(?:material|filament_type)\s*[:=]\s*([a-z0-9_-]+)/i.exec(comment);
        if (matMatch?.[1]) {
          material = normalizeMaterial(matMatch[1], material);
          materialExplicit = true;
        }
      }
      const diamMatch = /\bfilament_diameter\s*[:=]\s*([0-9.]+)/i.exec(comment);
      if (diamMatch?.[1]) {
        const parsedDiam = Number.parseFloat(diamMatch[1]);
        if (Number.isFinite(parsedDiam) && parsedDiam >= 1.0 && parsedDiam <= 3.5) {
          filamentDiameterMm = parsedDiam;
        }
      }
    }

    if (!code) continue;
    const tokens = code.split(/\s+/);
    const cmd = tokens[0]!.toUpperCase();

    if (cmd === 'G90') {
      absXYZ = true;
      continue;
    }
    if (cmd === 'G91') {
      absXYZ = false;
      continue;
    }
    if (cmd === 'M82') {
      absE = true;
      continue;
    }
    if (cmd === 'M83') {
      absE = false;
      continue;
    }
    if (cmd === 'G28') {
      const upperRest = tokens.slice(1).join(' ').toUpperCase();
      const hasX = upperRest.includes('X');
      const hasY = upperRest.includes('Y');
      const hasZ = upperRest.includes('Z');
      if (!hasX && !hasY && !hasZ) {
        curX = 0;
        curY = 0;
        curZ = 0;
      } else {
        if (hasX) curX = 0;
        if (hasY) curY = 0;
        if (hasZ) curZ = 0;
      }
      estimatedSeconds += 6;
      continue;
    }
    if (cmd === 'G92') {
      const params = parseGCodeParams(tokens);
      if (params.X !== undefined) curX = params.X;
      if (params.Y !== undefined) curY = params.Y;
      if (params.Z !== undefined) curZ = params.Z;
      if (params.E !== undefined) {
        committedFilamentMm += Math.max(0, currentPeakE);
        currentPeakE = 0;
        currentNetE = 0;
        curE = params.E;
      }
      continue;
    }
    if (cmd === 'M104' || cmd === 'M109') {
      const params = parseGCodeParams(tokens);
      const target = params.S ?? params.R;
      if (target !== undefined && target > 0) {
        maxNozzleTempC = Math.max(maxNozzleTempC, Math.round(target));
        if (cmd === 'M109') estimatedSeconds += 35;
      }
      continue;
    }
    if (cmd === 'M140' || cmd === 'M190') {
      const params = parseGCodeParams(tokens);
      const target = params.S ?? params.R;
      if (target !== undefined && target > 0) {
        maxBedTempC = Math.max(maxBedTempC, Math.round(target));
        if (cmd === 'M190') estimatedSeconds += 45;
      }
      continue;
    }
    if (cmd === 'M106') {
      const params = parseGCodeParams(tokens);
      const pwm = params.S !== undefined ? clamp(params.S, 0, 255) : 255;
      const pct = Math.round((pwm / 255) * 100);
      maxFanPercent = Math.max(maxFanPercent, pct);
      continue;
    }
    if (cmd === 'M107') {
      continue;
    }

    if (cmd === 'G0' || cmd === 'G1') {
      const params = parseGCodeParams(tokens);
      if (params.F !== undefined && params.F > 0) {
        feedRate = params.F;
      }

      const nextX =
        params.X !== undefined ? (absXYZ ? params.X : curX + params.X) : curX;
      const nextY =
        params.Y !== undefined ? (absXYZ ? params.Y : curY + params.Y) : curY;
      const nextZ =
        params.Z !== undefined ? (absXYZ ? params.Z : curZ + params.Z) : curZ;

      let deltaE = 0;
      let nextE = curE;
      if (params.E !== undefined) {
        if (absE) {
          deltaE = params.E - curE;
          nextE = params.E;
        } else {
          deltaE = params.E;
          nextE = curE + params.E;
        }
      }

      if (deltaE !== 0) {
        currentNetE += deltaE;
        if (currentNetE > currentPeakE) {
          currentPeakE = currentNetE;
        }
      }

      const dx = nextX - curX;
      const dy = nextY - curY;
      const dz = nextZ - curZ;
      const moveDist = Math.hypot(dx, dy, dz);
      const xyDist = Math.hypot(dx, dy);

      const effectiveFeed = feedRate > 0 ? feedRate : cmd === 'G0' ? 6000 : 1800;
      if (moveDist > 1e-6) {
        // Account for acceleration/junction-deviation overhead (~1.12x)
        estimatedSeconds += (moveDist / (effectiveFeed / 60)) * 1.12;
        totalMoves += 1;
      } else if (Math.abs(deltaE) > 1e-6) {
        // Pure retraction / de-retraction move
        estimatedSeconds += Math.abs(deltaE) / Math.max(10, effectiveFeed / 60);
      }

      const isExtrude = deltaE > 1e-6 && xyDist > 1e-6;
      const isTravel = !isExtrude && xyDist > 1e-6;

      if (isExtrude || isTravel) {
        const bucket = getBucket(nextZ, lineNum);
        const segment: GCodeSegment = {
          kind: isExtrude ? 'extrude' : 'travel',
          x1: roundTo(curX, 3),
          y1: roundTo(curY, 3),
          z1: roundTo(curZ, 3),
          x2: roundTo(nextX, 3),
          y2: roundTo(nextY, 3),
          z2: roundTo(nextZ, 3),
          filamentMm: isExtrude ? roundTo(deltaE, 4) : 0,
          feedMmMin: Math.round(effectiveFeed),
        };
        bucket.segments.push(segment);

        if (bucket.sampleLines.length < 18) {
          bucket.sampleLines.push(rawLine.trim());
        }

        if (isExtrude) {
          bucket.hasExtrusion = true;
          bucket.extrudeDistanceMm += moveDist;
          bucket.filamentMm += deltaE;
          totalExtrudeDistanceMm += moveDist;

          minX = Math.min(minX, curX, nextX);
          maxX = Math.max(maxX, curX, nextX);
          minY = Math.min(minY, curY, nextY);
          maxY = Math.max(maxY, curY, nextY);
          minZ = Math.min(minZ, nextZ);
          maxZ = Math.max(maxZ, nextZ);
        } else {
          bucket.travelDistanceMm += moveDist;
          totalTravelDistanceMm += moveDist;
        }
      }

      curX = nextX;
      curY = nextY;
      curZ = nextZ;
      curE = nextE;
    }
  }

  const totalFilamentLengthMm = roundTo(committedFilamentMm + Math.max(0, currentPeakE), 2);

  if (!materialExplicit && maxNozzleTempC > 0) {
    if (maxNozzleTempC >= 250 && maxBedTempC >= 90) {
      material = 'ABS';
    } else if (maxNozzleTempC >= 230 && maxBedTempC >= 70) {
      material = 'PETG';
    } else {
      material = 'PLA';
    }
  }

  const extrusionBuckets = [...buckets.values()]
    .filter((b) => b.hasExtrusion)
    .sort((a, b) => a.z - b.z);

  const selectedBuckets =
    extrusionBuckets.length > 0
      ? extrusionBuckets
      : [...buckets.values()].sort((a, b) => a.z - b.z);

  const layers: GCodeLayer[] = selectedBuckets.map((bucket, idx) => ({
    index: idx + 1,
    z: bucket.z,
    segments: bucket.segments,
    extrudeDistanceMm: roundTo(bucket.extrudeDistanceMm, 2),
    travelDistanceMm: roundTo(bucket.travelDistanceMm, 2),
    filamentMm: roundTo(bucket.filamentMm, 2),
    lineStart: bucket.lineStart,
    lineEnd: bucket.lineEnd,
    sampleLines: bucket.sampleLines,
  }));

  const hasBounds = Number.isFinite(minX) && Number.isFinite(maxX);
  const boundingBox: GCodeBoundingBox = hasBounds
    ? {
        minX: roundTo(minX, 2),
        maxX: roundTo(maxX, 2),
        minY: roundTo(minY, 2),
        maxY: roundTo(maxY, 2),
        minZ: roundTo(Math.max(0, minZ), 2),
        maxZ: roundTo(Math.max(0, maxZ), 2),
        widthMm: roundTo(maxX - minX, 2),
        depthMm: roundTo(maxY - minY, 2),
        heightMm: roundTo(maxZ, 2),
      }
    : {
        minX: 0,
        maxX: 0,
        minY: 0,
        maxY: 0,
        minZ: 0,
        maxZ: 0,
        widthMm: 0,
        depthMm: 0,
        heightMm: 0,
      };

  const filamentWeightGrams = computeFilamentWeightGrams(
    totalFilamentLengthMm,
    material,
    filamentDiameterMm,
  );

  return {
    layers,
    layerCount: layers.length,
    boundingBox,
    filamentLengthMm: totalFilamentLengthMm,
    filamentWeightGrams,
    extrudeDistanceMm: roundTo(totalExtrudeDistanceMm, 2),
    travelDistanceMm: roundTo(totalTravelDistanceMm, 2),
    estimatedSeconds: Math.round(estimatedSeconds),
    maxNozzleTempC,
    maxBedTempC,
    maxFanPercent,
    totalLines: rawLines.length,
    totalMoves,
    material,
    filamentDiameterMm,
  };
}
