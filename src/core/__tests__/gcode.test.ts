import { describe, expect, it } from 'vitest';
import {
  computeFilamentWeightGrams,
  formatDuration,
  parseGCode,
} from '../gcode';
import { getPreloadedPrintJobs } from '../sampleGcode';

describe('Real G-Code parser & toolpath math', () => {
  it('parses G0/G1/G28/G90/G91/G92/M82/M104/M140/M106 and computes exact layers, bounding box, extrusion, and time', () => {
    const sample = [
      '; material = PLA',
      '; filament_diameter = 1.75',
      'G90',
      'M82',
      'M140 S60',
      'M104 S205',
      'G28',
      'M190 S60',
      'M109 S205',
      'G92 E0',
      '; Layer 1 at Z=0.2',
      'G0 X10 Y10 Z0.2 F6000',
      'G1 X30 Y10 E2.0 F1800',
      'G1 X30 Y20 E3.0 F1800',
      'G1 X10 Y20 E5.0 F1800',
      'G1 X10 Y10 E6.0 F1800',
      '; Retract & prime (must not inflate filament length)',
      'G1 E5.2 F2400',
      'G1 E6.0 F2400',
      '; Layer 2 at Z=0.4 with relative move',
      'M106 S255',
      'G0 Z0.4 F6000',
      'G91',
      'G1 X20 Y0 E2.0 F1800',
      'G90',
      'G92 E0',
      'G1 X30 Y20 E1.5 F1800',
      'M107',
    ].join('\n');

    const parsed = parseGCode(sample);

    expect(parsed.layerCount).toBe(2);
    expect(parsed.layers[0]?.z).toBe(0.2);
    expect(parsed.layers[1]?.z).toBe(0.4);
    expect(parsed.boundingBox.minX).toBe(10);
    expect(parsed.boundingBox.maxX).toBe(30);
    expect(parsed.boundingBox.minY).toBe(10);
    expect(parsed.boundingBox.maxY).toBe(20);
    expect(parsed.boundingBox.widthMm).toBe(20);
    expect(parsed.boundingBox.depthMm).toBe(10);
    expect(parsed.boundingBox.heightMm).toBe(0.4);

    // Layer 1 peak E = 6.0 (M82), then G91 + G1 E2.0 sets abs E = 2.0 (Wait: M82 stays absolute unless M83!)
    // Let's verify exact filament accounting: peak before G92 E0 was 6.0 + 1.5 after G92 E0 = 7.5 mm!
    expect(parsed.filamentLengthMm).toBe(7.5);
    expect(parsed.filamentWeightGrams).toBe(computeFilamentWeightGrams(7.5, 'PLA', 1.75));
    expect(parsed.maxNozzleTempC).toBe(205);
    expect(parsed.maxBedTempC).toBe(60);
    expect(parsed.maxFanPercent).toBe(100);
    expect(parsed.extrudeDistanceMm).toBeGreaterThan(65);
    expect(parsed.travelDistanceMm).toBeGreaterThan(10);
    expect(parsed.estimatedSeconds).toBeGreaterThan(80);
  });

  it('supports relative extrusion mode (M83) with retractions cleanly', () => {
    const gcode = [
      'G90',
      'M83',
      'G0 X0 Y0 Z0.2 F6000',
      'G1 X50 Y0 E4.0 F1800',
      'G1 E-1.0 F2400',
      'G0 X50 Y50 F6000',
      'G1 E1.0 F2400',
      'G1 X0 Y50 E4.0 F1800',
    ].join('\n');

    const parsed = parseGCode(gcode, { material: 'PETG' });
    expect(parsed.layerCount).toBe(1);
    expect(parsed.filamentLengthMm).toBe(8);
    expect(parsed.boundingBox.widthMm).toBe(50);
    expect(parsed.boundingBox.depthMm).toBe(50);
    expect(parsed.filamentWeightGrams).toBe(computeFilamentWeightGrams(8, 'PETG', 1.75));
  });

  it('parses all 3 realistic preloaded workshop .gcode print jobs with accurate dimensions and layers', () => {
    const jobs = getPreloadedPrintJobs();
    expect(jobs).toHaveLength(3);
    expect(jobs.map((j) => j.name)).toEqual([
      'Voron Calibration Cube',
      'Cable Clip Rack',
      'Gridfinity 2×2 Bin',
    ]);

    const voron = parseGCode(jobs[0]!.gcode, { material: jobs[0]!.material });
    expect(voron.layerCount).toBe(50);
    expect(voron.boundingBox.widthMm).toBeCloseTo(30, 0);
    expect(voron.boundingBox.depthMm).toBeCloseTo(30, 0);
    expect(voron.boundingBox.heightMm).toBeCloseTo(30, 0);
    expect(voron.maxNozzleTempC).toBe(205);
    expect(voron.maxBedTempC).toBe(60);
    expect(voron.filamentWeightGrams).toBeGreaterThan(1);

    const clip = parseGCode(jobs[1]!.gcode, { material: jobs[1]!.material });
    expect(clip.layerCount).toBe(36);
    expect(clip.boundingBox.widthMm).toBeGreaterThan(90);
    expect(clip.maxNozzleTempC).toBe(240);
    expect(clip.maxBedTempC).toBe(80);
    expect(clip.travelDistanceMm).toBeGreaterThan(100);

    const bin = parseGCode(jobs[2]!.gcode, { material: jobs[2]!.material });
    expect(bin.layerCount).toBe(56);
    expect(bin.boundingBox.widthMm).toBeCloseTo(84, 0);
    expect(bin.boundingBox.depthMm).toBeCloseTo(84, 0);
    expect(bin.boundingBox.heightMm).toBeCloseTo(28, 0);
    expect(formatDuration(bin.estimatedSeconds)).toMatch(/m|h/);
  });
});
