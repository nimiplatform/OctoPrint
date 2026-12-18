import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Fan,
  Flame,
  Gauge,
  Home,
  Pause,
  Play,
  Send,
  Snowflake,
  Square,
  Terminal,
  Thermometer,
} from 'lucide-react';
import { formatDuration } from '../core/gcode';
import type {
  FilamentSpool,
  ParsedGCode,
  PrinterState,
  PrintJobRecord,
  TerminalEntry,
  ThermalPoint,
  TuningProfile,
} from '../core/types';

interface ControlTelemetryViewProps {
  readonly printer: PrinterState;
  readonly allJobs: readonly PrintJobRecord[];
  readonly activeJob: PrintJobRecord | null;
  readonly parsedJob: ParsedGCode | null;
  readonly profiles: readonly TuningProfile[];
  readonly spools: readonly FilamentSpool[];
  readonly thermalHistory: readonly ThermalPoint[];
  readonly terminalLog: readonly TerminalEntry[];
  readonly onSelectJob: (jobId: string) => void;
  readonly onStartPrint: () => void;
  readonly onTogglePausePrint: () => void;
  readonly onCancelPrint: () => void;
  readonly onApplyProfile: (profile: TuningProfile) => void;
  readonly onSetTargets: (patch: { nozzleTargetC?: number; bedTargetC?: number }) => void;
  readonly onUpdateOverrides: (patch: {
    fanPercent?: number;
    speedPercent?: number;
    flowPercent?: number;
  }) => void;
  readonly onSendTerminalCommand: (command: string) => void;
  readonly onJog: (axis: 'X' | 'Y' | 'Z', deltaMm: number) => void;
  readonly onOpenGCodeStudio: () => void;
}

const CHART_W = 640;
const CHART_H = 196;
const PAD_L = 42;
const PAD_R = 14;
const PAD_T = 14;
const PAD_B = 26;
const MAX_TEMP_C = 280;

function tempToY(tempC: number): number {
  const clamped = Math.max(0, Math.min(MAX_TEMP_C, tempC));
  const innerH = CHART_H - PAD_T - PAD_B;
  return PAD_T + innerH - (clamped / MAX_TEMP_C) * innerH;
}

