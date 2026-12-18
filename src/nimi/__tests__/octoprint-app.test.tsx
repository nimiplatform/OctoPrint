import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { OCTOPRINT_STORAGE_KEY } from '../../core/storage';
import {
  getActiveNimiOperationCount,
  registerActiveNimiOperation,
  setRequireRuntimeOverride,
} from '../runtime';

function mountMockShellElement(): HTMLElement {
  const existing = document.querySelector('nimi-shell');
  existing?.remove();
  const shell = document.createElement('nimi-shell');
  shell.setAttribute('app-id', 'io.github.nimiplatform.octoprint');
  Object.defineProperty(shell, 'scope', { value: null, writable: true, configurable: true });
  document.body.appendChild(shell);
  return shell;
}

describe('OctoPrint Nimi App UI, AI Print Doctor apply-profile flow & passive lifecycle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setRequireRuntimeOverride(null);
    mountMockShellElement();
  });

  afterEach(() => {
    setRequireRuntimeOverride(null);
    document.querySelector('nimi-shell')?.remove();
  });

  it('opens immediately offline with zero startup Nimi calls and mounts <nimi-model-pill> only inside AI drawer', () => {
    const requireSpy = vi.fn();
    setRequireRuntimeOverride(requireSpy as never);

    render(<App />);

    expect(screen.getByTestId('octo-nozzle-target')).toHaveTextContent('205°C');
    expect(screen.getByTestId('octo-profile-count')).toHaveTextContent('4 profiles');
    expect(screen.getByTestId('octo-temp-chart')).toBeInTheDocument();

    // Zero startup runtime prompts
    expect(requireSpy).not.toHaveBeenCalled();
    // <nimi-model-pill> must NOT exist outside the on-demand AI drawer
    expect(document.querySelector('nimi-model-pill')).toBeNull();

    // Open AI Print Doctor drawer -> mounts <nimi-model-pill slot-id="print_doctor">
    fireEvent.click(screen.getByTestId('octo-open-ai-btn'));
    expect(screen.getByTestId('octo-ai-drawer')).toBeInTheDocument();
    const pill = document.querySelector('nimi-model-pill');
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute('slot-id')).toBe('print_doctor');
  });

  it('navigates across Control & Telemetry, G-Code Studio, and Spools & Ledger and runs serial commands', () => {
    render(<App />);

    // Send M104 S228 via G-Code terminal and verify live nozzle target updates
    const terminalInput = screen.getByTestId('octo-terminal-input');
    fireEvent.change(terminalInput, { target: { value: 'M104 S228' } });
    fireEvent.click(screen.getByTestId('octo-terminal-send-btn'));
    expect(screen.getByTestId('octo-nozzle-target')).toHaveTextContent('228°C');
    expect(screen.getByTestId('octo-terminal-log')).toHaveTextContent('Tool0 hotend target set to 228.0°C');

    // Navigate to G-Code Studio and verify interactive SVG visualizer + layer scrubber
    fireEvent.click(screen.getByTestId('octo-nav-gcode'));
    expect(screen.getByTestId('octo-gcode-svg')).toBeInTheDocument();
    expect(screen.getByTestId('octo-layer-slider')).toBeInTheDocument();
    expect(screen.getByText(/Voron Calibration Cube/i)).toBeInTheDocument();

    // Navigate to Spools & Ledger
    fireEvent.click(screen.getByTestId('octo-nav-spools'));
    expect(screen.getByText(/Filament Spool Inventory/i)).toBeInTheDocument();
    expect(screen.getByText(/Signal Emerald PLA/i)).toBeInTheDocument();

    // Return to Control & Telemetry
    fireEvent.click(screen.getByTestId('octo-nav-control'));
    expect(screen.getByTestId('octo-temp-chart')).toBeInTheDocument();
  });

  it('generates an AI Print Doctor profile and applies it in one click updating nozzle target & profile count', async () => {
    const scopeController = new AbortController();
    const mockReportJson = JSON.stringify({
      diagnosis:
        'Excessive nozzle heat (240°C) combined with drafts on first layer causes PETG stringing and Gridfinity corner warp.',
      severity: 'high',
      recommendedProfile: {
        name: 'PETG Anti-String Gridfinity',
        material: 'PETG',
        nozzleTempC: 232,
        bedTempC: 85,
        fanPercent: 30,
        speedPercent: 85,
        retractionMm: 1.3,
        notes: 'Drop nozzle 8°C and hold bed at 85°C with zero cooling on first 3 layers.',
      },
      checklist: [
        'Dry PETG spool 4h at 65°C',
        'Enable 5mm brim on Gridfinity corners',
      ],
    });

    const requireSpy = vi.fn(async () => ({
      ok: true as const,
      scope: {
        signal: scopeController.signal,
        client: {
          ai: {
            text: {
              streamTurn: vi.fn(async () => ({
                cancel: vi.fn(),
                async *[Symbol.asyncIterator]() {
                  yield { type: 'delta', text: 'Diagnosis:\n```json\n' };
                  yield { type: 'delta', text: mockReportJson };
                  yield { type: 'delta', text: '\n```' };
                  yield { type: 'completed' };
                },
              })),
            },
          },
        },
      },
    }));
    setRequireRuntimeOverride(requireSpy as never);

    render(<App />);
    expect(screen.getByTestId('octo-nozzle-target')).toHaveTextContent('205°C');
    expect(screen.getByTestId('octo-profile-count')).toHaveTextContent('4 profiles');

    fireEvent.click(screen.getByTestId('octo-open-ai-btn'));
    fireEvent.click(screen.getByTestId('octo-ai-sample-btn'));
    expect((screen.getByTestId('octo-ai-input') as HTMLTextAreaElement).value).toContain(
      'PETG stringing',
    );

    fireEvent.click(screen.getByTestId('octo-ai-generate-btn'));

    const applyBtn = await screen.findByTestId('octo-ai-apply-btn');
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(screen.getByTestId('octo-nozzle-target')).toHaveTextContent('232°C');
      expect(screen.getByTestId('octo-profile-count')).toHaveTextContent('5 profiles');
    });
  });

  it('displays octo-ai-error on AI failure and stays silent on connection-required', async () => {
    const scopeController = new AbortController();
    setRequireRuntimeOverride(
      vi.fn(async () => ({
        ok: true as const,
        scope: {
          signal: scopeController.signal,
          client: {
            ai: {
              text: {
                streamTurn: vi.fn(async () => ({
                  cancel: vi.fn(),
                  async *[Symbol.asyncIterator]() {
                    yield { type: 'failed', reasonCode: 'MODEL_UNAVAILABLE' };
                  },
                })),
              },
            },
          },
        },
      })) as never,
    );

    render(<App />);
    fireEvent.click(screen.getByTestId('octo-open-ai-btn'));
    fireEvent.click(screen.getByTestId('octo-ai-generate-btn'));

    const errBanner = await screen.findByTestId('octo-ai-error');
    expect(errBanner).toHaveTextContent('MODEL_UNAVAILABLE');

    // Simulate disconnected / unconfigured runtime: drawer stays silent without error banner
    setRequireRuntimeOverride(
      vi.fn(async () => ({
        ok: false as const,
        reason: 'disconnected' as const,
        reasonCode: 'NIMI_CONNECTION_REQUIRED' as const,
        prompted: true,
      })) as never,
    );
    fireEvent.click(screen.getByTestId('octo-ai-generate-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('octo-ai-error')).toBeNull();
    });
  });

  it('retains local print jobs, spools, and tuning edits across transient disconnect while aborting active Nimi ops', () => {
    const shell = mountMockShellElement();
    render(<App />);

    // Mutate local printer targets via PETG preset click
    fireEvent.click(screen.getByText(/PETG Functional/i));
    expect(screen.getByTestId('octo-nozzle-target')).toHaveTextContent('240°C');

    const abortSpy = vi.fn();
    registerActiveNimiOperation(abortSpy);
    expect(getActiveNimiOperationCount()).toBe(1);

    // Trigger transient disconnect (scope: null, retained: true)
    act(() => {
      shell.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          detail: { scope: null, retained: true, reason: 'transient-disconnect' },
        }),
      );
    });

    // In-flight Nimi operation aborted, yet local OctoPrint targets, profiles & localStorage remain intact
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('octo-nozzle-target')).toHaveTextContent('240°C');
    expect(screen.getByTestId('octo-profile-count')).toHaveTextContent('4 profiles');
    expect(window.localStorage.getItem(OCTOPRINT_STORAGE_KEY)).toContain('"nozzleTargetC":240');
  });
});
