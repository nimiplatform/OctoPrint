import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  ...CREDENTIAL_REQUEST_HEADERS,
  'cache-control',
  'content-type',
  'if-modified-since',
  'if-none-match',
] as const;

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

const ALLOWED_GET_EXACT_API_PATHS = new Set([
  '/api/version',
  '/api/server',
  '/api/connection',
  '/api/printer',
  '/api/job',
  '/api/files',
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

export class OctoPrintProxyValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'OctoPrintProxyValidationError';
    this.statusCode = statusCode;
  }
}

export interface OctoPrintConnectionProfile {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly apiKey: string;
  readonly label: string;
  readonly updatedAt: string;
}

export interface OctoPrintPublicConnectionProfile {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly label: string;
  readonly hasApiKey: true;
  readonly updatedAt: string;
}

export interface ParsedOctoPrintProxyTarget {
  readonly targetOrigin: string;
  readonly targetUrl: URL;
}

export interface OctoPrintProxyHandlerOptions {
  readonly allowlist: OctoPrintOriginAllowlist;
  readonly activeServerUrl?: string | null;
  readonly getActiveAuthHeaders?: (origin: string) => Record<string, string> | null;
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
  validateOctoPrintServerOrigin(rawUrl);
  const parsed = new URL(rawUrl.trim());
  const cleanPath = parsed.pathname.replace(/\/+$/u, '');
  const subpath = cleanPath === '/' ? '' : cleanPath;
  return `${parsed.origin}${subpath}`;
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
        return;
      }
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
      // Allowlist file does not exist yet on fresh install.
    }
  }

  async syncOrigins(rawUrls: readonly string[]): Promise<readonly string[]> {
    const next = new Set<string>();
    for (const item of rawUrls) {
      if (typeof item !== 'string' || !item.trim()) {
        continue;
      }
      try {
        next.add(validateOctoPrintServerOrigin(item));
      } catch {
        // Ignore invalid URLs.
      }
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
    const dir = path.dirname(this.storageFilePath);
    await mkdir(dir, { mode: 0o700, recursive: true });
    await writeFile(
      this.storageFilePath,
      `${JSON.stringify({ origins: this.list() }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );
  }
}

export class OctoPrintConnectionStore {
  private profile: OctoPrintConnectionProfile | null = null;
  private readonly storageFilePath: string | null;
  private readonly allowlist: OctoPrintOriginAllowlist;

  constructor(storageFilePath: string | null, allowlist: OctoPrintOriginAllowlist) {
    this.storageFilePath = storageFilePath;
    this.allowlist = allowlist;
  }

  async load(): Promise<void> {
    if (!this.storageFilePath) {
      return;
    }
    try {
      const raw = await readFile(this.storageFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<OctoPrintConnectionProfile> | null;
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      const serverUrl = normalizeOctoPrintServerUrl(String(parsed.serverUrl ?? ''));
      const serverOrigin = new URL(serverUrl).origin;
      const apiKey = validateOctoPrintApiKey(parsed.apiKey);
      const rawLabel = typeof parsed.label === 'string' ? parsed.label.trim() : '';
      const label = rawLabel ? rawLabel.slice(0, 80) : new URL(serverUrl).host;
      const updatedAt =
        typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
          ? parsed.updatedAt.trim()
          : new Date().toISOString();

      this.profile = {
        serverUrl,
        serverOrigin,
        apiKey,
        label,
        updatedAt,
      };
      await this.allowlist.syncOrigins([serverOrigin]);
    } catch {
      // Missing or corrupted file stays cleanly unconfigured (fail-closed).
      this.profile = null;
    }
  }

  get(): OctoPrintConnectionProfile | null {
    return this.profile;
  }

  getPublicProfile(): OctoPrintPublicConnectionProfile | null {
    return this.profile ? toPublicConnectionProfile(this.profile) : null;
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

    const next: OctoPrintConnectionProfile = {
      serverUrl,
      serverOrigin,
      apiKey,
      label,
      updatedAt: new Date().toISOString(),
    };

    this.profile = next;
    await this.allowlist.syncOrigins([serverOrigin]);

    if (this.storageFilePath) {
      const dir = path.dirname(this.storageFilePath);
      await mkdir(dir, { mode: 0o700, recursive: true });
      await writeFile(this.storageFilePath, `${JSON.stringify(next, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    }

    return next;
  }

  async clear(): Promise<void> {
    this.profile = null;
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
    const basePath = baseParsed.pathname === '/' ? '' : baseParsed.pathname.replace(/\/+$/u, '');
    const targetUrl = new URL(baseParsed.origin);
    targetUrl.pathname = `${basePath}/${remainder}`;
    targetUrl.search = requestUrl.search;
    if (targetUrl.origin !== baseParsed.origin) {
      throw new OctoPrintProxyValidationError('Resolved target URL escaped target origin.', 403);
    }
    return { targetOrigin: baseParsed.origin, targetUrl };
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
  const restPath = restSegments.length > 0 ? `/${restSegments.join('/')}` : '/';

  const targetUrl = new URL(targetOrigin);
  targetUrl.pathname = restPath;
  targetUrl.search = requestUrl.search;

  if (targetUrl.origin !== targetOrigin) {
    throw new OctoPrintProxyValidationError('Resolved target URL escaped target origin.', 403);
  }

  return { targetOrigin, targetUrl };
}

function resolveApiRelativePath(targetUrl: URL, activeServerUrl?: string | null): string {
  let pathname = targetUrl.pathname;
  if (activeServerUrl) {
    try {
      const parsedActive = new URL(normalizeOctoPrintServerUrl(activeServerUrl));
      const basePath = parsedActive.pathname === '/'
        ? ''
        : parsedActive.pathname.replace(/\/+$/u, '');
      if (
        parsedActive.origin === targetUrl.origin
        && basePath
        && pathname.startsWith(`${basePath}/`)
      ) {
        pathname = pathname.slice(basePath.length);
      }
    } catch {
      // Ignore malformed activeServerUrl; fallback to raw pathname check.
    }
  }
  return pathname;
}

function validateOctoPrintRestSafetyPolicy(
  method: string,
  apiPath: string,
  headers: Headers,
  bufferedBody?: ArrayBuffer,
): void {
  if (apiPath.includes('..') || hasControlChars(apiPath)) {
    throw new OctoPrintProxyValidationError('Invalid OctoPrint API path.', 403);
  }

  if (method === 'GET' || method === 'HEAD') {
    if (
      ALLOWED_GET_EXACT_API_PATHS.has(apiPath)
      || apiPath === '/api/files/local'
      || apiPath === '/api/files/sdcard'
      || apiPath.startsWith('/api/files/local/')
      || apiPath.startsWith('/api/files/sdcard/')
    ) {
      return;
    }
    throw new OctoPrintProxyValidationError(
      `OctoPrint endpoint "${apiPath}" is not permitted by companion security policy.`,
      403,
    );
  }

  if (method === 'POST') {
    if (apiPath !== '/api/job') {
      throw new OctoPrintProxyValidationError(
        `OctoPrint POST "${apiPath}" is forbidden; only user-confirmed POST /api/job pause/resume/cancel is permitted.`,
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

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(bufferedBody).toString('utf8'));
    } catch {
      throw new OctoPrintProxyValidationError('POST /api/job body must be valid JSON.', 400);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new OctoPrintProxyValidationError('POST /api/job body must be a JSON object.', 400);
    }

    const body = parsed as Record<string, unknown>;
    const keys = Object.keys(body);
    if (body.command === 'cancel' && keys.length === 1) {
      return;
    }
    if (
      body.command === 'pause'
      && (body.action === 'pause' || body.action === 'resume')
      && keys.every((k) => k === 'command' || k === 'action')
    ) {
      return;
    }

    throw new OctoPrintProxyValidationError(
      'Only user-confirmed pause, resume, and cancel commands are permitted on POST /api/job.',
      403,
    );
  }

  throw new OctoPrintProxyValidationError(`Unsupported HTTP method: ${method}`, 405);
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

  let parsedTarget: ParsedOctoPrintProxyTarget;
  try {
    parsedTarget = parseOctoPrintProxyRequestUrl(new URL(request.url), options.activeServerUrl);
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

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bufferedBody = hasBody && request.body ? await request.arrayBuffer() : undefined;

  try {
    const apiPath = resolveApiRelativePath(parsedTarget.targetUrl, options.activeServerUrl);
    validateOctoPrintRestSafetyPolicy(method, apiPath, request.headers, bufferedBody);
  } catch (error) {
    const status = error instanceof OctoPrintProxyValidationError ? error.statusCode : 403;
    const message = error instanceof Error ? error.message : 'Forbidden OctoPrint request.';
    return Response.json({ error: message }, { status });
  }

  const forwardedHeaders = new Headers();
  for (const headerName of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(headerName);
    if (value && !hasControlChars(value)) {
      forwardedHeaders.set(headerName, value);
    }
  }
  forwardedHeaders.set('accept-encoding', 'identity');

  const mainProcessAuthHeaders = options.getActiveAuthHeaders?.(parsedTarget.targetOrigin);
  if (mainProcessAuthHeaders) {
    for (const [key, value] of Object.entries(mainProcessAuthHeaders)) {
      if (value && !hasControlChars(value)) {
        forwardedHeaders.set(key, value);
      }
    }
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
  let currentBody = bufferedBody;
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
      if (!locationHeader || hop === MAX_REDIRECT_HOPS) {
        return Response.json(
          { error: 'Upstream OctoPrint server returned an invalid or excessive redirect.' },
          { status: 502 },
        );
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(locationHeader, currentUrl);
        validateOctoPrintServerOrigin(nextUrl.origin);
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
        if (currentBody !== undefined) {
          return Response.json(
            { error: 'Upstream cross-origin redirect with request body is forbidden.' },
            { status: 403 },
          );
        }
        for (const headerName of CREDENTIAL_REQUEST_HEADERS) {
          forwardedHeaders.delete(headerName);
        }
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
