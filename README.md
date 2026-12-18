# OctoPrint (Nimi App)

Local-first Nimi App adaptation of **OctoPrint** (`managed-web` + `web`), preserving upstream AGPL-3.0 licensing and OctoPrint's iconic octopus identity and industrial emerald workshop aesthetic while running cleanly in modern browsers with zero Python/Flask/Tornado backend overhead.

- **Upstream project:** https://github.com/OctoPrint/OctoPrint (baseline commit `7ec56f4`, AGPL-3.0)
- **App ID:** `io.github.nimiplatform.octoprint`
- **Public slug:** `octoprint`
- **Carriers:** `managed-web`, `web` (`access_mode: guest-preview`, `surface_tone: auto`)
- **Dev port:** `4491`
- **AI Slot:** `print_doctor` (`text.generate`, on-demand AI Print Defect & G-Code Doctor)
- **Integration Provider:** `io.github.nimiplatform.octoprint.jobs.v1` (`jobs.list`, `jobs.get_telemetry`)

## Development Commands

```bash
pnpm install
pnpm exec nimi-app sync
pnpm run dev:web
pnpm run typecheck
pnpm test
pnpm run build
pnpm run build:web
pnpm exec nimi-app check --json
pnpm exec nimi-app pack --target desktop-universal --json
```

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [LICENSE](./LICENSE).
