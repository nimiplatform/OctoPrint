# OctoPrint — 3D Printer Workshop Console & G-Code Studio

OctoPrint is a local-first 3D printing workshop console for inspecting real `.gcode` toolpaths layer by layer, monitoring dual-channel nozzle and heated-bed temperature curves, controlling simulated print jobs, querying a Marlin/Klipper-style serial terminal, and tracking filament spool consumption and print costs. Every core feature works immediately in your browser with no account, server, or sign-in required.

## First Steps

1. **Control temperatures & simulate a print job immediately** — Open the **Control & Telemetry** console to inspect live dual-channel nozzle and heated-bed temperature charts, apply one-click filament presets (**PLA 205/60°C**, **PETG 240/80°C**, **ABS 255/100°C**, **TPU 220/50°C**), start/pause/cancel queued jobs with speed and flow overrides, or send G-Code commands (`M105`, `M114`, `G28`, `M503`, `M104 S215`) in the serial terminal.
2. **Inspect real G-Code toolpaths in 2D or Isometric 3D** — Switch to **G-Code Studio** to scrub layer by layer (`Layer 1 .. N`) across three preloaded print jobs (*Voron Calibration Cube*, *Cable Clip Rack*, and *Gridfinity 2×2 Bin*) or drag and drop your own `.gcode` file to compute exact layer Z heights, extrusion length and weight, bounding box dimensions, travel vs. extrusion moves, and estimated print time.
3. **Track filament spools, print history, and maintenance** — Open **Spools & Ledger** to manage loaded filament spools in grams and cost per kilogram, log print outcomes with calculated material cost, track printer maintenance milestones, and export or import your entire workshop ledger as JSON or CSV.

## Optional AI Print Doctor (Nimi Runtime)

Click **AI Print Doctor** in the header whenever you want on-demand troubleshooting powered by your connected Nimi PC (`print_doctor` text generation slot):

- Describe a print defect or slicing question (such as PETG stringing, warped corners, elephant's foot, or under-extrusion) or load the built-in sample prompt.
- Review the structured root-cause diagnosis, recommended nozzle/bed temperatures, cooling fan percentage, print speed override, and pre-print checklist.
- Apply the recommended tuning profile to your active printer targets and save it to your tuning profiles list in one click.

If Nimi is disconnected or `print_doctor` is not configured yet, invoking AI Print Doctor opens Nimi Center to guide setup while leaving all local jobs, profiles, spools, and terminal state intact.

## Cross-App Print Jobs Integration

When connected to Nimi Runtime, OctoPrint passively registers a read-only local integration (`io.github.nimiplatform.octoprint.jobs.v1`) exposing `jobs.list` and `jobs.get_telemetry` so approved Nimi Apps can read queued print jobs, thermal readings, and active print progress.

## Data & Privacy

- All tuning profiles, filament spools, print history entries, maintenance records, and imported job metadata are stored locally in your browser's `localStorage` on this device.
- Uploaded `.gcode` files are parsed entirely in memory inside your browser and are never uploaded to external servers.
- Only the defect description and active printer/job summary you explicitly submit inside **AI Print Doctor** are sent to your configured Nimi Runtime model.

## Limitations

- This standalone local-first edition runs completely in the browser without requiring Python, Flask, Tornado, OctoPi, or direct USB serial hardware access; printer motion, thermal ramps, and Marlin/Klipper terminal commands execute against an accurate built-in workshop simulator.
- Browser `localStorage` caps persistent workspace snapshots; very large custom `.gcode` files remain loaded for the active session and can be re-dropped at any time.

## Help & Upstream Project

- OctoPrint Nimi adaptation & issue tracker: https://github.com/nimiplatform/OctoPrint/issues
- Upstream OctoPrint project (AGPL-3.0): https://github.com/OctoPrint/OctoPrint
- OctoPrint official documentation & community: https://docs.octoprint.org
