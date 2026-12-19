import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  encodeOctoPrintProxyBaseUrl,
  handleOctoPrintProxyRequest,
  OCTOPRINT_USER_CONFIRMED_HEADER,
  OctoPrintConnectionStore,
  OctoPrintOriginAllowlist,
  parseOctoPrintProxyRequestUrl,
  testOctoPrintHostConnection,
  validateOctoPrintServerOrigin,
} from '../../src-electron/octoprint-proxy';
import {
  fetchOctoPrintSnapshot,
  sendUserConfirmedJobCommand,
} from '../../src/octoprint/client';
import { startOctoPrintTestServer } from './octoprint-test-server';

const RENDERER_ORIGIN = 'https://octoprint.invalid';

describe('OctoPrint REST wire protocol & scoped main-process proxy security', () => {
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

  it('persists configured host in userData/octoprint-companion/ without exposing raw API key in public profile', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'octoprint-store-test-'));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    const companionDir = path.join(tempDir, 'octoprint-companion');
    const allowlistPath = path.join(companionDir, 'proxy-allowlist.json');
    const connectionPath = path.join(companionDir, 'connection.json');

    const allowlist = new OctoPrintOriginAllowlist(allowlistPath);
    const store = new OctoPrintConnectionStore(connectionPath, allowlist);
    await store.save({
      serverUrl: 'http://192.168.1.77:5000/octoprint/',
      apiKey: 'SECRET-OCTO-API-KEY-9999',
      label: 'Voron 2.4',
    });

    const pub = store.getPublicProfile();
    expect(pub).not.toBeNull();
    expect(pub?.serverUrl).toBe('http://192.168.1.77:5000/octoprint');
    expect(pub?.serverOrigin).toBe('http://192.168.1.77:5000');
    expect(pub?.label).toBe('Voron 2.4');
    expect(pub?.hasApiKey).toBe(true);
    expect(JSON.stringify(pub)).not.toContain('SECRET-OCTO-API-KEY-9999');

    // Reload from disk into a fresh store
    const reloadedAllowlist = new OctoPrintOriginAllowlist(allowlistPath);
    await reloadedAllowlist.load();
    const reloadedStore = new OctoPrintConnectionStore(connectionPath, reloadedAllowlist);
    await reloadedStore.load();

    expect(reloadedAllowlist.isAllowed('http://192.168.1.77:5000')).toBe(true);
    expect(reloadedAllowlist.isAllowed('http://192.168.1.99:5000')).toBe(false);
    expect(reloadedStore.getAuthHeadersForOrigin('http://192.168.1.77:5000')).toEqual({
      'x-api-key': 'SECRET-OCTO-API-KEY-9999',
    });
    expect(reloadedStore.getAuthHeadersForOrigin('http://192.168.1.99:5000')).toBeNull();

    const rawFile = await readFile(connectionPath, 'utf8');
    expect(rawFile).toContain('Voron 2.4');

    // Clear removes config and empties allowlist
    await reloadedStore.clear();
    expect(reloadedStore.get()).toBeNull();
    expect(reloadedAllowlist.isAllowed('http://192.168.1.77:5000')).toBe(false);
  });

  it('proxies official OctoPrint REST endpoints (/api/version, /api/server, /api/connection, /api/printer, /api/job, /api/files) and user-confirmed POST /api/job pause/resume/cancel', async () => {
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
          rendererOrigin: RENDERER_ORIGIN,
        },
      );
    };

    // Verify Set-Cookie stripping & CSP hardening on /api/version
    const rawVersionRes = await proxyFetch(`${proxyBase}/api/version`);
    expect(rawVersionRes.status).toBe(200);
    expect(rawVersionRes.headers.get('set-cookie')).toBeNull();
    expect(rawVersionRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(rawVersionRes.headers.get('content-security-policy')).toBe(
      "sandbox; default-src 'none'",
    );

    // Fetch complete live snapshot via renderer client over scoped proxy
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

    // 3. Explicit user-confirmed POST /api/job pause -> resume -> cancel
    await sendUserConfirmedJobCommand(proxyBase, 'pause', { fetchImpl: proxyFetch });
    expect(octo.getJobState()).toBe('Paused');

    await sendUserConfirmedJobCommand(proxyBase, 'resume', { fetchImpl: proxyFetch });
    expect(octo.getJobState()).toBe('Printing');

    await sendUserConfirmedJobCommand(proxyBase, 'cancel', { fetchImpl: proxyFetch });
    expect(octo.getJobState()).toBe('Operational');

    // 4. Verify physical safety policy blocks unconfirmed POST, start/restart, and direct G-code/heater routes
    const reqCountBefore = octo.requests.length;

    const unconfirmedPause = await proxyFetch(`${proxyBase}/api/job`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'pause', action: 'pause' }),
    });
    expect(unconfirmedPause.status).toBe(403);

    const startRejected = await proxyFetch(`${proxyBase}/api/job`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
      },
      body: JSON.stringify({ command: 'start' }),
    });
    expect(startRejected.status).toBe(403);

    const gcodeRejected = await proxyFetch(`${proxyBase}/api/printer/command`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
      },
      body: JSON.stringify({ command: 'M104 S240' }),
    });
    expect(gcodeRejected.status).toBe(403);

    expect(octo.requests.length).toBe(reqCountBefore);

    // 5. Verify serial-offline HTTP 409 on /api/printer is reported honestly without fake temps
    octo.setSerialConnected(false);
    const offlineSnapshot = await fetchOctoPrintSnapshot(proxyBase, { fetchImpl: proxyFetch });
    expect(offlineSnapshot.printerOperational).toBe(false);
    expect(offlineSnapshot.printer).toBeNull();
    expect(offlineSnapshot.printerOfflineReason).toMatch(/409|closed|offline/i);
  });

  it('rejects arbitrary unconfigured hosts and cross-site requests with 403', async () => {
    let unconfiguredHits = 0;
    const unconfiguredServer = http.createServer((_req, res) => {
      unconfiguredHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ secret: true }));
    });
    await new Promise<void>((resolve) => unconfiguredServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => unconfiguredServer.close(() => resolve())));
    const unconfiguredPort = (unconfiguredServer.address() as { port: number }).port;
    const unconfiguredOrigin = `http://127.0.0.1:${unconfiguredPort}`;

    const allowlist = new OctoPrintOriginAllowlist(null, ['http://192.168.1.50:5000']);
    const unconfiguredProxyBase = encodeOctoPrintProxyBaseUrl(unconfiguredOrigin, RENDERER_ORIGIN);

    const resUnconfigured = await handleOctoPrintProxyRequest(
      new Request(`${unconfiguredProxyBase}/api/version`, {
        headers: { origin: RENDERER_ORIGIN },
      }),
      { allowlist, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resUnconfigured.status).toBe(403);
    expect(unconfiguredHits).toBe(0);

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

  it('fails closed (403, 0 bytes forwarded) on cross-origin 307/308 POST redirects carrying a request body, and strips X-Api-Key/Authorization/Cookie on bodyless cross-origin redirects', async () => {
    let targetHitCount = 0;
    let targetBytesReceived = 0;
    let lastTargetMethod: string | undefined;
    let lastTargetHeaders: http.IncomingHttpHeaders = {};

    const targetServer = http.createServer((req, res) => {
      targetHitCount += 1;
      lastTargetMethod = req.method;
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

    const sourceServer = http.createServer((req, res) => {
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
      if (req.method === 'GET' && req.url === '/api/version?mode=302-allowed') {
        res.writeHead(302, { Location: `${targetOrigin}/api/version` });
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/api/job?mode=303') {
        res.writeHead(303, { Location: `${targetOrigin}/api/version` });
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
      origin === sourceOrigin ? { 'x-api-key': 'MAIN-PROC-API-KEY-SECRET' } : null;

    // 1. Cross-origin 307 POST with body -> 403 fail closed, 0 hits, 0 bytes forwarded!
    const res307 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job?mode=307`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          authorization: 'Bearer leak-attempt',
          cookie: 'session=leak-attempt',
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
          authorization: 'Bearer leak-attempt',
          cookie: 'session=leak-attempt',
          [OCTOPRINT_USER_CONFIRMED_HEADER]: 'true',
        },
        body: JSON.stringify({ command: 'cancel' }),
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(res308.status).toBe(403);
    expect(targetHitCount).toBe(0);
    expect(targetBytesReceived).toBe(0);

    // 3. Redirect to cloud metadata host -> 403 fail closed!
    const resMetadata = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/version?mode=ssrf-metadata`, {
        method: 'GET',
        headers: { origin: RENDERER_ORIGIN },
      }),
      { allowlist, getActiveAuthHeaders: getAuthHeaders, rendererOrigin: RENDERER_ORIGIN },
    );
    expect(resMetadata.status).toBe(403);

    // 4. Bodyless cross-origin 302 GET strips X-Api-Key, Authorization, and Cookie!
    const res302 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/version?mode=302-allowed`, {
        method: 'GET',
        headers: {
          origin: RENDERER_ORIGIN,
          authorization: 'Bearer top-secret',
          cookie: 'octo_session=top-secret',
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

    // 5. Cross-origin 303 POST->GET converts to bodyless GET and strips X-Api-Key/Authorization/Cookie
    const res303 = await handleOctoPrintProxyRequest(
      new Request(`${proxyBase}/api/job?mode=303`, {
        method: 'POST',
        headers: {
          origin: RENDERER_ORIGIN,
          'content-type': 'application/json',
          authorization: 'Bearer secret-post',
          cookie: 'octo_session=secret-post',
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
  });
});
