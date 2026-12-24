# OctoPrint — Real 3D Printer Companion

OctoPrint is a native desktop companion for your own **OctoPrint** 3D printer host (`http://octopi.local`, LAN IP, or `https://` reverse proxy). It talks directly to your server using the official OctoPrint REST API (`X-Api-Key`) through a scoped local proxy so you can monitor live nozzle and heated-bed temperatures, follow active print progress, browse local and SD card G-code files, perform explicit user-confirmed pause/resume/cancel actions, and invoke on-demand advisory print diagnostics.

> **No Local Simulator Included:** This app connects directly to a real OctoPrint server that you run on your network. It does not bundle a fake printer simulator or synthetic telemetry loop.

## First Steps

1. **Generate an OctoPrint API key** — Open your OctoPrint web UI, go to **Settings → Application Keys** (or **API**), and copy an Application Key or Global API Key.
2. **Connect your host** — Launch OctoPrint Companion, enter your OctoPrint Server URL (for example `http://octopi.local` or `http://192.168.1.50:5000`) and API Key, click **Test Connection** to verify `/api/version`, `/api/server`, and `/api/connection`, then click **Verify & Connect**.
3. **Monitor live telemetry & jobs** — View real nozzle and heated-bed actual vs. target temperatures, operational flags, active job completion and remaining time, and your host's local and SD card G-code library.
4. **Pause, resume, or cancel with explicit confirmation** — Physical job control commands (`POST /api/job`) always require an explicit human confirmation step before being sent to your printer.

## On-Demand Print Diagnostics Copilot (`Alt+P`)

Press **`Alt+P`** or click **Print Diagnostics** whenever you want read-only troubleshooting powered by your connected Nimi Runtime (`diagnostics` text generation slot):

- Grounded in live `/api/printer`, `/api/job`, and `/api/files` data from your connected OctoPrint host (API keys are never sent to AI).
- Helps diagnose bed adhesion, warping, stringing, layer shifts, thermal lag or runaway clues, slicer tuning, and job time/filament estimates.
- **Strictly Advisory & Read-Only:** AI never sends G-code, temperature changes, motion/jog commands, or print-start/pause/cancel commands to physical hardware.

If Nimi Runtime is not connected or `diagnostics` is not configured yet, opening a diagnostic request brings up Nimi Center while leaving your live OctoPrint connection untouched.

## Cross-App Printer Telemetry Integration

When connected to Nimi Runtime, OctoPrint registers a strictly read-only local integration provider (`io.github.nimiplatform.octoprint.printer.v1`) exposing:

- `printer.get_telemetry` — live nozzle/bed temperatures, serial connection state, operational flags, and active print progress.
- `printer.list_jobs` — active job summary and local/SD G-code file metadata.

Both operations fail closed when no OctoPrint host is connected, never return raw API keys, and expose zero hardware mutation commands.

## Data, Storage & Security

- Your OctoPrint server URL, optional label, and Electron `safeStorage`-encrypted `X-Api-Key` are saved locally inside the app's native Electron profile (`userData/octoprint-companion/connection.json` and `proxy-allowlist.json`, written atomically with `0600` permissions). If OS encryption (`safeStorage`) is unavailable, the API key fails closed to session-only memory and is never written to disk in plaintext; any legacy plaintext key is automatically purged on load or disconnect.
- Network requests are strictly bound to your selected OctoPrint origin; requests to any unconfigured origin or cloud-metadata address are rejected (`403`), cross-origin redirects carrying request bodies fail closed (`403`), and bodyless cross-origin redirects strip `X-Api-Key`, `Authorization`, `Cookie`, and credential query parameters.
- **Hardware Safety Policy:** The main-process proxy enforces canonical path decoding and a strict fail-closed read-only default. Printer motion, heating, arbitrary G-code, SD control, and print-start endpoints (`/api/printer/command`, `/api/printer/tool`, `/api/printer/bed`, `/api/printer/chamber`, `/api/printer/printhead`, `/api/files/*` writes, and `/api/job` `start`/`restart`) are unconditionally blocked (`403`), including percent-encoded paths and method-override smuggling attempts. Only explicit user-confirmed `POST /api/job` `pause`, `resume`, and `cancel` commands are permitted.
- Only the question and live read-only telemetry summary you submit inside **Print Diagnostics Copilot** are sent to your configured Nimi Runtime model.

## Limitations

- Requires an existing reachable OctoPrint host with REST API access enabled; direct USB serial management, firmware flashing, G-code upload, and heater/motion jogging remain in your OctoPrint web UI by design.
- If your OctoPrint server is reachable but the printer serial port is closed (`HTTP 409` on `/api/printer`), telemetry shows the offline serial status rather than fabricated temperature values.

## Help & Upstream Project

- OctoPrint Nimi Companion issues: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- Upstream OctoPrint project (AGPL-3.0): https://github.com/OctoPrint/OctoPrint
- Official OctoPrint REST API documentation: https://docs.octoprint.org/en/master/api/
