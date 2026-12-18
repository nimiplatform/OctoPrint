import {
  getNimiShell,
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiAppIntegrationProvider,
  NimiIntegrationProviderOperation,
} from '@nimiplatform/sdk/app';
import { formatDuration, parseGCode } from '../core/gcode';
import { getPreloadedPrintJobs } from '../core/sampleGcode';
import { summarizeSpools } from '../core/spools';
import { loadOctoWorkspace } from '../core/storage';
import type { MaterialType, OctoWorkspace, PrinterStatus } from '../core/types';
import { guardNimiIntegrationRuntime } from './runtime';

export const OCTOPRINT_JOBS_INTEGRATION_ID = 'io.github.nimiplatform.octoprint.jobs.v1';
export const OCTOPRINT_JOBS_DISPLAY_NAME = 'OctoPrint · 3D Print Jobs & Telemetry';
export const OCTOPRINT_LIST_JOBS_OP = 'jobs.list';
export const OCTOPRINT_GET_TELEMETRY_OP = 'jobs.get_telemetry';

export interface ListJobsInput {
  readonly material?: MaterialType;
  readonly limit?: number;
}

export interface ListJobsOutput {
  readonly asOf: string;
  readonly printerName: string;
  readonly activeJobId: string;
  readonly totalJobs: number;
  readonly returnedCount: number;
  readonly jobs: readonly {
    readonly id: string;
    readonly name: string;
    readonly filename: string;
    readonly material: MaterialType;
    readonly source: 'preloaded' | 'uploaded';
    readonly layerCount: number;
    readonly filamentGrams: number;
    readonly estimatedSeconds: number;
    readonly estimatedLabel: string;
    readonly dimensionsMm: {
      readonly width: number;
      readonly depth: number;
      readonly height: number;
    };
  }[];
}

export interface GetTelemetryOutput {
  readonly asOf: string;
  readonly printerName: string;
  readonly firmwareLabel: string;
  readonly status: PrinterStatus;
  readonly activeJobId: string;
  readonly activeJobName: string | null;
  readonly nozzleActualC: number;
  readonly nozzleTargetC: number;
  readonly bedActualC: number;
  readonly bedTargetC: number;
  readonly fanPercent: number;
  readonly speedPercent: number;
  readonly flowPercent: number;
  readonly currentLayer: number;
  readonly progressPercent: number;
  readonly elapsedSeconds: number;
  readonly positionMm: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly activeSpool: {
    readonly id: string;
    readonly name: string;
    readonly material: MaterialType;
    readonly remainingGrams: number;
  } | null;
  readonly spoolSummary: {
    readonly spoolCount: number;
    readonly totalRemainingGrams: number;
    readonly lowSpoolCount: number;
  };
}

const LIST_JOBS_INPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    material: { type: 'string', enum: ['PLA', 'PETG', 'ABS', 'TPU'] },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  },
});

const LIST_JOBS_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    asOf: { type: 'string' },
    printerName: { type: 'string' },
    activeJobId: { type: 'string' },
    totalJobs: { type: 'integer' },
    returnedCount: { type: 'integer' },
    jobs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          filename: { type: 'string' },
          material: { type: 'string', enum: ['PLA', 'PETG', 'ABS', 'TPU'] },
          source: { type: 'string', enum: ['preloaded', 'uploaded'] },
          layerCount: { type: 'integer' },
          filamentGrams: { type: 'number' },
          estimatedSeconds: { type: 'integer' },
          estimatedLabel: { type: 'string' },
          dimensionsMm: {
            type: 'object',
            properties: {
              width: { type: 'number' },
              depth: { type: 'number' },
              height: { type: 'number' },
            },
            required: ['width', 'depth', 'height'],
          },
        },
        required: [
          'id',
          'name',
          'filename',
          'material',
          'source',
          'layerCount',
          'filamentGrams',
          'estimatedSeconds',
          'estimatedLabel',
          'dimensionsMm',
        ],
      },
    },
  },
  required: ['asOf', 'printerName', 'activeJobId', 'totalJobs', 'returnedCount', 'jobs'],
});

const GET_TELEMETRY_INPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {},
});

