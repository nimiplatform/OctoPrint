import type {
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
} from '@nimiplatform/sdk/app';
import type { OctoPrintFileEntry, OctoPrintLiveSnapshot } from '../octoprint/types';
import {
  DIAGNOSTICS_SLOT_ID,
  isNimiConnectionRequiredResult,
  registerActiveNimiOperation,
  requireDiagnosticsRuntime,
  type RequireRuntimeFn,
} from './runtime';

export const DIAGNOSTICS_MAX_TOKENS = 1800;

export const DIAGNOSTICS_SAFETY_NOTICE =
  'Advisory only — Print Diagnostics is strictly read-only. AI never sends temperature, motion, G-code, or print-start/pause/cancel commands to your physical 3D printer. Verify all slicer parameters and machine safety before printing.';

export const DIAGNOSTICS_QUICK_PROMPTS = [
  {
    id: 'adhesion',
    label: 'Adhesion & warping',
    prompt:
      'Diagnose first-layer adhesion failure and corner warping based on my current bed/nozzle temperatures and active job.',
  },
  {
    id: 'stringing',
    label: 'Stringing & oozing',
    prompt:
      'Analyze causes of stringing and blobbing and suggest safe slicer temperature, retraction, and cooling adjustments.',
  },
  {
    id: 'thermal',
    label: 'Thermal & runaway clues',
    prompt:
      'Review my live nozzle and bed actual vs target readings for PID instability, heater lag, or thermal runaway warning signs.',
  },
  {
    id: 'job-summary',
    label: 'Job time & filament review',
    prompt:
      'Summarize the active print job progress, remaining time, filament consumption, and recent file print reliability.',
  },
] as const;

export interface BuildDiagnosticsMessagesInput {
  readonly prompt: string;
  readonly snapshot: OctoPrintLiveSnapshot | null;
  readonly focusedFile?: OctoPrintFileEntry | null;
  readonly hostOrigin?: string | null;
  readonly printerLabel?: string | null;
}

export type DiagnosticsStreamResult =
  | { readonly status: 'completed'; readonly text: string }
  | { readonly status: 'canceled'; readonly text: string }
  | { readonly status: 'connection-required' }
  | { readonly status: 'failed'; readonly message: string; readonly text: string };

export interface StreamDiagnosticsOptions extends BuildDiagnosticsMessagesInput {
  readonly signal?: AbortSignal;
  readonly onDelta?: (chunk: string, accumulated: string) => void;
  readonly requireRuntimeFn?: RequireRuntimeFn;
}

function summarizeSnapshotForPrompt(
  snapshot: OctoPrintLiveSnapshot | null,
  focusedFile?: OctoPrintFileEntry | null,
  hostOrigin?: string | null,
  printerLabel?: string | null,
): Record<string, unknown> {
  if (!snapshot) {
    return {
      connected: false,
      note: 'No live OctoPrint host is currently connected. Provide general read-only FDM troubleshooting advice without inventing live sensor readings.',
    };
  }

  const topFiles = snapshot.files.slice(0, 12).map((file) => ({
    name: file.name,
    path: file.path,
    origin: file.origin,
    sizeBytes: file.size,
    estimatedPrintTimeSec: file.gcodeAnalysis?.estimatedPrintTime ?? null,
    filamentLengthMm: file.gcodeAnalysis?.filament?.tool0?.length ?? null,
    filamentVolumeCm3: file.gcodeAnalysis?.filament?.tool0?.volume ?? null,
    dimensionsMm: file.gcodeAnalysis?.dimensions ?? null,
    successes: file.prints?.success ?? 0,
    failures: file.prints?.failure ?? 0,
  }));

  return {
    connected: true,
    hostOrigin: hostOrigin ?? null,
    printerLabel: printerLabel ?? null,
    fetchedAt: snapshot.fetchedAt,
    octoprintVersion: snapshot.version?.text ?? snapshot.version?.server ?? null,
    serverSafemode: snapshot.server?.safemode ?? null,
    serialConnection: snapshot.connection?.current
      ? {
          state: snapshot.connection.current.state,
          port: snapshot.connection.current.port,
          baudrate: snapshot.connection.current.baudrate,
          printerProfile: snapshot.connection.current.printerProfile,
        }
      : null,
    printerOperational: snapshot.printerOperational,
    printerOfflineReason: snapshot.printerOfflineReason,
    printerState: snapshot.printer?.state ?? null,
    temperaturesC: snapshot.printer?.temperature ?? null,
    activeJob: snapshot.job
      ? {
          state: snapshot.job.state,
          error: snapshot.job.error ?? null,
          file: snapshot.job.job.file,
          estimatedPrintTimeSec: snapshot.job.job.estimatedPrintTime,
          filament: snapshot.job.job.filament,
          progress: snapshot.job.progress,
        }
      : null,
    focusedFile: focusedFile
      ? {
          name: focusedFile.name,
          path: focusedFile.path,
          origin: focusedFile.origin,
          sizeBytes: focusedFile.size,
          gcodeAnalysis: focusedFile.gcodeAnalysis ?? null,
          prints: focusedFile.prints ?? null,
        }
      : null,
    storage: {
      freeBytes: snapshot.storageFreeBytes,
      totalBytes: snapshot.storageTotalBytes,
      gcodeFileCount: snapshot.files.length,
    },
    filesSample: topFiles,
  };
}

