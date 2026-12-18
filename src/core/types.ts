export type MaterialType = 'PLA' | 'PETG' | 'ABS' | 'TPU';

export type GCodeMoveKind = 'extrude' | 'travel';

export interface GCodeSegment {
  readonly kind: GCodeMoveKind;
  readonly x1: number;
  readonly y1: number;
  readonly z1: number;
  readonly x2: number;
  readonly y2: number;
  readonly z2: number;
  readonly filamentMm: number;
  readonly feedMmMin: number;
}

export interface GCodeLayer {
  readonly index: number;
  readonly z: number;
  readonly segments: readonly GCodeSegment[];
  readonly extrudeDistanceMm: number;
  readonly travelDistanceMm: number;
  readonly filamentMm: number;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly sampleLines: readonly string[];
}

export interface GCodeBoundingBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
}

export interface ParsedGCode {
  readonly layers: readonly GCodeLayer[];
  readonly layerCount: number;
  readonly boundingBox: GCodeBoundingBox;
  readonly filamentLengthMm: number;
  readonly filamentWeightGrams: number;
  readonly extrudeDistanceMm: number;
  readonly travelDistanceMm: number;
  readonly estimatedSeconds: number;
  readonly maxNozzleTempC: number;
  readonly maxBedTempC: number;
  readonly maxFanPercent: number;
  readonly totalLines: number;
  readonly totalMoves: number;
  readonly material: MaterialType;
  readonly filamentDiameterMm: number;
}

export interface PrintJobRecord {
  readonly id: string;
  readonly name: string;
  readonly filename: string;
  readonly description: string;
  readonly material: MaterialType;
  readonly gcode: string;
  readonly uploadedAt: string;
  readonly source: 'preloaded' | 'uploaded';
}

export interface TuningProfile {
  readonly id: string;
  readonly name: string;
  readonly material: MaterialType;
  readonly nozzleTempC: number;
  readonly bedTempC: number;
  readonly fanPercent: number;
  readonly speedPercent: number;
  readonly retractionMm: number;
  readonly notes: string;
  readonly source: 'preset' | 'custom' | 'ai';
  readonly createdAt: string;
}

export interface FilamentSpool {
  readonly id: string;
  readonly brand: string;
  readonly name: string;
  readonly material: MaterialType;
  readonly colorHex: string;
  readonly initialGrams: number;
  readonly remainingGrams: number;
  readonly costPerKg: number;
  readonly densityGcm3: number;
  readonly diameterMm: number;
  readonly notes: string;
}

export type PrintOutcomeStatus = 'success' | 'failed' | 'canceled';

export interface PrintHistoryEntry {
  readonly id: string;
  readonly jobName: string;
  readonly filename: string;
  readonly material: MaterialType;
  readonly spoolId: string;
  readonly spoolName: string;
  readonly status: PrintOutcomeStatus;
  readonly startedAt: string;
  readonly durationSeconds: number;
  readonly filamentGrams: number;
  readonly estimatedCost: number;
  readonly layersCompleted: number;
  readonly totalLayers: number;
  readonly notes: string;
}

export interface MaintenanceTask {
  readonly id: string;
  readonly title: string;
  readonly category: 'hotend' | 'motion' | 'bed' | 'filament';
  readonly intervalHours: number;
  readonly hoursSinceService: number;
  readonly lastServicedAt: string;
  readonly notes: string;
}

export interface ThermalPoint {
  readonly label: string;
  readonly nozzleActual: number;
  readonly nozzleTarget: number;
  readonly bedActual: number;
  readonly bedTarget: number;
}

export interface TerminalEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly direction: 'tx' | 'rx' | 'sys';
  readonly text: string;
}

export type PrinterStatus = 'operational' | 'printing' | 'paused';

export interface PrinterState {
  readonly printerName: string;
  readonly firmwareLabel: string;
  readonly bedWidthMm: number;
  readonly bedDepthMm: number;
  readonly bedHeightMm: number;
  readonly status: PrinterStatus;
  readonly activeJobId: string;
  readonly activeSpoolId: string;
  readonly activeProfileId: string;
  readonly nozzleActualC: number;
  readonly nozzleTargetC: number;
  readonly bedActualC: number;
  readonly bedTargetC: number;
  readonly fanPercent: number;
  readonly speedPercent: number;
  readonly flowPercent: number;
  readonly posX: number;
  readonly posY: number;
  readonly posZ: number;
  readonly posE: number;
  readonly currentLayer: number;
  readonly progressPercent: number;
  readonly elapsedSeconds: number;
  readonly totalPrintHours: number;
}

export interface RecommendedTuningProfile {
  readonly name: string;
  readonly material: MaterialType;
  readonly nozzleTempC: number;
  readonly bedTempC: number;
  readonly fanPercent: number;
  readonly speedPercent: number;
  readonly retractionMm: number;
  readonly notes: string;
}

export interface AiDoctorReport {
  readonly diagnosis: string;
  readonly severity: 'low' | 'medium' | 'high';
  readonly recommendedProfile: RecommendedTuningProfile;
  readonly checklist: readonly string[];
  readonly generatedAt: string;
  readonly rawText: string;
}

export interface OctoWorkspace {
  readonly version: 1;
  readonly printer: PrinterState;
  readonly profiles: readonly TuningProfile[];
  readonly spools: readonly FilamentSpool[];
  readonly history: readonly PrintHistoryEntry[];
  readonly maintenance: readonly MaintenanceTask[];
  readonly uploadedJobs: readonly PrintJobRecord[];
  readonly lastAiReport: AiDoctorReport | null;
}
