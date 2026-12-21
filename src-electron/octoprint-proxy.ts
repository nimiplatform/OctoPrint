import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const OCTOPRINT_PROXY_PREFIX = '/_octoprint_proxy';
export const OCTOPRINT_USER_CONFIRMED_HEADER = 'x-octoprint-user-confirmed';

const MAX_REDIRECT_HOPS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST']);

const CREDENTIAL_REQUEST_HEADERS = [
  'authorization',
  'cookie',
  'x-api-key',
] as const;

const METHOD_OVERRIDE_HEADERS = [
  'x-http-method-override',
  'x-http-method',
  'x-method-override',
] as const;

const METHOD_OVERRIDE_QUERY_KEYS = new Set(['_method', 'method']);

// Client-supplied credential headers (X-Api-Key, Authorization, Cookie) are NEVER
// forwarded from the renderer; only the main process injects X-Api-Key for the
// selected printer origin.
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'cache-control',
  'content-type',
  'if-modified-since',
  'if-none-match',
] as const;

const CREDENTIAL_QUERY_KEYS = new Set([
  'access_token',
  'api_key',
  'apikey',
  'auth',
  'key',
  'password',
  'secret',
  'session',
  'token',
  'x-api-key',
  'x_api_key',
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  'clear-site-data',
  'connection',
  'content-security-policy',
  'content-security-policy-report-only',
  'keep-alive',
  'location',
  'proxy-authenticate',
  'proxy-authorization',
  'set-cookie',
  'set-cookie2',
  'strict-transport-security',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-frame-options',
]);

const BLOCKED_METADATA_HOSTS = new Set([
  '0.0.0.0',
  '100.100.100.200',
  '169.254.169.254',
  '169.254.170.2',
  '::',
  '[::]',
  '[::ffff:169.254.169.254]',
  '[::ffff:a9fe:a9fe]',
  '[::ffff:a9fe:aa02]',
  '[fd00:ec2::254]',
  'fd00:ec2::254',
  'instance-data',
  'metadata',
  'metadata.google.internal',
  'octoprint.invalid',
]);

const ALLOWED_GET_EXACT_API_SEGMENTS = new Set([
  'version',
  'server',
  'connection',
  'printer',
  'job',
  'files',
]);

const FORBIDDEN_HARDWARE_PRINTER_SUBPATHS = new Set([
  'bed',
  'chamber',
  'command',
  'printhead',
  'sd',
  'tool',
]);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  if (BLOCKED_METADATA_HOSTS.has(normalized)) {
    return true;
  }
  if (normalized.endsWith('.invalid')) {
    return true;
  }
  if (normalized.startsWith('169.254.')) {
    return true;
  }
  if (
    normalized.startsWith('[fe80:')
    || normalized.startsWith('fe80:')
    || normalized.startsWith('[::ffff:a9fe:')
  ) {
    return true;
  }
  return false;
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const tempPath = `${filePath}.tmp-${suffix}`;
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export class OctoPrintProxyValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'OctoPrintProxyValidationError';
    this.statusCode = statusCode;
  }
}

export type OctoPrintReconnectReason =
  | 'legacy-plaintext-purged'
  | 'encryption-unavailable'
  | 'session-only-reconnect';

export interface OctoPrintReconnectHint {
  readonly serverUrl: string;
  readonly label: string;
  readonly reason: OctoPrintReconnectReason;
}

export interface OctoPrintSecretCipher {
  readonly isAvailable: () => boolean;
  readonly encrypt: (plaintext: string) => string;
  readonly decrypt: (ciphertext: string) => string;
}

export interface OctoPrintConnectionProfile {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly apiKey: string;
  readonly label: string;
  readonly updatedAt: string;
  readonly sessionOnly: boolean;
}

export interface OctoPrintPublicConnectionProfile {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly label: string;
  readonly hasApiKey: true;
  readonly updatedAt: string;
  readonly sessionOnly: boolean;
}

export interface ParsedOctoPrintProxyTarget {
  readonly targetOrigin: string;
  readonly targetUrl: URL;
  readonly canonicalPathSegments: readonly string[];
  readonly canonicalPathname: string;
  readonly rawRestPathname: string;
}

export interface OctoPrintProxyHandlerOptions {
  readonly allowlist: OctoPrintOriginAllowlist;
  readonly activeServerUrl?: string | null;
  readonly getActiveAuthHeaders?: (origin: string) => Record<string, string> | null;
  readonly getActiveServerBasePath?: (origin: string) => string | null;
  readonly fetchImpl?: typeof fetch;
  readonly rendererOrigin: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface OctoPrintConnectionTestResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly serverUrl?: string;
  readonly serverOrigin?: string;
  readonly version?: {
    readonly api: string;
    readonly server: string;
    readonly text: string;
  };
  readonly server?: {
    readonly version: string;
    readonly safemode: string | null;
  } | null;
  readonly connection?: {
    readonly state: string;
    readonly port: string | null;
    readonly baudrate: number | null;
    readonly printerProfile: string | null;
  } | null;
  readonly error?: string;
}

export function isOctoPrintProxyPathname(pathname: string): boolean {
  return pathname === OCTOPRINT_PROXY_PREFIX || pathname.startsWith(`${OCTOPRINT_PROXY_PREFIX}/`);
}

