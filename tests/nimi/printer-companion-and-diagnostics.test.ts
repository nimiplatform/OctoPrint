import type { NimiRequireRuntimeResult, NimiShellElement } from '@nimiplatform/app-shell';
import type { NimiIntegrationProviderCall, NimiLocalAppTextTurnEvent } from '@nimiplatform/sdk/app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  encodeOctoPrintProxyBaseUrl,
  handleOctoPrintProxyRequest,
  OctoPrintConnectionStore,
  OctoPrintOriginAllowlist,
} from '../../src-electron/octoprint-proxy';
import {
  OCTOPRINT_GET_TELEMETRY_OP,
  OCTOPRINT_LIST_JOBS_OP,
  OCTOPRINT_PRINTER_INTEGRATION_ID,
  OCTOPRINT_PRINTER_OPERATIONS,
  OctoPrintPrinterCompanion,
  type PrinterIntegrationClient,
} from '../../src-electron/printer-companion';
import {
  buildPrintDiagnosticsMessages,
  DIAGNOSTICS_SAFETY_NOTICE,
  streamPrintDiagnostics,
} from '../../src/nimi/diagnostics';
import {
  DIAGNOSTICS_SLOT_ID,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  registerActiveNimiOperation,
  startPassiveNimiLifecycleObserver,
} from '../../src/nimi/runtime';
import { fetchOctoPrintSnapshot } from '../../src/octoprint/client';
import { startOctoPrintTestServer } from './octoprint-test-server';

