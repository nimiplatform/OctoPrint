import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import type { NimiIntegrationProviderCall } from '@nimiplatform/sdk/app';
import {
  encodeOctoPrintProxyBaseUrl,
  handleOctoPrintProxyRequest,
  type OctoPrintConnectionStore,
  type OctoPrintOriginAllowlist,
} from './octoprint-proxy.js';

export type PrinterIntegrationClient = Pick<
  NimiElectronAppBusinessServices['integration'],
  'registerProvider' | 'pollProvider' | 'completeProvider' | 'unregisterProvider'
>;

export const OCTOPRINT_PRINTER_INTEGRATION_ID = 'io.github.nimiplatform.octoprint.printer.v1';
export const OCTOPRINT_GET_TELEMETRY_OP = 'printer.get_telemetry';
export const OCTOPRINT_LIST_JOBS_OP = 'printer.list_jobs';

export const OCTOPRINT_PRINTER_OPERATIONS = [
  {
    name: OCTOPRINT_GET_TELEMETRY_OP,
    displayName: 'Get live OctoPrint telemetry',
    description:
      'Read live nozzle and heated-bed temperatures, serial connection state, operational flags, and active print job progress from the connected OctoPrint host. Strictly read-only.',
    effect: 'read' as const,
    supportsCancel: false,
    retryPolicy: 'none' as const,
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    }),
    outputSchemaJson: JSON.stringify({ type: 'object' }),
  },
  {
    name: OCTOPRINT_LIST_JOBS_OP,
    displayName: 'List OctoPrint G-code files and active job',
    description:
      'Read the active print job summary and local/SD G-code file list with print estimates and history from the connected OctoPrint host. Strictly read-only.',
    effect: 'read' as const,
    supportsCancel: false,
    retryPolicy: 'none' as const,
    inputSchemaJson: JSON.stringify({
      type: 'object',
      properties: {
        location: { type: 'string', enum: ['all', 'local', 'sdcard'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: [],
      additionalProperties: false,
    }),
    outputSchemaJson: JSON.stringify({ type: 'object' }),
  },
] as const;

type PrinterOperationName = (typeof OCTOPRINT_PRINTER_OPERATIONS)[number]['name'];
const OPERATION_NAMES = new Set<string>(OCTOPRINT_PRINTER_OPERATIONS.map((op) => op.name));

interface TemperatureChannelSummary {
  readonly actual: number | null;
  readonly target: number | null;
  readonly offset: number | null;
}

interface FlattenedOctoFileSummary {
  readonly name: string;
  readonly path: string;
  readonly origin: 'local' | 'sdcard';
  readonly size_bytes: number | null;
  readonly date_epoch: number | null;
  readonly estimated_print_time_seconds: number | null;
  readonly filament_length_mm: number | null;
  readonly filament_volume_cm3: number | null;
  readonly print_successes: number;
  readonly print_failures: number;
}

function toFiniteOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function parseJsonObjectInput(rawInputJson: string): Record<string, unknown> {
  const trimmed = rawInputJson.trim();
  if (!trimmed) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('OCTOPRINT_INVALID_INPUT');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OCTOPRINT_INVALID_INPUT');
  }
  return parsed as Record<string, unknown>;
}

function assertOnlyAllowedKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(input)) {
    if (!allowedSet.has(key)) {
      throw new Error('OCTOPRINT_INVALID_INPUT');
    }
  }
}

function extractTemperatureChannel(raw: unknown): TemperatureChannelSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const actual = toFiniteOrNull(rec.actual);
  const target = toFiniteOrNull(rec.target);
  const offset = toFiniteOrNull(rec.offset);
  if (actual === null && target === null) {
    return null;
  }
  return { actual, target, offset };
}

