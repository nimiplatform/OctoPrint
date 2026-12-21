import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  encodeOctoPrintProxyBaseUrl,
  enforceOctoPrintHardwareSafetyPolicy,
  handleOctoPrintProxyRequest,
  OCTOPRINT_USER_CONFIRMED_HEADER,
  OctoPrintConnectionStore,
  OctoPrintOriginAllowlist,
  parseCanonicalPathSegments,
  parseOctoPrintProxyRequestUrl,
  testOctoPrintHostConnection,
  validateOctoPrintServerOrigin,
  type OctoPrintSecretCipher,
} from '../../src-electron/octoprint-proxy';
import {
  fetchOctoPrintSnapshot,
  sendUserConfirmedJobCommand,
} from '../../src/octoprint/client';
import { startOctoPrintTestServer } from './octoprint-test-server';

const RENDERER_ORIGIN = 'https://octoprint.invalid';

function createMockSafeStorageCipher(available: boolean): OctoPrintSecretCipher {
  const prefix = Buffer.from('OCTO-ENC-V1:');
  return {
    isAvailable: () => available,
    encrypt: (plaintext: string) => {
      if (!available) {
        throw new Error('safeStorage encryption unavailable');
      }
      const raw = Buffer.from(plaintext, 'utf8');
      const obfuscated = Buffer.from(raw.map((byte) => byte ^ 0x5a));
      return Buffer.concat([prefix, obfuscated]).toString('base64');
    },
    decrypt: (ciphertext: string) => {
      if (!available) {
        throw new Error('safeStorage decryption unavailable');
      }
      const buf = Buffer.from(ciphertext, 'base64');
      if (!buf.subarray(0, prefix.length).equals(prefix)) {
        throw new Error('Invalid ciphertext header');
      }
      const body = buf.subarray(prefix.length);
      return Buffer.from(body.map((byte) => byte ^ 0x5a)).toString('utf8');
    },
  };
}

