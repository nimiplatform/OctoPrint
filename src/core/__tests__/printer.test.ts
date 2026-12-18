import { describe, expect, it } from 'vitest';
import { parseGCode } from '../gcode';
import { stepPrinterSimulation } from '../printer';
import { getPreloadedPrintJobs } from '../sampleGcode';
import { createStarterWorkspace } from '../starterData';

describe('Thermal ramp & print progress simulator', () => {
  it('ramps nozzle and bed temperatures toward targets and advances print layers to completion', () => {
    const starter = createStarterWorkspace();
    const job = getPreloadedPrintJobs()[0]!;
    const parsed = parseGCode(job.gcode, { material: job.material });

    const heating = stepPrinterSimulation(
      {
        ...starter.printer,
        nozzleActualC: 100,
        nozzleTargetC: 240,
        bedActualC: 40,
        bedTargetC: 80,
        status: 'printing',
        progressPercent: 50,
        currentLayer: 25,
      },
      parsed,
      2,
      1,
    );

    expect(heating.nextPrinter.nozzleActualC).toBeGreaterThan(100);
    expect(heating.nextPrinter.bedActualC).toBeGreaterThan(40);
    expect(heating.nextPrinter.progressPercent).toBeGreaterThan(50);
    expect(heating.nextPrinter.currentLayer).toBeGreaterThanOrEqual(25);
    expect(heating.completedJob).toBe(false);

    const finishing = stepPrinterSimulation(
      {
        ...starter.printer,
        status: 'printing',
        progressPercent: 99,
        currentLayer: parsed.layerCount - 1,
      },
      parsed,
      2,
      2,
    );

    expect(finishing.completedJob).toBe(true);
    expect(finishing.nextPrinter.progressPercent).toBe(100);
    expect(finishing.nextPrinter.status).toBe('operational');
  });
});