function summarizeActiveJob(jobJson: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!jobJson) {
    return null;
  }
  const job = (jobJson.job && typeof jobJson.job === 'object' ? jobJson.job : {}) as Record<
    string,
    unknown
  >;
  const file = (job.file && typeof job.file === 'object' ? job.file : {}) as Record<
    string,
    unknown
  >;
  const progress = (
    jobJson.progress && typeof jobJson.progress === 'object' ? jobJson.progress : {}
  ) as Record<string, unknown>;
  const filament = (
    job.filament && typeof job.filament === 'object' ? job.filament : {}
  ) as Record<string, unknown>;
  const tool0Filament = (
    filament.tool0 && typeof filament.tool0 === 'object' ? filament.tool0 : {}
  ) as Record<string, unknown>;

  return {
    state: typeof jobJson.state === 'string' ? jobJson.state : 'Unknown',
    filename: typeof file.name === 'string' ? file.name : null,
    path: typeof file.path === 'string' ? file.path : null,
    origin: typeof file.origin === 'string' ? file.origin : null,
    size_bytes: toFiniteOrNull(file.size),
    completion_percent: toFiniteOrNull(progress.completion),
    print_time_seconds: toFiniteOrNull(progress.printTime),
    print_time_left_seconds: toFiniteOrNull(progress.printTimeLeft),
    print_time_left_origin:
      typeof progress.printTimeLeftOrigin === 'string' ? progress.printTimeLeftOrigin : null,
    estimated_print_time_seconds: toFiniteOrNull(job.estimatedPrintTime),
    filament_length_mm: toFiniteOrNull(tool0Filament.length),
    filament_volume_cm3: toFiniteOrNull(tool0Filament.volume),
  };
}

function collectGcodeFiles(
  entries: unknown,
  out: FlattenedOctoFileSummary[],
): void {
  if (!Array.isArray(entries)) {
    return;
  }
  for (const item of entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (rec.type === 'folder' && Array.isArray(rec.children)) {
      collectGcodeFiles(rec.children, out);
      continue;
    }
    if (rec.type !== 'machinecode') {
      continue;
    }
    const origin = rec.origin === 'sdcard' ? 'sdcard' : 'local';
    const analysis = (
      rec.gcodeAnalysis && typeof rec.gcodeAnalysis === 'object' ? rec.gcodeAnalysis : {}
    ) as Record<string, unknown>;
    const filament = (
      analysis.filament && typeof analysis.filament === 'object' ? analysis.filament : {}
    ) as Record<string, unknown>;
    const tool0 = (
      filament.tool0 && typeof filament.tool0 === 'object' ? filament.tool0 : {}
    ) as Record<string, unknown>;
    const prints = (
      rec.prints && typeof rec.prints === 'object' ? rec.prints : {}
    ) as Record<string, unknown>;

    out.push({
      name: typeof rec.name === 'string' ? rec.name : '',
      path: typeof rec.path === 'string' ? rec.path : typeof rec.name === 'string' ? rec.name : '',
      origin,
      size_bytes: toFiniteOrNull(rec.size),
      date_epoch: toFiniteOrNull(rec.date),
      estimated_print_time_seconds: toFiniteOrNull(analysis.estimatedPrintTime),
      filament_length_mm: toFiniteOrNull(tool0.length),
      filament_volume_cm3: toFiniteOrNull(tool0.volume),
      print_successes: Math.max(0, Math.trunc(toFiniteOrNull(prints.success) ?? 0)),
      print_failures: Math.max(0, Math.trunc(toFiniteOrNull(prints.failure) ?? 0)),
    });
  }
}

export class OctoPrintPrinterCompanion {
  private readonly lifetime = new AbortController();
  private target?: string;
  private readonly active = new Map<string, AbortController>();

  constructor(
    private readonly integration: PrinterIntegrationClient,
    private readonly connectionStore: OctoPrintConnectionStore,
    private readonly allowlist: OctoPrintOriginAllowlist,
    private readonly options: {
      readonly fetchImpl?: typeof fetch;
      readonly nowProvider?: () => Date;
      readonly timeoutMs?: number;
    } = {},
  ) {}

  getTargetRef(): string | undefined {
    return this.target;
  }

  async serve(): Promise<void> {
    const registration = await this.integration.registerProvider({
      integrationId: OCTOPRINT_PRINTER_INTEGRATION_ID,
      displayName: 'OctoPrint · Live 3D Printer Telemetry',
      operations: [...OCTOPRINT_PRINTER_OPERATIONS],
      skill:
        'Read live nozzle/bed temperatures, printer state, active print progress, and G-code files directly from the user-configured OctoPrint host. Strictly read-only — never sends hardware commands or exposes API keys.',
    });
    this.target = registration.targetRef;

    try {
      while (!this.lifetime.signal.aborted) {
        const batch = await this.integration.pollProvider({ waitMs: 25_000 });
        if (this.lifetime.signal.aborted) {
          break;
        }
        for (const canceledCallId of batch.canceledCallIds) {
          this.active.get(canceledCallId)?.abort();
        }
        for (const call of batch.calls) {
          void this.handleCall(call).catch(() => {
            // Invalidated sessions cannot deliver completions.
          });
        }
      }
    } finally {
      this.stop();
      if (this.target) {
        try {
          await this.integration.unregisterProvider({ targetRef: this.target });
        } catch {
          // Ignore unregister failure on shutdown or invalidated session.
        }
      }
    }
  }