export function parseCanonicalPathSegments(rawPathname: string): readonly string[] {
  if (typeof rawPathname !== 'string' || hasControlChars(rawPathname)) {
    throw new OctoPrintProxyValidationError(
      'Proxy target path contains control characters.',
      400,
    );
  }
  if (rawPathname.includes('\\')) {
    throw new OctoPrintProxyValidationError(
      'Proxy target path contains forbidden characters.',
      400,
    );
  }

  const trimmedStart = rawPathname.startsWith('/') ? rawPathname.slice(1) : rawPathname;
  if (trimmedStart === '') {
    return [];
  }

  const rawSegments = trimmedStart.split('/');
  const canonical: string[] = [];

  for (let i = 0; i < rawSegments.length; i += 1) {
    const rawSegment = rawSegments[i] ?? '';
    if (rawSegment === '') {
      if (i === rawSegments.length - 1) {
        continue;
      }
      throw new OctoPrintProxyValidationError(
        'Proxy target path contains empty segments.',
        400,
      );
    }

    if (/%2f|%5c|%00/iu.test(rawSegment)) {
      throw new OctoPrintProxyValidationError(
        'Proxy target path segment contains encoded path separators or NUL bytes.',
        400,
      );
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new OctoPrintProxyValidationError(
        'Proxy target path segment has invalid percent-encoding.',
        400,
      );
    }

    if (decoded.includes('\0') || hasControlChars(decoded)) {
      throw new OctoPrintProxyValidationError(
        'Proxy target path segment contains control characters.',
        400,
      );
    }

    if (decoded.includes('/') || decoded.includes('\\')) {
      throw new OctoPrintProxyValidationError(
        'Proxy target path segment contains forbidden path separators.',
        400,
      );
    }

    if (decoded === '.' || decoded === '..') {
      throw new OctoPrintProxyValidationError(
        'Proxy target path must not contain dot traversal segments.',
        400,
      );
    }

    if (/%2f|%5c|%00|%2e/iu.test(decoded)) {
      throw new OctoPrintProxyValidationError(
        'Proxy target path segment contains double-encoded path sequences.',
        400,
      );
    }

    canonical.push(decoded);
  }

  return canonical;
}

function buildCanonicalPathname(segments: readonly string[]): string {
  if (segments.length === 0) {
    return '/';
  }
  return `/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`;
}