describe('OctoPrint cross-app integration provider & AI Print Diagnostics Copilot', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('registers io.github.nimiplatform.octoprint.printer.v1 with strictly read-only telemetry and job listing, fails closed when disconnected, and rejects write/unknown operations', async () => {
    const octo = await startOctoPrintTestServer({
      apiKey: 'SUPER-SECRET-OCTO-KEY-42',
      serverVersion: '1.10.2',
      initialState: 'Printing',
    });
    cleanups.push(() => octo.close());

    const allowlist = new OctoPrintOriginAllowlist(null);
    const store = new OctoPrintConnectionStore(null, allowlist);
    await store.save({
      serverUrl: octo.baseUrl,
      apiKey: octo.apiKey,
      label: 'Workshop Voron',
    });

    const completions: Array<{ callId: string; resultJson: string; errorCode: string }> = [];
    const registeredProviders: Array<{ integrationId: string; operationNames: string[] }> = [];
    let pollIndex = 0;
    const queuedCalls: NimiIntegrationProviderCall[] = [
      {
        callId: 'call-1',
        targetRef: 'target-octo-1',
        consumerRef: 'consumer-dashboard',
        consumerDisplayName: 'Nimi Home',
        operation: OCTOPRINT_GET_TELEMETRY_OP,
        inputJson: '{}',
        inputAssets: [],
      },
      {
        callId: 'call-2',
        targetRef: 'target-octo-1',
        consumerRef: 'consumer-dashboard',
        consumerDisplayName: 'Nimi Home',
        operation: OCTOPRINT_LIST_JOBS_OP,
        inputJson: JSON.stringify({ location: 'local', limit: 10 }),
        inputAssets: [],
      },
      {
        callId: 'call-3',
        targetRef: 'target-octo-1',
        consumerRef: 'consumer-dashboard',
        consumerDisplayName: 'Nimi Home',
        operation: 'printer.start_job',
        inputJson: '{}',
        inputAssets: [],
      },
      {
        callId: 'call-4',
        targetRef: 'target-octo-1',
        consumerRef: 'consumer-dashboard',
        consumerDisplayName: 'Nimi Home',
        operation: 'printer.set_temperature',
        inputJson: JSON.stringify({ nozzle: 260 }),
        inputAssets: [],
      },
      {
        callId: 'call-5',
        targetRef: 'target-octo-1',
        consumerRef: 'consumer-dashboard',
        consumerDisplayName: 'Nimi Home',
        operation: OCTOPRINT_LIST_JOBS_OP,
        inputJson: JSON.stringify({ location: 'usb-invalid' }),
        inputAssets: [],
      },
      {
        callId: 'call-6',
        targetRef: 'target-octo-1',
        consumerRef: 'consumer-dashboard',
        consumerDisplayName: 'Nimi Home',
        operation: OCTOPRINT_GET_TELEMETRY_OP,
        inputJson: JSON.stringify({ extraKey: true }),
        inputAssets: [],
      },
    ];

    let companionRef: OctoPrintPrinterCompanion | null = null;
    const mockIntegration: PrinterIntegrationClient = {
      async registerProvider(input) {
        registeredProviders.push({
          integrationId: input.integrationId,
          operationNames: input.operations.map((op) => op.name),
        });
        expect(input.operations.every((op) => op.effect === 'read')).toBe(true);
        return {
          targetRef: 'target-octo-1',
          integrationId: input.integrationId,
          displayName: input.displayName ?? 'OctoPrint',
          kind: 'app' as const,
          accountLabel: '',
          available: true,
          skill: input.skill ?? '',
          operations: [...input.operations],
          permittedOperations: [],
        };
      },
      async pollProvider() {
        if (pollIndex === 0) {
          pollIndex += 1;
          return { calls: queuedCalls, canceledCallIds: [] };
        }
        // Wait briefly for in-flight calls then stop serve loop cleanly
        await new Promise((resolve) => setTimeout(resolve, 120));
        companionRef?.stop();
        return { calls: [], canceledCallIds: [] };
      },
      async completeProvider(input) {
        completions.push({
          callId: input.callId,
          resultJson: input.resultJson ?? '',
          errorCode: input.errorCode ?? '',
        });
        return { accepted: true };
      },
      async unregisterProvider() {
        return { removed: true };
      },
    };

    const companion = new OctoPrintPrinterCompanion(mockIntegration, store, allowlist, {
      nowProvider: () => new Date('2026-12-19T16:00:00.000Z'),
    });
    companionRef = companion;
    await companion.serve();

    expect(registeredProviders).toEqual([
      {
        integrationId: OCTOPRINT_PRINTER_INTEGRATION_ID,
        operationNames: [OCTOPRINT_GET_TELEMETRY_OP, OCTOPRINT_LIST_JOBS_OP],
      },
    ]);
    expect(OCTOPRINT_PRINTER_OPERATIONS.every((op) => op.effect === 'read')).toBe(true);

    const byId = new Map(completions.map((c) => [c.callId, c]));

    // 1. printer.get_telemetry succeeds with live OctoPrint data and zero API key leakage
    const telemetryCall = byId.get('call-1');
    expect(telemetryCall?.errorCode).toBe('');
    expect(telemetryCall?.resultJson).not.toContain('SUPER-SECRET-OCTO-KEY-42');
    const telemetry = JSON.parse(telemetryCall!.resultJson) as {
      host_origin: string;
      server_version: string;
      printer_operational: boolean;
      temperatures: { tool0: { actual: number; target: number }; bed: { actual: number } };
      active_job: { filename: string; completion_percent: number };
    };
    expect(telemetry.host_origin).toBe(octo.origin);
    expect(telemetry.server_version).toBe('1.10.2');
    expect(telemetry.printer_operational).toBe(true);
    expect(telemetry.temperatures.tool0.actual).toBe(215.4);
    expect(telemetry.temperatures.bed.actual).toBe(60.2);
    expect(telemetry.active_job.filename).toBe('benchy_petg.gcode');
    expect(telemetry.active_job.completion_percent).toBe(46.8);

    // 2. printer.list_jobs filters local G-code files cleanly
    const listCall = byId.get('call-2');
    expect(listCall?.errorCode).toBe('');
    expect(listCall?.resultJson).not.toContain('SUPER-SECRET-OCTO-KEY-42');
    const jobsPayload = JSON.parse(listCall!.resultJson) as {
      total_files: number;
      files: Array<{ name: string; origin: string }>;
    };
    expect(jobsPayload.total_files).toBe(2);
    expect(jobsPayload.files.every((f) => f.origin === 'local')).toBe(true);

    // 3. Hardware-mutating & unknown ops fail closed with OCTOPRINT_OPERATION_UNAVAILABLE
    expect(byId.get('call-3')?.errorCode).toBe('OCTOPRINT_OPERATION_UNAVAILABLE');
    expect(byId.get('call-4')?.errorCode).toBe('OCTOPRINT_OPERATION_UNAVAILABLE');
    // Zero POST /api/job mutations happened through integration!
    expect(octo.requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    // 4. Invalid inputs fail closed with OCTOPRINT_INVALID_INPUT
    expect(byId.get('call-5')?.errorCode).toBe('OCTOPRINT_INVALID_INPUT');
    expect(byId.get('call-6')?.errorCode).toBe('OCTOPRINT_INVALID_INPUT');

    // 5. Serial-offline (409 on /api/printer) handled cleanly without throwing
    octo.setSerialConnected(false);
    const offlineTelemetry = await companion.executeOperation(
      OCTOPRINT_GET_TELEMETRY_OP,
      '{}',
      new AbortController().signal,
    );
    expect(offlineTelemetry.printer_operational).toBe(false);
    expect(offlineTelemetry.temperatures).toEqual({});

    // 6. Disconnected host fails closed with OCTOPRINT_NOT_CONNECTED
    await store.clear();
    await expect(
      companion.executeOperation(OCTOPRINT_GET_TELEMETRY_OP, '{}', new AbortController().signal),
    ).rejects.toThrow('OCTOPRINT_NOT_CONNECTED');
    await expect(
      companion.executeOperation(OCTOPRINT_LIST_JOBS_OP, '{}', new AbortController().signal),
    ).rejects.toThrow('OCTOPRINT_NOT_CONNECTED');
  });

  it('builds telemetry-grounded, read-only Print Diagnostics Copilot prompts and streams through the diagnostics slot', async () => {
    const octo = await startOctoPrintTestServer({
      apiKey: 'DIAG-SECRET-KEY-NEVER-EXPOSED',
      serverVersion: '1.10.2',
      initialState: 'Printing',
    });
    cleanups.push(() => octo.close());

    const allowlist = new OctoPrintOriginAllowlist(null);
    const store = new OctoPrintConnectionStore(null, allowlist);
    await store.save({ serverUrl: octo.baseUrl, apiKey: octo.apiKey, label: 'Prusa MK4' });
    const rendererOrigin = 'https://octoprint.invalid';
    const proxyBase = encodeOctoPrintProxyBaseUrl(octo.baseUrl, rendererOrigin);

    const proxyFetch: typeof fetch = async (input, init) => {
      const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      headers.set('origin', rendererOrigin);
      return handleOctoPrintProxyRequest(
        new Request(reqUrl, { method: init?.method ?? 'GET', headers, signal: init?.signal }),
        {
          allowlist,
          activeServerUrl: store.get()?.serverUrl ?? null,
          getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
          rendererOrigin,
        },
      );
    };

    const snapshot = await fetchOctoPrintSnapshot(proxyBase, { fetchImpl: proxyFetch });
    const focusedFile = snapshot.files[0] ?? null;

    const messages = buildPrintDiagnosticsMessages({
      prompt: 'Seeing slight PETG stringing on bridge moves — what slicer changes should I test?',
      snapshot,
      focusedFile,
      hostOrigin: octo.origin,
      printerLabel: 'Prusa MK4',
    });

    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.text).toMatch(/strictly advisory and read-only/i);
    expect(messages[1]?.text).toContain('benchy_petg.gcode');
    expect(messages[1]?.text).toContain('215.4');
    expect(messages[1]?.text).toContain('60.2');
    expect(messages[1]?.text).not.toContain('DIAG-SECRET-KEY-NEVER-EXPOSED');
    expect(DIAGNOSTICS_SAFETY_NOTICE).toMatch(/never sends/i);

    // Verify disconnected prompt states clearly no live host is connected
    const disconnectedMessages = buildPrintDiagnosticsMessages({
      prompt: 'Why is my first layer lifting?',
      snapshot: null,
    });
    expect(disconnectedMessages[1]?.text).toContain('"connected": false');

    // Verify streaming through `diagnostics` slot
    let seenSlotId: string | undefined;
    let seenAction: string | undefined;
    let seenTurnSlot: string | undefined;
    const deltas: string[] = [];

    const streamResult = await streamPrintDiagnostics({
      prompt: 'Check thermal stability and job completion estimate',
      snapshot,
      hostOrigin: octo.origin,
      printerLabel: 'Prusa MK4',
      onDelta: (chunk) => deltas.push(chunk),
      requireRuntimeFn: async (opts) => {
        seenSlotId = opts?.slotId;
        seenAction = opts?.action;
        const scopeController = new AbortController();
        return {
          ok: true,
          scope: {
            signal: scopeController.signal,
            client: {
              ai: {
                text: {
                  streamTurn: async (turnInput: { selection: { slotId: string } }) => {
                    seenTurnSlot = turnInput.selection.slotId;
                    const events: NimiLocalAppTextTurnEvent[] = [
                      { type: 'delta', text: 'Nozzle holding 215.4°C / 215.0°C cleanly. ' },
                      { type: 'delta', text: 'Estimated 39m remaining on benchy_petg.gcode.' },
                      { type: 'completed' },
                    ] as unknown as NimiLocalAppTextTurnEvent[];
                    return {
                      cancel: async () => undefined,
                      async *[Symbol.asyncIterator]() {
                        for (const event of events) {
                          yield event;
                        }
                      },
                    };
                  },
                },
              },
            },
          },
        } as unknown as NimiRequireRuntimeResult;
      },
    });

    expect(seenSlotId).toBe(DIAGNOSTICS_SLOT_ID);
    expect(seenAction).toBe('ai');
    expect(seenTurnSlot).toBe('diagnostics');
    expect(streamResult).toEqual({
      status: 'completed',
      text: 'Nozzle holding 215.4°C / 215.0°C cleanly. Estimated 39m remaining on benchy_petg.gcode.',
    });
    expect(deltas).toHaveLength(2);

    // Verify connection-required returns cleanly without throwing
    const blockedResult = await streamPrintDiagnostics({
      prompt: 'Check bed adhesion',
      snapshot,
      requireRuntimeFn: async () =>
        ({
          ok: false,
          reason: 'not-connected',
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: true,
        }) as unknown as NimiRequireRuntimeResult,
    });
    expect(blockedResult).toEqual({ status: 'connection-required' });
  });

  it('tracks Shell 0.28 snapshot/viewKey lifecycle independently from OctoPrint credentials and aborts in-flight diagnostics on account switch', async () => {
    const octo = await startOctoPrintTestServer({
      apiKey: 'OCTO-INDEPENDENT-KEY-99',
      serverVersion: '1.10.2',
      initialState: 'Printing',
    });
    cleanups.push(() => octo.close());

    const allowlist = new OctoPrintOriginAllowlist(null);
    const store = new OctoPrintConnectionStore(null, allowlist);
    await store.save({ serverUrl: octo.baseUrl, apiKey: octo.apiKey, label: 'Prusa MK4' });

    const fakeShell = Object.assign(new EventTarget(), {
      snapshot: { revoked: false, view: null },
    }) as unknown as NimiShellElement;
    const onAbortInFlightWork = vi.fn();
    const onTransientDisconnect = vi.fn();
    let sessionEpoch = 0;
    const onAccountSessionCleared = vi.fn(() => {
      sessionEpoch += 1;
    });

    const detach = startPassiveNimiLifecycleObserver({
      shell: fakeShell,
      onAbortInFlightWork,
      onTransientDisconnect,
      onAccountSessionCleared,
    });
    // view === null on mount must NOT be treated as revocation
    expect(onAccountSessionCleared).not.toHaveBeenCalled();

    const cancelOp1 = vi.fn();
    const unregisterOp1 = registerActiveNimiOperation(cancelOp1);

    // 1. Transient disconnect (retained: true) aborts active AI work without clearing account state or OctoPrint host credentials
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: 'view-account-a',
          retained: true,
          reason: 'transient-disconnect',
        },
      }),
    );
    expect(cancelOp1).toHaveBeenCalledTimes(1);
    expect(onAbortInFlightWork).toHaveBeenCalledTimes(1);
    expect(onTransientDisconnect).toHaveBeenCalledTimes(1);
    expect(onAccountSessionCleared).not.toHaveBeenCalled();
    expect(store.get()?.apiKey).toBe('OCTO-INDEPENDENT-KEY-99');
    expect(allowlist.isAllowed(octo.origin)).toBe(true);

    // 2. Reconnect to SAME viewKey with a new ephemeral scope.viewKey preserves state
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: { viewKey: 'ephemeral-scope-2' },
          viewKey: 'view-account-a',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    expect(onAccountSessionCleared).not.toHaveBeenCalled();

    // 3. Direct connected viewKey switch aborts in-flight streamPrintDiagnostics immediately (mid-stream) with zero hardware writes
    const cancelSpy = vi.fn(async () => undefined);
    let firstChunkDelivered!: () => void;
    const firstChunkReady = new Promise<void>((resolve) => {
      firstChunkDelivered = resolve;
    });
    let releaseSecondChunk!: () => void;
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve;
    });
    const scopeController = new AbortController();
    const capturedEpoch = sessionEpoch;
    const deltas: string[] = [];

    const diagPromise = streamPrintDiagnostics({
      prompt: 'Check nozzle PID stability',
      snapshot: null,
      onDelta: (chunk) => {
        if (sessionEpoch === capturedEpoch) {
          deltas.push(chunk);
        }
      },
      requireRuntimeFn: async () =>
        ({
          ok: true,
          scope: {
            signal: scopeController.signal,
            client: {
              ai: {
                text: {
                  streamTurn: async () => {
                    async function* events() {
                      yield { type: 'delta' as const, text: 'Nozzle stable. ' };
                      firstChunkDelivered();
                      await secondChunkGate;
                      yield { type: 'delta' as const, text: 'stale-after-switch' };
                      yield { type: 'completed' as const };
                    }
                    const iterator = events();
                    return {
                      cancel: cancelSpy,
                      [Symbol.asyncIterator]: () => iterator,
                    };
                  },
                },
              },
            },
          },
        }) as unknown as NimiRequireRuntimeResult,
    });

    await firstChunkReady;
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: { viewKey: 'ephemeral-scope-3' },
          viewKey: 'view-account-b',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    releaseSecondChunk();
    const outcome = await diagPromise;
    expect(outcome.status).toBe('canceled');
    expect(cancelSpy).toHaveBeenCalled();
    expect(deltas).toEqual(['Nozzle stable. ']);
    expect(onAccountSessionCleared).toHaveBeenCalledTimes(1);
    expect(store.get()?.apiKey).toBe('OCTO-INDEPENDENT-KEY-99');
    expect(octo.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);

    // 4. Revocation while streamTurn() is still pending cancels the stream as soon as it resolves
    const pendingCancelSpy = vi.fn(async () => undefined);
    let streamTurnStarted!: () => void;
    const streamTurnPending = new Promise<void>((resolve) => {
      streamTurnStarted = resolve;
    });
    let resolveStreamTurn!: () => void;
    const releaseStreamTurn = new Promise<void>((resolve) => {
      resolveStreamTurn = resolve;
    });

    const pendingDiagPromise = streamPrintDiagnostics({
      prompt: 'Analyze bed warping',
      snapshot: null,
      requireRuntimeFn: async () =>
        ({
          ok: true,
          scope: {
            signal: scopeController.signal,
            client: {
              ai: {
                text: {
                  streamTurn: async () => {
                    streamTurnStarted();
                    await releaseStreamTurn;
                    return {
                      cancel: pendingCancelSpy,
                      async *[Symbol.asyncIterator]() {
                        yield { type: 'delta' as const, text: 'must-never-yield' };
                      },
                    };
                  },
                },
              },
            },
          },
        }) as unknown as NimiRequireRuntimeResult,
    });

    await streamTurnPending;
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: { viewKey: 'ephemeral-scope-4' },
          viewKey: 'view-account-b',
          retained: false,
          reason: 'session-changed',
        },
      }),
    );
    resolveStreamTurn();
    const pendingOutcome = await pendingDiagPromise;
    expect(pendingOutcome.status).toBe('canceled');
    expect(pendingCancelSpy).toHaveBeenCalled();
    expect(onAccountSessionCleared).toHaveBeenCalledTimes(2);

    // 5. Explicit signed-out & revoked clear Nimi state while preserving OctoPrint host credentials
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
      }),
    );
    expect(onAccountSessionCleared).toHaveBeenCalledTimes(3);
    fakeShell.dispatchEvent(new CustomEvent('nimi:revoked'));
    expect(onAccountSessionCleared).toHaveBeenCalledTimes(4);
    expect(store.get()?.apiKey).toBe('OCTO-INDEPENDENT-KEY-99');
    expect(allowlist.isAllowed(octo.origin)).toBe(true);
    expect(octo.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);

    unregisterOp1();
    detach();
  });

  it('handles late-mount snapshot.revoked and initial snapshot.view.viewKey without treating view === null as revocation', async () => {
    const revokedShell = Object.assign(new EventTarget(), {
      snapshot: { revoked: true, view: null },
    }) as unknown as NimiShellElement;
    const onClearedRevoked = vi.fn();
    const stopRevoked = startPassiveNimiLifecycleObserver({
      shell: revokedShell,
      onAccountSessionCleared: onClearedRevoked,
    });
    expect(onClearedRevoked).toHaveBeenCalledTimes(1);
    stopRevoked();

    const guestShell = Object.assign(new EventTarget(), {
      snapshot: { revoked: false, view: null },
    }) as unknown as NimiShellElement;
    const onClearedGuest = vi.fn();
    const stopGuest = startPassiveNimiLifecycleObserver({
      shell: guestShell,
      onAccountSessionCleared: onClearedGuest,
    });
    expect(onClearedGuest).not.toHaveBeenCalled();
    stopGuest();

    const mountedViewShell = Object.assign(new EventTarget(), {
      snapshot: { revoked: false, view: { viewKey: 'view-initial-a', scope: null } },
    }) as unknown as NimiShellElement;
    const onClearedSwitch = vi.fn();
    const stopMounted = startPassiveNimiLifecycleObserver({
      resolveShell: async () => mountedViewShell,
      onAccountSessionCleared: onClearedSwitch,
    });
    await Promise.resolve();
    expect(onClearedSwitch).not.toHaveBeenCalled();
    mountedViewShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: { viewKey: 'ephemeral-scope-9' },
          viewKey: 'view-switched-b',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    expect(onClearedSwitch).toHaveBeenCalledTimes(1);
    stopMounted();
  });
});