const GET_TELEMETRY_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    asOf: { type: 'string' },
    printerName: { type: 'string' },
    firmwareLabel: { type: 'string' },
    status: { type: 'string', enum: ['operational', 'printing', 'paused'] },
    activeJobId: { type: 'string' },
    activeJobName: { type: ['string', 'null'] },
    nozzleActualC: { type: 'number' },
    nozzleTargetC: { type: 'number' },
    bedActualC: { type: 'number' },
    bedTargetC: { type: 'number' },
    fanPercent: { type: 'integer' },
    speedPercent: { type: 'integer' },
    flowPercent: { type: 'integer' },
    currentLayer: { type: 'integer' },
    progressPercent: { type: 'number' },
    elapsedSeconds: { type: 'integer' },
    positionMm: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        z: { type: 'number' },
      },
      required: ['x', 'y', 'z'],
    },
    activeSpool: {
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        material: { type: 'string', enum: ['PLA', 'PETG', 'ABS', 'TPU'] },
        remainingGrams: { type: 'number' },
      },
    },
    spoolSummary: {
      type: 'object',
      properties: {
        spoolCount: { type: 'integer' },
        totalRemainingGrams: { type: 'number' },
        lowSpoolCount: { type: 'integer' },
      },
      required: ['spoolCount', 'totalRemainingGrams', 'lowSpoolCount'],
    },
  },
  required: [
    'asOf',
    'printerName',
    'firmwareLabel',
    'status',
    'activeJobId',
    'activeJobName',
    'nozzleActualC',
    'nozzleTargetC',
    'bedActualC',
    'bedTargetC',
    'fanPercent',
    'speedPercent',
    'flowPercent',
    'currentLayer',
    'progressPercent',
    'elapsedSeconds',
    'positionMm',
    'activeSpool',
    'spoolSummary',
  ],
});

export const OCTOPRINT_JOBS_OPERATIONS: readonly NimiIntegrationProviderOperation[] = Object.freeze([
  {
    name: OCTOPRINT_LIST_JOBS_OP,
    displayName: 'List OctoPrint G-Code print jobs',
    description:
      'Return queued and preloaded G-Code print jobs with parsed layer counts, bounding dimensions, filament weight, and estimated print time.',
    inputSchemaJson: LIST_JOBS_INPUT_SCHEMA,
    outputSchemaJson: LIST_JOBS_OUTPUT_SCHEMA,
    effect: 'read',
    supportsCancel: false,
    retryPolicy: 'none',
  },
  {
    name: OCTOPRINT_GET_TELEMETRY_OP,
    displayName: 'Get live OctoPrint thermal & job telemetry',
    description:
      'Return live nozzle and heated-bed temperatures, fan/speed/flow overrides, head coordinates, print progress, and active filament spool status.',
    inputSchemaJson: GET_TELEMETRY_INPUT_SCHEMA,
    outputSchemaJson: GET_TELEMETRY_OUTPUT_SCHEMA,
    effect: 'read',
    supportsCancel: false,
    retryPolicy: 'none',
  },
]);

const VALID_MATERIALS = new Set<MaterialType>(['PLA', 'PETG', 'ABS', 'TPU']);

export function selectOctoPrintJobs(
  workspace: OctoWorkspace,
  input: ListJobsInput = {},
  nowIso: string = new Date().toISOString(),
): ListJobsOutput {
  const limit = Math.min(50, Math.max(1, Math.round(input.limit ?? 20)));
  const allJobs = [...getPreloadedPrintJobs(), ...workspace.uploadedJobs];
  const filtered = allJobs.filter((job) => {
    if (input.material && job.material !== input.material) return false;
    return true;
  });
  const sliced = filtered.slice(0, limit);

  return {
    asOf: nowIso,
    printerName: workspace.printer.printerName,
    activeJobId: workspace.printer.activeJobId,
    totalJobs: filtered.length,
    returnedCount: sliced.length,
    jobs: sliced.map((job) => {
      const parsed = parseGCode(job.gcode, { material: job.material });
      return {
        id: job.id,
        name: job.name,
        filename: job.filename,
        material: job.material,
        source: job.source,
        layerCount: parsed.layerCount,
        filamentGrams: parsed.filamentWeightGrams,
        estimatedSeconds: parsed.estimatedSeconds,
        estimatedLabel: formatDuration(parsed.estimatedSeconds),
        dimensionsMm: {
          width: parsed.boundingBox.widthMm,
          depth: parsed.boundingBox.depthMm,
          height: parsed.boundingBox.heightMm,
        },
      };
    }),
  };
}