export function validateOctoPrintServerOrigin(rawUrl: string): string {
  if (typeof rawUrl !== 'string') {
    throw new OctoPrintProxyValidationError('OctoPrint server URL must be a string.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlChars(trimmed)) {
    throw new OctoPrintProxyValidationError(
      'OctoPrint server URL is empty or contains invalid characters.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OctoPrintProxyValidationError(
      'OctoPrint server URL must be a valid absolute http:// or https:// URL.',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OctoPrintProxyValidationError(
      'Only http:// and https:// OctoPrint server URLs are allowed.',
    );
  }

  if (parsed.username || parsed.password) {
    throw new OctoPrintProxyValidationError(
      'OctoPrint server URL must not embed credentials; provide your API key separately.',
    );
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new OctoPrintProxyValidationError(
      `OctoPrint host "${parsed.hostname}" is blocked by security policy.`,
      403,
    );
  }

  if (isOctoPrintProxyPathname(parsed.pathname)) {
    throw new OctoPrintProxyValidationError(
      'OctoPrint server URL cannot target the local proxy path.',
    );
  }

  return parsed.origin;
}

export function normalizeOctoPrintServerUrl(rawUrl: string): string {
  const origin = validateOctoPrintServerOrigin(rawUrl);
  const parsed = new URL(rawUrl.trim());
  if (parsed.search || parsed.hash) {
    throw new OctoPrintProxyValidationError(
      'OctoPrint server URL must not contain query parameters or hash fragments.',
    );
  }
  const canonicalSegments = parseCanonicalPathSegments(parsed.pathname);
  const subpath = canonicalSegments.length > 0 ? buildCanonicalPathname(canonicalSegments) : '';
  return `${origin}${subpath}`;
}

export function validateOctoPrintApiKey(rawKey: unknown): string {
  if (typeof rawKey !== 'string') {
    throw new OctoPrintProxyValidationError('OctoPrint API key is required.');
  }
  const trimmed = rawKey.trim();
  if (!trimmed || trimmed.length > 512 || hasControlChars(trimmed)) {
    throw new OctoPrintProxyValidationError(
      'OctoPrint API key must be a non-empty key without control characters.',
    );
  }
  return trimmed;
}

export function toPublicConnectionProfile(
  profile: OctoPrintConnectionProfile,
): OctoPrintPublicConnectionProfile {
  return {
    serverUrl: profile.serverUrl,
    serverOrigin: profile.serverOrigin,
    label: profile.label,
    hasApiKey: true,
    updatedAt: profile.updatedAt,
    sessionOnly: profile.sessionOnly,
  };
}

export class OctoPrintOriginAllowlist {
  private readonly origins = new Set<string>();
  private readonly storageFilePath: string | null;

  constructor(storageFilePath: string | null = null, initialUrls: readonly string[] = []) {
    this.storageFilePath = storageFilePath;
    for (const rawUrl of initialUrls) {
      try {
        this.origins.add(validateOctoPrintServerOrigin(rawUrl));
      } catch {
        // Ignore invalid initial entries.
      }
    }
  }

  async allowOrigin(rawUrl: string): Promise<string> {
    const canonical = validateOctoPrintServerOrigin(rawUrl);
    if (!this.origins.has(canonical)) {
      this.origins.add(canonical);
      await this.persist();
    }
    return canonical;
  }

  isAllowed(origin: string): boolean {
    try {
      const canonical = validateOctoPrintServerOrigin(origin);
      return this.origins.has(canonical);
    } catch {
      return false;
    }
  }

  list(): readonly string[] {
    return [...this.origins].sort();
  }

  async load(): Promise<void> {
    if (!this.storageFilePath) {
      return;
    }
    try {
      const raw = await readFile(this.storageFilePath, 'utf8');
      const parsed = JSON.parse(raw) as { origins?: unknown };
      if (!Array.isArray(parsed?.origins)) {
        this.origins.clear();
        return;
      }
      this.origins.clear();
      for (const item of parsed.origins) {
        if (typeof item !== 'string') {
          continue;
        }
        try {
          this.origins.add(validateOctoPrintServerOrigin(item));
        } catch {
          // Skip invalid or retired origins.
        }
      }
    } catch {
      // Allowlist file does not exist yet on fresh install or is unreadable.
      this.origins.clear();
    }
  }

  async syncOrigins(rawUrls: readonly string[]): Promise<readonly string[]> {
    const next = new Set<string>();
    for (const item of rawUrls) {
      if (typeof item !== 'string' || !item.trim()) {
        continue;
      }
      next.add(validateOctoPrintServerOrigin(item));
    }
    this.origins.clear();
    for (const origin of next) {
      this.origins.add(origin);
    }
    await this.persist();
    return this.list();
  }

  async clear(): Promise<void> {
    this.origins.clear();
    if (this.storageFilePath) {
      await rm(this.storageFilePath, { force: true }).catch(() => undefined);
    }
  }

  private async persist(): Promise<void> {
    if (!this.storageFilePath) {
      return;
    }
    await writeFileAtomic(
      this.storageFilePath,
      `${JSON.stringify({ origins: this.list() }, null, 2)}\n`,
    );
  }
}

interface StoredConnectionFilePayload {
  readonly serverUrl?: unknown;
  readonly serverOrigin?: unknown;
  readonly label?: unknown;
  readonly apiKey?: unknown;
  readonly apiKeyEncrypted?: unknown;
  readonly updatedAt?: unknown;
}

export class OctoPrintConnectionStore {
  private profile: OctoPrintConnectionProfile | null = null;
  private reconnectHint: OctoPrintReconnectHint | null = null;
  private readonly storageFilePath: string | null;
  private readonly allowlist: OctoPrintOriginAllowlist;
  private readonly cipher?: OctoPrintSecretCipher;

  constructor(
    storageFilePath: string | null,
    allowlist: OctoPrintOriginAllowlist,
    cipher?: OctoPrintSecretCipher,
  ) {
    this.storageFilePath = storageFilePath;
    this.allowlist = allowlist;
    this.cipher = cipher;
  }

  private async writeDiskPayload(payload: Record<string, unknown>): Promise<void> {
    if (!this.storageFilePath) {
      return;
    }
    await writeFileAtomic(this.storageFilePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  async load(): Promise<OctoPrintConnectionProfile | null> {
    if (!this.storageFilePath) {
      await this.allowlist.syncOrigins(this.profile ? [this.profile.serverOrigin] : []);
      return this.profile;
    }

    let raw: string;
    try {
      raw = await readFile(this.storageFilePath, 'utf8');
    } catch {
      this.profile = null;
      this.reconnectHint = null;
      await this.allowlist.syncOrigins([]);
      return null;
    }

    try {
      const parsed = JSON.parse(raw) as StoredConnectionFilePayload | null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid OctoPrint connection payload.');
      }

      const serverUrl = normalizeOctoPrintServerUrl(
        typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
      );
      const serverOrigin = new URL(serverUrl).origin;
      const rawLabel = typeof parsed.label === 'string' ? parsed.label.trim() : '';
      const label = rawLabel && !hasControlChars(rawLabel)
        ? rawLabel.slice(0, 80)
        : new URL(serverUrl).host;
      const updatedAt =
        typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
          ? parsed.updatedAt.trim()
          : new Date().toISOString();

      const hasLegacyPlaintext =
        typeof parsed.apiKey === 'string' && parsed.apiKey.trim().length > 0;
      const hasEncryptedField =
        typeof parsed.apiKeyEncrypted === 'string' && parsed.apiKeyEncrypted.trim().length > 0;

      let apiKey: string | null = null;
      if (hasEncryptedField && this.cipher?.isAvailable()) {
        try {
          apiKey = validateOctoPrintApiKey(
            this.cipher.decrypt((parsed.apiKeyEncrypted as string).trim()),
          );
        } catch {
          apiKey = null;
        }
      }

      if (apiKey) {
        if (hasLegacyPlaintext || 'apiKey' in parsed) {
          await this.writeDiskPayload({
            serverUrl,
            serverOrigin,
            label,
            apiKeyEncrypted: (parsed.apiKeyEncrypted as string).trim(),
            updatedAt,
          });
        }
        this.profile = {
          serverUrl,
          serverOrigin,
          apiKey,
          label,
          updatedAt,
          sessionOnly: false,
        };
        this.reconnectHint = null;
        await this.allowlist.syncOrigins([serverOrigin]);
        return this.profile;
      }

      // Fail closed: never accept plaintext apiKey from disk. Purge legacy plaintext keys
      // and clear the proxy allowlist until the operator reconnects.
      this.profile = null;
      if (hasLegacyPlaintext || 'apiKey' in parsed) {
        await this.writeDiskPayload({
          serverUrl,
          serverOrigin,
          label,
          updatedAt,
        });
        this.reconnectHint = {
          serverUrl,
          label,
          reason: 'legacy-plaintext-purged',
        };
      } else if (hasEncryptedField) {
        this.reconnectHint = {
          serverUrl,
          label,
          reason: 'encryption-unavailable',
        };
      } else {
        this.reconnectHint = {
          serverUrl,
          label,
          reason: 'session-only-reconnect',
        };
      }

      await this.allowlist.syncOrigins([]);
      return null;
    } catch {
      // Corrupted or unparseable connection file: purge if it may hold a legacy plaintext key,
      // clear profile, and clear stale proxy allowlist (fail-closed).
      if (raw.includes('apiKey')) {
        await rm(this.storageFilePath, { force: true }).catch(() => undefined);
      }
      this.profile = null;
      this.reconnectHint = null;
      await this.allowlist.syncOrigins([]);
      return null;
    }
  }

  get(): OctoPrintConnectionProfile | null {
    return this.profile;
  }

  getPublicProfile(): OctoPrintPublicConnectionProfile | null {
    return this.profile ? toPublicConnectionProfile(this.profile) : null;
  }

  getReconnectHint(): OctoPrintReconnectHint | null {
    return this.reconnectHint;
  }

  getBasePathnameForOrigin(origin: string): string | null {
    if (!this.profile) {
      return null;
    }
    try {
      const normalizedOrigin = validateOctoPrintServerOrigin(origin);
      if (normalizedOrigin !== this.profile.serverOrigin) {
        return null;
      }
      return new URL(this.profile.serverUrl).pathname;
    } catch {
      return null;
    }
  }

  getAuthHeadersForOrigin(origin: string): Record<string, string> | null {
    if (!this.profile) {
      return null;
    }
    try {
      const normalizedOrigin = validateOctoPrintServerOrigin(origin);
      if (normalizedOrigin !== this.profile.serverOrigin) {
        return null;
      }
    } catch {
      return null;
    }
    return {
      'x-api-key': this.profile.apiKey,
    };
  }

  async save(input: {
    readonly serverUrl: string;
    readonly apiKey: string;
    readonly label?: string;
  }): Promise<OctoPrintConnectionProfile> {
    const serverUrl = normalizeOctoPrintServerUrl(input.serverUrl);
    const serverOrigin = new URL(serverUrl).origin;
    const apiKey = validateOctoPrintApiKey(input.apiKey);
    const rawLabel = typeof input.label === 'string' ? input.label.trim() : '';
    const label = rawLabel && !hasControlChars(rawLabel)
      ? rawLabel.slice(0, 80)
      : new URL(serverUrl).host;

    let encryptedKey: string | null = null;
    if (this.cipher?.isAvailable()) {
      try {
        const candidate = this.cipher.encrypt(apiKey);
        if (typeof candidate === 'string' && candidate.trim()) {
          encryptedKey = candidate.trim();
        }
      } catch {
        encryptedKey = null;
      }
    }
    const sessionOnly = encryptedKey === null;

    const next: OctoPrintConnectionProfile = {
      serverUrl,
      serverOrigin,
      apiKey,
      label,
      updatedAt: new Date().toISOString(),
      sessionOnly,
    };

    this.profile = next;
    this.reconnectHint = null;
    try {
      if (this.storageFilePath) {
        // Security invariant: NEVER write plaintext apiKey to disk.
        // When safeStorage is available, persist encrypted ciphertext (0o600, atomic rename).
        // When safeStorage is unavailable, fail closed to session-only memory and overwrite
        // any stale legacy plaintext file with non-sensitive server metadata only.
        await this.writeDiskPayload({
          serverUrl: next.serverUrl,
          serverOrigin: next.serverOrigin,
          label: next.label,
          ...(encryptedKey ? { apiKeyEncrypted: encryptedKey } : {}),
          updatedAt: next.updatedAt,
        });
      }
      await this.allowlist.syncOrigins([serverOrigin]);
    } catch (error) {
      // Fail closed if persisting connection state or allowlist fails during connect/switch.
      this.profile = null;
      await this.allowlist.clear().catch(() => undefined);
      throw error;
    }

    return next;
  }

  async clear(): Promise<void> {
    this.profile = null;
    this.reconnectHint = null;
    await this.allowlist.clear();
    if (this.storageFilePath) {
      await rm(this.storageFilePath, { force: true }).catch(() => undefined);
    }
  }
}

export function encodeOctoPrintProxyBaseUrl(rawServerUrl: string, proxyOrigin: string): string {
  const trimmed = rawServerUrl.trim();
  const normalizedProxyOrigin = new URL(proxyOrigin).origin;
  const existingPrefix = `${normalizedProxyOrigin}${OCTOPRINT_PROXY_PREFIX}/`;
  if (trimmed.startsWith(existingPrefix)) {
    return trimmed.replace(/\/+$/u, '');
  }

  const normalizedServerUrl = normalizeOctoPrintServerUrl(trimmed);
  const parsed = new URL(normalizedServerUrl);
  const scheme = parsed.protocol === 'https:' ? 'https' : 'http';
  const hostSegment = parsed.hostname.includes(':')
    ? encodeURIComponent(parsed.host)
    : parsed.host;
  const cleanSubpath = parsed.pathname.replace(/\/+$/u, '');
  const subpath = cleanSubpath === '/' ? '' : cleanSubpath;

  return `${normalizedProxyOrigin}${OCTOPRINT_PROXY_PREFIX}/${scheme}/${hostSegment}${subpath}`;
}

export function parseOctoPrintProxyRequestUrl(
  requestUrl: URL,
  activeServerUrl?: string | null,
): ParsedOctoPrintProxyTarget {
  const rawHref = requestUrl.href;
  if (hasControlChars(rawHref)) {
    throw new OctoPrintProxyValidationError('Proxy request URL contains control characters.');
  }

  const prefixWithSlash = `${OCTOPRINT_PROXY_PREFIX}/`;
  if (!requestUrl.pathname.startsWith(prefixWithSlash)) {
    throw new OctoPrintProxyValidationError('Invalid OctoPrint proxy path prefix.');
  }

  const remainder = requestUrl.pathname.slice(prefixWithSlash.length);

  // Shorthand route: /_octoprint_proxy/api/... resolves strictly against the active configured host.
  if (remainder.startsWith('api/')) {
    if (!activeServerUrl) {
      throw new OctoPrintProxyValidationError(
        'No OctoPrint host is currently configured.',
        403,
      );
    }
    const normalizedBase = normalizeOctoPrintServerUrl(activeServerUrl);
    const baseParsed = new URL(normalizedBase);
    const baseSegments = parseCanonicalPathSegments(baseParsed.pathname);
    const rawRestPathname = `/${remainder}`;
    const restSegments = parseCanonicalPathSegments(rawRestPathname);
    const canonicalPathSegments = [...baseSegments, ...restSegments];
    const canonicalPathname = buildCanonicalPathname(canonicalPathSegments);

    const targetUrl = new URL(baseParsed.origin);
    targetUrl.pathname = canonicalPathname;
    targetUrl.search = requestUrl.search;
    if (targetUrl.origin !== baseParsed.origin) {
      throw new OctoPrintProxyValidationError('Resolved target URL escaped target origin.', 403);
    }
    return {
      targetOrigin: baseParsed.origin,
      targetUrl,
      canonicalPathSegments,
      canonicalPathname,
      rawRestPathname:
        baseSegments.length > 0
          ? `${buildCanonicalPathname(baseSegments)}${rawRestPathname}`
          : rawRestPathname,
    };
  }

  const segments = remainder.split('/');
  const schemeSegment = segments[0] ?? '';
  const rawHostSegment = segments[1] ?? '';

  if (schemeSegment !== 'http' && schemeSegment !== 'https') {
    throw new OctoPrintProxyValidationError('Proxy scheme segment must be http or https.');
  }
  if (!rawHostSegment) {
    throw new OctoPrintProxyValidationError('Proxy target host segment is missing.');
  }

  let decodedHost: string;
  try {
    decodedHost = decodeURIComponent(rawHostSegment);
  } catch {
    throw new OctoPrintProxyValidationError(
      'Proxy target host segment has invalid percent-encoding.',
    );
  }

  if (!decodedHost || hasControlChars(decodedHost) || /[\\/?#@\s]/u.test(decodedHost)) {
    throw new OctoPrintProxyValidationError(
      'Proxy target host segment contains forbidden characters.',
    );
  }

  let candidateBase: URL;
  try {
    candidateBase = new URL(`${schemeSegment}://${decodedHost}`);
  } catch {
    throw new OctoPrintProxyValidationError('Proxy target host is not a valid origin.');
  }

  if (
    candidateBase.host.toLowerCase() !== decodedHost.toLowerCase()
    || candidateBase.pathname !== '/'
  ) {
    throw new OctoPrintProxyValidationError(
      'Proxy target host failed canonical host verification.',
    );
  }

  const targetOrigin = validateOctoPrintServerOrigin(candidateBase.origin);
  const restSegments = segments.slice(2);
  const rawRestPathname = restSegments.length > 0 ? `/${restSegments.join('/')}` : '/';
  const canonicalPathSegments = parseCanonicalPathSegments(rawRestPathname);
  const canonicalPathname = buildCanonicalPathname(canonicalPathSegments);

  const targetUrl = new URL(targetOrigin);
  targetUrl.pathname = canonicalPathname;
  targetUrl.search = requestUrl.search;

  if (targetUrl.origin !== targetOrigin) {
    throw new OctoPrintProxyValidationError('Resolved target URL escaped target origin.', 403);
  }

  return {
    targetOrigin,
    targetUrl,
    canonicalPathSegments,
    canonicalPathname,
    rawRestPathname,
  };
}

function assertNoMethodOverrideSmuggling(headers: Headers, url: URL): void {
  for (const headerName of METHOD_OVERRIDE_HEADERS) {
    if (headers.has(headerName)) {
      throw new OctoPrintProxyValidationError(
        `HTTP method override header "${headerName}" is forbidden by hardware safety policy.`,
        403,
      );
    }
  }
  for (const key of url.searchParams.keys()) {
    if (METHOD_OVERRIDE_QUERY_KEYS.has(key.trim().toLowerCase())) {
      throw new OctoPrintProxyValidationError(
        `HTTP method override query parameter "${key}" is forbidden by hardware safety policy.`,
        403,
      );
    }
  }
}

function hasPercentEncodedControlPrefix(
  rawPathname: string,
  baseSegmentCount: number,
  expectedControlSegments: readonly string[],
): boolean {
  const trimmed = rawPathname.startsWith('/') ? rawPathname.slice(1) : rawPathname;
  const rawParts = trimmed.split('/').filter((part, idx, arr) => part !== '' || idx !== arr.length - 1);
  for (let i = 0; i < expectedControlSegments.length; i += 1) {
    const rawSeg = rawParts[baseSegmentCount + i];
    if (rawSeg !== expectedControlSegments[i]) {
      return true;
    }
  }
  return false;
}

/**
 * Enforces OctoPrint Companion's strict read-only default & hardware safety policy:
 * - Canonicalizes path segments and base path before policy checks (defeating percent-encoding,
 *   traversal, empty segment, and subpath smuggling).
 * - Unconditionally blocks ALL printer motion, heating, G-code, SD, and print-start endpoints
 *   (`/api/printer/command`, `/api/printer/tool`, `/api/printer/bed`, `/api/printer/chamber`,
 *   `/api/printer/printhead`, `/api/printer/sd`, `/api/files/*` writes, `/api/job` start/restart).
 * - Only permits explicit human-confirmed `POST /api/job` (`pause`, `resume`, `cancel`) and
 *   re-serializes the exact canonical JSON body so duplicate-key/payload smuggling is impossible.
 */
export function enforceOctoPrintHardwareSafetyPolicy(
  method: string,
  rawOrCanonicalPathname: string,
  headers: Headers,
  bufferedBody?: ArrayBuffer,
  configuredBasePathname = '/',
): { readonly canonicalPostBody?: ArrayBuffer } {
  const normalizedMethod = method.toUpperCase();
  const segments = parseCanonicalPathSegments(rawOrCanonicalPathname);
  const baseSegments = parseCanonicalPathSegments(configuredBasePathname);

  const matchesBasePath =
    segments.length >= baseSegments.length
    && baseSegments.every((seg, idx) => segments[idx] === seg);

  if (!matchesBasePath) {
    throw new OctoPrintProxyValidationError(
      'OctoPrint request path is outside the configured printer server base path.',
      403,
    );
  }

  const relativeSegments = segments.slice(baseSegments.length);
  const seg0 = relativeSegments[0] ?? '';
  const seg1 = relativeSegments[1] ?? '';
  const seg2 = relativeSegments[2] ?? '';
  const seg0Lower = seg0.toLowerCase();
  const seg1Lower = seg1.toLowerCase();
  const seg2Lower = seg2.toLowerCase();

  // Explicit hardware danger rejection (case-insensitive on canonical decoded segments)
  if (
    seg0Lower === 'api'
    && seg1Lower === 'printer'
    && relativeSegments.length >= 3
    && FORBIDDEN_HARDWARE_PRINTER_SUBPATHS.has(seg2Lower)
  ) {
    throw new OctoPrintProxyValidationError(
      `Hardware motion, heating, and G-code endpoint "/api/printer/${seg2Lower}" is strictly blocked by OctoPrint Companion safety policy.`,
      403,
    );
  }

  if (normalizedMethod === 'GET' || normalizedMethod === 'HEAD') {
    const isExactAllowedGet =
      relativeSegments.length === 2
      && seg0 === 'api'
      && ALLOWED_GET_EXACT_API_SEGMENTS.has(seg1);

    const isAllowedFileRead =
      relativeSegments.length >= 3
      && seg0 === 'api'
      && seg1 === 'files'
      && (seg2 === 'local' || seg2 === 'sdcard');

    if (isExactAllowedGet || isAllowedFileRead) {
      const expectedPrefix = isAllowedFileRead ? ['api', 'files', seg2] : ['api', seg1];
      if (hasPercentEncodedControlPrefix(rawOrCanonicalPathname, baseSegments.length, expectedPrefix)) {
        throw new OctoPrintProxyValidationError(
          'Percent-encoded API control segments are forbidden by OctoPrint Companion safety policy.',
          403,
        );
      }
      return {};
    }

    throw new OctoPrintProxyValidationError(
      `OctoPrint endpoint "${buildCanonicalPathname(relativeSegments)}" is not permitted by companion security policy.`,
      403,
    );
  }

  if (normalizedMethod === 'POST') {
    const isExactJobEndpoint =
      relativeSegments.length === 2
      && seg0 === 'api'
      && seg1 === 'job';

    if (!isExactJobEndpoint) {
      throw new OctoPrintProxyValidationError(
        `OctoPrint POST "${buildCanonicalPathname(relativeSegments)}" is strictly forbidden by hardware safety policy; only user-confirmed POST /api/job pause/resume/cancel is permitted.`,
        403,
      );
    }

    if (hasPercentEncodedControlPrefix(rawOrCanonicalPathname, baseSegments.length, ['api', 'job'])) {
      throw new OctoPrintProxyValidationError(
        'Percent-encoded POST /api/job path is forbidden by hardware safety policy.',
        403,
      );
    }

    if (headers.get(OCTOPRINT_USER_CONFIRMED_HEADER) !== 'true') {
      throw new OctoPrintProxyValidationError(
        'Physical printer job control requires explicit user confirmation.',
        403,
      );
    }

    if (!bufferedBody || bufferedBody.byteLength === 0 || bufferedBody.byteLength > 4096) {
      throw new OctoPrintProxyValidationError('Invalid POST /api/job command payload.', 400);
    }

    let decodedText: string;
    let parsed: unknown;
    try {
      decodedText = new TextDecoder('utf-8', { fatal: true }).decode(bufferedBody);
      parsed = JSON.parse(decodedText);
    } catch {
      throw new OctoPrintProxyValidationError('POST /api/job body must be valid UTF-8 JSON.', 400);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new OctoPrintProxyValidationError('POST /api/job body must be a JSON object.', 400);
    }

    const body = parsed as Record<string, unknown>;
    const keys = Object.keys(body);

    if (body.command === 'cancel' && keys.length === 1) {
      const serialized = new TextEncoder().encode(JSON.stringify({ command: 'cancel' }));
      return { canonicalPostBody: serialized.buffer as ArrayBuffer };
    }

    if (
      body.command === 'pause'
      && (body.action === 'pause' || body.action === 'resume')
      && keys.length === 2
      && keys.every((k) => k === 'command' || k === 'action')
    ) {
      const serialized = new TextEncoder().encode(
        JSON.stringify({ command: 'pause', action: body.action }),
      );
      return { canonicalPostBody: serialized.buffer as ArrayBuffer };
    }

    throw new OctoPrintProxyValidationError(
      'Only user-confirmed pause, resume, and cancel commands are permitted on POST /api/job; print-start and restart commands are blocked.',
      403,
    );
  }

  throw new OctoPrintProxyValidationError(`Unsupported HTTP method: ${normalizedMethod}`, 405);
}

function stripCrossOriginQueryCredentials(
  sourceUrl: URL,
  targetUrl: URL,
  activeSecrets: readonly string[],
): void {
  const sourceValues = new Map<string, Set<string>>();
  for (const [key, value] of sourceUrl.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (!CREDENTIAL_QUERY_KEYS.has(lower)) {
      continue;
    }
    let values = sourceValues.get(lower);
    if (!values) {
      values = new Set<string>();
      sourceValues.set(lower, values);
    }
    values.add(value);
  }

  const keysToDelete = new Set<string>();
  for (const [key, value] of targetUrl.searchParams.entries()) {
    const lower = key.toLowerCase();
    const isKnownCredentialKey = CREDENTIAL_QUERY_KEYS.has(lower);
    const echoedFromSource = sourceValues.get(lower)?.has(value) ?? false;
    const containsActiveSecret = activeSecrets.some(
      (secret) => secret.length > 0 && value.includes(secret),
    );
    if (isKnownCredentialKey || echoedFromSource || containsActiveSecret) {
      keysToDelete.add(key);
    }
  }
  for (const key of keysToDelete) {
    targetUrl.searchParams.delete(key);
  }
}

export async function handleOctoPrintProxyRequest(
  request: Request,
  options: OctoPrintProxyHandlerOptions,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const secFetchSite = request.headers.get('sec-fetch-site');
  const requestOrigin = request.headers.get('origin');

  if (
    secFetchSite === 'cross-site'
    || (requestOrigin !== null && requestOrigin !== options.rendererOrigin)
  ) {
    return Response.json(
      { error: 'Cross-origin access to OctoPrint proxy is forbidden.' },
      { status: 403 },
    );
  }

  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (!ALLOWED_METHODS.has(method)) {
    return Response.json({ error: `Unsupported HTTP method: ${method}` }, { status: 405 });
  }

  const requestUrl = new URL(request.url);
  try {
    assertNoMethodOverrideSmuggling(request.headers, requestUrl);
  } catch (error) {
    const status = error instanceof OctoPrintProxyValidationError ? error.statusCode : 403;
    const message = error instanceof Error ? error.message : 'Forbidden OctoPrint request.';
    return Response.json({ error: message }, { status });
  }

  let parsedTarget: ParsedOctoPrintProxyTarget;
  try {
    parsedTarget = parseOctoPrintProxyRequestUrl(requestUrl, options.activeServerUrl);
  } catch (error) {
    const status = error instanceof OctoPrintProxyValidationError ? error.statusCode : 400;
    const message = error instanceof Error ? error.message : 'Invalid OctoPrint proxy URL.';
    return Response.json({ error: message }, { status });
  }

  if (!options.allowlist.isAllowed(parsedTarget.targetOrigin)) {
    return Response.json(
      { error: 'Target OctoPrint host origin is not authorized.' },
      { status: 403 },
    );
  }

  // Enforce strict selected-printer origin binding when activeServerUrl is provided.
  let configuredBasePathname = '/';
  if (options.activeServerUrl !== undefined) {
    if (!options.activeServerUrl) {
      return Response.json(
        { error: 'No OctoPrint printer host is currently connected.' },
        { status: 403 },
      );
    }
    try {
      const normalizedActive = normalizeOctoPrintServerUrl(options.activeServerUrl);
      const parsedActive = new URL(normalizedActive);
      if (parsedActive.origin !== parsedTarget.targetOrigin) {
        return Response.json(
          { error: 'Target OctoPrint origin does not match the selected printer host.' },
          { status: 403 },
        );
      }
      configuredBasePathname = parsedActive.pathname;
    } catch {
      return Response.json(
        { error: 'Active OctoPrint server configuration is invalid.' },
        { status: 403 },
      );
    }
  } else if (options.getActiveServerBasePath) {
    const basePath = options.getActiveServerBasePath(parsedTarget.targetOrigin);
    if (basePath === null) {
      return Response.json(
        { error: 'Target OctoPrint origin does not match the selected printer host.' },
        { status: 403 },
      );
    }
    configuredBasePathname = basePath;
  }

  const mainProcessAuthHeaders = options.getActiveAuthHeaders?.(parsedTarget.targetOrigin) ?? null;
  if (!mainProcessAuthHeaders) {
    return Response.json(
      {
        error:
          'No active OctoPrint API credentials are available for this origin. Connect to your OctoPrint host first.',
      },
      { status: 401 },
    );
  }

  const forwardedHeaders = new Headers();
  for (const headerName of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(headerName);
    if (value && !hasControlChars(value)) {
      forwardedHeaders.set(headerName, value);
    }
  }
  forwardedHeaders.set('accept-encoding', 'identity');

  const activeSecrets: string[] = [];
  let injectedApiKey = false;
  for (const [key, value] of Object.entries(mainProcessAuthHeaders)) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed && !hasControlChars(trimmed)) {
      forwardedHeaders.set(key, trimmed);
      activeSecrets.push(trimmed);
      if (key.toLowerCase() === 'x-api-key') {
        injectedApiKey = true;
      }
    }
  }
  if (!injectedApiKey) {
    return Response.json(
      {
        error:
          'Active OctoPrint API key is missing or invalid. Reconnect to your OctoPrint host.',
      },
      { status: 401 },
    );
  }

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bufferedBody = hasBody && request.body ? await request.arrayBuffer() : undefined;

  let validatedBody = bufferedBody;
  try {
    const policyOutcome = enforceOctoPrintHardwareSafetyPolicy(
      method,
      parsedTarget.rawRestPathname,
      request.headers,
      bufferedBody,
      configuredBasePathname,
    );
    if (policyOutcome.canonicalPostBody !== undefined) {
      validatedBody = policyOutcome.canonicalPostBody;
      forwardedHeaders.set('content-type', 'application/json');
    }
  } catch (error) {
    const status = error instanceof OctoPrintProxyValidationError ? error.statusCode : 403;
    const message = error instanceof Error ? error.message : 'Forbidden OctoPrint request.';
    return Response.json({ error: message }, { status });
  }

  const signals: AbortSignal[] = [request.signal];
  if (options.signal) {
    signals.push(options.signal);
  }
  if (options.timeoutMs && options.timeoutMs > 0) {
    signals.push(AbortSignal.timeout(options.timeoutMs));
  }
  const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  let currentUrl = parsedTarget.targetUrl;
  let currentMethod = method;
  let currentBody = validatedBody;
  let upstream: Response | undefined;

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      upstream = await fetchImpl(currentUrl, {
        headers: forwardedHeaders,
        method: currentMethod,
        ...(currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD'
          ? { body: currentBody }
          : {}),
        redirect: 'manual',
        signal: combinedSignal,
      });

      if (!REDIRECT_STATUSES.has(upstream.status)) {
        break;
      }

      const locationHeader = upstream.headers.get('location');
      void upstream.body?.cancel().catch(() => undefined);

      if (!locationHeader || hop === MAX_REDIRECT_HOPS) {
        return Response.json(
          { error: 'Upstream OctoPrint server returned an invalid or excessive redirect.' },
          { status: 502 },
        );
      }

      let nextUrl: URL;
      let rawNextPathname: string;
      try {
        nextUrl = new URL(locationHeader, currentUrl);
        validateOctoPrintServerOrigin(nextUrl.origin);
        rawNextPathname = nextUrl.pathname;
        const canonicalNextSegments = parseCanonicalPathSegments(rawNextPathname);
        nextUrl.pathname = buildCanonicalPathname(canonicalNextSegments);
      } catch (error) {
        const status = error instanceof OctoPrintProxyValidationError ? error.statusCode : 403;
        return Response.json(
          { error: 'Upstream redirect target was blocked by security policy.' },
          { status },
        );
      }

      if (!options.allowlist.isAllowed(nextUrl.origin)) {
        return Response.json(
          { error: 'Upstream redirect to an unconfigured host origin is forbidden.' },
          { status: 403 },
        );
      }

      if (
        upstream.status === 303
        || ((upstream.status === 301 || upstream.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
        forwardedHeaders.delete('content-type');
      }

      if (nextUrl.origin !== currentUrl.origin) {
        if (currentBody !== undefined || (currentMethod !== 'GET' && currentMethod !== 'HEAD')) {
          return Response.json(
            { error: 'Upstream cross-origin redirect with request body is forbidden.' },
            { status: 403 },
          );
        }
        for (const headerName of CREDENTIAL_REQUEST_HEADERS) {
          forwardedHeaders.delete(headerName);
        }
        stripCrossOriginQueryCredentials(currentUrl, nextUrl, activeSecrets);
      }

      try {
        assertNoMethodOverrideSmuggling(new Headers(), nextUrl);
        const redirectBasePathname =
          nextUrl.origin === parsedTarget.targetOrigin ? configuredBasePathname : '/';
        const redirectOutcome = enforceOctoPrintHardwareSafetyPolicy(
          currentMethod,
          rawNextPathname,
          request.headers,
          currentBody,
          redirectBasePathname,
        );
        if (redirectOutcome.canonicalPostBody !== undefined) {
          currentBody = redirectOutcome.canonicalPostBody;
        }
      } catch (error) {
        const status = error instanceof OctoPrintProxyValidationError ? error.statusCode : 403;
        const message =
          error instanceof Error
            ? error.message
            : 'Upstream redirect target was blocked by hardware safety policy.';
        return Response.json({ error: message }, { status });
      }

      currentUrl = nextUrl;
    }
  } catch (error) {
    if (combinedSignal?.aborted) {
      return new Response(null, { status: 499 });
    }
    return Response.json(
      {
        error:
          error instanceof Error
            ? `Unable to reach OctoPrint host: ${error.message}`
            : 'Unable to reach OctoPrint host.',
      },
      { status: 502 },
    );
  }

  if (!upstream) {
    return Response.json({ error: 'No response from OctoPrint host.' }, { status: 502 });
  }

  const hadContentEncoding = upstream.headers.has('content-encoding');
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (STRIPPED_RESPONSE_HEADERS.has(lower) || lower.startsWith('access-control-')) {
      return;
    }
    if (hadContentEncoding && (lower === 'content-encoding' || lower === 'content-length')) {
      return;
    }
    responseHeaders.set(key, value);
  });

  responseHeaders.set('x-content-type-options', 'nosniff');
  responseHeaders.set('content-security-policy', "sandbox; default-src 'none'");

  const statusWithoutBody =
    upstream.status === 204 || upstream.status === 205 || upstream.status === 304;

  return new Response(statusWithoutBody ? null : upstream.body, {
    headers: responseHeaders,
    status: upstream.status,
  });
}

