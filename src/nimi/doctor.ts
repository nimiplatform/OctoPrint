import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk/app';
import { clamp, formatDuration, normalizeMaterial, roundTo } from '../core/gcode';
import type {
  AiDoctorReport,
  MaterialType,
  OctoWorkspace,
  ParsedGCode,
  PrintJobRecord,
} from '../core/types';

export const SAMPLE_DOCTOR_PROMPT =
  'PETG stringing and warped first-layer corners on Gridfinity bin — suggest nozzle/bed temps, cooling fan %, and retraction profile';

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const match of fencedMatches) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  candidates.push(trimmed);

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^0-9.-]/g, '');
    const parsed = Number.parseFloat(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeSeverity(raw: unknown): 'low' | 'medium' | 'high' {
  if (typeof raw !== 'string') return 'medium';
  const lower = raw.trim().toLowerCase();
  if (lower === 'low' || lower === 'minor') return 'low';
  if (lower === 'high' || lower === 'critical' || lower === 'severe') return 'high';
  return 'medium';
}

/**
 * Builds grounded prompt messages for the AI Print Defect & G-Code Doctor.
 */
export function buildPrintDoctorMessages(
  workspace: OctoWorkspace,
  activeJob: PrintJobRecord | null,
  parsedJob: ParsedGCode | null,
  userPrompt: string,
): readonly NimiLocalAppTextMessage[] {
  const activeSpool = workspace.spools.find((s) => s.id === workspace.printer.activeSpoolId);
  const recentFailures = workspace.history
    .filter((h) => h.status === 'failed')
    .slice(0, 3)
    .map((h) => ({
      job: h.jobName,
      material: h.material,
      layersCompleted: `${h.layersCompleted}/${h.totalLayers}`,
      notes: h.notes,
    }));

  const contextJson = {
    printer: {
      name: workspace.printer.printerName,
      firmware: workspace.printer.firmwareLabel,
      bedSizeMm: `${workspace.printer.bedWidthMm}x${workspace.printer.bedDepthMm}x${workspace.printer.bedHeightMm}`,
      nozzleActualC: workspace.printer.nozzleActualC,
      nozzleTargetC: workspace.printer.nozzleTargetC,
      bedActualC: workspace.printer.bedActualC,
      bedTargetC: workspace.printer.bedTargetC,
      fanPercent: workspace.printer.fanPercent,
      speedPercent: workspace.printer.speedPercent,
      flowPercent: workspace.printer.flowPercent,
    },
    activeSpool: activeSpool
      ? {
          brand: activeSpool.brand,
          name: activeSpool.name,
          material: activeSpool.material,
          remainingGrams: activeSpool.remainingGrams,
        }
      : null,
    activeJob:
      activeJob && parsedJob
        ? {
            name: activeJob.name,
            filename: activeJob.filename,
            material: parsedJob.material,
            layers: parsedJob.layerCount,
            dimensionsMm: `${parsedJob.boundingBox.widthMm}x${parsedJob.boundingBox.depthMm}x${parsedJob.boundingBox.heightMm}`,
            filamentGrams: parsedJob.filamentWeightGrams,
            estimatedDuration: formatDuration(parsedJob.estimatedSeconds),
            gcodeNozzleC: parsedJob.maxNozzleTempC,
            gcodeBedC: parsedJob.maxBedTempC,
            gcodeFanPct: parsedJob.maxFanPercent,
          }
        : null,
    recentFailures,
  };

  const systemPrompt = [
    'You are the OctoPrint AI Print Defect & G-Code Tuning Doctor.',
    'Diagnose FDM 3D printing issues (stringing, warping, bed adhesion, layer shift, ghosting, under-extrusion, overheating) grounded in the printer state, active G-code geometry, and filament material.',
    'Respond with a concise plain-language takeaway followed by a ```json``` fenced block matching this exact schema:',
    '{',
    '  "diagnosis": "Clear 2-sentence root cause analysis grounded in the thermal and material parameters.",',
    '  "severity": "low" | "medium" | "high",',
    '  "recommendedProfile": {',
    '    "name": "PETG Anti-String & Warp Fix",',
    '    "material": "PLA" | "PETG" | "ABS" | "TPU",',
    '    "nozzleTempC": 232,',
    '    "bedTempC": 85,',
    '    "fanPercent": 30,',
    '    "speedPercent": 85,',
    '    "retractionMm": 1.2,',
    '    "notes": "Lower hotend 8°C to reduce oozing and raise bed to 85°C with 0% first-layer fan for Gridfinity corner grip."',
    '  },',
    '  "checklist": [',
    '    "Dry PETG spool for 4-6h at 65°C before printing",',
    '    "Degrease textured PEI build plate with 99% IPA and enable a 5 mm outer brim",',
    '    "Disable part cooling for layers 1-3, then ramp to 30%"',
    '  ]',
    '}',
    'Keep nozzleTempC within 170-290°C, bedTempC within 0-115°C, fanPercent within 0-100, speedPercent within 40-150, and retractionMm within 0.2-6.5.',
  ].join('\n');

  const promptText = userPrompt.trim() || SAMPLE_DOCTOR_PROMPT;

  return [
    { role: 'system', text: systemPrompt },
    {
      role: 'user',
      text: [
        `Print Symptom / Tuning Request: ${promptText}`,
        '',
        'Active OctoPrint Telemetry & G-Code Context JSON:',
        JSON.stringify(contextJson, null, 2),
      ].join('\n'),
    },
  ];
}

/**
 * Extracts and validates a structured AI Print Doctor report & recommended tuning profile.
 */
export function parsePrintDoctorReport(
  rawText: string,
  fallbackMaterial: MaterialType = 'PETG',
  generatedAt: string = new Date().toISOString(),
): AiDoctorReport | null {
  const obj = extractJsonObject(rawText);
  if (!obj) return null;

  const rawProfile = (obj.recommendedProfile ??
    obj.recommended_profile ??
    obj.profile) as Record<string, unknown> | undefined;

  if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
    return null;
  }

  const rawNozzle = parseFiniteNumber(
    rawProfile.nozzleTempC ?? rawProfile.nozzle_temp_c ?? rawProfile.nozzleTemp,
  );
  const rawBed = parseFiniteNumber(
    rawProfile.bedTempC ?? rawProfile.bed_temp_c ?? rawProfile.bedTemp,
  );

  if (rawNozzle === null && rawBed === null) {
    return null;
  }

  const material = normalizeMaterial(
    typeof rawProfile.material === 'string' ? rawProfile.material : undefined,
    fallbackMaterial,
  );
  const defaultNozzle = material === 'ABS' ? 250 : material === 'PETG' ? 235 : material === 'TPU' ? 220 : 205;
  const defaultBed = material === 'ABS' ? 100 : material === 'PETG' ? 85 : material === 'TPU' ? 50 : 60;

  const nozzleTempC = Math.round(clamp(rawNozzle ?? defaultNozzle, 170, 300));
  const bedTempC = Math.round(clamp(rawBed ?? defaultBed, 0, 120));
  const rawFan = parseFiniteNumber(
    rawProfile.fanPercent ?? rawProfile.fan_percent ?? rawProfile.fan,
  );
  const fanPercent = Math.round(clamp(rawFan ?? (material === 'PLA' ? 100 : 35), 0, 100));
  const rawSpeed = parseFiniteNumber(
    rawProfile.speedPercent ?? rawProfile.speed_percent ?? rawProfile.speed,
  );
  const speedPercent = Math.round(clamp(rawSpeed ?? 90, 30, 200));
  const rawRetraction = parseFiniteNumber(
    rawProfile.retractionMm ?? rawProfile.retraction_mm ?? rawProfile.retraction,
  );
  const retractionMm = roundTo(clamp(rawRetraction ?? 1.0, 0.2, 8.0), 1);

  const profileName =
    typeof rawProfile.name === 'string' && rawProfile.name.trim()
      ? rawProfile.name.trim()
      : `${material} AI Tuned (${nozzleTempC}/${bedTempC}°C)`;

  const profileNotes =
    typeof rawProfile.notes === 'string' && rawProfile.notes.trim()
      ? rawProfile.notes.trim()
      : `Tuned ${material} thermal & cooling targets (${nozzleTempC}°C nozzle, ${bedTempC}°C bed, ${fanPercent}% fan).`;

  const diagnosis =
    typeof obj.diagnosis === 'string' && obj.diagnosis.trim()
      ? obj.diagnosis.trim()
      : rawText.replace(/```[\s\S]*?```/g, '').trim().slice(0, 360) ||
        'Thermal and cooling adjustments recommended for cleaner extrusion and stronger bed adhesion.';

  const rawChecklist = Array.isArray(obj.checklist) ? obj.checklist : [];
  const checklist = rawChecklist
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, 6);

  return {
    diagnosis,
    severity: normalizeSeverity(obj.severity),
    recommendedProfile: {
      name: profileName,
      material,
      nozzleTempC,
      bedTempC,
      fanPercent,
      speedPercent,
      retractionMm,
      notes: profileNotes,
    },
    checklist,
    generatedAt,
    rawText,
  };
}