export function selectOctoPrintTelemetry(
  workspace: OctoWorkspace,
  nowIso: string = new Date().toISOString(),
): GetTelemetryOutput {
  const allJobs = [...getPreloadedPrintJobs(), ...workspace.uploadedJobs];
  const activeJob = allJobs.find((j) => j.id === workspace.printer.activeJobId) ?? null;
  const activeSpool = workspace.spools.find((s) => s.id === workspace.printer.activeSpoolId) ?? null;
  const spoolSummary = summarizeSpools(workspace.spools);

  return {
    asOf: nowIso,
    printerName: workspace.printer.printerName,
    firmwareLabel: workspace.printer.firmwareLabel,
    status: workspace.printer.status,
    activeJobId: workspace.printer.activeJobId,
    activeJobName: activeJob?.name ?? null,
    nozzleActualC: workspace.printer.nozzleActualC,
    nozzleTargetC: workspace.printer.nozzleTargetC,
    bedActualC: workspace.printer.bedActualC,
    bedTargetC: workspace.printer.bedTargetC,
    fanPercent: workspace.printer.fanPercent,
    speedPercent: workspace.printer.speedPercent,
    flowPercent: workspace.printer.flowPercent,
    currentLayer: workspace.printer.currentLayer,
    progressPercent: workspace.printer.progressPercent,
    elapsedSeconds: workspace.printer.elapsedSeconds,
    positionMm: {
      x: workspace.printer.posX,
      y: workspace.printer.posY,
      z: workspace.printer.posZ,
    },
    activeSpool: activeSpool
      ? {
          id: activeSpool.id,
          name: `${activeSpool.brand} ${activeSpool.name}`,
          material: activeSpool.material,
          remainingGrams: activeSpool.remainingGrams,
        }
      : null,
    spoolSummary: {
      spoolCount: spoolSummary.spoolCount,
      totalRemainingGrams: spoolSummary.totalRemainingGrams,
      lowSpoolCount: spoolSummary.lowSpoolCount,
    },
  };
}

