import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cable,
  CheckCircle2,
  FileCode2,
  Flame,
  FolderOpen,
  HardDrive,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Thermometer,
  Unplug,
} from 'lucide-react';
import {
  formatBytes,
  formatDurationSeconds,
  formatFilamentLength,
  formatTempC,
} from '../octoprint/client';
import type {
  OctoPrintFileEntry,
  OctoPrintJobControlAction,
  OctoPrintLiveSnapshot,
  OctoPrintPublicConnection,
  OctoPrintTempReading,
} from '../octoprint/types';

export interface PrinterDashboardProps {
  readonly connection: OctoPrintPublicConnection;
  readonly snapshot: OctoPrintLiveSnapshot | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly fetchError: string | null;
  readonly jobCommandBusy: boolean;
  readonly jobCommandFeedback: { readonly kind: 'ok' | 'error'; readonly message: string } | null;
  readonly showSessionOnlyNotice?: boolean;
  readonly onDismissSessionOnlyNotice?: () => void;
  readonly onRefresh: () => void;
  readonly onJobCommand: (action: OctoPrintJobControlAction) => Promise<void>;
  readonly onSwitchHost: () => void;
  readonly onDisconnect: () => Promise<void>;
  readonly onOpenDiagnostics: (focusedFile?: OctoPrintFileEntry | null) => void;
}

function TempChannelCard({
  label,
  reading,
  accentVar,
}: {
  readonly label: string;
  readonly reading: OctoPrintTempReading;
  readonly accentVar: string;
}) {
  const actual = reading.actual;
  const target = reading.target;
  const pct =
    typeof actual === 'number' && typeof target === 'number' && target > 0
      ? Math.max(0, Math.min(100, (actual / target) * 100))
      : 0;

  return (
    <div className="octo-subcard p-4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs font-medium text-[var(--octo-muted)] uppercase tracking-wider">
          {label}
        </span>
        <span className="text-xs octo-mono text-[var(--octo-muted)]">
          Target {target && target > 0 ? formatTempC(target) : 'Off'}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-2xl font-semibold octo-mono" style={{ color: accentVar }}>
          {formatTempC(actual)}
        </span>
        {typeof reading.offset === 'number' && reading.offset !== 0 ? (
          <span className="text-[11px] octo-mono text-[var(--octo-muted)]">
            offset {reading.offset > 0 ? `+${reading.offset}` : reading.offset}°C
          </span>
        ) : null}
      </div>
      <div className="mt-3 h-1.5 rounded-full bg-[var(--octo-border)] overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            backgroundColor: accentVar,
          }}
        />
      </div>
    </div>
  );
}