function buildCurvePath(points: readonly ThermalPoint[], getter: (p: ThermalPoint) => number): string {
  if (points.length === 0) return '';
  const innerW = CHART_W - PAD_L - PAD_R;
  const stepX = points.length > 1 ? innerW / (points.length - 1) : 0;
  return points
    .map((pt, idx) => {
      const x = PAD_L + idx * stepX;
      const y = tempToY(getter(pt));
      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function buildAreaPath(points: readonly ThermalPoint[], getter: (p: ThermalPoint) => number): string {
  if (points.length < 2) return '';
  const line = buildCurvePath(points, getter);
  const innerW = CHART_W - PAD_L - PAD_R;
  const baseY = CHART_H - PAD_B;
  return `${line} L${(PAD_L + innerW).toFixed(1)},${baseY} L${PAD_L},${baseY} Z`;
}

export function ControlTelemetryView({
  printer,
  allJobs,
  activeJob,
  parsedJob,
  profiles,
  spools,
  thermalHistory,
  terminalLog,
  onSelectJob,
  onStartPrint,
  onTogglePausePrint,
  onCancelPrint,
  onApplyProfile,
  onSetTargets,
  onUpdateOverrides,
  onSendTerminalCommand,
  onJog,
  onOpenGCodeStudio,
}: ControlTelemetryViewProps) {
  const [nozzleInput, setNozzleInput] = useState<string>(String(printer.nozzleTargetC));
  const [bedInput, setBedInput] = useState<string>(String(printer.bedTargetC));
  const [cmdInput, setCmdInput] = useState<string>('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);

  const activeSpool = spools.find((s) => s.id === printer.activeSpoolId) ?? spools[0] ?? null;

  const paths = useMemo(
    () => ({
      nozzleActual: buildCurvePath(thermalHistory, (p) => p.nozzleActual),
      nozzleArea: buildAreaPath(thermalHistory, (p) => p.nozzleActual),
      nozzleTarget: buildCurvePath(thermalHistory, (p) => p.nozzleTarget),
      bedActual: buildCurvePath(thermalHistory, (p) => p.bedActual),
      bedArea: buildAreaPath(thermalHistory, (p) => p.bedActual),
      bedTarget: buildCurvePath(thermalHistory, (p) => p.bedTarget),
    }),
    [thermalHistory],
  );

  const submitNozzle = () => {
    const val = Number.parseInt(nozzleInput, 10);
    if (Number.isFinite(val)) {
      onSetTargets({ nozzleTargetC: Math.max(0, Math.min(300, val)) });
    }
  };

  const submitBed = () => {
    const val = Number.parseInt(bedInput, 10);
    if (Number.isFinite(val)) {
      onSetTargets({ bedTargetC: Math.max(0, Math.min(120, val)) });
    }
  };

  const handleSendCmd = () => {
    const trimmed = cmdInput.trim();
    if (!trimmed) return;
    onSendTerminalCommand(trimmed);
    setCmdHistory((prev) => [trimmed, ...prev.slice(0, 29)]);
    setHistoryCursor(-1);
    setCmdInput('');
  };

  const handleCmdKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSendCmd();
    } else if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
      e.preventDefault();
      const next = Math.min(cmdHistory.length - 1, historyCursor + 1);
      setHistoryCursor(next);
      setCmdInput(cmdHistory[next] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyCursor <= 0) {
        setHistoryCursor(-1);
        setCmdInput('');
      } else {
        const next = historyCursor - 1;
        setHistoryCursor(next);
        setCmdInput(cmdHistory[next] ?? '');
      }
    }
  };

  const totalLayers = parsedJob?.layerCount ?? 0;
  const estTotalSeconds = parsedJob?.estimatedSeconds ?? 0;
  const remainingSeconds = Math.max(0, estTotalSeconds - printer.elapsedSeconds);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* LEFT COLUMN: Print Job Queue + Material Presets & Tuning Profiles + Motion */}
      <div className="space-y-5 lg:col-span-5">
        {/* Print Job Queue & Live Status Card */}
        <section className="octo-card space-y-4 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                Print Job &amp; Queue Control
              </h2>
              <p className="text-xs" style={{ color: 'var(--octo-muted)' }}>
                Loaded Spool:{' '}
                {activeSpool
                  ? `${activeSpool.brand} ${activeSpool.name} (${activeSpool.remainingGrams.toFixed(0)}g)`
                  : 'None'}
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenGCodeStudio}
              className="octo-btn-ghost cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-bold"
            >
              Inspect Toolpath →
            </button>
          </div>

          {/* Job Selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="octo-job-select"
              className="text-[11px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--octo-muted)' }}
            >
              Queued G-Code File
            </label>
            <select
              id="octo-job-select"
              value={printer.activeJobId}
              disabled={printer.status === 'printing'}
              onChange={(e) => onSelectJob(e.target.value)}
              className="octo-input w-full px-3 py-2 text-xs font-semibold disabled:opacity-60"
            >
              {allJobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.name} ({job.material}) — {job.filename}
                </option>
              ))}
            </select>
          </div>

          {activeJob && parsedJob && (
            <div className="grid grid-cols-3 gap-2 text-xs octo-mono">
              <div className="octo-subcard p-2.5">
                <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                  Dimensions
                </div>
                <div className="mt-0.5 font-bold">
                  {parsedJob.boundingBox.widthMm.toFixed(0)}×{parsedJob.boundingBox.depthMm.toFixed(0)}×
                  {parsedJob.boundingBox.heightMm.toFixed(0)} mm
                </div>
              </div>
              <div className="octo-subcard p-2.5">
                <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                  Filament
                </div>
                <div className="mt-0.5 font-bold" style={{ color: 'var(--octo-primary)' }}>
                  {parsedJob.filamentWeightGrams.toFixed(1)} g
                </div>
              </div>
              <div className="octo-subcard p-2.5">
                <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                  Est. Time
                </div>
                <div className="mt-0.5 font-bold">{formatDuration(parsedJob.estimatedSeconds)}</div>
              </div>
            </div>
          )}

          {/* Print Progress Bar */}
          <div className="octo-subcard space-y-2 p-3">
            <div className="flex items-center justify-between text-xs octo-mono">
              <span className="font-bold">
                {printer.status === 'printing'
                  ? `Printing · Layer ${printer.currentLayer}/${totalLayers}`
                  : printer.status === 'paused'
                    ? `Paused · Layer ${printer.currentLayer}/${totalLayers}`
                    : `Ready · ${totalLayers} layers sliced`}
              </span>
              <span className="font-extrabold" style={{ color: 'var(--octo-primary)' }}>
                {printer.progressPercent.toFixed(1)}%
              </span>
            </div>
            <div
              className="h-2.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--octo-surface)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.max(0, printer.progressPercent))}%`,
                  background:
                    printer.status === 'paused'
                      ? 'var(--octo-amber)'
                      : 'linear-gradient(90deg, var(--octo-primary-deep), var(--octo-primary))',
                }}
              />
            </div>
            <div
              className="flex items-center justify-between text-[11px] octo-mono"
              style={{ color: 'var(--octo-muted)' }}
            >
              <span>Elapsed: {formatDuration(printer.elapsedSeconds)}</span>
              <span>Remaining: {formatDuration(remainingSeconds)}</span>
            </div>
          </div>

          {/* Print Action Buttons */}
          <div className="flex items-center gap-2">
            {printer.status === 'operational' ? (
              <button
                type="button"
                data-testid="octo-start-print-btn"
                onClick={onStartPrint}
                className="octo-btn-primary flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold"
              >
                <Play className="h-4 w-4" />
                <span>Start Print Job</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onTogglePausePrint}
                  className="octo-btn-primary flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold"
                >
                  {printer.status === 'printing' ? (
                    <>
                      <Pause className="h-4 w-4" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4" />
                      <span>Resume</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onCancelPrint}
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--octo-red) 15%, transparent)',
                    border: '1px solid color-mix(in srgb, var(--octo-red) 40%, transparent)',
                    color: 'var(--octo-red)',
                  }}
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Cancel</span>
                </button>
              </>
            )}
          </div>

          {/* Live Speed / Flow / Cooling Overrides */}
          <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
            <label className="octo-subcard block space-y-1.5 p-2.5 text-xs">
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1" style={{ color: 'var(--octo-muted)' }}>
                  <Gauge className="h-3.5 w-3.5" />
                  Speed
                </span>
                <span className="octo-mono font-bold">{printer.speedPercent}%</span>
              </div>
              <input
                type="range"
                min={50}
                max={200}
                step={5}
                value={printer.speedPercent}
                onChange={(e) => onUpdateOverrides({ speedPercent: Number(e.target.value) })}
                className="w-full"
              />
            </label>

            <label className="octo-subcard block space-y-1.5 p-2.5 text-xs">
              <div className="flex items-center justify-between font-semibold">
                <span style={{ color: 'var(--octo-muted)' }}>Flow</span>
                <span className="octo-mono font-bold">{printer.flowPercent}%</span>
              </div>
              <input
                type="range"
                min={80}
                max={125}
                step={1}
                value={printer.flowPercent}
                onChange={(e) => onUpdateOverrides({ flowPercent: Number(e.target.value) })}
                className="w-full"
              />
            </label>

            <label className="octo-subcard block space-y-1.5 p-2.5 text-xs">
              <div className="flex items-center justify-between font-semibold">
                <span className="flex items-center gap-1" style={{ color: 'var(--octo-muted)' }}>
                  <Fan className="h-3.5 w-3.5" />
                  Fan
                </span>
                <span className="octo-mono font-bold">{printer.fanPercent}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={printer.fanPercent}
                onChange={(e) => onUpdateOverrides({ fanPercent: Number(e.target.value) })}
                className="w-full"
              />
            </label>
          </div>
        </section>

        {/* Filament Material Presets & Saved Tuning Profiles */}
        <section className="octo-card space-y-3 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                Material Presets &amp; Tuning Profiles
              </h2>
              <p className="text-xs" style={{ color: 'var(--octo-muted)' }}>
                Click any profile to apply nozzle, bed, fan &amp; feedrate targets
              </p>
            </div>
            <span
              data-testid="octo-profile-count"
              className="rounded-full px-2.5 py-0.5 text-xs font-bold octo-mono"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--octo-primary) 16%, transparent)',
                color: 'var(--octo-primary)',
              }}
            >
              {profiles.length} profiles
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {profiles.map((profile) => {
              const active = printer.activeProfileId === profile.id;
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => {
                    onApplyProfile(profile);
                    setNozzleInput(String(profile.nozzleTempC));
                    setBedInput(String(profile.bedTempC));
                  }}
                  className="cursor-pointer rounded-xl p-3 text-left transition-all"
                  style={{
                    backgroundColor: active
                      ? 'color-mix(in srgb, var(--octo-primary) 14%, var(--octo-surface-alt))'
                      : 'var(--octo-surface-alt)',
                    border: active
                      ? '1px solid var(--octo-primary)'
                      : '1px solid var(--octo-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-bold">{profile.name}</span>
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase octo-mono"
                      style={{
                        backgroundColor: 'var(--octo-surface)',
                        color:
                          profile.source === 'ai'
                            ? 'var(--octo-primary)'
                            : 'var(--octo-muted)',
                      }}
                    >
                      {profile.source === 'ai' ? 'AI Tuned' : profile.material}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2 text-[11px] octo-mono">
                    <span style={{ color: 'var(--octo-nozzle)' }}>{profile.nozzleTempC}°C</span>
                    <span style={{ color: 'var(--octo-muted)' }}>/</span>
                    <span style={{ color: 'var(--octo-bed)' }}>{profile.bedTempC}°C</span>
                    <span style={{ color: 'var(--octo-muted)' }}>·</span>
                    <span style={{ color: 'var(--octo-muted)' }}>
                      Fan {profile.fanPercent}% · {profile.speedPercent}%
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Compact XYZ Jog & Homing Pad */}
        <section className="octo-card space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-extrabold uppercase tracking-wider">
              Toolhead Motion &amp; DRO
            </h2>
            <div className="flex items-center gap-2 text-xs octo-mono" style={{ color: 'var(--octo-primary)' }}>
              <span>X:{printer.posX.toFixed(1)}</span>
              <span>Y:{printer.posY.toFixed(1)}</span>
              <span>Z:{printer.posZ.toFixed(2)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid grid-cols-3 gap-1.5">
              <div />
              <button
                type="button"
                aria-label="Jog Y plus 10mm"
                onClick={() => onJog('Y', 10)}
                className="octo-btn-ghost flex h-8 w-10 cursor-pointer items-center justify-center rounded-lg text-xs"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <div />
              <button
                type="button"
                aria-label="Jog X minus 10mm"
                onClick={() => onJog('X', -10)}
                className="octo-btn-ghost flex h-8 w-10 cursor-pointer items-center justify-center rounded-lg text-xs"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Home all axes G28"
                onClick={() => onSendTerminalCommand('G28')}
                className="octo-btn-primary flex h-8 w-10 cursor-pointer items-center justify-center rounded-lg text-xs"
              >
                <Home className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Jog X plus 10mm"
                onClick={() => onJog('X', 10)}
                className="octo-btn-ghost flex h-8 w-10 cursor-pointer items-center justify-center rounded-lg text-xs"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <div />
              <button
                type="button"
                aria-label="Jog Y minus 10mm"
                onClick={() => onJog('Y', -10)}
                className="octo-btn-ghost flex h-8 w-10 cursor-pointer items-center justify-center rounded-lg text-xs"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <div />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onJog('Z', 5)}
                className="octo-btn-ghost cursor-pointer rounded-lg px-3 py-2 text-xs font-bold octo-mono"
              >
                Z +5mm
              </button>
              <button
                type="button"
                onClick={() => onJog('Z', -5)}
                className="octo-btn-ghost cursor-pointer rounded-lg px-3 py-2 text-xs font-bold octo-mono"
              >
                Z -5mm
              </button>
              <button
                type="button"
                onClick={() => {
                  onSetTargets({ nozzleTargetC: 0, bedTargetC: 0 });
                  setNozzleInput('0');
                  setBedInput('0');
                }}
                className="octo-btn-ghost flex cursor-pointer items-center gap-1 rounded-lg px-3 py-2 text-xs font-bold"
              >
                <Snowflake className="h-3.5 w-3.5" style={{ color: 'var(--octo-bed)' }} />
                <span>Cooldown</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* RIGHT COLUMN: Live Dual-Channel Temperature Chart + Marlin/Klipper Terminal */}
      <div className="space-y-5 lg:col-span-7">
        {/* Live Dual-Channel Thermal Telemetry Studio */}
        <section className="octo-card space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Thermometer className="h-4 w-4" style={{ color: 'var(--octo-primary)' }} />
              <div>
                <h2 className="text-sm font-extrabold uppercase tracking-wider">
                  Dual-Channel Thermal Telemetry
                </h2>
                <p className="text-xs" style={{ color: 'var(--octo-muted)' }}>
                  Tool0 Hotend &amp; Heated Bed · Actual vs Target curves
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 text-xs octo-mono">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'var(--octo-nozzle)' }} />
                <span>
                  Tool0 <strong>{printer.nozzleActualC.toFixed(1)}°</strong> / {printer.nozzleTargetC}°C
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'var(--octo-bed)' }} />
                <span>
                  Bed <strong>{printer.bedActualC.toFixed(1)}°</strong> / {printer.bedTargetC}°C
                </span>
              </span>
            </div>
          </div>

          {/* SVG Temperature Curve */}
          <div className="octo-subcard overflow-hidden p-2">
            <svg
              data-testid="octo-temp-chart"
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              className="h-48 w-full"
              role="img"
              aria-label="Live Nozzle and Heated Bed Temperature Telemetry Chart"
            >
              <defs>
                <linearGradient id="nozzleFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--octo-nozzle)" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="var(--octo-nozzle)" stopOpacity="0.02" />
                </linearGradient>
                <linearGradient id="bedFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--octo-bed)" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="var(--octo-bed)" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {[0, 70, 140, 210, 280].map((tick) => {
                const y = tempToY(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={PAD_L}
                      y1={y}
                      x2={CHART_W - PAD_R}
                      y2={y}
                      stroke="var(--octo-grid-line)"
                      strokeWidth="1"
                    />
                    <text
                      x={PAD_L - 6}
                      y={y + 3.5}
                      textAnchor="end"
                      fontSize="10"
                      fill="var(--octo-muted)"
                      className="octo-mono"
                    >
                      {tick}°
                    </text>
                  </g>
                );
              })}

              {/* Area Fills */}
              {paths.nozzleArea && <path d={paths.nozzleArea} fill="url(#nozzleFill)" />}
              {paths.bedArea && <path d={paths.bedArea} fill="url(#bedFill)" />}

              {/* Target Dashed Lines */}
              {paths.nozzleTarget && (
                <path
                  d={paths.nozzleTarget}
                  fill="none"
                  stroke="var(--octo-nozzle)"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                  opacity="0.7"
                />
              )}
              {paths.bedTarget && (
                <path
                  d={paths.bedTarget}
                  fill="none"
                  stroke="var(--octo-bed)"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                  opacity="0.7"
                />
              )}

              {/* Actual Temperature Curves */}
              {paths.nozzleActual && (
                <path
                  d={paths.nozzleActual}
                  fill="none"
                  stroke="var(--octo-nozzle)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
              )}
              {paths.bedActual && (
                <path
                  d={paths.bedActual}
                  fill="none"
                  stroke="var(--octo-bed)"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                />
              )}

              {/* X-axis sparse labels */}
              {thermalHistory.length > 0 && (
                <>
                  <text
                    x={PAD_L}
                    y={CHART_H - 6}
                    fontSize="10"
                    fill="var(--octo-muted)"
                    className="octo-mono"
                  >
                    {thermalHistory[0]?.label}
                  </text>
                  <text
                    x={(PAD_L + CHART_W - PAD_R) / 2}
                    y={CHART_H - 6}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--octo-muted)"
                    className="octo-mono"
                  >
                    {thermalHistory[Math.floor(thermalHistory.length / 2)]?.label}
                  </text>
                  <text
                    x={CHART_W - PAD_R}
                    y={CHART_H - 6}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--octo-muted)"
                    className="octo-mono"
                  >
                    {thermalHistory[thermalHistory.length - 1]?.label}
                  </text>
                </>
              )}
            </svg>
          </div>

          {/* Direct Target Controls */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="octo-subcard flex items-center justify-between gap-2 p-2.5">
              <div className="flex items-center gap-2 text-xs">
                <Flame className="h-4 w-4" style={{ color: 'var(--octo-nozzle)' }} />
                <span className="font-bold">Tool0 Target (°C)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  aria-label="Nozzle target temperature"
                  min={0}
                  max={300}
                  value={nozzleInput}
                  onChange={(e) => setNozzleInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && submitNozzle()}
                  className="octo-input w-20 px-2 py-1 text-right text-xs font-bold octo-mono"
                />
                <button
                  type="button"
                  onClick={submitNozzle}
                  className="octo-btn-primary cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold"
                >
                  Set
                </button>
              </div>
            </div>

            <div className="octo-subcard flex items-center justify-between gap-2 p-2.5">
              <div className="flex items-center gap-2 text-xs">
                <Thermometer className="h-4 w-4" style={{ color: 'var(--octo-bed)' }} />
                <span className="font-bold">Bed Target (°C)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  aria-label="Bed target temperature"
                  min={0}
                  max={120}
                  value={bedInput}
                  onChange={(e) => setBedInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && submitBed()}
                  className="octo-input w-20 px-2 py-1 text-right text-xs font-bold octo-mono"
                />
                <button
                  type="button"
                  onClick={submitBed}
                  className="octo-btn-primary cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold"
                >
                  Set
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Marlin / Klipper Serial Terminal Console */}
        <section className="octo-card space-y-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4" style={{ color: 'var(--octo-primary)' }} />
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                G-Code Serial Terminal
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {['M105', 'M114', 'G28', 'M503', 'M115'].map((macro) => (
                <button
                  key={macro}
                  type="button"
                  onClick={() => onSendTerminalCommand(macro)}
                  className="octo-btn-ghost cursor-pointer rounded-md px-2 py-1 text-[11px] font-bold octo-mono"
                >
                  {macro}
                </button>
              ))}
            </div>
          </div>

          <div
            data-testid="octo-terminal-log"
            className="h-56 overflow-y-auto rounded-xl border p-3 text-[11px] leading-relaxed octo-mono"
            style={{
              backgroundColor: 'var(--octo-terminal-bg)',
              borderColor: 'var(--octo-border)',
              color: '#d8e8e2',
            }}
          >
            {terminalLog.map((entry) => (
              <div key={entry.id} className="flex gap-2">
                <span className="shrink-0 opacity-50">{entry.timestamp}</span>
                <span
                  className="shrink-0 font-bold"
                  style={{
                    color:
                      entry.direction === 'tx'
                        ? '#13c181'
                        : entry.direction === 'sys'
                          ? '#f59e0b'
                          : '#94a3b8',
                  }}
                >
                  {entry.direction === 'tx'
                    ? 'Send:'
                    : entry.direction === 'sys'
                      ? 'Sys:'
                      : 'Recv:'}
                </span>
                <span className="break-all">{entry.text}</span>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              data-testid="octo-terminal-input"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              onKeyDown={handleCmdKeyDown}
              placeholder="Send G-Code command (e.g. M105, M114, G28, M503, M104 S235)…"
              className="octo-input flex-1 px-3 py-2 text-xs octo-mono"
            />
            <button
              type="button"
              data-testid="octo-terminal-send-btn"
              onClick={handleSendCmd}
              className="octo-btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
