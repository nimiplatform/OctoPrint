> **Independent Nimi adaptation** of [OctoPrint/OctoPrint](https://github.com/OctoPrint/OctoPrint)
>
> Nimi maintains this unofficial fork. No upstream endorsement is implied. [Report issues with this version to Nimi](https://github.com/nimiplatform/nimi/issues).
>
> Upstream maintainers are welcome to take over the integration. We honor requests to remove it even when the license allows continued use. [Adaptation policy](https://github.com/nimiplatform/nimi/blob/main/OPEN_SOURCE_ADAPTATIONS.md) · [ecosystem@nimi.ai](mailto:ecosystem@nimi.ai)

# OctoPrint Companion (Nimi Native Desktop App)

Real native Electron companion for **OctoPrint** (`carriers: [native]`), connecting directly to your own OctoPrint 3D printer host over the official OctoPrint REST API (`X-Api-Key`) with a scoped main-process proxy, read-only AI Print Diagnostics Copilot (`Alt+P`), and strictly read-only cross-app telemetry integration.

- **Upstream project:** https://github.com/OctoPrint/OctoPrint (baseline commit `7ec56f4`, AGPL-3.0)
- **App ID:** `io.github.nimiplatform.octoprint`
- **Public slug:** `octoprint`
- **Carrier:** `native` (`access_mode: guest-preview`, `surface_tone: auto`)
- **Dev renderer port:** `4491`
- **AI Slot:** `diagnostics` (`text.generate`, required — strictly read-only advisory Print Diagnostics Copilot)
- **Integration Provider:** `io.github.nimiplatform.octoprint.printer.v1` (`printer.get_telemetry`, `printer.list_jobs` — strictly read-only)
- **Storage Policy:** `app-owned-os-storage` (`userData/octoprint-companion/{connection.json,proxy-allowlist.json}`)

## Hardware Safety & Proxy Security

- **Zero fake printer simulators:** Connects strictly to the user's own OctoPrint server (`http://octopi.local`, LAN IP, or `https://`).
- **Physical safety boundary:** AI never sends heating, motion, G-code, or print-start commands to hardware. Only explicit user-confirmed `POST /api/job` (`pause`, `resume`, `cancel`) is permitted through the proxy.
- **Scoped main-process proxy (`src-electron/octoprint-proxy.ts`):** Enforces a strict user-configured origin allowlist (`403` for unconfigured or metadata hosts), attaches `X-Api-Key` only in the main process, strips `X-Api-Key`/`Authorization`/`Cookie` on bodyless cross-origin redirects, and fails closed (`403`, 0 bytes forwarded) on cross-origin redirects carrying a request body.

## Development Commands

```bash
pnpm install
pnpm run typecheck
pnpm run test:app
pnpm run build
pnpm run build:electron
pnpm exec nimi-app sync
pnpm exec nimi-app check
```

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [LICENSE](./LICENSE).
