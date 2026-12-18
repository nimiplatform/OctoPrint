import type {
  FilamentSpool,
  MaintenanceTask,
  OctoWorkspace,
  PrintHistoryEntry,
  TerminalEntry,
  ThermalPoint,
  TuningProfile,
} from './types';

export const DEFAULT_TUNING_PROFILES: readonly TuningProfile[] = Object.freeze([
  {
    id: 'preset-pla',
    name: 'PLA Standard (205/60°C)',
    material: 'PLA',
    nozzleTempC: 205,
    bedTempC: 60,
    fanPercent: 100,
    speedPercent: 100,
    retractionMm: 0.8,
    notes: 'Balanced dimensional accuracy for calibration cubes and prototypes.',
    source: 'preset',
    createdAt: '2026-12-10T08:00:00.000Z',
  },
  {
    id: 'preset-petg',
    name: 'PETG Functional (240/80°C)',
    material: 'PETG',
    nozzleTempC: 240,
    bedTempC: 80,
    fanPercent: 45,
    speedPercent: 90,
    retractionMm: 1.0,
    notes: 'Moderate cooling for crisp bridges and strong inter-layer bonding on textured PEI.',
    source: 'preset',
    createdAt: '2026-12-10T08:01:00.000Z',
  },
  {
    id: 'preset-abs',
    name: 'ABS Enclosed (255/100°C)',
    material: 'ABS',
    nozzleTempC: 255,
    bedTempC: 100,
    fanPercent: 15,
    speedPercent: 85,
    retractionMm: 0.6,
    notes: 'Low part cooling to prevent warping and delamination on enclosed CoreXY frames.',
    source: 'preset',
    createdAt: '2026-12-10T08:02:00.000Z',
  },
  {
    id: 'preset-tpu',
    name: 'TPU 95A Direct Drive (220/50°C)',
    material: 'TPU',
    nozzleTempC: 220,
    bedTempC: 50,
    fanPercent: 60,
    speedPercent: 60,
    retractionMm: 0.4,
    notes: 'Reduced volumetric speed and gentle retraction to eliminate flexible filament buckling.',
    source: 'preset',
    createdAt: '2026-12-10T08:03:00.000Z',
  },
]);

export const DEFAULT_SPOOLS: readonly FilamentSpool[] = Object.freeze([
  {
    id: 'spool-pla-emerald',
    brand: 'Prusament',
    name: 'Signal Emerald PLA',
    material: 'PLA',
    colorHex: '#13c181',
    initialGrams: 1000,
    remainingGrams: 742.5,
    costPerKg: 29.99,
    densityGcm3: 1.24,
    diameterMm: 1.75,
    notes: 'Loaded in Tool0 · Dried 4h @ 45°C',
  },
  {
    id: 'spool-petg-graphite',
    brand: 'Overture',
    name: 'Graphite Matte PETG',
    material: 'PETG',
    colorHex: '#475569',
    initialGrams: 1000,
    remainingGrams: 618.0,
    costPerKg: 23.99,
    densityGcm3: 1.27,
    diameterMm: 1.75,
    notes: 'Primary functional bracket & Gridfinity spool',
  },
  {
    id: 'spool-abs-amber',
    brand: 'Polymaker',
    name: 'Industrial Amber ABS',
    material: 'ABS',
    colorHex: '#f59e0b',
    initialGrams: 1000,
    remainingGrams: 890.0,
    costPerKg: 26.5,
    densityGcm3: 1.04,
    diameterMm: 1.75,
    notes: 'Voron StealthBurner accent parts',
  },
  {
    id: 'spool-tpu-cobalt',
    brand: 'SainSmart',
    name: 'Cobalt Flex TPU 95A',
    material: 'TPU',
    colorHex: '#38bdf8',
    initialGrams: 500,
    remainingGrams: 128.0,
    costPerKg: 34.0,
    densityGcm3: 1.21,
    diameterMm: 1.75,
    notes: 'Low stock — vibration dampeners & bumpers',
  },
]);

export const DEFAULT_HISTORY: readonly PrintHistoryEntry[] = Object.freeze([
  {
    id: 'hist-101',
    jobName: 'Voron Calibration Cube',
    filename: 'voron_calibration_cube_30mm.gcode',
    material: 'PLA',
    spoolId: 'spool-pla-emerald',
    spoolName: 'Prusament Signal Emerald PLA',
    status: 'success',
    startedAt: '2026-12-16T10:20:00.000Z',
    durationSeconds: 2580,
    filamentGrams: 14.2,
    estimatedCost: 0.45,
    layersCompleted: 50,
    totalLayers: 50,
    notes: 'X=30.01mm Y=29.99mm Z=30.02mm — belts & e-steps dialed in.',
  },
  {
    id: 'hist-102',
    jobName: 'Cable Clip Rack',
    filename: 'cable_clip_rack_4slot.gcode',
    material: 'PETG',
    spoolId: 'spool-petg-graphite',
    spoolName: 'Overture Graphite Matte PETG',
    status: 'success',
    startedAt: '2026-12-17T15:10:00.000Z',
    durationSeconds: 4140,
    filamentGrams: 28.6,
    estimatedCost: 0.72,
    layersCompleted: 36,
    totalLayers: 36,
    notes: 'Clean retention lips, minimal wispy strings on slots.',
  },
  {
    id: 'hist-103',
    jobName: 'Gridfinity 2×2 Bin',
    filename: 'gridfinity_2x2_bin_42mm.gcode',
    material: 'PETG',
    spoolId: 'spool-petg-graphite',
    spoolName: 'Overture Graphite Matte PETG',
    status: 'failed',
    startedAt: '2026-12-17T21:05:00.000Z',
    durationSeconds: 1860,
    filamentGrams: 19.4,
    estimatedCost: 0.48,
    layersCompleted: 18,
    totalLayers: 56,
    notes: 'Front-left corner warped off PEI sheet at layer 14; stringing across dividers.',
  },
  {
    id: 'hist-104',
    jobName: 'StealthBurner Cable Door',
    filename: 'sb_cable_door_v2.gcode',
    material: 'ABS',
    spoolId: 'spool-abs-amber',
    spoolName: 'Polymaker Industrial Amber ABS',
    status: 'success',
    startedAt: '2026-12-18T08:45:00.000Z',
    durationSeconds: 3240,
    filamentGrams: 22.8,
    estimatedCost: 0.63,
    layersCompleted: 42,
    totalLayers: 42,
    notes: 'Chamber pre-soaked 15m; zero corner lift.',
  },
]);

