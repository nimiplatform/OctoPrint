import { clamp, roundTo } from './gcode';
import type { PrinterState } from './types';

export interface TerminalCommandResult {
  readonly normalizedCommand: string;
  readonly responses: readonly string[];
  readonly printerPatch?: Partial<PrinterState>;
  readonly emergencyStop?: boolean;
}

function parseParam(tokens: readonly string[], letter: string): number | null {
  const upper = letter.toUpperCase();
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.length >= 2 && token[0]!.toUpperCase() === upper) {
      const value = Number.parseFloat(token.slice(1));
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

/**
 * Executes a Marlin 2.1 / Klipper-compatible G-Code terminal command against the
 * current printer state and returns authentic serial replies + optional state patches.
 */
export function executeTerminalCommand(
  rawInput: string,
  printer: PrinterState,
): TerminalCommandResult {
  const stripped = rawInput.split(';')[0]!.trim();
  if (!stripped) {
    return {
      normalizedCommand: '',
      responses: ['ok'],
    };
  }

  const tokens = stripped.split(/\s+/);
  const cmd = tokens[0]!.toUpperCase();
  const normalizedCommand = [cmd, ...tokens.slice(1).map((t) => t.toUpperCase())].join(' ');

  if (cmd === 'M105') {
    const hotendDuty =
      printer.nozzleTargetC > 0
        ? Math.round(clamp((printer.nozzleTargetC - printer.nozzleActualC + 15) * 4, 0, 127))
        : 0;
    const bedDuty =
      printer.bedTargetC > 0
        ? Math.round(clamp((printer.bedTargetC - printer.bedActualC + 8) * 5, 0, 127))
        : 0;
    return {
      normalizedCommand,
      responses: [
        `ok T:${printer.nozzleActualC.toFixed(1)} /${printer.nozzleTargetC.toFixed(1)} B:${printer.bedActualC.toFixed(1)} /${printer.bedTargetC.toFixed(1)} @:${hotendDuty} B@:${bedDuty}`,
      ],
    };
  }

  if (cmd === 'M114') {
    const countX = Math.round(printer.posX * 80);
    const countY = Math.round(printer.posY * 80);
    const countZ = Math.round(printer.posZ * 400);
    return {
      normalizedCommand,
      responses: [
        `X:${printer.posX.toFixed(2)} Y:${printer.posY.toFixed(2)} Z:${printer.posZ.toFixed(2)} E:${printer.posE.toFixed(2)} Count X:${countX} Y:${countY} Z:${countZ}`,
        'ok',
      ],
    };
  }

  if (cmd === 'M115') {
    return {
      normalizedCommand,
      responses: [
        `FIRMWARE_NAME:${printer.firmwareLabel} SOURCE_CODE_URL:github.com/OctoPrint/OctoPrint PROTOCOL_VERSION:1.0 MACHINE_TYPE:${printer.printerName.replace(/\s+/g, '_')} EXTRUDER_COUNT:1`,
        'Cap:SERIAL_XON_XOFF:0',
        'Cap:BINARY_FILE_TRANSFER:0',
        'Cap:EEPROM:1',
        'Cap:AUTOLEVEL:1',
        'Cap:THERMAL_PROTECTION:1',
        'Cap:EMERGENCY_PARSER:1',
        'ok',
      ],
    };
  }

  if (cmd === 'G28') {
    const rest = tokens.slice(1).join(' ').toUpperCase();
    const homeAll = !rest.includes('X') && !rest.includes('Y') && !rest.includes('Z');
    const nextX = homeAll || rest.includes('X') ? 0 : printer.posX;
    const nextY = homeAll || rest.includes('Y') ? 0 : printer.posY;
    const nextZ = homeAll || rest.includes('Z') ? 0 : printer.posZ;
    const homedAxes = homeAll
      ? 'X Y Z'
      : [rest.includes('X') ? 'X' : '', rest.includes('Y') ? 'Y' : '', rest.includes('Z') ? 'Z' : '']
          .filter(Boolean)
          .join(' ');
    return {
      normalizedCommand,
      responses: [
        `echo:Homing ${homedAxes} endstops...`,
        `X:${nextX.toFixed(2)} Y:${nextY.toFixed(2)} Z:${nextZ.toFixed(2)} E:${printer.posE.toFixed(2)} Count X:${Math.round(nextX * 80)} Y:${Math.round(nextY * 80)} Z:${Math.round(nextZ * 400)}`,
        'ok',
      ],
      printerPatch: { posX: nextX, posY: nextY, posZ: nextZ },
    };
  }

  if (cmd === 'M503') {
    return {
      normalizedCommand,
      responses: [
        'echo:  G21    ; Units in mm (mm)',
        'echo:; Steps per unit:',
        'echo:  M92 X80.00 Y80.00 Z400.00 E415.00',
        'echo:; Maximum feedrates (units/s):',
        'echo:  M203 X300.00 Y300.00 Z12.00 E60.00',
        'echo:; Maximum Acceleration (units/s2):',
        'echo:  M201 X3500.00 Y3500.00 Z120.00 E1000.00',
        'echo:; Acceleration (units/s2) (P<print-accel> R<retract-accel> T<travel-accel>):',
        'echo:  M204 P1800.00 R1500.00 T2500.00',
        'echo:; Hotend PID settings:',
        'echo:  M301 P24.60 I2.12 D71.40',
        'echo:; Heated Bed PID settings:',
        'echo:  M304 P54.20 I8.15 D240.30',
        'echo:; Z-Probe Offset (mm):',
        'echo:  M851 X-24.00 Y-12.00 Z-1.42',
        `echo:; Active overrides: Speed ${printer.speedPercent}% Flow ${printer.flowPercent}% Fan ${printer.fanPercent}%`,
        'ok',
      ],
    };
  }

  if (cmd === 'M104' || cmd === 'M109') {
    const temp = parseParam(tokens, 'S') ?? parseParam(tokens, 'R');
    if (temp === null) {
      return {
        normalizedCommand,
        responses: ['echo:Missing S parameter for hotend target temperature', 'ok'],
      };
    }
    const clamped = Math.round(clamp(temp, 0, 300));
    return {
      normalizedCommand,
      responses: [
        cmd === 'M109'
          ? `echo:Waiting for Tool0 hotend target ${clamped.toFixed(1)}°C`
          : `echo:Tool0 hotend target set to ${clamped.toFixed(1)}°C`,
        `T:${printer.nozzleActualC.toFixed(1)} /${clamped.toFixed(1)} B:${printer.bedActualC.toFixed(1)} /${printer.bedTargetC.toFixed(1)}`,
        'ok',
      ],
      printerPatch: { nozzleTargetC: clamped },
    };
  }

  if (cmd === 'M140' || cmd === 'M190') {
    const temp = parseParam(tokens, 'S') ?? parseParam(tokens, 'R');
    if (temp === null) {
      return {
        normalizedCommand,
        responses: ['echo:Missing S parameter for heated bed target temperature', 'ok'],
      };
    }
    const clamped = Math.round(clamp(temp, 0, 120));
    return {
      normalizedCommand,
      responses: [
        cmd === 'M190'
          ? `echo:Waiting for heated bed target ${clamped.toFixed(1)}°C`
          : `echo:Heated bed target set to ${clamped.toFixed(1)}°C`,
        `T:${printer.nozzleActualC.toFixed(1)} /${printer.nozzleTargetC.toFixed(1)} B:${printer.bedActualC.toFixed(1)} /${clamped.toFixed(1)}`,
        'ok',
      ],
      printerPatch: { bedTargetC: clamped },
    };
  }

  if (cmd === 'M106') {
    const rawS = parseParam(tokens, 'S');
    const pwm = rawS !== null ? clamp(rawS, 0, 255) : 255;
    const fanPercent = Math.round((pwm / 255) * 100);
    return {
      normalizedCommand,
      responses: [`echo:Part cooling fan set to ${fanPercent}% (PWM ${Math.round(pwm)}/255)`, 'ok'],
      printerPatch: { fanPercent },
    };
  }

  if (cmd === 'M107') {
    return {
      normalizedCommand,
      responses: ['echo:Part cooling fan off (0%)', 'ok'],
      printerPatch: { fanPercent: 0 },
    };
  }

  if (cmd === 'M220') {
    const rawS = parseParam(tokens, 'S');
    const speedPercent = rawS !== null ? Math.round(clamp(rawS, 30, 200)) : printer.speedPercent;
    return {
      normalizedCommand,
      responses: [`echo:Feedrate speed override set to ${speedPercent}%`, 'ok'],
      printerPatch: { speedPercent },
    };
  }

  if (cmd === 'M221') {
    const rawS = parseParam(tokens, 'S');
    const flowPercent = rawS !== null ? Math.round(clamp(rawS, 70, 150)) : printer.flowPercent;
    return {
      normalizedCommand,
      responses: [`echo:Extrusion flow multiplier set to ${flowPercent}%`, 'ok'],
      printerPatch: { flowPercent },
    };
  }

  if (cmd === 'G0' || cmd === 'G1') {
    const x = parseParam(tokens, 'X');
    const y = parseParam(tokens, 'Y');
    const z = parseParam(tokens, 'Z');
    const e = parseParam(tokens, 'E');
    const patch: Partial<PrinterState> = {
      ...(x !== null ? { posX: roundTo(clamp(x, 0, printer.bedWidthMm), 2) } : {}),
      ...(y !== null ? { posY: roundTo(clamp(y, 0, printer.bedDepthMm), 2) } : {}),
      ...(z !== null ? { posZ: roundTo(clamp(z, 0, printer.bedHeightMm), 2) } : {}),
      ...(e !== null ? { posE: roundTo(e, 2) } : {}),
    };
    return {
      normalizedCommand,
      responses: ['ok'],
      printerPatch: patch,
    };
  }

  if (cmd === 'G92') {
    const x = parseParam(tokens, 'X');
    const y = parseParam(tokens, 'Y');
    const z = parseParam(tokens, 'Z');
    const e = parseParam(tokens, 'E');
    return {
      normalizedCommand,
      responses: ['echo:Position coordinates updated', 'ok'],
      printerPatch: {
        ...(x !== null ? { posX: roundTo(x, 2) } : {}),
        ...(y !== null ? { posY: roundTo(y, 2) } : {}),
        ...(z !== null ? { posZ: roundTo(z, 2) } : {}),
        ...(e !== null ? { posE: roundTo(e, 2) } : {}),
      },
    };
  }

  if (cmd === 'M84' || cmd === 'M18') {
    return {
      normalizedCommand,
      responses: ['echo:Stepper motors disabled', 'ok'],
    };
  }

  if (cmd === 'M112') {
    return {
      normalizedCommand,
      responses: [
        '!! EMERGENCY STOP (M112) TRIGGERED — Heaters disabled & print job halted',
        'ok',
      ],
      printerPatch: {
        status: 'operational',
        nozzleTargetC: 0,
        bedTargetC: 0,
        fanPercent: 0,
        progressPercent: 0,
        currentLayer: 0,
        elapsedSeconds: 0,
      },
      emergencyStop: true,
    };
  }

  if (cmd === 'HELP' || cmd === '?') {
    return {
      normalizedCommand,
      responses: [
        'Supported Marlin/Klipper commands: M105 (temps), M114 (position), M115 (firmware), G28 (home), M503 (EEPROM), M104/M109 S<C>, M140/M190 S<C>, M106 S<0-255>, M107, M220 S<pct>, M221 S<pct>, G0/G1 X Y Z E, M84, M112 (E-STOP).',
        'ok',
      ],
    };
  }

  return {
    normalizedCommand,
    responses: [`echo:Unknown command: "${normalizedCommand}"`, 'ok'],
  };
}
