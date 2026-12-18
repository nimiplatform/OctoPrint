import { describe, expect, it, vi } from 'vitest';
import { parseGCode } from '../../core/gcode';
import { getPreloadedPrintJobs } from '../../core/sampleGcode';
import { createStarterWorkspace } from '../../core/starterData';
import {
  buildPrintDoctorMessages,
  parsePrintDoctorReport,
  SAMPLE_DOCTOR_PROMPT,
} from '../doctor';
import {
  PRINT_DOCTOR_MAX_TOKENS,
  SLOT_PRINT_DOCTOR,
  streamPrintDoctorTurn,
} from '../runtime';

describe('AI Print Doctor prompt builder, JSON parser, and runtime turn', () => {
  it('builds grounded messages including active job telemetry and recent failures', () => {
    const workspace = createStarterWorkspace();
    const job = getPreloadedPrintJobs()[2]!;
    const parsed = parseGCode(job.gcode, { material: job.material });

    const messages = buildPrintDoctorMessages(workspace, job, parsed, SAMPLE_DOCTOR_PROMPT);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[1]?.role).toBe('user');
    expect(messages[1]?.text).toContain('Gridfinity 2×2 Bin');
    expect(messages[1]?.text).toContain('PETG stringing');
    expect(messages[1]?.text).toContain('recentFailures');
  });

  it('extracts structured JSON profile from fenced responses and clamps unsafe thermal values', () => {
    const raw = [
      'Here is your diagnosis for PETG stringing and warped corners:',
      '```json',
      JSON.stringify({
        diagnosis: 'Nozzle temp is running slightly hot for PETG while fan cooling is too high on layers 1-3.',
        severity: 'high',
        recommendedProfile: {
          name: 'PETG Gridfinity Anti-Warp',
          material: 'PETG',
          nozzleTempC: 232,
          bedTempC: 85,
          fanPercent: 30,
          speedPercent: 85,
          retractionMm: 1.4,
          notes: 'Use 5mm brim and 0% fan on first 3 layers.',
        },
        checklist: [
          'Dry PETG spool at 65°C for 4 hours',
          'Clean PEI bed with IPA',
        ],
      }),
      '```',
    ].join('\n');

    const report = parsePrintDoctorReport(raw, 'PETG');
    expect(report).not.toBeNull();
    expect(report?.severity).toBe('high');
    expect(report?.recommendedProfile.name).toBe('PETG Gridfinity Anti-Warp');
    expect(report?.recommendedProfile.nozzleTempC).toBe(232);
    expect(report?.recommendedProfile.bedTempC).toBe(85);
    expect(report?.recommendedProfile.fanPercent).toBe(30);
    expect(report?.recommendedProfile.speedPercent).toBe(85);
    expect(report?.recommendedProfile.retractionMm).toBe(1.4);
    expect(report?.checklist).toHaveLength(2);

    // Clamping test for out-of-range outputs
    const extreme = parsePrintDoctorReport(
      JSON.stringify({
        diagnosis: 'Extreme values test',
        recommended_profile: {
          material: 'ABS',
          nozzle_temp_c: 450,
          bed_temp_c: 180,
          fan_percent: -10,
          speed_percent: 400,
        },
      }),
      'ABS',
    );
    expect(extreme?.recommendedProfile.nozzleTempC).toBe(300);
    expect(extreme?.recommendedProfile.bedTempC).toBe(120);
    expect(extreme?.recommendedProfile.fanPercent).toBe(0);
    expect(extreme?.recommendedProfile.speedPercent).toBe(200);

    // Invalid output returns null cleanly
    expect(parsePrintDoctorReport('No JSON object present here')).toBeNull();
  });

  it('invokes requireNimiRuntime with print_doctor slot and passes maxTokens: 2048 to streamTurn', async () => {
    const controller = new AbortController();
    const streamTurn = vi.fn(async () => ({
      cancel: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '{"diagnosis":"ok"}' };
        yield { type: 'completed' };
      },
    }));
    const requireRuntimeFn = vi.fn(async () => ({
      ok: true as const,
      scope: {
        signal: controller.signal,
        client: {
          ai: {
            text: { streamTurn },
          },
        },
      },
    }));

    const outcome = await streamPrintDoctorTurn({
      messages: [{ role: 'user', text: 'Diagnose stringing' }],
      requireRuntimeFn: requireRuntimeFn as never,
    });

    expect(outcome).toEqual({ status: 'completed', text: '{"diagnosis":"ok"}' });
    expect(requireRuntimeFn).toHaveBeenCalledWith({
      feature: 'AI Print Doctor',
      slotId: SLOT_PRINT_DOCTOR,
    });
    expect(streamTurn).toHaveBeenCalledWith({
      selection: { slotId: SLOT_PRINT_DOCTOR },
      messages: [{ role: 'user', text: 'Diagnose stringing' }],
      maxTokens: PRINT_DOCTOR_MAX_TOKENS,
    });
    expect(PRINT_DOCTOR_MAX_TOKENS).toBe(2048);
  });
});
