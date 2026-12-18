import { clamp, normalizeMaterial, roundTo } from './gcode';
import type {
  FilamentSpool,
  MaterialType,
  OctoWorkspace,
  PrintHistoryEntry,
  PrintOutcomeStatus,
  TuningProfile,
} from './types';

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (csvText[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

export function exportWorkspaceJson(workspace: OctoWorkspace): string {
  return JSON.stringify(
    {
      schema: 'octoprint-nimi-workspace-v1',
      exportedAt: new Date().toISOString(),
      workspace: {
        ...workspace,
        // Keep export compact by excluding raw multi-megabyte uploaded G-code if huge, while keeping small custom jobs
        uploadedJobs: workspace.uploadedJobs.slice(0, 6),
      },
    },
    null,
    2,
  );
}

export interface WorkspaceImportResult {
  readonly ok: true;
  readonly workspace: OctoWorkspace;
  readonly counts: {
    readonly spools: number;
    readonly history: number;
    readonly profiles: number;
  };
}

export interface WorkspaceImportError {
  readonly ok: false;
  readonly message: string;
}

export function importWorkspaceJson(
  jsonText: string,
  fallback: OctoWorkspace,
): WorkspaceImportResult | WorkspaceImportError {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch {
    return { ok: false, message: 'Invalid JSON syntax — could not parse workspace archive.' };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Expected a JSON object containing OctoPrint workspace data.' };
  }

  const envelope = raw as Record<string, unknown>;
  const candidate =
    envelope.workspace && typeof envelope.workspace === 'object' && !Array.isArray(envelope.workspace)
      ? (envelope.workspace as Record<string, unknown>)
      : envelope;

  const rawSpools = Array.isArray(candidate.spools) ? candidate.spools : null;
  const rawHistory = Array.isArray(candidate.history) ? candidate.history : null;
  const rawProfiles = Array.isArray(candidate.profiles) ? candidate.profiles : null;

  if (!rawSpools && !rawHistory && !rawProfiles) {
    return {
      ok: false,
      message: 'JSON file does not contain spools, history, or tuning profiles.',
    };
  }

  const spools: FilamentSpool[] = rawSpools
    ? rawSpools
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item, idx) => ({
          id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `spool-imp-${idx + 1}`,
          brand: typeof item.brand === 'string' ? item.brand.trim() : 'Workshop',
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `Imported Spool ${idx + 1}`,
          material: normalizeMaterial(typeof item.material === 'string' ? item.material : 'PLA'),
          colorHex:
            typeof item.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.colorHex)
              ? item.colorHex
              : '#13c181',
          initialGrams: Math.max(100, Number(item.initialGrams) || 1000),
          remainingGrams: roundTo(Math.max(0, Number(item.remainingGrams) || 0), 1),
          costPerKg: roundTo(Math.max(0, Number(item.costPerKg) || 24), 2),
          densityGcm3: roundTo(clamp(Number(item.densityGcm3) || 1.24, 0.8, 2.5), 2),
          diameterMm: roundTo(clamp(Number(item.diameterMm) || 1.75, 1.0, 3.0), 2),
          notes: typeof item.notes === 'string' ? item.notes : '',
        }))
    : [...fallback.spools];

  const history: PrintHistoryEntry[] = rawHistory
    ? rawHistory
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item, idx) => {
          const statusRaw = typeof item.status === 'string' ? item.status.toLowerCase() : 'success';
          const status: PrintOutcomeStatus =
            statusRaw === 'failed' || statusRaw === 'canceled' ? statusRaw : 'success';
          return {
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `hist-imp-${idx + 1}`,
            jobName:
              typeof item.jobName === 'string' && item.jobName.trim()
                ? item.jobName.trim()
                : `Imported Job ${idx + 1}`,
            filename: typeof item.filename === 'string' ? item.filename.trim() : 'imported.gcode',
            material: normalizeMaterial(typeof item.material === 'string' ? item.material : 'PLA'),
            spoolId: typeof item.spoolId === 'string' ? item.spoolId : spools[0]?.id ?? '',
            spoolName: typeof item.spoolName === 'string' ? item.spoolName : 'Imported Spool',
            status,
            startedAt:
              typeof item.startedAt === 'string' && item.startedAt.trim()
                ? item.startedAt
                : new Date().toISOString(),
            durationSeconds: Math.max(0, Math.round(Number(item.durationSeconds) || 0)),
            filamentGrams: roundTo(Math.max(0, Number(item.filamentGrams) || 0), 1),
            estimatedCost: roundTo(Math.max(0, Number(item.estimatedCost) || 0), 2),
            layersCompleted: Math.max(0, Math.round(Number(item.layersCompleted) || 0)),
            totalLayers: Math.max(1, Math.round(Number(item.totalLayers) || 1)),
            notes: typeof item.notes === 'string' ? item.notes : '',
          };
        })
    : [...fallback.history];

  const profiles: TuningProfile[] = rawProfiles
    ? rawProfiles
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item, idx) => {
          const srcRaw = typeof item.source === 'string' ? item.source : 'custom';
          const source: TuningProfile['source'] =
            srcRaw === 'preset' || srcRaw === 'ai' ? srcRaw : 'custom';
          return {
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `prof-imp-${idx + 1}`,
            name:
              typeof item.name === 'string' && item.name.trim()
                ? item.name.trim()
                : `Profile ${idx + 1}`,
            material: normalizeMaterial(typeof item.material === 'string' ? item.material : 'PLA'),
            nozzleTempC: Math.round(clamp(Number(item.nozzleTempC) || 205, 0, 300)),
            bedTempC: Math.round(clamp(Number(item.bedTempC) || 60, 0, 120)),
            fanPercent: Math.round(clamp(Number(item.fanPercent) || 80, 0, 100)),
            speedPercent: Math.round(clamp(Number(item.speedPercent) || 100, 30, 200)),
            retractionMm: roundTo(clamp(Number(item.retractionMm) || 0.8, 0, 10), 1),
            notes: typeof item.notes === 'string' ? item.notes : '',
            source,
            createdAt:
              typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
          };
        })
    : [...fallback.profiles];

  const nextWorkspace: OctoWorkspace = {
    ...fallback,
    spools: spools.length > 0 ? spools : fallback.spools,
    history,
    profiles: profiles.length > 0 ? profiles : fallback.profiles,
    printer: {
      ...fallback.printer,
      activeSpoolId: spools[0]?.id ?? fallback.printer.activeSpoolId,
    },
  };

  return {
    ok: true,
    workspace: nextWorkspace,
    counts: {
      spools: nextWorkspace.spools.length,
      history: nextWorkspace.history.length,
      profiles: nextWorkspace.profiles.length,
    },
  };
}

