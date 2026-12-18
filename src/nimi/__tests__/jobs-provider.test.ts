import type { NimiAppIntegrationProvider } from '@nimiplatform/sdk/app';
import { describe, expect, it, vi } from 'vitest';
import { createStarterWorkspace } from '../../core/starterData';
import {
  attachOctoPrintJobsProvider,
  dispatchOctoPrintJobsOperation,
  OCTOPRINT_GET_TELEMETRY_OP,
  OCTOPRINT_JOBS_INTEGRATION_ID,
  OCTOPRINT_JOBS_OPERATIONS,
  OCTOPRINT_LIST_JOBS_OP,
  requestOctoPrintIntegrationRuntime,
  serveOctoPrintJobsScope,
} from '../jobs-provider';
import { setRequireRuntimeOverride } from '../runtime';

describe('OctoPrint cross-app integration provider (io.github.nimiplatform.octoprint.jobs.v1)', () => {
  it('declares strict Nimi v2 read-only provider operations with retryPolicy none and supportsCancel false', () => {
    expect(OCTOPRINT_JOBS_INTEGRATION_ID).toBe('io.github.nimiplatform.octoprint.jobs.v1');
    expect(OCTOPRINT_JOBS_OPERATIONS).toHaveLength(2);
    for (const op of OCTOPRINT_JOBS_OPERATIONS) {
      expect(op.retryPolicy).toBe('none');
      expect(op.supportsCancel).toBe(false);
      expect(op.effect).toBe('read');
      expect(() => JSON.parse(op.inputSchemaJson)).not.toThrow();
      expect(() => JSON.parse(op.outputSchemaJson)).not.toThrow();
    }
  });

  it('dispatches jobs.list and jobs.get_telemetry with live workspace data and validates inputs', () => {
    const workspace = createStarterWorkspace();
    const readWorkspace = () => workspace;

    const allJobs = dispatchOctoPrintJobsOperation(
      readWorkspace,
      OCTOPRINT_LIST_JOBS_OP,
      '{}',
      '2026-12-19T00:00:00.000Z',
    ) as { totalJobs: number; jobs: Array<{ name: string; material: string; layerCount: number }> };
    expect(allJobs.totalJobs).toBe(3);
    expect(allJobs.jobs[0]?.name).toBe('Voron Calibration Cube');
    expect(allJobs.jobs[0]?.layerCount).toBe(50);

    const petgJobs = dispatchOctoPrintJobsOperation(
      readWorkspace,
      OCTOPRINT_LIST_JOBS_OP,
      JSON.stringify({ material: 'PETG' }),
    ) as { totalJobs: number; jobs: Array<{ material: string }> };
    expect(petgJobs.totalJobs).toBe(2);
    expect(petgJobs.jobs.every((j) => j.material === 'PETG')).toBe(true);

    const telemetry = dispatchOctoPrintJobsOperation(
      readWorkspace,
      OCTOPRINT_GET_TELEMETRY_OP,
      '',
    ) as {
      status: string;
      nozzleTargetC: number;
      bedTargetC: number;
      activeJobName: string;
      spoolSummary: { spoolCount: number };
    };
    expect(telemetry.status).toBe('operational');
    expect(telemetry.nozzleTargetC).toBe(205);
    expect(telemetry.bedTargetC).toBe(60);
    expect(telemetry.activeJobName).toBe('Gridfinity 2×2 Bin');
    expect(telemetry.spoolSummary.spoolCount).toBe(4);

    expect(() =>
      dispatchOctoPrintJobsOperation(readWorkspace, OCTOPRINT_LIST_JOBS_OP, '{"material":"WOOD"}'),
    ).toThrow('OCTOPRINT_INVALID_INPUT');
    expect(() =>
      dispatchOctoPrintJobsOperation(readWorkspace, 'jobs.unknown', '{}'),
    ).toThrow('OCTOPRINT_UNSUPPORTED_OPERATION');
  });

  it('serves register -> poll -> complete -> unregister over direct scope.client.integration', async () => {
    const workspace = createStarterWorkspace();
    const controller = new AbortController();
    let pollCount = 0;

    const completedCalls: Array<{ callId: string; resultJson: string; errorCode: string }> = [];
    const registerProvider = vi.fn(async () => ({ targetRef: 'target-octo-1' }));
    const unregisterProvider = vi.fn(async () => ({ unregistered: true }));
    const completeProvider = vi.fn(async (input) => {
      completedCalls.push(input);
      controller.abort();
      return { completed: true };
    });
    const pollProvider = vi.fn(async () => {
      pollCount += 1;
      if (pollCount === 1) {
        return {
          calls: [
            {
              callId: 'call-1',
              targetRef: 'target-octo-1',
              operation: OCTOPRINT_GET_TELEMETRY_OP,
              inputJson: '{}',
            },
          ],
          canceledCallIds: [],
        };
      }
      return { calls: [], canceledCallIds: [] };
    });

    const mockProvider = {
      registerProvider,
      pollProvider,
      completeProvider,
      unregisterProvider,
    } as unknown as NimiAppIntegrationProvider;

    await serveOctoPrintJobsScope(mockProvider, () => workspace, controller.signal);

    expect(registerProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        integrationId: OCTOPRINT_JOBS_INTEGRATION_ID,
      }),
    );
    expect(completedCalls).toHaveLength(1);
    expect(completedCalls[0]?.errorCode).toBe('');
    expect(JSON.parse(completedCalls[0]!.resultJson).nozzleTargetC).toBe(205);
    expect(unregisterProvider).toHaveBeenCalledWith({ targetRef: 'target-octo-1' });
  });

  it('omits action in requireNimiRuntime for integration and attaches passively to <nimi-shell>', async () => {
    const requireSpy = vi.fn(async (_options?: Record<string, unknown>) => ({
      ok: false as const,
      reason: 'disconnected' as const,
      reasonCode: 'NIMI_CONNECTION_REQUIRED' as const,
      prompted: true,
    }));
    setRequireRuntimeOverride(requireSpy as never);

    await requestOctoPrintIntegrationRuntime();
    expect(requireSpy).toHaveBeenCalledWith({
      feature: 'OctoPrint Jobs Integration',
    });
    const firstArg = requireSpy.mock.calls[0]?.[0] ?? {};
    expect('action' in firstArg).toBe(false);
    setRequireRuntimeOverride(null);

    const shell = document.createElement('nimi-shell');
    Object.defineProperty(shell, 'scope', { value: null, writable: true, configurable: true });
    const detach = attachOctoPrintJobsProvider({ shell: shell as never });
    detach();
  });
});
