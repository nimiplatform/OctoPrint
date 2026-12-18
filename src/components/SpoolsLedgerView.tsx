import { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Plus,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { formatDuration, MATERIAL_DENSITIES } from '../core/gcode';
import {
  exportHistoryCsv,
  exportSpoolsCsv,
  exportWorkspaceJson,
  importHistoryCsv,
  importWorkspaceJson,
} from '../core/portability';
import {
  calculatePrintCost,
  isSpoolLow,
  summarizePrintHistory,
  summarizeSpools,
} from '../core/spools';
import type {
  FilamentSpool,
  MaintenanceTask,
  MaterialType,
  OctoWorkspace,
  PrintHistoryEntry,
  PrintOutcomeStatus,
} from '../core/types';

interface SpoolsLedgerViewProps {
  readonly workspace: OctoWorkspace;
  readonly onSelectActiveSpool: (spoolId: string) => void;
  readonly onAdjustSpoolGrams: (spoolId: string, deltaGrams: number) => void;
  readonly onAddSpool: (spool: FilamentSpool) => void;
  readonly onDeleteSpool: (spoolId: string) => void;
  readonly onUpdateHistoryStatus: (entryId: string, status: PrintOutcomeStatus) => void;
  readonly onDeleteHistoryEntry: (entryId: string) => void;
  readonly onMarkMaintenanceServiced: (taskId: string) => void;
  readonly onImportWorkspace: (nextWorkspace: OctoWorkspace) => void;
  readonly onAppendHistoryEntries: (entries: readonly PrintHistoryEntry[]) => void;
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function SpoolsLedgerView({
  workspace,
  onSelectActiveSpool,
  onAdjustSpoolGrams,
  onAddSpool,
  onDeleteSpool,
  onUpdateHistoryStatus,
  onDeleteHistoryEntry,
  onMarkMaintenanceServiced,
  onImportWorkspace,
  onAppendHistoryEntries,
}: SpoolsLedgerViewProps) {
  const [showAddSpool, setShowAddSpool] = useState(false);
  const [brand, setBrand] = useState('');
  const [spoolName, setSpoolName] = useState('');
  const [material, setMaterial] = useState<MaterialType>('PLA');
  const [colorHex, setColorHex] = useState('#13c181');
  const [initialGrams, setInitialGrams] = useState('1000');
  const [costPerKg, setCostPerKg] = useState('24.99');
  const [statusFilter, setStatusFilter] = useState<'all' | PrintOutcomeStatus>('all');
  const [ioStatus, setIoStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const spoolSummary = summarizeSpools(workspace.spools);
  const historySummary = summarizePrintHistory(workspace.history);

  const filteredHistory = workspace.history.filter((entry) =>
    statusFilter === 'all' ? true : entry.status === statusFilter,
  );

  const handleCreateSpool = (e: React.FormEvent) => {
    e.preventDefault();
    if (!spoolName.trim()) return;
    const grams = Math.max(100, Number.parseFloat(initialGrams) || 1000);
    const cost = Math.max(1, Number.parseFloat(costPerKg) || 24.99);
    const created: FilamentSpool = {
      id: `spool-${Date.now()}`,
      brand: brand.trim() || 'Workshop',
      name: spoolName.trim(),
      material,
      colorHex,
      initialGrams: grams,
      remainingGrams: grams,
      costPerKg: cost,
      densityGcm3: MATERIAL_DENSITIES[material],
      diameterMm: 1.75,
      notes: 'Added locally',
    };
    onAddSpool(created);
    setBrand('');
    setSpoolName('');
    setShowAddSpool(false);
  };

  const handleImportFile = async (file: File) => {
    const text = await file.text();
    if (file.name.toLowerCase().endsWith('.csv')) {
      const parsed = importHistoryCsv(text);
      if (parsed.length === 0) {
        setIoStatus({ kind: 'err', text: `No valid print history rows found in ${file.name}.` });
        return;
      }
      onAppendHistoryEntries(parsed);
      setIoStatus({
        kind: 'ok',
        text: `Imported ${parsed.length} print history entries from ${file.name}.`,
      });
      return;
    }

    const result = importWorkspaceJson(text, workspace);
    if (!result.ok) {
      setIoStatus({ kind: 'err', text: result.message });
      return;
    }
    onImportWorkspace(result.workspace);
    setIoStatus({
      kind: 'ok',
      text: `Restored JSON archive (${result.counts.spools} spools, ${result.counts.history} prints, ${result.counts.profiles} profiles).`,
    });
  };

  return (
    <div className="space-y-6">
      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="octo-card p-4">
          <div className="text-[11px] font-bold uppercase" style={{ color: 'var(--octo-muted)' }}>
            Filament Stock
          </div>
          <div className="mt-1 text-xl font-extrabold octo-mono" style={{ color: 'var(--octo-primary)' }}>
            {(spoolSummary.totalRemainingGrams / 1000).toFixed(2)} kg
          </div>
          <div className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
            {spoolSummary.spoolCount} spools · ${spoolSummary.totalValueUsd.toFixed(2)} value
          </div>
        </div>

        <div className="octo-card p-4">
          <div className="text-[11px] font-bold uppercase" style={{ color: 'var(--octo-muted)' }}>
            Print Success Rate
          </div>
          <div className="mt-1 text-xl font-extrabold octo-mono">
            {historySummary.successRatePct}%
          </div>
          <div className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
            {historySummary.successCount} ok · {historySummary.failedCount} failed ·{' '}
            {historySummary.canceledCount} canceled
          </div>
        </div>

        <div className="octo-card p-4">
          <div className="text-[11px] font-bold uppercase" style={{ color: 'var(--octo-muted)' }}>
            Total Consumed
          </div>
          <div className="mt-1 text-xl font-extrabold octo-mono">
            {historySummary.totalFilamentGrams.toFixed(1)} g
          </div>
          <div className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
            {historySummary.totalPrintHours.toFixed(1)} hrs · ${historySummary.totalCostUsd.toFixed(2)} total cost
          </div>
        </div>

        <div className="octo-card p-4">
          <div className="text-[11px] font-bold uppercase" style={{ color: 'var(--octo-muted)' }}>
            Low Spool Alerts
          </div>
          <div
            className="mt-1 text-xl font-extrabold octo-mono"
            style={{
              color: spoolSummary.lowSpoolCount > 0 ? 'var(--octo-amber)' : 'var(--octo-primary)',
            }}
          >
            {spoolSummary.lowSpoolCount}
          </div>
          <div className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
            Threshold: &lt; 150g or &lt; 18%
          </div>
        </div>
      </div>

      {/* Filament Spool Inventory */}
      <section className="octo-card space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold uppercase tracking-wider">
              Filament Spool Inventory
            </h2>
            <p className="text-xs" style={{ color: 'var(--octo-muted)' }}>
              Remaining grams auto-deduct when prints finish · active spool sets cost calculations
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddSpool((v) => !v)}
            className="octo-btn-primary flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Spool</span>
          </button>
        </div>

        {showAddSpool && (
          <form
            onSubmit={handleCreateSpool}
            className="octo-subcard grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-6"
          >
            <input
              type="text"
              placeholder="Brand (e.g. Prusament)"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              className="octo-input px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              required
              placeholder="Spool Name"
              value={spoolName}
              onChange={(e) => setSpoolName(e.target.value)}
              className="octo-input px-2.5 py-1.5 text-xs sm:col-span-2"
            />
            <select
              value={material}
              onChange={(e) => setMaterial(e.target.value as MaterialType)}
              className="octo-input px-2.5 py-1.5 text-xs"
            >
              <option value="PLA">PLA</option>
              <option value="PETG">PETG</option>
              <option value="ABS">ABS</option>
              <option value="TPU">TPU</option>
            </select>
            <input
              type="number"
              min={100}
              max={5000}
              value={initialGrams}
              onChange={(e) => setInitialGrams(e.target.value)}
              placeholder="Grams"
              className="octo-input px-2.5 py-1.5 text-xs octo-mono"
            />
            <div className="flex items-center gap-2">
              <input
                type="number"
                step="0.01"
                min={1}
                value={costPerKg}
                onChange={(e) => setCostPerKg(e.target.value)}
                placeholder="$/kg"
                className="octo-input w-20 px-2 py-1.5 text-xs octo-mono"
              />
              <input
                type="color"
                aria-label="Filament color"
                value={colorHex}
                onChange={(e) => setColorHex(e.target.value)}
                className="h-8 w-8 cursor-pointer rounded border-0 bg-transparent"
              />
              <button
                type="submit"
                className="octo-btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold"
              >
                Save
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {workspace.spools.map((spool) => {
            const pct = Math.min(100, Math.round((spool.remainingGrams / Math.max(1, spool.initialGrams)) * 100));
            const low = isSpoolLow(spool);
            const active = workspace.printer.activeSpoolId === spool.id;
            const cost100g = calculatePrintCost(100, spool.costPerKg).filamentCostUsd;
            return (
              <div
                key={spool.id}
                className="octo-subcard flex flex-col justify-between space-y-3 p-3.5"
                style={active ? { borderColor: 'var(--octo-primary)' } : {}}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-4 w-4 shrink-0 rounded-full border-2"
                        style={{
                          backgroundColor: spool.colorHex,
                          borderColor: 'var(--octo-border-strong)',
                        }}
                      />
                      <div>
                        <div className="text-xs font-bold leading-tight">{spool.name}</div>
                        <div className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
                          {spool.brand} · {spool.material}
                        </div>
                      </div>
                    </div>
                    {low && (
                      <span
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold"
                        style={{
                          backgroundColor: 'color-mix(in srgb, var(--octo-amber) 18%, transparent)',
                          color: 'var(--octo-amber)',
                        }}
                      >
                        <AlertTriangle className="h-3 w-3" /> Low
                      </span>
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs octo-mono">
                      <span className="font-bold">
                        {spool.remainingGrams.toFixed(1)} g / {spool.initialGrams} g
                      </span>
                      <span style={{ color: 'var(--octo-muted)' }}>{pct}%</span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--octo-surface)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: low ? 'var(--octo-amber)' : spool.colorHex,
                        }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] octo-mono" style={{ color: 'var(--octo-muted)' }}>
                    <span>${spool.costPerKg.toFixed(2)}/kg</span>
                    <span>${cost100g.toFixed(2)} / 100g</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onSelectActiveSpool(spool.id)}
                    className="cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-bold"
                    style={
                      active
                        ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                        : {
                            backgroundColor: 'var(--octo-surface)',
                            color: 'var(--octo-text)',
                            border: '1px solid var(--octo-border)',
                          }
                    }
                  >
                    {active ? 'Loaded Tool0' : 'Load Spool'}
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onAdjustSpoolGrams(spool.id, -25)}
                      className="octo-btn-ghost cursor-pointer rounded px-1.5 py-1 text-[11px] font-bold octo-mono"
                    >
                      -25g
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdjustSpoolGrams(spool.id, 100)}
                      className="octo-btn-ghost cursor-pointer rounded px-1.5 py-1 text-[11px] font-bold octo-mono"
                    >
                      +100g
                    </button>
                    {workspace.spools.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove ${spool.name}`}
                        onClick={() => onDeleteSpool(spool.id)}
                        className="octo-btn-ghost cursor-pointer rounded p-1"
                        style={{ color: 'var(--octo-muted)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Print History & Maintenance Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Print History Ledger */}
        <section className="octo-card space-y-3 p-4 sm:p-5 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                Print History &amp; Cost Ledger
              </h2>
              <p className="text-xs" style={{ color: 'var(--octo-muted)' }}>
                Track completed, failed, and canceled prints with filament + energy cost
              </p>
            </div>
            <div className="flex items-center gap-1">
              {(['all', 'success', 'failed', 'canceled'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className="cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-bold capitalize"
                  style={
                    statusFilter === status
                      ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                      : {
                          backgroundColor: 'var(--octo-surface-alt)',
                          color: 'var(--octo-muted)',
                          border: '1px solid var(--octo-border)',
                        }
                  }
                >
                  {status}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr
                  className="border-b text-[11px] uppercase"
                  style={{ borderColor: 'var(--octo-border)', color: 'var(--octo-muted)' }}
                >
                  <th className="py-2 pr-3">Job</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Filament</th>
                  <th className="py-2 pr-3">Duration</th>
                  <th className="py-2 pr-3">Cost</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((entry) => (
                  <tr
                    key={entry.id}
                    className="border-b last:border-b-0"
                    style={{ borderColor: 'var(--octo-border)' }}
                  >
                    <td className="py-2.5 pr-3">
                      <div className="font-bold">{entry.jobName}</div>
                      <div className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
                        {entry.material} · {entry.layersCompleted}/{entry.totalLayers} layers
                        {entry.notes ? ` · ${entry.notes}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <select
                        aria-label={`Outcome status for ${entry.jobName}`}
                        value={entry.status}
                        onChange={(e) =>
                          onUpdateHistoryStatus(entry.id, e.target.value as PrintOutcomeStatus)
                        }
                        className="octo-input px-2 py-1 text-[11px] font-bold capitalize"
                        style={{
                          color:
                            entry.status === 'success'
                              ? 'var(--octo-primary)'
                              : entry.status === 'failed'
                                ? 'var(--octo-red)'
                                : 'var(--octo-amber)',
                        }}
                      >
                        <option value="success">success</option>
                        <option value="failed">failed</option>
                        <option value="canceled">canceled</option>
                      </select>
                    </td>
                    <td className="py-2.5 pr-3 octo-mono">{entry.filamentGrams.toFixed(1)} g</td>
                    <td className="py-2.5 pr-3 octo-mono">
                      {formatDuration(entry.durationSeconds)}
                    </td>
                    <td className="py-2.5 pr-3 font-bold octo-mono">
                      ${entry.estimatedCost.toFixed(2)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        aria-label={`Delete ${entry.jobName} history entry`}
                        onClick={() => onDeleteHistoryEntry(entry.id)}
                        className="octo-btn-ghost cursor-pointer rounded p-1"
                        style={{ color: 'var(--octo-muted)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredHistory.length === 0 && (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-6 text-center text-xs"
                      style={{ color: 'var(--octo-muted)' }}
                    >
                      No print history entries match this filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Maintenance Checklist & Data Portability */}
        <div className="space-y-5 lg:col-span-4">
          <section className="octo-card space-y-3 p-4">
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4" style={{ color: 'var(--octo-primary)' }} />
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                Maintenance Schedule
              </h2>
            </div>

            <div className="space-y-2.5">
              {workspace.maintenance.map((task: MaintenanceTask) => {
                const pct = Math.min(100, Math.round((task.hoursSinceService / Math.max(1, task.intervalHours)) * 100));
                const overdue = task.hoursSinceService >= task.intervalHours;
                return (
                  <div key={task.id} className="octo-subcard space-y-1.5 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-bold leading-snug">{task.title}</div>
                      <button
                        type="button"
                        onClick={() => onMarkMaintenanceServiced(task.id)}
                        className="octo-btn-ghost shrink-0 cursor-pointer rounded px-2 py-0.5 text-[10px] font-bold"
                      >
                        Log Service
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px] octo-mono">
                      <span style={{ color: overdue ? 'var(--octo-amber)' : 'var(--octo-muted)' }}>
                        {task.hoursSinceService}h / {task.intervalHours}h
                      </span>
                      <span>{overdue ? 'Due Now' : `${pct}%`}</span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--octo-surface)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: overdue ? 'var(--octo-amber)' : 'var(--octo-primary)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* JSON / CSV Export & Import */}
          <section className="octo-card space-y-3 p-4">
            <h2 className="text-sm font-extrabold uppercase tracking-wider">
              JSON &amp; CSV Portability
            </h2>
            <p className="text-xs" style={{ color: 'var(--octo-muted)' }}>
              Export or restore your full spools, tuning profiles, and print cost ledger locally.
            </p>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  triggerDownload(
                    'octoprint-workshop-backup.json',
                    exportWorkspaceJson(workspace),
                    'application/json',
                  );
                  setIoStatus({ kind: 'ok', text: 'Exported full OctoPrint workspace JSON.' });
                }}
                className="octo-btn-ghost flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export JSON</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerDownload(
                    'octoprint-print-history.csv',
                    exportHistoryCsv(workspace.history),
                    'text/csv;charset=utf-8',
                  );
                  setIoStatus({ kind: 'ok', text: 'Exported print history CSV.' });
                }}
                className="octo-btn-ghost flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold"
              >
                <Download className="h-3.5 w-3.5" />
                <span>History CSV</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerDownload(
                    'octoprint-spools.csv',
                    exportSpoolsCsv(workspace.spools),
                    'text/csv;charset=utf-8',
                  );
                  setIoStatus({ kind: 'ok', text: 'Exported filament spools CSV.' });
                }}
                className="octo-btn-ghost flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Spools CSV</span>
              </button>

              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="octo-btn-primary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Import JSON/CSV</span>
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,.csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImportFile(file);
                  e.target.value = '';
                }}
              />
            </div>

            {ioStatus && (
              <div
                className="flex items-start gap-1.5 rounded-lg p-2.5 text-[11px] font-semibold"
                style={{
                  backgroundColor:
                    ioStatus.kind === 'ok'
                      ? 'color-mix(in srgb, var(--octo-primary) 14%, transparent)'
                      : 'color-mix(in srgb, var(--octo-red) 14%, transparent)',
                  color: ioStatus.kind === 'ok' ? 'var(--octo-primary)' : 'var(--octo-red)',
                }}
              >
                {ioStatus.kind === 'ok' ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span>{ioStatus.text}</span>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