export function exportHistoryCsv(history: readonly PrintHistoryEntry[]): string {
  const header = [
    'id',
    'jobName',
    'filename',
    'material',
    'spoolName',
    'status',
    'startedAt',
    'durationSeconds',
    'filamentGrams',
    'estimatedCost',
    'layersCompleted',
    'totalLayers',
    'notes',
  ];
  const lines = [header.join(',')];
  for (const row of history) {
    lines.push(
      [
        row.id,
        row.jobName,
        row.filename,
        row.material,
        row.spoolName,
        row.status,
        row.startedAt,
        row.durationSeconds,
        row.filamentGrams,
        row.estimatedCost,
        row.layersCompleted,
        row.totalLayers,
        row.notes,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}

export function importHistoryCsv(csvText: string): readonly PrintHistoryEntry[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const header = rows[0]!.map((col) => col.trim().toLowerCase());
  const colIndex = (name: string): number => header.indexOf(name.toLowerCase());

  const results: PrintHistoryEntry[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i]!;
    const get = (name: string): string => {
      const idx = colIndex(name);
      return idx >= 0 && idx < cells.length ? cells[idx]!.trim() : '';
    };
    const jobName = get('jobname');
    if (!jobName) continue;
    const statusRaw = get('status').toLowerCase();
    const status: PrintOutcomeStatus =
      statusRaw === 'failed' || statusRaw === 'canceled' ? statusRaw : 'success';
    const material: MaterialType = normalizeMaterial(get('material'), 'PLA');

    results.push({
      id: get('id') || `hist-csv-${Date.now()}-${i}`,
      jobName,
      filename: get('filename') || `${jobName.toLowerCase().replace(/\s+/g, '_')}.gcode`,
      material,
      spoolId: '',
      spoolName: get('spoolname') || `${material} Spool`,
      status,
      startedAt: get('startedat') || new Date().toISOString(),
      durationSeconds: Math.max(0, Math.round(Number.parseFloat(get('durationseconds')) || 0)),
      filamentGrams: roundTo(Math.max(0, Number.parseFloat(get('filamentgrams')) || 0), 1),
      estimatedCost: roundTo(Math.max(0, Number.parseFloat(get('estimatedcost')) || 0), 2),
      layersCompleted: Math.max(0, Math.round(Number.parseFloat(get('layerscompleted')) || 0)),
      totalLayers: Math.max(1, Math.round(Number.parseFloat(get('totallayers')) || 1)),
      notes: get('notes'),
    });
  }
  return results;
}

export function exportSpoolsCsv(spools: readonly FilamentSpool[]): string {
  const header = [
    'id',
    'brand',
    'name',
    'material',
    'colorHex',
    'initialGrams',
    'remainingGrams',
    'costPerKg',
    'densityGcm3',
    'diameterMm',
    'notes',
  ];
  const lines = [header.join(',')];
  for (const s of spools) {
    lines.push(
      [
        s.id,
        s.brand,
        s.name,
        s.material,
        s.colorHex,
        s.initialGrams,
        s.remainingGrams,
        s.costPerKg,
        s.densityGcm3,
        s.diameterMm,
        s.notes,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}