export const DEFAULT_MAINTENANCE: readonly MaintenanceTask[] = Object.freeze([
  {
    id: 'maint-nozzle',
    title: '0.4mm Hardened Nozzle Inspection & Cold Pull',
    category: 'hotend',
    intervalHours: 250,
    hoursSinceService: 184,
    lastServicedAt: '2026-11-28T12:00:00.000Z',
    notes: 'Check orifice roundness & thermal paste on heatbreak.',
  },
  {
    id: 'maint-bed',
    title: 'PEI Build Plate IPA Degrease & Bed Mesh Calibration',
    category: 'bed',
    intervalHours: 40,
    hoursSinceService: 38,
    lastServicedAt: '2026-12-14T18:30:00.000Z',
    notes: 'Due soon — run G29 mesh probe at 80°C before next PETG Gridfinity run.',
  },
  {
    id: 'maint-belts',
    title: 'CoreXY GT2 Belt Tension Check (110 Hz)',
    category: 'motion',
    intervalHours: 200,
    hoursSinceService: 92,
    lastServicedAt: '2026-12-03T16:15:00.000Z',
    notes: 'Verify equal A/B belt resonance across 150 mm span.',
  },
  {
    id: 'maint-drybox',
    title: 'Desiccant Recharge & Filament Drybox Seal Check',
    category: 'filament',
    intervalHours: 120,
    hoursSinceService: 128,
    lastServicedAt: '2026-11-20T09:00:00.000Z',
    notes: 'Overdue — dry PETG spools 6h @ 65°C to eliminate stringing.',
  },
]);

export function createStarterWorkspace(): OctoWorkspace {
  return {
    version: 1,
    printer: {
      printerName: 'Voron 2.4 · Workshop Bay 1',
      firmwareLabel: 'Marlin 2.1.2.4 / Klipper Bridge',
      bedWidthMm: 220,
      bedDepthMm: 220,
      bedHeightMm: 250,
      status: 'operational',
      activeJobId: 'job-gridfinity-bin',
      activeSpoolId: 'spool-pla-emerald',
      activeProfileId: 'preset-pla',
      nozzleActualC: 204.6,
      nozzleTargetC: 205,
      bedActualC: 59.8,
      bedTargetC: 60,
      fanPercent: 100,
      speedPercent: 100,
      flowPercent: 100,
      posX: 110,
      posY: 110,
      posZ: 12.4,
      posE: 0,
      currentLayer: 0,
      progressPercent: 0,
      elapsedSeconds: 0,
      totalPrintHours: 342.6,
    },
    profiles: [...DEFAULT_TUNING_PROFILES],
    spools: [...DEFAULT_SPOOLS],
    history: [...DEFAULT_HISTORY],
    maintenance: [...DEFAULT_MAINTENANCE],
    uploadedJobs: [],
    lastAiReport: null,
  };
}

export function createInitialThermalHistory(
  nozzleTarget: number,
  bedTarget: number,
): readonly ThermalPoint[] {
  const points: ThermalPoint[] = [];
  const count = 24;
  for (let i = 0; i < count; i += 1) {
    const progress = Math.min(1, (i + 5) / (count - 3));
    const ease = 1 - (1 - progress) * (1 - progress);
    const nozzleActual =
      nozzleTarget > 0
        ? Math.round((24 + (nozzleTarget - 24) * ease + Math.sin(i * 0.8) * 0.4) * 10) / 10
        : 24.0;
    const bedActual =
      bedTarget > 0
        ? Math.round((24 + (bedTarget - 24) * ease + Math.cos(i * 0.6) * 0.3) * 10) / 10
        : 24.0;
    const secsAgo = (count - 1 - i) * 5;
    points.push({
      label: secsAgo === 0 ? 'now' : `-${secsAgo}s`,
      nozzleActual,
      nozzleTarget,
      bedActual,
      bedTarget,
    });
  }
  return points;
}

export function createInitialTerminalLog(): readonly TerminalEntry[] {
  return [
    {
      id: 'term-init-1',
      timestamp: '08:00:01',
      direction: 'sys',
      text: 'OctoPrint Workshop Console connected · Local G-Code & Thermal Simulator Ready (250000 baud)',
    },
    {
      id: 'term-init-2',
      timestamp: '08:00:02',
      direction: 'tx',
      text: 'M115',
    },
    {
      id: 'term-init-3',
      timestamp: '08:00:02',
      direction: 'rx',
      text: 'FIRMWARE_NAME:Marlin 2.1.2.4 / Klipper Bridge PROTOCOL_VERSION:1.0 Cap:THERMAL_PROTECTION:1',
    },
    {
      id: 'term-init-4',
      timestamp: '08:00:03',
      direction: 'tx',
      text: 'M105',
    },
    {
      id: 'term-init-5',
      timestamp: '08:00:03',
      direction: 'rx',
      text: 'ok T:204.6 /205.0 B:59.8 /60.0 @:62 B@:28',
    },
  ];
}