describe('OctoPrint REST wire protocol, credential hardening & strict hardware safety proxy', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('validates allowed HTTP/HTTPS OctoPrint origins and blocks file:, metadata IPs, embedded creds, and control chars', () => {
    expect(validateOctoPrintServerOrigin('http://octopi.local')).toBe('http://octopi.local');
    expect(validateOctoPrintServerOrigin('http://192.168.1.50:5000/octoprint/')).toBe(
      'http://192.168.1.50:5000',
    );
    expect(validateOctoPrintServerOrigin('https://printer.lab.example:8443')).toBe(
      'https://printer.lab.example:8443',
    );
    expect(validateOctoPrintServerOrigin('http://[::1]:5000')).toBe('http://[::1]:5000');

    expect(() => validateOctoPrintServerOrigin('file:///etc/passwd')).toThrow();
    expect(() => validateOctoPrintServerOrigin('ftp://192.168.1.50')).toThrow();
    expect(() => validateOctoPrintServerOrigin('http://169.254.169.254/latest/meta-data')).toThrow(
      /blocked/i,
    );
    expect(() => validateOctoPrintServerOrigin('http://[fd00:ec2::254]/latest')).toThrow(
      /blocked/i,
    );
    expect(() =>
      validateOctoPrintServerOrigin('http://metadata.google.internal/computeMetadata/v1/'),
    ).toThrow(/blocked/i);
    expect(() => validateOctoPrintServerOrigin('https://octoprint.invalid/')).toThrow(/blocked/i);
    expect(() => validateOctoPrintServerOrigin('http://user:pass@192.168.1.50')).toThrow(
      /credentials/i,
    );
    expect(() => validateOctoPrintServerOrigin('http://192.168.1.50/\u0000bad')).toThrow();
  });

  it('encrypts API keys via safeStorage (zero plaintext on disk), clears old origin/token on switch, and removes state on disconnect', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'octoprint-store-test-'));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    const companionDir = path.join(tempDir, 'octoprint-companion');
    const allowlistPath = path.join(companionDir, 'proxy-allowlist.json');
    const connectionPath = path.join(companionDir, 'connection.json');
    const cipher = createMockSafeStorageCipher(true);

    const allowlist = new OctoPrintOriginAllowlist(allowlistPath);
    const store = new OctoPrintConnectionStore(connectionPath, allowlist, cipher);
    const saved = await store.save({
      serverUrl: 'http://192.168.1.77:5000/octoprint/',
      apiKey: 'SECRET-OCTO-API-KEY-9999',
      label: 'Voron 2.4',
    });
    expect(saved.sessionOnly).toBe(false);

    const pub = store.getPublicProfile();
    expect(pub).not.toBeNull();
    expect(pub?.serverUrl).toBe('http://192.168.1.77:5000/octoprint');
    expect(pub?.serverOrigin).toBe('http://192.168.1.77:5000');
    expect(pub?.label).toBe('Voron 2.4');
    expect(pub?.hasApiKey).toBe(true);
    expect(pub?.sessionOnly).toBe(false);
    expect(JSON.stringify(pub)).not.toContain('SECRET-OCTO-API-KEY-9999');

    // Disk file must contain encrypted ciphertext ONLY — ZERO plaintext API key, and no leftover atomic temp files
    const dirFiles = await readdir(companionDir);
    expect(dirFiles.some((name) => name.includes('.tmp-'))).toBe(false);
    const rawFile = await readFile(connectionPath, 'utf8');
    expect(rawFile).toContain('Voron 2.4');
    expect(rawFile).not.toContain('SECRET-OCTO-API-KEY-9999');
    const parsedDisk = JSON.parse(rawFile) as Record<string, unknown>;
    expect(typeof parsedDisk.apiKeyEncrypted).toBe('string');
    expect('apiKey' in parsedDisk).toBe(false);

    // Reload from disk into a fresh store
    const reloadedAllowlist = new OctoPrintOriginAllowlist(allowlistPath);
    await reloadedAllowlist.load();
    const reloadedStore = new OctoPrintConnectionStore(connectionPath, reloadedAllowlist, cipher);
    await reloadedStore.load();

    expect(reloadedAllowlist.isAllowed('http://192.168.1.77:5000')).toBe(true);
    expect(reloadedAllowlist.isAllowed('http://192.168.1.99:5000')).toBe(false);
    expect(reloadedStore.getAuthHeadersForOrigin('http://192.168.1.77:5000')).toEqual({
      'x-api-key': 'SECRET-OCTO-API-KEY-9999',
    });
    expect(reloadedStore.getAuthHeadersForOrigin('http://192.168.1.99:5000')).toBeNull();

    // Switching to another printer clears old origin & old API key immediately
    await reloadedStore.save({
      serverUrl: 'http://192.168.1.88:5000',
      apiKey: 'SECOND-PRINTER-KEY-7777',
      label: 'Prusa MK4',
    });
    expect(reloadedAllowlist.isAllowed('http://192.168.1.77:5000')).toBe(false);
    expect(reloadedAllowlist.isAllowed('http://192.168.1.88:5000')).toBe(true);
    expect(reloadedStore.getAuthHeadersForOrigin('http://192.168.1.77:5000')).toBeNull();
    expect(reloadedStore.getAuthHeadersForOrigin('http://192.168.1.88:5000')).toEqual({
      'x-api-key': 'SECOND-PRINTER-KEY-7777',
    });
    const switchedDisk = await readFile(connectionPath, 'utf8');
    expect(switchedDisk).not.toContain('SECRET-OCTO-API-KEY-9999');
    expect(switchedDisk).not.toContain('SECOND-PRINTER-KEY-7777');

    // Clear removes config file and empties allowlist
    await reloadedStore.clear();
    expect(reloadedStore.get()).toBeNull();
    expect(reloadedAllowlist.isAllowed('http://192.168.1.88:5000')).toBe(false);
    await expect(access(connectionPath)).rejects.toThrow();
    await expect(access(allowlistPath)).rejects.toThrow();
  });

  it('fails closed to session-only memory when safeStorage is unavailable (zero plaintext write), purges legacy plaintext keys, and clears stale allowlist on load failure', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'octoprint-safestorage-test-'));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    const companionDir = path.join(tempDir, 'octoprint-companion');
    const allowlistPath = path.join(companionDir, 'proxy-allowlist.json');
    const connectionPath = path.join(companionDir, 'connection.json');
    const unavailableCipher = createMockSafeStorageCipher(false);

    // 1. Pre-seed legacy plaintext connection.json to prove save() overwrites & purges it
    await mkdir(companionDir, { recursive: true });
    await writeFile(
      connectionPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:5000',
        serverOrigin: 'http://127.0.0.1:5000',
        apiKey: 'STALE-LEGACY-PLAINTEXT-KEY',
        label: 'Old Printer',
      }),
      'utf8',
    );

    const allowlist = new OctoPrintOriginAllowlist(allowlistPath);
    const store = new OctoPrintConnectionStore(connectionPath, allowlist, unavailableCipher);

    const saved = await store.save({
      serverUrl: 'http://127.0.0.1:5000',
      apiKey: 'SESSION-ONLY-SECRET-KEY-5555',
      label: 'Session Printer',
    });

    // Active in process memory only for the current session
    expect(saved.sessionOnly).toBe(true);
    expect(store.getPublicProfile()?.sessionOnly).toBe(true);
    expect(store.getAuthHeadersForOrigin('http://127.0.0.1:5000')).toEqual({
      'x-api-key': 'SESSION-ONLY-SECRET-KEY-5555',
    });

    // ZERO plaintext API key written to disk; stale legacy plaintext purged!
    const rawAfterSave = await readFile(connectionPath, 'utf8');
    expect(rawAfterSave).not.toContain('SESSION-ONLY-SECRET-KEY-5555');
    expect(rawAfterSave).not.toContain('STALE-LEGACY-PLAINTEXT-KEY');
    const parsedAfterSave = JSON.parse(rawAfterSave) as Record<string, unknown>;
    expect('apiKey' in parsedAfterSave).toBe(false);
    expect('apiKeyEncrypted' in parsedAfterSave).toBe(false);
    expect(parsedAfterSave.serverUrl).toBe('http://127.0.0.1:5000');

    // Next launch after restart: key is gone, allowlist cleared, reconnect hint set
    const nextAllowlist = new OctoPrintOriginAllowlist(allowlistPath);
    await nextAllowlist.load();
    expect(nextAllowlist.isAllowed('http://127.0.0.1:5000')).toBe(true);
    const nextStore = new OctoPrintConnectionStore(connectionPath, nextAllowlist, unavailableCipher);
    const reloaded = await nextStore.load();
    expect(reloaded).toBeNull();
    expect(nextStore.get()).toBeNull();
    expect(nextAllowlist.isAllowed('http://127.0.0.1:5000')).toBe(false);
    expect(nextStore.getReconnectHint()).toEqual({
      serverUrl: 'http://127.0.0.1:5000',
      label: 'Session Printer',
      reason: 'session-only-reconnect',
    });

    // 2. Legacy plaintext apiKey on disk is REFUSED & PURGED on load() even when safeStorage is available
    const availableCipher = createMockSafeStorageCipher(true);
    await writeFile(
      connectionPath,
      JSON.stringify({
        serverUrl: 'http://127.0.0.1:5000',
        serverOrigin: 'http://127.0.0.1:5000',
        apiKey: 'LEGACY-PLAINTEXT-MUST-PURGE',
        label: 'Legacy Host',
      }),
      'utf8',
    );
    await writeFile(
      allowlistPath,
      JSON.stringify({ origins: ['http://127.0.0.1:5000'] }),
      'utf8',
    );

    const legacyAllowlist = new OctoPrintOriginAllowlist(allowlistPath);
    await legacyAllowlist.load();
    const legacyStore = new OctoPrintConnectionStore(connectionPath, legacyAllowlist, availableCipher);
    expect(await legacyStore.load()).toBeNull();
    expect(legacyStore.get()).toBeNull();
    expect(legacyAllowlist.isAllowed('http://127.0.0.1:5000')).toBe(false);
    expect(legacyStore.getReconnectHint()).toEqual({
      serverUrl: 'http://127.0.0.1:5000',
      label: 'Legacy Host',
      reason: 'legacy-plaintext-purged',
    });
    const purgedDisk = await readFile(connectionPath, 'utf8');
    expect(purgedDisk).not.toContain('LEGACY-PLAINTEXT-MUST-PURGE');
    expect('apiKey' in (JSON.parse(purgedDisk) as Record<string, unknown>)).toBe(false);

    // 3. Encrypted file when OS keyring temporarily locked: preserved on disk, fail-closed in memory
    await legacyStore.save({
      serverUrl: 'http://127.0.0.1:5000',
      apiKey: 'ENCRYPTED-KEY-LOCKED-TEST',
      label: 'Locked Host',
    });
    const encryptedBeforeLock = await readFile(connectionPath, 'utf8');
    const lockedAllowlist = new OctoPrintOriginAllowlist(allowlistPath);
    await lockedAllowlist.load();
    const lockedStore = new OctoPrintConnectionStore(
      connectionPath,
      lockedAllowlist,
      unavailableCipher,
    );
    expect(await lockedStore.load()).toBeNull();
    expect(lockedAllowlist.isAllowed('http://127.0.0.1:5000')).toBe(false);
    expect(lockedStore.getReconnectHint()).toEqual({
      serverUrl: 'http://127.0.0.1:5000',
      label: 'Locked Host',
      reason: 'encryption-unavailable',
    });
    expect(await readFile(connectionPath, 'utf8')).toBe(encryptedBeforeLock);

    // 4. Corrupted connection.json clears stale allowlist and removes corrupted plaintext key file
    await writeFile(
      allowlistPath,
      JSON.stringify({ origins: ['http://127.0.0.1:5000'] }),
      'utf8',
    );
    await writeFile(connectionPath, '{"apiKey":"corrupt-secret",invalid-json', 'utf8');
    const corruptAllowlist = new OctoPrintOriginAllowlist(allowlistPath);
    await corruptAllowlist.load();
    expect(corruptAllowlist.isAllowed('http://127.0.0.1:5000')).toBe(true);
    const corruptStore = new OctoPrintConnectionStore(
      connectionPath,
      corruptAllowlist,
      availableCipher,
    );
    expect(await corruptStore.load()).toBeNull();
    expect(corruptAllowlist.isAllowed('http://127.0.0.1:5000')).toBe(false);
    await expect(access(connectionPath)).rejects.toThrow();
    const allowlistDisk = JSON.parse(await readFile(allowlistPath, 'utf8')) as {
      origins: string[];
    };
    expect(allowlistDisk.origins).toEqual([]);
  });

  it('proxies read-only status/queue/progress/files endpoints and explicit user-confirmed POST /api/job pause/resume/cancel', async () => {
    const octo = await startOctoPrintTestServer({
      apiKey: 'OCTO-TEST-KEY-1234',
      serverVersion: '1.10.2',
      initialState: 'Printing',
    });
    cleanups.push(() => octo.close());

    // 1. Verify testOctoPrintHostConnection succeeds with right key and fails cleanly with wrong key
    const badKeyCheck = await testOctoPrintHostConnection({
      serverUrl: octo.baseUrl,
      apiKey: 'WRONG-KEY',
    });
    expect(badKeyCheck.ok).toBe(false);
    expect(badKeyCheck.statusCode).toBe(403);

    const goodCheck = await testOctoPrintHostConnection({
      serverUrl: octo.baseUrl,
      apiKey: octo.apiKey,
    });
    expect(goodCheck.ok).toBe(true);
    expect(goodCheck.version?.server).toBe('1.10.2');
    expect(goodCheck.server?.safemode).toBeNull();
    expect(goodCheck.connection?.state).toBe('Printing');
    expect(goodCheck.connection?.port).toBe('/dev/ttyACM0');

    // 2. Wire up scoped proxy + store (same pattern as Electron main process)
    const allowlist = new OctoPrintOriginAllowlist(null);
    const store = new OctoPrintConnectionStore(null, allowlist);
    await store.save({ serverUrl: octo.baseUrl, apiKey: octo.apiKey, label: 'Lab MK4' });
    const proxyBase = encodeOctoPrintProxyBaseUrl(octo.baseUrl, RENDERER_ORIGIN);

    const parsedProxyTarget = parseOctoPrintProxyRequestUrl(new URL(`${proxyBase}/api/printer`));
    expect(parsedProxyTarget.targetOrigin).toBe(octo.origin);

    const proxyFetch: typeof fetch = async (input, init) => {
      const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      headers.set('origin', RENDERER_ORIGIN);
      return handleOctoPrintProxyRequest(
        new Request(reqUrl, {
          method: init?.method ?? 'GET',
          headers,
          body: init?.body,
          signal: init?.signal,
        }),
        {
          allowlist,
          activeServerUrl: store.get()?.serverUrl ?? null,
          getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
          getActiveServerBasePath: (origin) => store.getBasePathnameForOrigin(origin),
          rendererOrigin: RENDERER_ORIGIN,
        },
      );
    };

    // Verify Set-Cookie stripping, CSP hardening, and client forged-header stripping
    const rawVersionRes = await proxyFetch(`${proxyBase}/api/version`, {
      headers: {
        'x-api-key': 'FORGED-CLIENT-KEY',
        authorization: 'Bearer forged-client-token',
        cookie: 'session=forged-client-cookie',
      },
    });
    expect(rawVersionRes.status).toBe(200);
    expect(rawVersionRes.headers.get('set-cookie')).toBeNull();
    expect(rawVersionRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(rawVersionRes.headers.get('content-security-policy')).toBe(
      "sandbox; default-src 'none'",
    );
    const lastRecorded = octo.requests[octo.requests.length - 1];
    expect(lastRecorded?.headers['x-api-key']).toBe(octo.apiKey);
    expect(lastRecorded?.headers.authorization).toBeUndefined();
    expect(lastRecorded?.headers.cookie).toBeUndefined();

    // Verify read-only status/queue/progress/files endpoints
    const snapshot = await fetchOctoPrintSnapshot(proxyBase, { fetchImpl: proxyFetch });
    expect(snapshot.version?.server).toBe('1.10.2');
    expect(snapshot.server?.version).toBe('1.10.2');
    expect(snapshot.connection?.current.port).toBe('/dev/ttyACM0');
    expect(snapshot.printerOperational).toBe(true);
    expect(snapshot.printer?.temperature.tool0?.actual).toBe(215.4);
    expect(snapshot.printer?.temperature.bed?.actual).toBe(60.2);
    expect(snapshot.job?.state).toBe('Printing');
    expect(snapshot.job?.job.file.name).toBe('benchy_petg.gcode');
    expect(snapshot.job?.progress.completion).toBe(46.8);
    expect(snapshot.files.map((f) => f.name)).toEqual([
      'bracket_v3.gcode',
      'benchy_petg.gcode',
      'sd_spool_holder.gcode',
    ]);

    // Verify read-only /api/files/local, /api/files/sdcard, and specific G-code metadata inspection
    const localFilesRes = await proxyFetch(`${proxyBase}/api/files/local`);
    expect(localFilesRes.status).toBe(200);
    const sdFilesRes = await proxyFetch(`${proxyBase}/api/files/sdcard`);
    expect(sdFilesRes.status).toBe(200);
    const specificFileRes = await proxyFetch(
      `${proxyBase}/api/files/local/calibration/benchy_petg.gcode`,
    );
    expect(specificFileRes.status).toBe(200);
    expect(((await specificFileRes.json()) as { name: string }).name).toBe('benchy_petg.gcode');

    // Verify non-allowlisted read endpoints (/api/settings, /api/users, /api/system/commands) are blocked (403)
    const countBeforeReadBlock = octo.requests.length;
    expect((await proxyFetch(`${proxyBase}/api/settings`)).status).toBe(403);
    expect((await proxyFetch(`${proxyBase}/api/users`)).status).toBe(403);
    expect((await proxyFetch(`${proxyBase}/api/system/commands`)).status).toBe(403);
    expect(octo.requests.length).toBe(countBeforeReadBlock);

    // 3. Explicit user-confirmed POST /api/job pause -> resume -> cancel
    await sendUserConfirmedJobCommand(proxyBase, 'pause', { fetchImpl: proxyFetch });
    expect(octo.getJobState()).toBe('Paused');

    await sendUserConfirmedJobCommand(proxyBase, 'resume', { fetchImpl: proxyFetch });
    expect(octo.getJobState()).toBe('Printing');

    await sendUserConfirmedJobCommand(proxyBase, 'cancel', { fetchImpl: proxyFetch });
    expect(octo.getJobState()).toBe('Operational');

    // 4. Verify serial-offline HTTP 409 on /api/printer is reported honestly without fake temps
    octo.setSerialConnected(false);
    const offlineSnapshot = await fetchOctoPrintSnapshot(proxyBase, { fetchImpl: proxyFetch });
    expect(offlineSnapshot.printerOperational).toBe(false);
    expect(offlineSnapshot.printer).toBeNull();
    expect(offlineSnapshot.printerOfflineReason).toMatch(/409|closed|offline/i);
  });

  it('HARDWARE SAFETY: strictly blocks all unapproved printer motion, heating, G-code, print-start, percent-encoded, traversal, subpath, and method-smuggling attacks with 0 upstream hits', async () => {
    const octo = await startOctoPrintTestServer({
      apiKey: 'HW-SAFETY-TEST-KEY',
      serverVersion: '1.10.2',
      initialState: 'Printing',
      basePath: '/octoprint',
    });
    cleanups.push(() => octo.close());

    const allowlist = new OctoPrintOriginAllowlist(null);
    const store = new OctoPrintConnectionStore(null, allowlist);
    await store.save({ serverUrl: octo.baseUrl, apiKey: octo.apiKey, label: 'Safety MK4' });
    const proxyBase = encodeOctoPrintProxyBaseUrl(octo.baseUrl, RENDERER_ORIGIN);
    const rootProxyBase = encodeOctoPrintProxyBaseUrl(octo.origin, RENDERER_ORIGIN);

    const sendThroughProxy = (
      base: string,
      relativePath: string,
      method: string,
      options: {
        readonly body?: unknown;
        readonly confirmed?: boolean;
        readonly extraHeaders?: Record<string, string>;
      } = {},
    ) => {
      const headers: Record<string, string> = {
        origin: RENDERER_ORIGIN,
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(options.confirmed ? { [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true' } : {}),
        ...(options.extraHeaders ?? {}),
      };
      return handleOctoPrintProxyRequest(
        new Request(`${base}${relativePath}`, {
          method,
          headers,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        }),
        {
          allowlist,
          activeServerUrl: store.get()?.serverUrl ?? null,
          getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
          getActiveServerBasePath: (origin) => store.getBasePathnameForOrigin(origin),
          rendererOrigin: RENDERER_ORIGIN,
        },
      );
    };

    const hitsBefore = octo.requests.length;

    // 1. Direct & percent-encoded G-code, heating, motion, chamber, SD endpoints -> 403
    const forbiddenHardwareRoutes: Array<[string, Record<string, unknown>]> = [
      ['/api/printer/command', { command: 'G28' }],
      ['/%61pi/printer/command', { command: 'M104 S250' }],
      ['/api/printer/%63ommand', { command: 'M140 S100' }],
      ['/API/printer/command', { command: 'G1 X100 Y100 F6000' }],
      ['/api/printer/command/', { command: 'M104 S240' }],
      ['/api/printer/tool', { command: 'target', targets: { tool0: 250 } }],
      ['/api/printer/%74ool', { command: 'extrude', amount: 50 }],
      ['/%61pi/printer/tool', { command: 'target', targets: { tool0: 250 } }],
      ['/api/printer/bed', { command: 'target', target: 110 }],
      ['/api/printer/%62ed', { command: 'target', target: 110 }],
      ['/api/printer/chamber', { command: 'target', target: 65 }],
      ['/api/printer/printhead', { command: 'jog', x: 50, y: 50, z: 10 }],
      ['/api/printer/%70rinthead', { command: 'home', axes: ['x', 'y', 'z'] }],
      ['/api/printer/sd', { command: 'init' }],
      ['/api/files/local/benchy_petg.gcode', { command: 'select', print: true }],
      ['/%61pi/files/local/benchy_petg.gcode', { command: 'select', print: true }],
      ['/api/%66iles/local/benchy_petg.gcode', { command: 'select', print: true }],
      ['/api/files/sdcard/sd_spool_holder.gcode', { command: 'select', print: true }],
      ['/api/files/local', { file: 'upload.gcode' }],
      ['/api/connection', { command: 'connect' }],
      ['/api/system/commands/core/reboot', {}],
    ];

    for (const [route, payload] of forbiddenHardwareRoutes) {
      const postRes = await sendThroughProxy(proxyBase, route, 'POST', {
        body: payload,
        confirmed: true,
      });
      expect(postRes.status, `POST ${route} must fail closed with 403`).toBe(403);
    }

    // 2. GET against hardware command/heater/motion endpoints -> 403
    expect((await sendThroughProxy(proxyBase, '/api/printer/command', 'GET')).status).toBe(403);
    expect((await sendThroughProxy(proxyBase, '/api/printer/tool', 'GET')).status).toBe(403);
    expect((await sendThroughProxy(proxyBase, '/api/printer/bed', 'GET')).status).toBe(403);
    expect((await sendThroughProxy(proxyBase, '/api/printer/printhead', 'GET')).status).toBe(403);
    expect((await sendThroughProxy(proxyBase, '/%61pi/version', 'GET')).status).toBe(403);

    // 3. POST /api/job safety gates: unconfirmed, print-start, restart, toggle, extra keys, encoded/uppercase path -> 403
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job', 'POST', {
          body: { command: 'pause', action: 'pause' },
          confirmed: false,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job', 'POST', {
          body: { command: 'start' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job', 'POST', {
          body: { command: 'restart' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job', 'POST', {
          body: { command: 'pause' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job', 'POST', {
          body: { command: 'pause', action: 'toggle' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job', 'POST', {
          body: { command: 'pause', action: 'pause', unexpected: true },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/%61pi/job', 'POST', {
          body: { command: 'cancel' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/%6aob', 'POST', {
          body: { command: 'cancel' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/API/job', 'POST', {
          body: { command: 'cancel' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);

    // 4. Encoded separators, traversal, NUL bytes, double-encoding -> 400 / 403
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/files/local/%2e%2e/printer/command', 'POST', {
          body: { command: 'G28' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (await sendThroughProxy(proxyBase, '/api/files/local/../../settings', 'GET')).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job%2f../printer/command', 'POST', {
          body: { command: 'G28' },
          confirmed: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api%5cprinter%5ccommand', 'POST', {
          body: { command: 'G28' },
          confirmed: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/job%00', 'POST', {
          body: { command: 'cancel' },
          confirmed: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/files/local/%252e%252e/settings', 'GET')
      ).status,
    ).toBe(400);

    // Direct canonicalizer checks
    expect(() => parseCanonicalPathSegments('/%2e%2e/api/printer/command')).toThrow();
    expect(() => parseCanonicalPathSegments('/api/printer/../printer/command')).toThrow();
    expect(() => parseCanonicalPathSegments('/api/printer%2fcommand')).toThrow();
    expect(() => parseCanonicalPathSegments('/api\\printer\\command')).toThrow();
    expect(() => parseCanonicalPathSegments('/api//job')).toThrow();
    expect(() => parseCanonicalPathSegments('/api/files/local/%252e%252e')).toThrow();
    expect(() =>
      enforceOctoPrintHardwareSafetyPolicy(
        'POST',
        '/%61pi/printer/tool',
        new Headers({ [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true' }),
        new TextEncoder().encode(JSON.stringify({ command: 'target' })).buffer,
      ),
    ).toThrow(/blocked|forbidden/i);

    // 5. Method smuggling: PUT/PATCH/DELETE -> 405, override headers & query -> 403
    expect((await sendThroughProxy(proxyBase, '/api/job', 'PUT', { body: { command: 'start' } })).status).toBe(405);
    expect((await sendThroughProxy(proxyBase, '/api/files/local/benchy_petg.gcode', 'DELETE')).status).toBe(405);
    expect((await sendThroughProxy(proxyBase, '/api/printer/bed', 'PATCH', { body: { target: 90 } })).status).toBe(405);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/printer', 'GET', {
          extraHeaders: { 'x-http-method-override': 'POST' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(proxyBase, '/api/printer', 'GET', {
          extraHeaders: { 'x-method-override': 'DELETE' },
        })
      ).status,
    ).toBe(403);
    expect((await sendThroughProxy(proxyBase, '/api/job?_method=POST', 'GET')).status).toBe(403);

    // 6. Subpath bypass & shorthand route safety: configured base path is /octoprint; root /api/job or /other/api/job -> 403
    expect(
      (
        await sendThroughProxy(rootProxyBase, '/api/job', 'POST', {
          body: { command: 'cancel' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(rootProxyBase, '/other/api/printer', 'GET')
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(`${RENDERER_ORIGIN}/_octoprint_proxy`, '/api/printer/command', 'POST', {
          body: { command: 'G28' },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(`${RENDERER_ORIGIN}/_octoprint_proxy`, '/api/printer/tool', 'POST', {
          body: { command: 'target', targets: { tool0: 240 } },
          confirmed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sendThroughProxy(
          `${RENDERER_ORIGIN}/_octoprint_proxy`,
          '/api/files/local/benchy_petg.gcode',
          'POST',
          {
            body: { command: 'select', print: true },
            confirmed: true,
          },
        )
      ).status,
    ).toBe(403);

    // ZERO blocked requests reached the upstream mock OctoPrint server!
    expect(octo.requests.length).toBe(hitsBefore);

    // 7. Positive check under configured subpath /octoprint & shorthand route: read-only GET & confirmed cancel succeed
    const okPrinter = await sendThroughProxy(proxyBase, '/api/printer', 'GET');
    expect(okPrinter.status).toBe(200);
    const okShorthandPrinter = await sendThroughProxy(
      `${RENDERER_ORIGIN}/_octoprint_proxy`,
      '/api/printer',
      'GET',
    );
    expect(okShorthandPrinter.status).toBe(200);

    // Duplicate JSON key smuggling test: upstream receives ONLY exact canonical re-serialized JSON
    const dupKeyRes = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
        },
        body: '{"command":"start","command":"cancel"}',
      }),
      {
        allowlist,
        activeServerUrl: store.get()?.serverUrl ?? null,
        getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
        getActiveServerBasePath: (origin) => store.getBasePathnameForOrigin(origin),
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(dupKeyRes.status).toBe(204);
    const lastPost = octo.requests[octo.requests.length - 1];
    expect(lastPost?.body).toBe('{"command":"cancel"}');
    expect(lastPost?.body).not.toContain('start');
  });

  it('enforces selected-printer origin binding, rejects arbitrary unconfigured hosts, cross-site requests, and missing credentials', async () => {
    let otherServerHits = 0;
    const otherServer = http.createServer((_req, res) => {
      otherServerHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ secret: true }));
    });
    await new Promise<void>((resolve) => otherServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => otherServer.close(() => resolve())));
    const otherPort = (otherServer.address() as { port: number }).port;
    const otherOrigin = `http://127.0.0.1:${otherPort}`;

    const allowlist = new OctoPrintOriginAllowlist(null, ['http://192.168.1.50:5000']);
    const otherProxyBase = encodeOctoPrintProxyBaseUrl(otherOrigin, RENDERER_ORIGIN);

    // 1. Unconfigured host -> 403
    const resUnconfigured = await handleOctoPrintProxyRequest(
      new Request(`${otherProxyBase}/api/version`, {
        headers: { origin: RENDERER_ORIGIN },
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resUnconfigured.status).toBe(403);
    expect(otherServerHits).toBe(0);

    // 2. Selected-printer origin binding: even if otherOrigin is in allowlist, activeServerUrl mismatch -> 403!
    const dualAllowlist = new OctoPrintOriginAllowlist(null, [
      'http://192.168.1.50:5000',
      otherOrigin,
    ]);
    const resOriginMismatch = await handleOctoPrintProxyRequest(
      new Request(`${otherProxyBase}/api/version`, {
        headers: { origin: RENDERER_ORIGIN },
      }),
      {
        allowlist: dualAllowlist,
        activeServerUrl: 'http://192.168.1.50:5000',
        getActiveAuthHeaders: () => ({ 'x-api-key': 'SHOULD-NOT-SEND' }),
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(resOriginMismatch.status).toBe(403);
    expect(otherServerHits).toBe(0);

    // 3. Disconnected (activeServerUrl: null) -> 403; missing auth headers -> 401 (0 hits even with forged client headers)
    const resDisconnected = await handleOctoPrintProxyRequest(
      new Request(`${otherProxyBase}/api/version`, {
        headers: {
          origin: RENDERER_ORIGIN,
          'x-api-key': 'FORGED-KEY',
        },
      }),
      {
        allowlist: dualAllowlist,
        activeServerUrl: null,
        getActiveAuthHeaders: () => null,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(resDisconnected.status).toBe(403);
    expect(otherServerHits).toBe(0);

    const resNoCreds = await handleOctoPrintProxyRequest(
      new Request(`${otherProxyBase}/api/version`, {
        headers: {
          origin: RENDERER_ORIGIN,
          'x-api-key': 'FORGED-KEY',
          authorization: 'Bearer forged',
          cookie: 'session=forged',
        },
      }),
      {
        allowlist: dualAllowlist,
        getActiveAuthHeaders: () => null,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(resNoCreds.status).toBe(401);
    expect(otherServerHits).toBe(0);

    // 4. Cross-site request -> 403
    const allowedProxyBase = encodeOctoPrintProxyBaseUrl(
      'http://192.168.1.50:5000',
      RENDERER_ORIGIN,
    );
    const resCrossSite = await handleOctoPrintProxyRequest(
      new Request(`${allowedProxyBase}/api/version`, {
        headers: {
          origin: 'https://evil.example',
          'sec-fetch-site': 'cross-site',
        },
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resCrossSite.status).toBe(403);
  });

  it('rejects cross-origin 307/308 redirects with bodies, strips X-Api-Key/Authorization/Cookie & credential query params on cross-origin redirects, and enforces hardware safety on redirects', async () => {
    let targetHitCount = 0;
    let targetBytesReceived = 0;
    let lastTargetMethod: string | undefined;
    let lastTargetUrl: string | undefined;
    let lastTargetHeaders: http.IncomingHttpHeaders = {};

    const targetServer = http.createServer((req, res) => {
      targetHitCount += 1;
      lastTargetMethod = req.method;
      lastTargetUrl = req.url;
      lastTargetHeaders = { ...req.headers };
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        targetBytesReceived += Buffer.concat(chunks).byteLength;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ api: '0.1', server: '1.10.2', ok: true }));
      });
    });
    await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => targetServer.close(() => resolve())));
    const targetPort = (targetServer.address() as { port: number }).port;
    const targetOrigin = `http://127.0.0.1:${targetPort}`;

    let forbiddenSameOriginHits = 0;
    const sourceServer = http.createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname === '/api/printer/command' || parsed.pathname === '/api/settings') {
        forbiddenSameOriginHits += 1;
        res.writeHead(200);
        res.end('SHOULD NEVER BE REACHED');
        return;
      }
      if (req.method === 'POST' && req.url === '/api/job?mode=307') {
        res.writeHead(307, { Location: `${targetOrigin}/api/job` });
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/job?mode=308') {
        res.writeHead(308, { Location: `${targetOrigin}/api/job` });
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/job?mode=307-same-origin-gcode') {
        res.writeHead(307, { Location: '/%61pi/printer/command' });
        res.end();
        return;
      }
      if (req.method === 'GET' && req.url === '/api/version?mode=302-same-origin-settings') {
        res.writeHead(302, { Location: '/api/settings' });
        res.end();
        return;
      }
      if (req.method === 'GET' && parsed.pathname === '/api/version' && parsed.searchParams.get('mode') === '302-allowed') {
        res.writeHead(302, {
          Location: `${targetOrigin}/api/version?apikey=LEAKED&api_key=LEAKED2&token=TOK&access_token=ACC&sneaky=MAIN-PROC-API-KEY-SECRET&keep=ok`,
        });
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/job?mode=303') {
        res.writeHead(303, {
          Location: `${targetOrigin}/api/version?apikey=SHOULD_STRIP&safe=1`,
        });
        res.end();
        return;
      }
      if (req.method === 'GET' && req.url === '/api/version?mode=ssrf-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => sourceServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => sourceServer.close(() => resolve())));
    const sourcePort = (sourceServer.address() as { port: number }).port;
    const sourceOrigin = `http://127.0.0.1:${sourcePort}`;

    const allowlist = new OctoPrintOriginAllowlist(null, [sourceOrigin, targetOrigin]);
    const proxyBase = encodeOctoPrintProxyBaseUrl(sourceOrigin, RENDERER_ORIGIN);
    const getAuthHeaders = (origin: string) =>
      origin === sourceOrigin
        ? {
            'x-api-key': 'MAIN-PROC-API-KEY-SECRET',
            authorization: 'Bearer main-proc-auth',
            cookie: 'octo=main-proc-cookie',
          }
        : null;

    // 1. Cross-origin 307 POST with body -> 403 fail closed, 0 hits, 0 bytes forwarded!
    const res307 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job?mode=307`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
        },
        body: JSON.stringify({ command: 'pause', action: 'pause' }),
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res307.status).toBe(403);
    expect(targetHitCount).toBe(0);
    expect(targetBytesReceived).toBe(0);

    // 2. Cross-origin 308 POST with body -> 403 fail closed, 0 hits, 0 bytes forwarded!
    const res308 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job?mode=308`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
        },
        body: JSON.stringify({ command: 'cancel' }),
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res308.status).toBe(403);
    expect(targetHitCount).toBe(0);
    expect(targetBytesReceived).toBe(0);

    // 3. Same-origin 307 POST redirect to /%61pi/printer/command & 302 GET to /api/settings -> BLOCKED 403!
    const resSameOriginGcode = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job?mode=307-same-origin-gcode`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
        },
        body: JSON.stringify({ command: 'pause', action: 'pause' }),
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resSameOriginGcode.status).toBe(403);

    const resSameOriginSettings = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/version?mode=302-same-origin-settings`, {
        method: 'GET',
        headers: { origin: RENDERER_ORIGIN },
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resSameOriginSettings.status).toBe(403);
    expect(forbiddenSameOriginHits).toBe(0);

    // 4. Redirect to cloud metadata host -> 403 fail closed!
    const resMetadata = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/version?mode=ssrf-metadata`, {
        method: 'GET',
        headers: { origin: RENDERER_ORIGIN },
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resMetadata.status).toBe(403);

    // 5. Bodyless cross-origin 302 GET strips X-Api-Key, Authorization, Cookie AND credential query params!
    const res302 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/version?mode=302-allowed`, {
        method: 'GET',
        headers: {
          origin: RENDERER_ORIGIN,
          authorization: 'Bearer client-attempt',
          cookie: 'octo_session=client-attempt',
        },
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res302.status).toBe(200);
    expect(targetHitCount).toBe(1);
    expect(lastTargetMethod).toBe('GET');
    expect(lastTargetHeaders['x-api-key']).toBeUndefined();
    expect(lastTargetHeaders.authorization).toBeUndefined();
    expect(lastTargetHeaders.cookie).toBeUndefined();
    expect(lastTargetUrl).toBe('/api/version?keep=ok');

    // 6. Cross-origin 303 POST->GET converts to bodyless GET and strips headers + credential query params
    const res303 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job?mode=303`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
        },
        body: JSON.stringify({ command: 'cancel' }),
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res303.status).toBe(200);
    expect(targetHitCount).toBe(2);
    expect(targetBytesReceived).toBe(0);
    expect(lastTargetMethod).toBe('GET');
    expect(lastTargetHeaders['x-api-key']).toBeUndefined();
    expect(lastTargetHeaders.authorization).toBeUndefined();
    expect(lastTargetHeaders.cookie).toBeUndefined();
    expect(lastTargetUrl).toBe('/api/version?safe=1');
  });
});
