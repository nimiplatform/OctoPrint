export type OctoPrintReconnectReason =
  | 'legacy-plaintext-purged'
  | 'encryption-unavailable'
  | 'session-only-reconnect';

export interface OctoPrintReconnectHint {
  readonly serverUrl: string;
  readonly label: string;
  readonly reason: OctoPrintReconnectReason;
}

export interface OctoPrintPublicConnection {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly label: string;
  readonly hasApiKey: true;
  readonly updatedAt: string;
  readonly sessionOnly: boolean;
  readonly proxyBaseUrl: string;
}

export interface OctoPrintVersionResponse {
  readonly api: string;
  readonly server: string;
  readonly text: string;
}

export interface OctoPrintServerResponse {
  readonly version: string;
  readonly safemode: string | null;
}

export interface OctoPrintConnectionResponse {
  readonly current: {
    readonly state: string;
    readonly port: string | null;
    readonly baudrate: number | null;
    readonly printerProfile: string | null;
  };
  readonly options?: {
    readonly ports?: readonly string[];
    readonly baudrates?: readonly number[];
  };
}

export interface OctoPrintTempReading {
  readonly actual: number | null;
  readonly target: number | null;
  readonly offset?: number | null;
}

export interface OctoPrintPrinterFlags {
  readonly operational: boolean;
  readonly paused: boolean;
  readonly printing: boolean;
  readonly cancelling?: boolean;
  readonly pausing?: boolean;
  readonly sdReady?: boolean;
  readonly error: boolean;
  readonly ready: boolean;
  readonly closedOrError: boolean;
  readonly finishing?: boolean;
}

export interface OctoPrintPrinterResponse {
  readonly temperature: {
    readonly tool0?: OctoPrintTempReading;
    readonly tool1?: OctoPrintTempReading;
    readonly bed?: OctoPrintTempReading;
    readonly chamber?: OctoPrintTempReading;
    readonly [key: string]: OctoPrintTempReading | undefined;
  };
  readonly state: {
    readonly text: string;
    readonly flags: OctoPrintPrinterFlags;
  };
  readonly sd?: {
    readonly ready: boolean;
  };
}

export interface OctoPrintJobResponse {
  readonly job: {
    readonly file: {
      readonly name: string | null;
      readonly origin: string | null;
      readonly path: string | null;
      readonly size: number | null;
      readonly date: number | null;
    };
    readonly estimatedPrintTime: number | null;
    readonly averagePrintTime?: number | null;
    readonly lastPrintTime?: number | null;
    readonly filament?: {
      readonly tool0?: {
        readonly length: number | null;
        readonly volume: number | null;
      };
      readonly [key: string]:
        | { readonly length: number | null; readonly volume: number | null }
        | undefined;
    } | null;
    readonly user?: string | null;
  };
  readonly progress: {
    readonly completion: number | null;
    readonly filepos: number | null;
    readonly printTime: number | null;
    readonly printTimeLeft: number | null;
    readonly printTimeLeftOrigin?: string | null;
  };
  readonly state: string;
  readonly error?: string;
}

export interface OctoPrintFileEntry {
  readonly name: string;
  readonly path: string;
  readonly display?: string;
  readonly origin: 'local' | 'sdcard';
  readonly type: 'machinecode' | 'model' | 'folder' | string;
  readonly size: number | null;
  readonly date: number | null;
  readonly gcodeAnalysis?: {
    readonly estimatedPrintTime?: number | null;
    readonly filament?: {
      readonly tool0?: {
        readonly length?: number | null;
        readonly volume?: number | null;
      };
    };
    readonly dimensions?: {
      readonly width?: number | null;
      readonly depth?: number | null;
      readonly height?: number | null;
    };
  };
  readonly prints?: {
    readonly failure?: number;
    readonly success?: number;
    readonly last?: {
      readonly date?: number;
      readonly printTime?: number;
      readonly success?: boolean;
    };
  };
  readonly children?: readonly OctoPrintFileEntry[];
}

export interface OctoPrintFilesResponse {
  readonly files: readonly OctoPrintFileEntry[];
  readonly free?: number | null;
  readonly total?: number | null;
}

export interface OctoPrintConnectionTestResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly serverUrl?: string;
  readonly serverOrigin?: string;
  readonly version?: OctoPrintVersionResponse;
  readonly server?: OctoPrintServerResponse | null;
  readonly connection?: OctoPrintConnectionResponse['current'] | null;
  readonly error?: string;
}

export interface OctoPrintLiveSnapshot {
  readonly fetchedAt: string;
  readonly version: OctoPrintVersionResponse | null;
  readonly server: OctoPrintServerResponse | null;
  readonly connection: OctoPrintConnectionResponse | null;
  readonly printerOperational: boolean;
  readonly printerOfflineReason: string | null;
  readonly printer: OctoPrintPrinterResponse | null;
  readonly job: OctoPrintJobResponse | null;
  readonly files: readonly OctoPrintFileEntry[];
  readonly storageFreeBytes: number | null;
  readonly storageTotalBytes: number | null;
}

export type OctoPrintJobControlAction = 'pause' | 'resume' | 'cancel';