export function PrinterDashboard({
  connection,
  snapshot,
  loading,
  refreshing,
  fetchError,
  jobCommandBusy,
  jobCommandFeedback,
  showSessionOnlyNotice = false,
  onDismissSessionOnlyNotice,
  onRefresh,
  onJobCommand,
  onSwitchHost,
  onDisconnect,
  onOpenDiagnostics,
}: PrinterDashboardProps) {
  const [pendingAction, setPendingAction] = useState<OctoPrintJobControlAction | null>(null);
  const [fileFilter, setFileFilter] = useState<'all' | 'local' | 'sdcard'>('all');
  const [fileSearch, setFileSearch] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const flags = snapshot?.printer?.state?.flags;
  const isPrinting = Boolean(flags?.printing);
  const isPaused = Boolean(flags?.paused);
  const hasActiveJob = isPrinting || isPaused;

  const tempChannels = useMemo(() => {
    const t = snapshot?.printer?.temperature;
    if (!t) return [];
    const list: Array<{ key: string; label: string; reading: OctoPrintTempReading; accent: string }> =
      [];
    if (t.tool0) {
      list.push({ key: 'tool0', label: 'Hotend (Tool 0)', reading: t.tool0, accent: 'var(--octo-nozzle)' });
    }
    if (t.tool1) {
      list.push({ key: 'tool1', label: 'Hotend (Tool 1)', reading: t.tool1, accent: 'var(--octo-amber)' });
    }
    if (t.bed) {
      list.push({ key: 'bed', label: 'Heated Bed', reading: t.bed, accent: 'var(--octo-bed)' });
    }
    if (t.chamber) {
      list.push({ key: 'chamber', label: 'Chamber', reading: t.chamber, accent: 'var(--octo-primary)' });
    }
    return list;
  }, [snapshot]);

  const filteredFiles = useMemo(() => {
    const all = snapshot?.files ?? [];
    const query = fileSearch.trim().toLowerCase();
    return all.filter((file) => {
      if (fileFilter !== 'all' && file.origin !== fileFilter) return false;
      if (query && !file.path.toLowerCase().includes(query) && !file.name.toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
  }, [snapshot, fileFilter, fileSearch]);

  const completionPct =
    typeof snapshot?.job?.progress?.completion === 'number'
      ? Math.max(0, Math.min(100, snapshot.job.progress.completion))
      : null;

  const confirmAndRunJobCommand = async () => {
    if (!pendingAction) return;
    const action = pendingAction;
    setPendingAction(null);
    await onJobCommand(action);
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-[var(--octo-border)] bg-[var(--octo-surface)] px-5 py-3.5 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="./icon.png"
              alt="OctoPrint"
              className="w-8 h-8 rounded-lg border border-[var(--octo-border)] shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-sm font-semibold tracking-tight truncate">
                  {connection.label}
                </h1>
                {snapshot?.version?.server ? (
                  <span className="text-[11px] octo-mono px-2 py-0.5 rounded-full bg-[var(--octo-surface-elevated)] border border-[var(--octo-border)] text-[var(--octo-muted)]">
                    OctoPrint {snapshot.version.server}
                  </span>
                ) : null}
              </div>
              <p className="text-xs octo-mono text-[var(--octo-muted)] truncate">
                {connection.serverOrigin}
                {snapshot?.fetchedAt
                  ? ` · Updated ${new Date(snapshot.fetchedAt).toLocaleTimeString()}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              title="Refresh live telemetry from OctoPrint host"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenDiagnostics(null)}
              className="octo-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              title="Open Print Diagnostics Copilot (Alt+P)"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Print Diagnostics</span>
              <kbd className="octo-mono text-[10px] opacity-80">Alt+P</kbd>
            </button>

            <button
              type="button"
              onClick={onSwitchHost}
              className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              title="Switch to another OctoPrint host"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Switch Printer</span>
            </button>

            {confirmDisconnect ? (
              <div className="inline-flex items-center gap-1.5 pl-1">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDisconnect(false);
                    void onDisconnect();
                  }}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--octo-red)] text-white cursor-pointer"
                >
                  Confirm Disconnect
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect(false)}
                  className="octo-btn-ghost px-2.5 py-1.5 rounded-lg text-xs cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDisconnect(true)}
                className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                title="Disconnect and remove stored API key"
              >
                <Unplug className="w-3.5 h-3.5 text-[var(--octo-muted)]" />
                <span>Disconnect</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-5 py-6 space-y-5">
        {showSessionOnlyNotice ? (
          <div
            role="status"
            className="octo-card border-[var(--octo-amber)]/45 bg-[var(--octo-amber)]/10 px-4 py-3 flex items-start justify-between gap-3 text-xs"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-[var(--octo-amber)] shrink-0 mt-0.5" />
              <span>
                <strong>Session-only API key:</strong> OS credential encryption is unavailable on
                this machine, so your OctoPrint API key is kept strictly in memory for this session
                and was not written to disk. You will need to re-enter your API key on next launch.
              </span>
            </div>
            {onDismissSessionOnlyNotice ? (
              <button
                type="button"
                onClick={onDismissSessionOnlyNotice}
                className="text-[var(--octo-muted)] hover:text-[var(--octo-text)] underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        ) : null}

        {fetchError ? (
          <div
            role="alert"
            className="octo-card border-[var(--octo-red)]/50 bg-[var(--octo-red)]/10 p-4 flex items-start gap-3"
          >
            <AlertTriangle className="w-5 h-5 text-[var(--octo-red)] shrink-0 mt-0.5" />
            <div className="text-sm">
              <div className="font-semibold">Unable to reach OctoPrint host</div>
              <p className="text-xs text-[var(--octo-muted)] mt-1">{fetchError}</p>
            </div>
          </div>
        ) : null}

        {loading && !snapshot ? (
          <div className="octo-card p-10 text-center text-sm text-[var(--octo-muted)]">
            Querying live telemetry from <span className="octo-mono">{connection.serverOrigin}</span>…
          </div>
        ) : null}

        {/* Top Grid: Live Telemetry + Active Job */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Live Printer Telemetry */}
          <section className="lg:col-span-7 octo-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Thermometer className="w-4 h-4 text-[var(--octo-primary)]" />
                <h2 className="text-sm font-semibold">Live Printer Telemetry</h2>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-0.5 rounded-full border ${
                    flags?.error
                      ? 'border-[var(--octo-red)]/40 bg-[var(--octo-red)]/15 text-[var(--octo-red)]'
                      : isPrinting
                        ? 'border-[var(--octo-primary)]/40 bg-[var(--octo-primary)]/15 text-[var(--octo-primary)]'
                        : isPaused
                          ? 'border-[var(--octo-amber)]/40 bg-[var(--octo-amber)]/15 text-[var(--octo-amber)]'
                          : snapshot?.printerOperational
                            ? 'border-[var(--octo-primary)]/30 bg-[var(--octo-primary)]/10 text-[var(--octo-primary)]'
                            : 'border-[var(--octo-border-strong)] bg-[var(--octo-surface-alt)] text-[var(--octo-muted)]'
                  }`}
                >
                  <Activity className="w-3 h-3" />
                  <span>
                    {snapshot?.printer?.state?.text
                      || snapshot?.connection?.current?.state
                      || 'Unknown'}
                  </span>
                </span>
              </div>
            </div>

            {/* Serial connection strip */}
            <div className="octo-subcard px-3.5 py-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--octo-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <Cable className="w-3.5 h-3.5" />
                Serial:{' '}
                <strong className="text-[var(--octo-text)] octo-mono font-medium">
                  {snapshot?.connection?.current?.port || 'None'}
                </strong>
              </span>
              <span>
                Baudrate:{' '}
                <strong className="text-[var(--octo-text)] octo-mono font-medium">
                  {snapshot?.connection?.current?.baudrate ?? '—'}
                </strong>
              </span>
              <span>
                Profile:{' '}
                <strong className="text-[var(--octo-text)] octo-mono font-medium">
                  {snapshot?.connection?.current?.printerProfile || '—'}
                </strong>
              </span>
              {snapshot?.server?.safemode ? (
                <span className="text-[var(--octo-amber)] font-medium">
                  Safe Mode: {snapshot.server.safemode}
                </span>
              ) : null}
            </div>

            {!snapshot?.printerOperational ? (
              <div className="rounded-lg border border-[var(--octo-amber)]/35 bg-[var(--octo-amber)]/10 p-3.5 text-xs flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[var(--octo-amber)] shrink-0 mt-0.5" />
                <div>
                  <div className="font-medium text-[var(--octo-text)]">
                    Printer serial not operational
                  </div>
                  <p className="text-[var(--octo-muted)] mt-0.5">
                    {snapshot?.printerOfflineReason
                      || 'Connect the 3D printer serial cable inside your OctoPrint host to stream live heater temperatures.'}
                  </p>
                </div>
              </div>
            ) : tempChannels.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {tempChannels.map((ch) => (
                  <TempChannelCard
                    key={ch.key}
                    label={ch.label}
                    reading={ch.reading}
                    accentVar={ch.accent}
                  />
                ))}
              </div>
            ) : (
              <div className="octo-subcard p-4 text-xs text-[var(--octo-muted)]">
                OctoPrint reported no temperature sensors in <code className="octo-mono">/api/printer</code>.
              </div>
            )}

            {/* Operational Flags */}
            {flags ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(
                  [
                    ['Operational', flags.operational],
                    ['Ready', flags.ready],
                    ['Printing', flags.printing],
                    ['Paused', flags.paused],
                    ['SD Ready', Boolean(flags.sdReady)],
                    ['Error', flags.error],
                  ] as const
                ).map(([label, active]) => (
                  <span
                    key={label}
                    className={`text-[11px] px-2 py-0.5 rounded-md border ${
                      label === 'Error' && active
                        ? 'border-[var(--octo-red)]/50 bg-[var(--octo-red)]/15 text-[var(--octo-red)] font-medium'
                        : active
                          ? 'border-[var(--octo-primary)]/40 bg-[var(--octo-primary)]/10 text-[var(--octo-text)] font-medium'
                          : 'border-[var(--octo-border)] text-[var(--octo-muted)] opacity-60'
                    }`}
                  >
                    {label}
                  </span>
                ))}
              </div>
            ) : null}
          </section>

          {/* Active Job & Explicit User-Confirmed Controls */}
          <section className="lg:col-span-5 octo-card p-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Flame className="w-4 h-4 text-[var(--octo-nozzle)]" />
                  <h2 className="text-sm font-semibold">Active Print Job</h2>
                </div>
                <span className="text-xs octo-mono text-[var(--octo-muted)]">
                  {snapshot?.job?.state || 'Idle'}
                </span>
              </div>

              {snapshot?.job?.job?.file?.name ? (
                <div className="space-y-3">
                  <div className="octo-subcard p-3.5">
                    <div className="text-xs text-[var(--octo-muted)] mb-0.5">Loaded File</div>
                    <div className="text-sm font-medium octo-mono break-all">
                      {snapshot.job.job.file.name}
                    </div>
                    <div className="text-[11px] text-[var(--octo-muted)] mt-1 flex flex-wrap gap-3">
                      <span>Origin: {snapshot.job.job.file.origin || 'local'}</span>
                      <span>Size: {formatBytes(snapshot.job.job.file.size)}</span>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-[var(--octo-muted)]">Progress</span>
                      <span className="octo-mono font-semibold">
                        {completionPct !== null ? `${completionPct.toFixed(1)}%` : '—'}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--octo-border)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--octo-primary)] transition-all duration-300"
                        style={{ width: `${completionPct ?? 0}%` }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="octo-subcard p-2.5">
                      <div className="text-[11px] text-[var(--octo-muted)]">Elapsed</div>
                      <div className="octo-mono font-medium mt-0.5">
                        {formatDurationSeconds(snapshot.job.progress.printTime)}
                      </div>
                    </div>
                    <div className="octo-subcard p-2.5">
                      <div className="text-[11px] text-[var(--octo-muted)]">Remaining</div>
                      <div className="octo-mono font-medium mt-0.5">
                        {formatDurationSeconds(snapshot.job.progress.printTimeLeft)}
                      </div>
                    </div>
                    <div className="octo-subcard p-2.5">
                      <div className="text-[11px] text-[var(--octo-muted)]">Estimated Total</div>
                      <div className="octo-mono font-medium mt-0.5">
                        {formatDurationSeconds(snapshot.job.job.estimatedPrintTime)}
                      </div>
                    </div>
                    <div className="octo-subcard p-2.5">
                      <div className="text-[11px] text-[var(--octo-muted)]">Filament Est.</div>
                      <div className="octo-mono font-medium mt-0.5">
                        {formatFilamentLength(snapshot.job.job.filament?.tool0?.length)}
                        {typeof snapshot.job.job.filament?.tool0?.volume === 'number'
                          ? ` (${snapshot.job.job.filament.tool0.volume.toFixed(1)} cm³)`
                          : ''}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="octo-subcard p-5 text-xs text-[var(--octo-muted)] text-center">
                  No active print job reported by <code className="octo-mono">/api/job</code>.
                </div>
              )}
            </div>

            {/* Explicit User-Confirmed Job Controls */}
            <div className="pt-3 border-t border-[var(--octo-border)] space-y-2.5">
              {pendingAction ? (
                <div
                  role="alertdialog"
                  aria-label="Confirm physical printer job command"
                  className="rounded-lg border border-[var(--octo-amber)]/50 bg-[var(--octo-amber)]/10 p-3 space-y-2.5 text-xs"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 text-[var(--octo-amber)] shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-[var(--octo-text)]">
                        Confirm physical printer action:{' '}
                        <span className="uppercase">{pendingAction}</span>
                      </div>
                      <p className="text-[var(--octo-muted)] mt-0.5">
                        {pendingAction === 'cancel'
                          ? 'This sends POST /api/job (cancel) directly to your printer and permanently aborts the active print.'
                          : `This sends POST /api/job (${pendingAction}) directly to ${connection.serverOrigin}.`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={jobCommandBusy}
                      onClick={() => void confirmAndRunJobCommand()}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        pendingAction === 'cancel'
                          ? 'bg-[var(--octo-red)] text-white'
                          : 'octo-btn-primary'
                      }`}
                    >
                      Confirm {pendingAction === 'pause' ? 'Pause' : pendingAction === 'resume' ? 'Resume' : 'Cancel Print'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingAction(null)}
                      className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                    >
                      Keep Printing
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {isPaused ? (
                    <button
                      type="button"
                      disabled={jobCommandBusy}
                      onClick={() => setPendingAction('resume')}
                      className="octo-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Resume Job…</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!isPrinting || jobCommandBusy}
                      onClick={() => setPendingAction('pause')}
                      className="octo-btn-ghost px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause Job…</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!hasActiveJob || jobCommandBusy}
                    onClick={() => setPendingAction('cancel')}
                    className="octo-btn-ghost px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 text-[var(--octo-red)] disabled:opacity-40 cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>Cancel Job…</span>
                  </button>
                </div>
              )}

              {jobCommandFeedback ? (
                <div
                  className={`text-xs flex items-center gap-1.5 ${
                    jobCommandFeedback.kind === 'ok'
                      ? 'text-[var(--octo-primary)]'
                      : 'text-[var(--octo-red)]'
                  }`}
                >
                  {jobCommandFeedback.kind === 'ok' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{jobCommandFeedback.message}</span>
                </div>
              ) : null}

              <p className="text-[11px] text-[var(--octo-muted)] leading-snug">
                Physical printer actions are manual user-confirmed controls only. AI never sends
                heating, motion, or print-start commands to hardware.
              </p>
            </div>
          </section>
        </div>

        {/* G-Code Files Browser */}
        <section className="octo-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-[var(--octo-primary)]" />
              <h2 className="text-sm font-semibold">G-Code Files</h2>
              <span className="text-xs octo-mono text-[var(--octo-muted)]">
                ({filteredFiles.length}
                {snapshot ? ` / ${snapshot.files.length}` : ''})
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {snapshot?.storageFreeBytes !== null && snapshot?.storageFreeBytes !== undefined ? (
                <span className="text-xs text-[var(--octo-muted)] inline-flex items-center gap-1.5 mr-1">
                  <HardDrive className="w-3.5 h-3.5" />
                  Free {formatBytes(snapshot.storageFreeBytes)}
                  {snapshot.storageTotalBytes ? ` / ${formatBytes(snapshot.storageTotalBytes)}` : ''}
                </span>
              ) : null}

              <div className="inline-flex rounded-lg border border-[var(--octo-border)] overflow-hidden text-xs">
                {(['all', 'local', 'sdcard'] as const).map((origin) => (
                  <button
                    key={origin}
                    type="button"
                    onClick={() => setFileFilter(origin)}
                    className={`px-2.5 py-1 cursor-pointer ${
                      fileFilter === origin
                        ? 'bg-[var(--octo-primary)] text-[var(--octo-primary-fg)] font-semibold'
                        : 'bg-[var(--octo-surface-alt)] text-[var(--octo-muted)] hover:text-[var(--octo-text)]'
                    }`}
                  >
                    {origin === 'all' ? 'All' : origin === 'local' ? 'Local' : 'SD Card'}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[var(--octo-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  placeholder="Filter G-code files…"
                  className="octo-input pl-8 pr-2.5 py-1 text-xs w-48"
                />
              </div>
            </div>
          </div>

          {filteredFiles.length === 0 ? (
            <div className="octo-subcard p-6 text-center text-xs text-[var(--octo-muted)]">
              {snapshot?.files.length === 0
                ? 'No G-code files returned by your OctoPrint host.'
                : 'No G-code files match the current filter.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--octo-border)] text-[var(--octo-muted)]">
                    <th className="py-2 pr-3 font-medium">File</th>
                    <th className="py-2 px-3 font-medium">Origin</th>
                    <th className="py-2 px-3 font-medium">Size</th>
                    <th className="py-2 px-3 font-medium">Est. Time</th>
                    <th className="py-2 px-3 font-medium">Filament</th>
                    <th className="py-2 px-3 font-medium">History</th>
                    <th className="py-2 pl-3 font-medium text-right">Diagnostics</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--octo-border)]">
                  {filteredFiles.map((file) => (
                    <tr key={`${file.origin}:${file.path}`} className="hover:bg-[var(--octo-surface-alt)]/70">
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-2">
                          <FileCode2 className="w-3.5 h-3.5 text-[var(--octo-primary)] shrink-0" />
                          <span className="octo-mono font-medium break-all">
                            {file.display || file.path}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 uppercase text-[11px] text-[var(--octo-muted)]">
                        {file.origin}
                      </td>
                      <td className="py-2.5 px-3 octo-mono text-[var(--octo-muted)]">
                        {formatBytes(file.size)}
                      </td>
                      <td className="py-2.5 px-3 octo-mono">
                        {formatDurationSeconds(file.gcodeAnalysis?.estimatedPrintTime)}
                      </td>
                      <td className="py-2.5 px-3 octo-mono text-[var(--octo-muted)]">
                        {formatFilamentLength(file.gcodeAnalysis?.filament?.tool0?.length)}
                      </td>
                      <td className="py-2.5 px-3 octo-mono text-[var(--octo-muted)]">
                        {file.prints
                          ? `${file.prints.success ?? 0} ok / ${file.prints.failure ?? 0} fail`
                          : '—'}
                      </td>
                      <td className="py-2.5 pl-3 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenDiagnostics(file)}
                          className="octo-btn-ghost px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3 text-[var(--octo-primary)]" />
                          <span>Analyze</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