export async function testOctoPrintHostConnection(input: {
  readonly serverUrl: string;
  readonly apiKey: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<OctoPrintConnectionTestResult> {
  let normalizedServerUrl: string;
  let apiKey: string;
  try {
    normalizedServerUrl = normalizeOctoPrintServerUrl(input.serverUrl);
    apiKey = validateOctoPrintApiKey(input.apiKey);
  } catch (error) {
    const statusCode = error instanceof OctoPrintProxyValidationError ? error.statusCode : 400;
    return {
      ok: false,
      statusCode,
      error: error instanceof Error ? error.message : 'Invalid OctoPrint connection settings.',
    };
  }

  const serverOrigin = new URL(normalizedServerUrl).origin;
  const rendererOrigin = 'https://octoprint.invalid';
  const tempAllowlist = new OctoPrintOriginAllowlist(null, [serverOrigin]);
  const proxyBase = encodeOctoPrintProxyBaseUrl(normalizedServerUrl, rendererOrigin);
  const proxyOptions: OctoPrintProxyHandlerOptions = {
    allowlist: tempAllowlist,
    activeServerUrl: normalizedServerUrl,
    getActiveAuthHeaders: (origin) => (origin === serverOrigin ? { 'x-api-key': apiKey } : null),
    fetchImpl: input.fetchImpl,
    rendererOrigin,
    signal: input.signal,
    timeoutMs: input.timeoutMs ?? 8000,
  };

  const versionRes = await handleOctoPrintProxyRequest(
    new Request(`${proxyBase}/api/version`, {
      method: 'GET',
      headers: { accept: 'application/json', origin: rendererOrigin },
    }),
    proxyOptions,
  );

  if (versionRes.status === 401 || versionRes.status === 403) {
    return {
      ok: false,
      statusCode: versionRes.status,
      error: `OctoPrint rejected the API key (HTTP ${versionRes.status}). Check Settings → API on your OctoPrint host.`,
    };
  }

  if (!versionRes.ok) {
    const errPayload = (await versionRes.json().catch(() => null)) as { error?: unknown } | null;
    return {
      ok: false,
      statusCode: versionRes.status,
      error:
        typeof errPayload?.error === 'string' && errPayload.error
          ? errPayload.error
          : `Unable to reach OctoPrint /api/version (HTTP ${versionRes.status}).`,
    };
  }

  let versionRaw: Record<string, unknown>;
  try {
    versionRaw = (await versionRes.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      statusCode: 502,
      error: 'Host responded to /api/version, but did not return valid OctoPrint JSON.',
    };
  }

  if (typeof versionRaw.server !== 'string' && typeof versionRaw.api !== 'string') {
    return {
      ok: false,
      statusCode: 502,
      error: 'Host did not return OctoPrint API version fields (api / server).',
    };
  }

  const version = {
    api: typeof versionRaw.api === 'string' ? versionRaw.api : '0.1',
    server: typeof versionRaw.server === 'string' ? versionRaw.server : 'unknown',
    text:
      typeof versionRaw.text === 'string'
        ? versionRaw.text
        : `OctoPrint ${typeof versionRaw.server === 'string' ? versionRaw.server : ''}`.trim(),
  };

  let server: OctoPrintConnectionTestResult['server'] = null;
  const serverRes = await handleOctoPrintProxyRequest(
    new Request(`${proxyBase}/api/server`, {
      method: 'GET',
      headers: { accept: 'application/json', origin: rendererOrigin },
    }),
    proxyOptions,
  );
  if (serverRes.ok) {
    const serverJson = (await serverRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (serverJson) {
      server = {
        version: typeof serverJson.version === 'string' ? serverJson.version : version.server,
        safemode: typeof serverJson.safemode === 'string' ? serverJson.safemode : null,
      };
    }
  }

  let connection: OctoPrintConnectionTestResult['connection'] = null;
  const connRes = await handleOctoPrintProxyRequest(
    new Request(`${proxyBase}/api/connection`, {
      method: 'GET',
      headers: { accept: 'application/json', origin: rendererOrigin },
    }),
    proxyOptions,
  );
  if (connRes.ok) {
    const connJson = (await connRes.json().catch(() => null)) as {
      current?: Record<string, unknown>;
    } | null;
    const current = connJson?.current;
    if (current && typeof current === 'object') {
      connection = {
        state: typeof current.state === 'string' ? current.state : 'Unknown',
        port: typeof current.port === 'string' ? current.port : null,
        baudrate: typeof current.baudrate === 'number' ? current.baudrate : null,
        printerProfile:
          typeof current.printerProfile === 'string' ? current.printerProfile : null,
      };
    }
  }

  return {
    ok: true,
    statusCode: 200,
    serverUrl: normalizedServerUrl,
    serverOrigin,
    version,
    server,
    connection,
  };
}
