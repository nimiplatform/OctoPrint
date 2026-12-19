import type {
  OctoPrintConnectionResponse,
  OctoPrintFileEntry,
  OctoPrintFilesResponse,
  OctoPrintJobControlAction,
  OctoPrintJobResponse,
  OctoPrintLiveSnapshot,
  OctoPrintPrinterResponse,
  OctoPrintServerResponse,
  OctoPrintVersionResponse,
} from './types';

export const USER_CONFIRMED_HEADER = 'x-octoprint-user-confirmed';

export class OctoPrintApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'OctoPrintApiError';
    this.statusCode = statusCode;
  }
}

function normalizeProxyBaseUrl(proxyBaseUrl: string): string {
  const trimmed = proxyBaseUrl.trim().replace(/\/+$/u, '');
  if (!trimmed) {
    return '/_octoprint_proxy';
  }
  return trimmed;
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await response.json()) as { error?: unknown };
      if (typeof json?.error === 'string' && json.error.trim()) {
        return json.error.trim();
      }
    } else {
      const text = (await response.text()).trim();
      if (text) {
        return text.slice(0, 240);
      }
    }
  } catch {
    // Ignore parse error on non-JSON failure payloads.
  }
  return fallback;
}

export function flattenGcodeFiles(entries: readonly OctoPrintFileEntry[]): OctoPrintFileEntry[] {
  const result: OctoPrintFileEntry[] = [];
  const walk = (items: readonly OctoPrintFileEntry[]) => {
    for (const item of items) {
      if (item.type === 'folder' && Array.isArray(item.children)) {
        walk(item.children);
      } else if (item.type === 'machinecode') {
        result.push(item);
      }
    }
  };
  walk(entries);
  result.sort((a, b) => (b.date ?? 0) - (a.date ?? 0) || a.path.localeCompare(b.path));
  return result;
}

export async function fetchOctoPrintSnapshot(
  proxyBaseUrl: string,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
    readonly includeFiles?: boolean;
  } = {},
): Promise<OctoPrintLiveSnapshot> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const base = normalizeProxyBaseUrl(proxyBaseUrl);
  const headers = { Accept: 'application/json' };
  const includeFiles = options.includeFiles ?? true;

  const [versionRes, serverRes, connRes, printerRes, jobRes, filesRes] = await Promise.all([
    fetchImpl(`${base}/api/version`, { method: 'GET', headers, signal: options.signal }),
    fetchImpl(`${base}/api/server`, { method: 'GET', headers, signal: options.signal }),
    fetchImpl(`${base}/api/connection`, { method: 'GET', headers, signal: options.signal }),
    fetchImpl(`${base}/api/printer`, { method: 'GET', headers, signal: options.signal }),
    fetchImpl(`${base}/api/job`, { method: 'GET', headers, signal: options.signal }),
    includeFiles
      ? fetchImpl(`${base}/api/files?recursive=true`, {
          method: 'GET',
          headers,
          signal: options.signal,
        })
      : Promise.resolve(null),
  ]);

  if (versionRes.status === 401 || versionRes.status === 403) {
    throw new OctoPrintApiError(
      await readErrorMessage(
        versionRes,
        `OctoPrint rejected authentication (HTTP ${versionRes.status}). Check your API key.`,
      ),
      versionRes.status,
    );
  }
  if (!versionRes.ok) {
    throw new OctoPrintApiError(
      await readErrorMessage(versionRes, `OctoPrint host unavailable (HTTP ${versionRes.status}).`),
      versionRes.status,
    );
  }

  const version = (await versionRes.json()) as OctoPrintVersionResponse;
  const server = serverRes.ok ? ((await serverRes.json()) as OctoPrintServerResponse) : null;
  const connection = connRes.ok ? ((await connRes.json()) as OctoPrintConnectionResponse) : null;
  const job = jobRes.ok ? ((await jobRes.json()) as OctoPrintJobResponse) : null;

  let printer: OctoPrintPrinterResponse | null = null;
  let printerOperational = false;
  let printerOfflineReason: string | null = null;

  if (printerRes.ok) {
    printer = (await printerRes.json()) as OctoPrintPrinterResponse;
    printerOperational = Boolean(printer?.state?.flags?.operational ?? true);
  } else if (printerRes.status === 409) {
    printerOperational = false;
    printerOfflineReason =
      'OctoPrint is reachable, but the 3D printer serial connection is currently closed or offline (HTTP 409).';
  } else {
    printerOperational = false;
    printerOfflineReason = await readErrorMessage(
      printerRes,
      `Unable to read /api/printer (HTTP ${printerRes.status}).`,
    );
  }

  let files: OctoPrintFileEntry[] = [];
  let storageFreeBytes: number | null = null;
  let storageTotalBytes: number | null = null;
  if (filesRes && filesRes.ok) {
    const rawFiles = (await filesRes.json()) as OctoPrintFilesResponse;
    files = flattenGcodeFiles(Array.isArray(rawFiles.files) ? rawFiles.files : []);
    storageFreeBytes = typeof rawFiles.free === 'number' ? rawFiles.free : null;
    storageTotalBytes = typeof rawFiles.total === 'number' ? rawFiles.total : null;
  }

  return {
    fetchedAt: new Date().toISOString(),
    version,
    server,
    connection,
    printerOperational,
    printerOfflineReason,
    printer,
    job,
    files,
    storageFreeBytes,
    storageTotalBytes,
  };
}

/**
 * Sends an explicit user-confirmed job control command (`pause`, `resume`, or `cancel`)
 * via `POST /api/job`. Must only be invoked from an explicit human confirmation action.
 */
export async function sendUserConfirmedJobCommand(
  proxyBaseUrl: string,
  action: OctoPrintJobControlAction,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
  } = {},
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const base = normalizeProxyBaseUrl(proxyBaseUrl);
  const body =
    action === 'cancel'
      ? { command: 'cancel' }
      : { command: 'pause', action };

  const response = await fetchImpl(`${base}/api/job`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      [USER_CONFIRMED_HEADER]: 'true',
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (response.status === 204 || response.ok) {
    return;
  }

  throw new OctoPrintApiError(
    await readErrorMessage(
      response,
      `OctoPrint rejected "${action}" job command (HTTP ${response.status}).`,
    ),
    response.status,
  );
}

export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatFilamentLength(mm: number | null | undefined): string {
  if (typeof mm !== 'number' || !Number.isFinite(mm) || mm <= 0) {
    return '—';
  }
  if (mm >= 1000) {
    return `${(mm / 1000).toFixed(2)} m`;
  }
  return `${Math.round(mm)} mm`;
}

export function formatTempC(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  return `${value.toFixed(1)}°C`;
}