  stop(): void {
    this.lifetime.abort();
    for (const controller of this.active.values()) {
      controller.abort();
    }
  }

  private async fetchOctoPrintEndpoint(
    apiPathWithQuery: string,
    signal: AbortSignal,
  ): Promise<Response> {
    const profile = this.connectionStore.get();
    if (!profile) {
      throw new Error('OCTOPRINT_NOT_CONNECTED');
    }

    const rendererOrigin = 'https://octoprint.invalid';
    const proxyBase = encodeOctoPrintProxyBaseUrl(profile.serverUrl, rendererOrigin);
    const req = new Request(`${proxyBase}${apiPathWithQuery}`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        origin: rendererOrigin,
      },
      signal,
    });

    return handleOctoPrintProxyRequest(req, {
      allowlist: this.allowlist,
      activeServerUrl: profile.serverUrl,
      getActiveAuthHeaders: (origin) => this.connectionStore.getAuthHeadersForOrigin(origin),
      getActiveServerBasePath: (origin) => this.connectionStore.getBasePathnameForOrigin(origin),
      fetchImpl: this.options.fetchImpl,
      rendererOrigin,
      signal,
      timeoutMs: this.options.timeoutMs ?? 8000,
    });
  }

  async executeOperation(
    operation: PrinterOperationName,
    rawInputJson: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const input = parseJsonObjectInput(rawInputJson);
    signal.throwIfAborted();

    const profile = this.connectionStore.get();
    if (!profile) {
      throw new Error('OCTOPRINT_NOT_CONNECTED');
    }

    const nowIso = (this.options.nowProvider?.() ?? new Date()).toISOString();

    switch (operation) {
      case OCTOPRINT_GET_TELEMETRY_OP: {
        assertOnlyAllowedKeys(input, []);

        const [versionRes, connRes, printerRes, jobRes] = await Promise.all([
          this.fetchOctoPrintEndpoint('/api/version', signal),
          this.fetchOctoPrintEndpoint('/api/connection', signal),
          this.fetchOctoPrintEndpoint('/api/printer', signal),
          this.fetchOctoPrintEndpoint('/api/job', signal),
        ]);

        if (versionRes.status === 401 || versionRes.status === 403) {
          throw new Error('OCTOPRINT_AUTH_FAILED');
        }
        if (!versionRes.ok || !connRes.ok || !jobRes.ok) {
          throw new Error('OCTOPRINT_HOST_UNAVAILABLE');
        }

        const versionJson = (await versionRes.json()) as Record<string, unknown>;
        const connJson = (await connRes.json()) as { current?: Record<string, unknown> };
        const jobJson = (await jobRes.json()) as Record<string, unknown>;

        let printerOperational = false;
        let stateText = typeof connJson?.current?.state === 'string'
          ? connJson.current.state
          : 'Unknown';
        let flags: Record<string, boolean> = {
          operational: false,
          printing: false,
          paused: false,
          error: false,
          ready: false,
          closedOrError: true,
        };
        const temperatures: Record<string, TemperatureChannelSummary> = {};

        if (printerRes.ok) {
          const printerJson = (await printerRes.json()) as {
            temperature?: Record<string, unknown>;
            state?: { text?: unknown; flags?: Record<string, unknown> };
          };
          printerOperational = Boolean(printerJson?.state?.flags?.operational ?? true);
          if (typeof printerJson?.state?.text === 'string') {
            stateText = printerJson.state.text;
          }
          if (printerJson?.state?.flags && typeof printerJson.state.flags === 'object') {
            flags = {
              operational: Boolean(printerJson.state.flags.operational),
              printing: Boolean(printerJson.state.flags.printing),
              paused: Boolean(printerJson.state.flags.paused),
              error: Boolean(printerJson.state.flags.error),
              ready: Boolean(printerJson.state.flags.ready),
              closedOrError: Boolean(printerJson.state.flags.closedOrError),
            };
          }
          if (printerJson?.temperature && typeof printerJson.temperature === 'object') {
            for (const [key, value] of Object.entries(printerJson.temperature)) {
              const summary = extractTemperatureChannel(value);
              if (summary) {
                temperatures[key] = summary;
              }
            }
          }
        } else if (printerRes.status !== 409) {
          throw new Error('OCTOPRINT_HOST_UNAVAILABLE');
        }

        return {
          as_of: nowIso,
          host_origin: profile.serverOrigin,
          label: profile.label,
          server_version: typeof versionJson.server === 'string' ? versionJson.server : 'unknown',
          connection_state: stateText,
          serial_port:
            typeof connJson?.current?.port === 'string' ? connJson.current.port : null,
          printer_operational: printerOperational,
          flags,
          temperatures,
          active_job: summarizeActiveJob(jobJson),
        };
      }

      case OCTOPRINT_LIST_JOBS_OP: {
        assertOnlyAllowedKeys(input, ['location', 'limit']);

        let location: 'all' | 'local' | 'sdcard' = 'all';
        if (input.location !== undefined) {
          if (
            input.location !== 'all'
            && input.location !== 'local'
            && input.location !== 'sdcard'
          ) {
            throw new Error('OCTOPRINT_INVALID_INPUT');
          }
          location = input.location;
        }

        let limit = 50;
        if (input.limit !== undefined) {
          if (
            typeof input.limit !== 'number'
            || !Number.isSafeInteger(input.limit)
            || input.limit < 1
            || input.limit > 100
          ) {
            throw new Error('OCTOPRINT_INVALID_INPUT');
          }
          limit = input.limit;
        }

        const [jobRes, filesRes] = await Promise.all([
          this.fetchOctoPrintEndpoint('/api/job', signal),
          this.fetchOctoPrintEndpoint('/api/files?recursive=true', signal),
        ]);

        if (filesRes.status === 401 || filesRes.status === 403 || jobRes.status === 401 || jobRes.status === 403) {
          throw new Error('OCTOPRINT_AUTH_FAILED');
        }
        if (!jobRes.ok || !filesRes.ok) {
          throw new Error('OCTOPRINT_HOST_UNAVAILABLE');
        }

        const jobJson = (await jobRes.json()) as Record<string, unknown>;
        const filesJson = (await filesRes.json()) as {
          files?: unknown;
          free?: unknown;
          total?: unknown;
        };

        const collected: FlattenedOctoFileSummary[] = [];
        collectGcodeFiles(filesJson.files, collected);

        const filtered = location === 'all'
          ? collected
          : collected.filter((file) => file.origin === location);

        filtered.sort((a, b) => (b.date_epoch ?? 0) - (a.date_epoch ?? 0) || a.path.localeCompare(b.path));
        const sliced = filtered.slice(0, limit);

        return {
          as_of: nowIso,
          host_origin: profile.serverOrigin,
          label: profile.label,
          active_job: summarizeActiveJob(jobJson),
          total_files: filtered.length,
          returned_count: sliced.length,
          free_bytes: toFiniteOrNull(filesJson.free),
          total_bytes: toFiniteOrNull(filesJson.total),
          files: sliced,
        };
      }
    }
  }

  private async dispatch(
    call: NimiIntegrationProviderCall,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (call.targetRef !== this.target || !call.consumerRef || !OPERATION_NAMES.has(call.operation)) {
      throw new Error('OCTOPRINT_OPERATION_UNAVAILABLE');
    }
    return this.executeOperation(call.operation as PrinterOperationName, call.inputJson, signal);
  }

  private async handleCall(call: NimiIntegrationProviderCall): Promise<void> {
    const controller = new AbortController();
    this.active.set(call.callId, controller);
    try {
      let resultJson = '';
      let errorCode = '';
      try {
        resultJson = JSON.stringify(await this.dispatch(call, controller.signal));
      } catch (error) {
        errorCode = error instanceof Error && /^OCTOPRINT_[A-Z0-9_]+$/u.test(error.message)
          ? error.message
          : 'OCTOPRINT_REQUEST_FAILED';
      }
      if (controller.signal.aborted || this.lifetime.signal.aborted) {
        return;
      }
      await this.integration.completeProvider({
        callId: call.callId,
        resultJson,
        errorCode,
      });
    } finally {
      this.active.delete(call.callId);
    }
  }
}
