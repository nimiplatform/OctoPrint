import { describe, expect, it } from 'vitest';
import { createStarterWorkspace } from '../starterData';
import { executeTerminalCommand } from '../terminal';

describe('Marlin/Klipper G-Code terminal command responder', () => {
  it('responds to M105, M114, M115, and M503 with realistic firmware telemetry', () => {
    const printer = createStarterWorkspace().printer;

    const m105 = executeTerminalCommand('m105', printer);
    expect(m105.normalizedCommand).toBe('M105');
    expect(m105.responses[0]).toContain('ok T:204.6 /205.0 B:59.8 /60.0');

    const m114 = executeTerminalCommand('M114', printer);
    expect(m114.responses[0]).toContain('X:110.00 Y:110.00 Z:12.40');
    expect(m114.responses[1]).toBe('ok');

    const m115 = executeTerminalCommand('M115', printer);
    expect(m115.responses[0]).toContain('FIRMWARE_NAME:');
    expect(m115.responses.at(-1)).toBe('ok');

    const m503 = executeTerminalCommand('M503', printer);
    expect(m503.responses.some((line) => line.includes('M92 X80.00'))).toBe(true);
    expect(m503.responses.some((line) => line.includes('M301'))).toBe(true);
    expect(m503.responses.at(-1)).toBe('ok');
  });

  it('mutates printer state cleanly on G28, M104, M140, M106/M107, M220, M221, and M112', () => {
    const printer = createStarterWorkspace().printer;

    const home = executeTerminalCommand('G28 X Y', printer);
    expect(home.printerPatch).toEqual({ posX: 0, posY: 0, posZ: printer.posZ });
    expect(home.responses[0]).toContain('Homing X Y');

    const hotend = executeTerminalCommand('M104 S245 ; PETG heat', printer);
    expect(hotend.printerPatch).toEqual({ nozzleTargetC: 245 });

    const bed = executeTerminalCommand('M140 S85', printer);
    expect(bed.printerPatch).toEqual({ bedTargetC: 85 });

    const fan = executeTerminalCommand('M106 S128', printer);
    expect(fan.printerPatch).toEqual({ fanPercent: 50 });

    const fanOff = executeTerminalCommand('M107', printer);
    expect(fanOff.printerPatch).toEqual({ fanPercent: 0 });

    const speed = executeTerminalCommand('M220 S120', printer);
    expect(speed.printerPatch).toEqual({ speedPercent: 120 });

    const flow = executeTerminalCommand('M221 S96', printer);
    expect(flow.printerPatch).toEqual({ flowPercent: 96 });

    const estop = executeTerminalCommand('M112', printer);
    expect(estop.emergencyStop).toBe(true);
    expect(estop.printerPatch?.nozzleTargetC).toBe(0);
    expect(estop.printerPatch?.bedTargetC).toBe(0);
  });

  it('handles unknown commands safely without throwing', () => {
    const printer = createStarterWorkspace().printer;
    const unknown = executeTerminalCommand('M9999', printer);
    expect(unknown.responses[0]).toContain('Unknown command');
    expect(unknown.responses[1]).toBe('ok');
  });
});