/**
 * Builds strictly read-only, telemetry-grounded prompt messages for the
 * Print Diagnostics Copilot (`diagnostics` slot).
 */
export function buildPrintDiagnosticsMessages(
  input: BuildDiagnosticsMessagesInput,
): readonly NimiLocalAppTextMessage[] {
  const context = summarizeSnapshotForPrompt(
    input.snapshot,
    input.focusedFile,
    input.hostOrigin,
    input.printerLabel,
  );

  const systemText = [
    'You are the OctoPrint Print Diagnostics Copilot for real 3D printing hardware.',
    'STRICT SAFETY BOUNDARY: You are strictly advisory and read-only. You CANNOT and MUST NOT claim to send G-code, change nozzle/bed temperatures, jog axes, or start/pause/cancel prints.',
    'Ground your troubleshooting (bed adhesion, warping, stringing, under/over-extrusion, layer shifts, thermal lag or thermal runaway clues, slicer tuning, and job time/filament estimates) strictly in the live OctoPrint telemetry JSON provided below.',
    'If the printer is disconnected or serial is closed, state that clearly and never invent sensor temperatures or layer counts.',
    'Organize responses cleanly with: (1) Observed Telemetry Summary, (2) Likely Root Causes, (3) Safe Slicer / Mechanical Checks for the Operator, and (4) Hardware Safety Reminders when relevant.',
  ].join('\n');

  const userPrompt =
    input.prompt.trim()
    || 'Review my live OctoPrint printer telemetry, active job progress, and G-code files for any thermal, reliability, or slicer concerns.';

  return [
    { role: 'system', text: systemText },
    {
      role: 'user',
      text: [
        `Operator Question: ${userPrompt}`,
        '',
        'Live OctoPrint REST Context (read-only snapshot, API key excluded):',
        JSON.stringify(context, null, 2),
      ].join('\n'),
    },
  ];
}

/**
 * Streams an on-demand advisory troubleshooting turn through Nimi Runtime
 * on the declared `diagnostics` slot.
 */
export async function streamPrintDiagnostics(
  options: StreamDiagnosticsOptions,
): Promise<DiagnosticsStreamResult> {
  const runtime = await requireDiagnosticsRuntime({
    signal: options.signal,
    requireRuntimeFn: options.requireRuntimeFn,
  });

  if (isNimiConnectionRequiredResult(runtime) || !runtime.ok) {
    return { status: 'connection-required' };
  }

  const { scope } = runtime;
  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled', text: '' };
  }

  const messages = buildPrintDiagnosticsMessages(options);
  const turnInput: NimiLocalAppTextTurnInput = {
    selection: { slotId: DIAGNOSTICS_SLOT_ID },
    messages,
    maxTokens: DIAGNOSTICS_MAX_TOKENS,
    temperature: 0.3,
  };

  let fullText = '';
  let aborted = false;
  let cancelStreamFn: (() => Promise<void>) | null = null;

  const cancelStream = () => {
    if (aborted) return;
    aborted = true;
    void cancelStreamFn?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(cancelStream);
  options.signal?.addEventListener('abort', cancelStream, { once: true });
  scope.signal.addEventListener('abort', cancelStream, { once: true });

  try {
    const stream = await scope.client.ai.text.streamTurn(turnInput);
    cancelStreamFn = () => Promise.resolve(stream.cancel());

    if (aborted || options.signal?.aborted || scope.signal.aborted) {
      await Promise.resolve(stream.cancel()).catch(() => undefined);
      return { status: 'canceled', text: fullText };
    }

    for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
      if (aborted || options.signal?.aborted || scope.signal.aborted) {
        await Promise.resolve(stream.cancel()).catch(() => undefined);
        return { status: 'canceled', text: fullText };
      }
      if (event.type === 'delta' && event.text) {
        fullText += event.text;
        options.onDelta?.(event.text, fullText);
      } else if (event.type === 'failed') {
        const hint = event.actionHint ? ` (${event.actionHint})` : '';
        return {
          status: 'failed',
          message: `${event.reasonCode || 'Diagnostics request failed'}${hint}`,
          text: fullText,
        };
      } else if (event.type === 'completed') {
        return { status: 'completed', text: fullText };
      }
    }
    return aborted || options.signal?.aborted || scope.signal.aborted
      ? { status: 'canceled', text: fullText }
      : { status: 'completed', text: fullText };
  } catch (error) {
    if (aborted || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: fullText };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      text: fullText,
    };
  } finally {
    unregister();
    options.signal?.removeEventListener('abort', cancelStream);
    scope.signal.removeEventListener('abort', cancelStream);
  }
}
