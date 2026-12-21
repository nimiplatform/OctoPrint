import http from 'node:http';

export interface MockOctoPrintServerOptions {
  readonly apiKey: string;
  readonly serverVersion?: string;
  readonly serialConnected?: boolean;
  readonly initialState?: 'Printing' | 'Paused' | 'Operational';
  readonly basePath?: string;
}

export interface RecordedOctoRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

export interface RunningOctoPrintTestServer {
  readonly origin: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly requests: RecordedOctoRequest[];
  setSerialConnected(connected: boolean): void;
  getJobState(): 'Printing' | 'Paused' | 'Operational';
  close(): Promise<void>;
}

/**
 * Test-only loopback HTTP server implementing the exact official OctoPrint REST wire protocol
 * (`X-Api-Key`, `/api/version`, `/api/server`, `/api/connection`, `/api/printer`, `/api/job`,
 * `/api/files`, and `POST /api/job` pause/resume/cancel returning HTTP 204).
 *
 * Strictly lives under `tests/` and is NEVER imported by application runtime code.
 */
export async function startOctoPrintTestServer(
  options: MockOctoPrintServerOptions,
): Promise<RunningOctoPrintTestServer> {
  const apiKey = options.apiKey;
  const serverVersion = options.serverVersion ?? '1.10.2';
  const basePath = (options.basePath ?? '').replace(/\/+$/u, '');
  let serialConnected = options.serialConnected ?? true;
  let jobState: 'Printing' | 'Paused' | 'Operational' = options.initialState ?? 'Printing';
  const requests: RecordedOctoRequest[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const reqUrl = req.url ?? '/';
      const method = (req.method ?? 'GET').toUpperCase();
      requests.push({
        method,
        url: reqUrl,
        headers: { ...req.headers },
        body: bodyText,
      });

      const providedKey = req.headers['x-api-key'];
      if (providedKey !== apiKey) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid API key' }));
        return;
      }

      const parsed = new URL(reqUrl, 'http://127.0.0.1');
      let apiPath = parsed.pathname;
      if (basePath) {
        if (!apiPath.startsWith(`${basePath}/`)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not found under configured base path' }));
          return;
        }
        apiPath = apiPath.slice(basePath.length);
      }

      if (method === 'GET' && apiPath === '/api/version') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'session_P5000=must_be_stripped_by_proxy; Path=/',
        });
        res.end(
          JSON.stringify({
            api: '0.1',
            server: serverVersion,
            text: `OctoPrint ${serverVersion}`,
          }),
        );
        return;
      }

      if (method === 'GET' && apiPath === '/api/server') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            version: serverVersion,
            safemode: null,
          }),
        );
        return;
      }

      if (method === 'GET' && apiPath === '/api/connection') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            current: {
              state: serialConnected ? jobState : 'Closed',
              port: serialConnected ? '/dev/ttyACM0' : null,
              baudrate: serialConnected ? 115200 : null,
              printerProfile: '_default',
            },
            options: {
              ports: ['/dev/ttyACM0'],
              baudrates: [115200, 250000],
            },
          }),
        );
        return;
      }

      if (method === 'GET' && apiPath === '/api/printer') {
        if (!serialConnected) {
          res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Printer is not operational');
          return;
        }
        const printing = jobState === 'Printing';
        const paused = jobState === 'Paused';
        const ready = jobState === 'Operational';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            temperature: {
              tool0: {
                actual: printing ? 215.4 : paused ? 195.0 : 31.2,
                target: printing ? 215.0 : paused ? 195.0 : 0.0,
                offset: 0,
              },
              bed: {
                actual: printing || paused ? 60.2 : 24.8,
                target: printing || paused ? 60.0 : 0.0,
                offset: 0,
              },
            },
            state: {
              text: jobState,
              flags: {
                operational: true,
                paused,
                printing,
                cancelling: false,
                pausing: false,
                sdReady: true,
                error: false,
                ready,
                closedOrError: false,
                finishing: false,
              },
            },
            sd: { ready: true },
          }),
        );
        return;
      }

      if (method === 'GET' && apiPath === '/api/job') {
        const active = jobState === 'Printing' || jobState === 'Paused';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            job: {
              file: active
                ? {
                    name: 'benchy_petg.gcode',
                    origin: 'local',
                    path: 'calibration/benchy_petg.gcode',
                    size: 2_845_120,
                    date: 1734500000,
                  }
                : {
                    name: null,
                    origin: null,
                    path: null,
                    size: null,
                    date: null,
                  },
              estimatedPrintTime: active ? 4320 : null,
              filament: active
                ? {
                    tool0: {
                      length: 4120.5,
                      volume: 9.91,
                    },
                  }
                : null,
              user: 'operator',
            },
            progress: {
              completion: active ? 46.8 : null,
              filepos: active ? 1_331_516 : null,
              printTime: active ? 1980 : null,
              printTimeLeft: active ? 2340 : null,
              printTimeLeftOrigin: active ? 'linear' : null,
            },
            state: serialConnected ? jobState : 'Offline',
          }),
        );
        return;
      }

      if (method === 'GET' && (apiPath === '/api/files' || apiPath === '/api/files/local' || apiPath === '/api/files/sdcard')) {
        const allFiles = [
          {
            name: 'calibration',
            path: 'calibration',
            type: 'folder',
            origin: 'local',
            size: null,
            date: null,
            children: [
              {
                name: 'benchy_petg.gcode',
                path: 'calibration/benchy_petg.gcode',
                display: 'benchy_petg.gcode',
                origin: 'local',
                type: 'machinecode',
                size: 2_845_120,
                date: 1734500000,
                gcodeAnalysis: {
                  estimatedPrintTime: 4320,
                  filament: { tool0: { length: 4120.5, volume: 9.91 } },
                  dimensions: { width: 60.0, depth: 31.0, height: 48.0 },
                },
                prints: { success: 4, failure: 1 },
              },
            ],
          },
          {
            name: 'bracket_v3.gcode',
            path: 'bracket_v3.gcode',
            display: 'bracket_v3.gcode',
            origin: 'local',
            type: 'machinecode',
            size: 5_120_000,
            date: 1734600000,
            gcodeAnalysis: {
              estimatedPrintTime: 7800,
              filament: { tool0: { length: 8240.0, volume: 19.82 } },
              dimensions: { width: 112.5, depth: 84.0, height: 34.2 },
            },
            prints: { success: 2, failure: 0 },
          },
          {
            name: 'sd_spool_holder.gcode',
            path: 'sd_spool_holder.gcode',
            display: 'sd_spool_holder.gcode',
            origin: 'sdcard',
            type: 'machinecode',
            size: 1_920_000,
            date: 1734400000,
            gcodeAnalysis: {
              estimatedPrintTime: 3600,
              filament: { tool0: { length: 3200.0, volume: 7.7 } },
            },
            prints: { success: 1, failure: 0 },
          },
        ];
        const filteredFiles =
          apiPath === '/api/files/local'
            ? allFiles.filter((f) => f.origin === 'local')
            : apiPath === '/api/files/sdcard'
              ? allFiles.filter((f) => f.origin === 'sdcard')
              : allFiles;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            files: filteredFiles,
            free: 12_884_901_888,
            total: 31_914_983_424,
          }),
        );
        return;
      }

      if (method === 'GET' && apiPath === '/api/files/local/calibration/benchy_petg.gcode') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            name: 'benchy_petg.gcode',
            path: 'calibration/benchy_petg.gcode',
            origin: 'local',
            type: 'machinecode',
            size: 2_845_120,
          }),
        );
        return;
      }

      if (method === 'POST' && apiPath === '/api/job') {
        if (!serialConnected || jobState === 'Operational') {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Printer is not currently printing or paused' }));
          return;
        }
        const payload = JSON.parse(bodyText || '{}') as { command?: string; action?: string };
        if (payload.command === 'pause' && payload.action === 'pause') {
          jobState = 'Paused';
          res.writeHead(204);
          res.end();
          return;
        }
        if (payload.command === 'pause' && payload.action === 'resume') {
          jobState = 'Printing';
          res.writeHead(204);
          res.end();
          return;
        }
        if (payload.command === 'cancel') {
          jobState = 'Operational';
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unsupported job command' }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}${basePath}`;

  return {
    origin,
    baseUrl,
    apiKey,
    requests,
    setSerialConnected(connected: boolean) {
      serialConnected = connected;
    },
    getJobState() {
      return jobState;
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