export function dispatchOctoPrintJobsOperation(
  readWorkspace: () => OctoWorkspace,
  operation: string,
  inputJson: string,
  nowIso: string = new Date().toISOString(),
): unknown {
  let parsed: unknown = {};
  if (inputJson && inputJson.trim()) {
    try {
      parsed = JSON.parse(inputJson) as unknown;
    } catch {
      throw new Error('OCTOPRINT_INVALID_INPUT');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OCTOPRINT_INVALID_INPUT');
  }
  const obj = parsed as Record<string, unknown>;

  if (operation === OCTOPRINT_LIST_JOBS_OP) {
    const rawMaterial =
      typeof obj.material === 'string' ? obj.material.trim().toUpperCase() : undefined;
    if (rawMaterial !== undefined && !VALID_MATERIALS.has(rawMaterial as MaterialType)) {
      throw new Error('OCTOPRINT_INVALID_INPUT');
    }
    return selectOctoPrintJobs(
      readWorkspace(),
      {
        material: rawMaterial as MaterialType | undefined,
        limit:
          typeof obj.limit === 'number' && Number.isFinite(obj.limit) ? obj.limit : undefined,
      },
      nowIso,
    );
  }

  if (operation === OCTOPRINT_GET_TELEMETRY_OP) {
    return selectOctoPrintTelemetry(readWorkspace(), nowIso);
  }

  throw new Error('OCTOPRINT_UNSUPPORTED_OPERATION');
}

export async function serveOctoPrintJobsScope(
  provider: NimiAppIntegrationProvider,
  readWorkspace: () => OctoWorkspace,
  signal: AbortSignal,
  options: { readonly nowIso?: () => string } = {},
): Promise<void> {
  const target = await provider.registerProvider({
    integrationId: OCTOPRINT_JOBS_INTEGRATION_ID,
    displayName: OCTOPRINT_JOBS_DISPLAY_NAME,
    skill:
      'Query OctoPrint G-Code print jobs, live nozzle/bed temperatures, active print progress, head position, and filament spool remaining grams.',
    operations: [...OCTOPRINT_JOBS_OPERATIONS],
  });

  try {
    while (!signal.aborted) {
      let batch;
      try {
        batch = await provider.pollProvider({ waitMs: 25_000 });
      } catch {
        if (signal.aborted) break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }

      for (const call of batch.calls) {
        if (signal.aborted) return;
        let resultJson = '';
        let errorCode = '';
        try {
          if (call.targetRef !== target.targetRef) {
            throw new Error('OCTOPRINT_TARGET_MISMATCH');
          }
          const payload = dispatchOctoPrintJobsOperation(
            readWorkspace,
            call.operation,
            call.inputJson,
            options.nowIso?.() ?? new Date().toISOString(),
          );
          resultJson = JSON.stringify(payload);
        } catch (cause) {
          resultJson = '';
          errorCode =
            cause instanceof Error && /^OCTOPRINT_[A-Z_]+$/.test(cause.message)
              ? cause.message
              : 'OCTOPRINT_OPERATION_FAILED';
        }
        if (!signal.aborted) {
          await provider
            .completeProvider({
              callId: call.callId,
              resultJson,
              errorCode,
            })
            .catch(() => undefined);
        }
      }
    }
  } finally {
    await provider
      .unregisterProvider({ targetRef: target.targetRef })
      .catch(() => undefined);
  }
}

/**
 * Optional explicit helper for integration readiness checks; omits `action` per Nimi v2 contract.
 */
export async function requestOctoPrintIntegrationRuntime(signal?: AbortSignal) {
  return guardNimiIntegrationRuntime({
    feature: 'OctoPrint Jobs Integration',
    signal,
  });
}

/**
 * Passively attaches to `<nimi-shell>` and registers `io.github.nimiplatform.octoprint.jobs.v1`
 * over direct `scope.client.integration` whenever a connected Runtime scope is active.
 */
export function attachOctoPrintJobsProvider(
  options: {
    readonly shell?: NimiShellElement | null;
    readonly readWorkspace?: () => OctoWorkspace;
  } = {},
): () => void {
  const readWorkspace = options.readWorkspace ?? loadOctoWorkspace;
  let disposed = false;
  let activeController: AbortController | null = null;
  let activeScopeRef: NimiAppScope | null = null;
  let boundShell: NimiShellElement | null = null;

  const stopCurrent = (): void => {
    activeController?.abort();
    activeController = null;
    activeScopeRef = null;
  };

  const startForScope = (scope: NimiAppScope | null | undefined): void => {
    if (disposed) return;
    if (!scope || scope.signal.aborted) {
      stopCurrent();
      return;
    }
    if (activeScopeRef === scope) return;
    stopCurrent();

    const candidate = (
      scope.client as { integration?: Partial<NimiAppIntegrationProvider> }
    ).integration;
    if (
      !candidate ||
      typeof candidate.registerProvider !== 'function' ||
      typeof candidate.pollProvider !== 'function' ||
      typeof candidate.completeProvider !== 'function' ||
      typeof candidate.unregisterProvider !== 'function'
    ) {
      return;
    }
    const provider = candidate as NimiAppIntegrationProvider;

    const controller = new AbortController();
    activeController = controller;
    activeScopeRef = scope;

    const onScopeAbort = () => controller.abort();
    scope.signal.addEventListener('abort', onScopeAbort, { once: true });

    void serveOctoPrintJobsScope(provider, readWorkspace, controller.signal)
      .catch(() => {
        // Provider unavailable or integration.provide not granted on this session.
      })
      .finally(() => {
        scope.signal.removeEventListener('abort', onScopeAbort);
        if (activeController === controller) {
          activeController = null;
          activeScopeRef = null;
        }
      });
  };

  const onScopeChange = (event: Event): void => {
    const detail = (event as CustomEvent<{ scope?: NimiAppScope | null }>).detail;
    startForScope(detail?.scope ?? null);
  };

  const onDisconnected = (): void => {
    stopCurrent();
  };

  const onRevoked = (): void => {
    stopCurrent();
  };

  const bind = (shell: NimiShellElement): void => {
    if (disposed || boundShell === shell) return;
    boundShell = shell;
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:disconnected', onDisconnected);
    shell.addEventListener('nimi:revoked', onRevoked);
    startForScope(shell.scope);
  };

  const immediate = options.shell ?? getNimiShell();
  if (immediate) {
    bind(immediate);
  } else if (typeof document !== 'undefined') {
    void waitForNimiShell({ timeoutMs: 15_000 })
      .then((shell) => bind(shell))
      .catch(() => undefined);
  }

  return () => {
    disposed = true;
    stopCurrent();
    if (boundShell) {
      boundShell.removeEventListener('nimi:scope-change', onScopeChange);
      boundShell.removeEventListener('nimi:disconnected', onDisconnected);
      boundShell.removeEventListener('nimi:revoked', onRevoked);
      boundShell = null;
    }
  };
}
