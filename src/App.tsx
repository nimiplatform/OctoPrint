import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiDoctorDrawer } from './components/AiDoctorDrawer';
import { ControlTelemetryView } from './components/ControlTelemetryView';
import { GCodeStudioView } from './components/GCodeStudioView';
import { Header, type ActiveTab } from './components/Header';
import { SpoolsLedgerView } from './components/SpoolsLedgerView';
import { clamp, parseGCode, roundTo } from './core/gcode';
import {
  formatClockLabel,
  MAX_THERMAL_POINTS,
  stepPrinterSimulation,
} from './core/printer';
import { getPreloadedPrintJobs } from './core/sampleGcode';
import { calculatePrintCost, deductSpoolWeight } from './core/spools';
import {
  createInitialTerminalLog,
  createInitialThermalHistory,
} from './core/starterData';
import { loadOctoWorkspace, saveOctoWorkspace } from './core/storage';
import { executeTerminalCommand } from './core/terminal';
import type {
  AiDoctorReport,
  FilamentSpool,
  OctoWorkspace,
  PrintHistoryEntry,
  PrintJobRecord,
  PrintOutcomeStatus,
  TerminalEntry,
  ThermalPoint,
  TuningProfile,
} from './core/types';
import { attachOctoPrintJobsProvider } from './nimi/jobs-provider';
import { startPassiveNimiLifecycleObserver } from './nimi/runtime';

export function App() {
  const [workspace, setWorkspace] = useState<OctoWorkspace>(() => loadOctoWorkspace());
  const [activeTab, setActiveTab] = useState<ActiveTab>('control');
  const [aiDrawerOpen, setAiDrawerOpen] = useState<boolean>(false);
  const [thermalHistory, setThermalHistory] = useState<readonly ThermalPoint[]>(() =>
    createInitialThermalHistory(
      workspace.printer.nozzleTargetC,
      workspace.printer.bedTargetC,
    ),
  );
  const [terminalLog, setTerminalLog] = useState<readonly TerminalEntry[]>(() =>
    createInitialTerminalLog(),
  );

  const workspaceRef = useRef<OctoWorkspace>(workspace);
  workspaceRef.current = workspace;
  const tickCountRef = useRef<number>(0);

  const preloadedJobs = useMemo(() => getPreloadedPrintJobs(), []);
  const allJobs = useMemo(
    () => [...preloadedJobs, ...workspace.uploadedJobs],
    [preloadedJobs, workspace.uploadedJobs],
  );

  const activeJob = useMemo(
    () => allJobs.find((j) => j.id === workspace.printer.activeJobId) ?? allJobs[0] ?? null,
    [allJobs, workspace.printer.activeJobId],
  );

  const parsedActiveJob = useMemo(
    () => (activeJob ? parseGCode(activeJob.gcode, { material: activeJob.material }) : null),
    [activeJob],
  );

  const parsedJobRef = useRef(parsedActiveJob);
  parsedJobRef.current = parsedActiveJob;
  const activeJobRef = useRef(activeJob);
  activeJobRef.current = activeJob;

  // Persist workspace locally in localStorage
  useEffect(() => {
    saveOctoWorkspace(workspace);
  }, [workspace]);

  // Passive Nimi lifecycle observer + cross-app jobs integration provider (zero startup prompts)
  useEffect(() => {
    const stopLifecycle = startPassiveNimiLifecycleObserver({
      onTransientDisconnect: () => {
        // Local print jobs, spools, and profiles stay 100% intact across transient disconnects
      },
      onAccountSessionCleared: () => {
        // Local workshop data remains owned by the browser; active AI turns already aborted
      },
    });
    const detachProvider = attachOctoPrintJobsProvider({
      readWorkspace: () => workspaceRef.current,
    });
    return () => {
      stopLifecycle();
      detachProvider();
    };
  }, []);

  const appendTerminalLines = useCallback(
    (entries: readonly Omit<TerminalEntry, 'id' | 'timestamp'>[]) => {
      const ts = formatClockLabel();
      setTerminalLog((prev) => {
        const next = [
          ...prev,
          ...entries.map((item, idx) => ({
            id: `term-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: ts,
            ...item,
          })),
        ];
        return next.slice(-120);
      });
    },
    [],
  );

  // Live thermal curve & simulated print job loop
  useEffect(() => {
    const timer = window.setInterval(() => {
      tickCountRef.current += 1;
      const current = workspaceRef.current;
      const job = activeJobRef.current;
      const parsed = parsedJobRef.current;

      const outcome = stepPrinterSimulation(
        current.printer,
        parsed,
        1,
        tickCountRef.current,
      );

      setThermalHistory((prev) => [
        ...prev.slice(-(MAX_THERMAL_POINTS - 1)),
        outcome.nextThermalPoint,
      ]);

      setWorkspace((prev) => {
        if (!outcome.completedJob || !job || !parsed) {
          return {
            ...prev,
            printer: outcome.nextPrinter,
          };
        }

        const spool = prev.spools.find((s) => s.id === prev.printer.activeSpoolId) ?? prev.spools[0];
        const gramsUsed = parsed.filamentWeightGrams;
        const cost = calculatePrintCost(
          gramsUsed,
          spool?.costPerKg ?? 25,
          parsed.estimatedSeconds,
        );
        const historyItem: PrintHistoryEntry = {
          id: `hist-${Date.now()}`,
          jobName: job.name,
          filename: job.filename,
          material: job.material,
          spoolId: spool?.id ?? '',
          spoolName: spool ? `${spool.brand} ${spool.name}` : `${job.material} Spool`,
          status: 'success',
          startedAt: new Date().toISOString(),
          durationSeconds: parsed.estimatedSeconds,
          filamentGrams: gramsUsed,
          estimatedCost: cost.totalCostUsd,
          layersCompleted: parsed.layerCount,
          totalLayers: parsed.layerCount,
          notes: `Completed via OctoPrint simulator (${prev.printer.nozzleTargetC}°/${prev.printer.bedTargetC}°C).`,
        };

        return {
          ...prev,
          printer: {
            ...outcome.nextPrinter,
            status: 'operational',
            progressPercent: 100,
          },
          spools: spool ? deductSpoolWeight(prev.spools, spool.id, gramsUsed) : prev.spools,
          history: [historyItem, ...prev.history],
        };
      });

      if (outcome.completedJob && job) {
        appendTerminalLines([
          { direction: 'sys', text: `Print finished: ${job.name} (100%) — logged to Print History Ledger.` },
        ]);
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [appendTerminalLines]);

  const handleSelectJob = (jobId: string) => {
    setWorkspace((prev) => ({
      ...prev,
      printer: {
        ...prev.printer,
        activeJobId: jobId,
        progressPercent: 0,
        currentLayer: 0,
        elapsedSeconds: 0,
      },
    }));
  };

  const handleUploadGCodeFile = (job: PrintJobRecord) => {
    setWorkspace((prev) => ({
      ...prev,
      uploadedJobs: [job, ...prev.uploadedJobs.filter((j) => j.id !== job.id)],
      printer: {
        ...prev.printer,
        activeJobId: job.id,
        progressPercent: 0,
        currentLayer: 0,
        elapsedSeconds: 0,
      },
    }));
    appendTerminalLines([
      { direction: 'sys', text: `Imported local G-Code file: ${job.filename} (${job.material})` },
    ]);
  };

  const handleStartPrint = () => {
    if (!activeJob || !parsedActiveJob) return;
    const nozzleTarget =
      parsedActiveJob.maxNozzleTempC > 0
        ? parsedActiveJob.maxNozzleTempC
        : workspace.printer.nozzleTargetC || 205;
    const bedTarget =
      parsedActiveJob.maxBedTempC > 0
        ? parsedActiveJob.maxBedTempC
        : workspace.printer.bedTargetC || 60;

    setWorkspace((prev) => ({
      ...prev,
      printer: {
        ...prev.printer,
        status: 'printing',
        nozzleTargetC: nozzleTarget,
        bedTargetC: bedTarget,
        progressPercent: 1,
        currentLayer: 1,
        elapsedSeconds: 0,
      },
    }));
    appendTerminalLines([
      {
        direction: 'sys',
        text: `Starting print job "${activeJob.name}" (${parsedActiveJob.layerCount} layers · T0=${nozzleTarget}°C B=${bedTarget}°C)`,
      },
    ]);
  };

  const handleTogglePausePrint = () => {
    setWorkspace((prev) => {
      const nextStatus = prev.printer.status === 'printing' ? 'paused' : 'printing';
      return {
        ...prev,
        printer: {
          ...prev.printer,
          status: nextStatus,
        },
      };
    });
    appendTerminalLines([
      {
        direction: 'sys',
        text: workspace.printer.status === 'printing' ? 'Print paused by operator.' : 'Resuming print job.',
      },
    ]);
  };

  const handleCancelPrint = () => {
    const job = activeJob;
    const parsed = parsedActiveJob;
    setWorkspace((prev) => {
      const ratio = clamp(prev.printer.progressPercent / 100, 0, 1);
      const spool = prev.spools.find((s) => s.id === prev.printer.activeSpoolId) ?? prev.spools[0];
      const usedGrams = parsed ? roundTo(parsed.filamentWeightGrams * ratio, 1) : 0;
      const cost = calculatePrintCost(usedGrams, spool?.costPerKg ?? 25, prev.printer.elapsedSeconds);
      const entry: PrintHistoryEntry | null =
        job && parsed && prev.printer.progressPercent > 0
          ? {
              id: `hist-${Date.now()}`,
              jobName: job.name,
              filename: job.filename,
              material: job.material,
              spoolId: spool?.id ?? '',
              spoolName: spool ? `${spool.brand} ${spool.name}` : `${job.material} Spool`,
              status: 'canceled',
              startedAt: new Date().toISOString(),
              durationSeconds: prev.printer.elapsedSeconds,
              filamentGrams: usedGrams,
              estimatedCost: cost.totalCostUsd,
              layersCompleted: prev.printer.currentLayer,
              totalLayers: parsed.layerCount,
              notes: `Canceled at ${prev.printer.progressPercent.toFixed(0)}% progress.`,
            }
          : null;

      return {
        ...prev,
        printer: {
          ...prev.printer,
          status: 'operational',
          progressPercent: 0,
          currentLayer: 0,
          elapsedSeconds: 0,
        },
        spools:
          spool && usedGrams > 0 ? deductSpoolWeight(prev.spools, spool.id, usedGrams) : prev.spools,
        history: entry ? [entry, ...prev.history] : prev.history,
      };
    });
    appendTerminalLines([{ direction: 'sys', text: 'Print job canceled. Toolhead parked.' }]);
  };

  const handleApplyProfile = (profile: TuningProfile) => {
    setWorkspace((prev) => ({
      ...prev,
      printer: {
        ...prev.printer,
        activeProfileId: profile.id,
        nozzleTargetC: profile.nozzleTempC,
        bedTargetC: profile.bedTempC,
        fanPercent: profile.fanPercent,
        speedPercent: profile.speedPercent,
      },
    }));
    appendTerminalLines([
      {
        direction: 'sys',
        text: `Applied profile "${profile.name}": M104 S${profile.nozzleTempC} · M140 S${profile.bedTempC} · Fan ${profile.fanPercent}% · Speed ${profile.speedPercent}%`,
      },
    ]);
  };

  const handleSetTargets = (patch: { nozzleTargetC?: number; bedTargetC?: number }) => {
    setWorkspace((prev) => ({
      ...prev,
      printer: {
        ...prev.printer,
        ...(patch.nozzleTargetC !== undefined ? { nozzleTargetC: patch.nozzleTargetC } : {}),
        ...(patch.bedTargetC !== undefined ? { bedTargetC: patch.bedTargetC } : {}),
      },
    }));
    if (patch.nozzleTargetC !== undefined) {
      appendTerminalLines([
        { direction: 'tx', text: `M104 S${patch.nozzleTargetC}` },
        { direction: 'rx', text: `ok (Tool0 target ${patch.nozzleTargetC}°C)` },
      ]);
    }
    if (patch.bedTargetC !== undefined) {
      appendTerminalLines([
        { direction: 'tx', text: `M140 S${patch.bedTargetC}` },
        { direction: 'rx', text: `ok (Bed target ${patch.bedTargetC}°C)` },
      ]);
    }
  };

  const handleUpdateOverrides = (patch: {
    fanPercent?: number;
    speedPercent?: number;
    flowPercent?: number;
  }) => {
    setWorkspace((prev) => ({
      ...prev,
      printer: {
        ...prev.printer,
        ...patch,
      },
    }));
  };

  const handleSendTerminalCommand = (rawCommand: string) => {
    const result = executeTerminalCommand(rawCommand, workspaceRef.current.printer);
    if (result.printerPatch) {
      setWorkspace((prev) => ({
        ...prev,
        printer: {
          ...prev.printer,
          ...result.printerPatch,
        },
      }));
    }
    appendTerminalLines([
      ...(result.normalizedCommand
        ? [{ direction: 'tx' as const, text: result.normalizedCommand }]
        : []),
      ...result.responses.map((line) => ({ direction: 'rx' as const, text: line })),
    ]);
  };

  const handleJog = (axis: 'X' | 'Y' | 'Z', deltaMm: number) => {
    const p = workspaceRef.current.printer;
    const nextVal =
      axis === 'X'
        ? roundTo(clamp(p.posX + deltaMm, 0, p.bedWidthMm), 2)
        : axis === 'Y'
          ? roundTo(clamp(p.posY + deltaMm, 0, p.bedDepthMm), 2)
          : roundTo(clamp(p.posZ + deltaMm, 0, p.bedHeightMm), 2);
    handleSendTerminalCommand(`G0 ${axis}${nextVal.toFixed(2)} F3000`);
  };

  const handleSaveAiReport = (report: AiDoctorReport) => {
    setWorkspace((prev) => ({
      ...prev,
      lastAiReport: report,
    }));
  };

  const handleApplyAiProfile = (report: AiDoctorReport) => {
    const rec = report.recommendedProfile;
    const newProfile: TuningProfile = {
      id: `profile-ai-${Date.now()}`,
      name: rec.name,
      material: rec.material,
      nozzleTempC: rec.nozzleTempC,
      bedTempC: rec.bedTempC,
      fanPercent: rec.fanPercent,
      speedPercent: rec.speedPercent,
      retractionMm: rec.retractionMm,
      notes: rec.notes,
      source: 'ai',
      createdAt: new Date().toISOString(),
    };

    setWorkspace((prev) => ({
      ...prev,
      profiles: [newProfile, ...prev.profiles],
      printer: {
        ...prev.printer,
        activeProfileId: newProfile.id,
        nozzleTargetC: newProfile.nozzleTempC,
        bedTargetC: newProfile.bedTempC,
        fanPercent: newProfile.fanPercent,
        speedPercent: newProfile.speedPercent,
      },
    }));

    appendTerminalLines([
      {
        direction: 'sys',
        text: `AI Print Doctor applied "${newProfile.name}": M104 S${newProfile.nozzleTempC} · M140 S${newProfile.bedTempC} · Fan ${newProfile.fanPercent}% · Speed ${newProfile.speedPercent}%`,
      },
    ]);
  };

  const activeSpool =
    workspace.spools.find((s) => s.id === workspace.printer.activeSpoolId) ??
    workspace.spools[0] ??
    null;

  return (
    <div className="flex min-h-screen flex-col">
      <Header
        activeTab={activeTab}
        printer={workspace.printer}
        onSelectTab={setActiveTab}
        onOpenAiDoctor={() => setAiDrawerOpen(true)}
      />

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6">
        {activeTab === 'control' && (
          <ControlTelemetryView
            printer={workspace.printer}
            allJobs={allJobs}
            activeJob={activeJob}
            parsedJob={parsedActiveJob}
            profiles={workspace.profiles}
            spools={workspace.spools}
            thermalHistory={thermalHistory}
            terminalLog={terminalLog}
            onSelectJob={handleSelectJob}
            onStartPrint={handleStartPrint}
            onTogglePausePrint={handleTogglePausePrint}
            onCancelPrint={handleCancelPrint}
            onApplyProfile={handleApplyProfile}
            onSetTargets={handleSetTargets}
            onUpdateOverrides={handleUpdateOverrides}
            onSendTerminalCommand={handleSendTerminalCommand}
            onJog={handleJog}
            onOpenGCodeStudio={() => setActiveTab('gcode')}
          />
        )}

        {activeTab === 'gcode' && (
          <GCodeStudioView
            allJobs={allJobs}
            activeJobId={workspace.printer.activeJobId}
            activeSpool={activeSpool}
            bedWidthMm={workspace.printer.bedWidthMm}
            bedDepthMm={workspace.printer.bedDepthMm}
            onSelectJob={handleSelectJob}
            onUploadGCodeFile={handleUploadGCodeFile}
          />
        )}

        {activeTab === 'spools' && (
          <SpoolsLedgerView
            workspace={workspace}
            onSelectActiveSpool={(spoolId) =>
              setWorkspace((prev) => ({
                ...prev,
                printer: { ...prev.printer, activeSpoolId: spoolId },
              }))
            }
            onAdjustSpoolGrams={(spoolId, delta) =>
              setWorkspace((prev) => ({
                ...prev,
                spools: prev.spools.map((s) =>
                  s.id === spoolId
                    ? {
                        ...s,
                        remainingGrams: roundTo(
                          clamp(s.remainingGrams + delta, 0, s.initialGrams * 1.5),
                          1,
                        ),
                      }
                    : s,
                ),
              }))
            }
            onAddSpool={(spool: FilamentSpool) =>
              setWorkspace((prev) => ({
                ...prev,
                spools: [spool, ...prev.spools],
              }))
            }
            onDeleteSpool={(spoolId) =>
              setWorkspace((prev) => {
                const remaining = prev.spools.filter((s) => s.id !== spoolId);
                if (remaining.length === 0) return prev;
                return {
                  ...prev,
                  spools: remaining,
                  printer: {
                    ...prev.printer,
                    activeSpoolId:
                      prev.printer.activeSpoolId === spoolId
                        ? remaining[0]!.id
                        : prev.printer.activeSpoolId,
                  },
                };
              })
            }
            onUpdateHistoryStatus={(entryId, status: PrintOutcomeStatus) =>
              setWorkspace((prev) => ({
                ...prev,
                history: prev.history.map((h) => (h.id === entryId ? { ...h, status } : h)),
              }))
            }
            onDeleteHistoryEntry={(entryId) =>
              setWorkspace((prev) => ({
                ...prev,
                history: prev.history.filter((h) => h.id !== entryId),
              }))
            }
            onMarkMaintenanceServiced={(taskId) =>
              setWorkspace((prev) => ({
                ...prev,
                maintenance: prev.maintenance.map((t) =>
                  t.id === taskId
                    ? {
                        ...t,
                        hoursSinceService: 0,
                        lastServicedAt: new Date().toISOString(),
                      }
                    : t,
                ),
              }))
            }
            onImportWorkspace={(nextWorkspace) => setWorkspace(nextWorkspace)}
            onAppendHistoryEntries={(entries) =>
              setWorkspace((prev) => ({
                ...prev,
                history: [...entries, ...prev.history],
              }))
            }
          />
        )}
      </main>

      <AiDoctorDrawer
        isOpen={aiDrawerOpen}
        workspace={workspace}
        activeJob={activeJob}
        parsedJob={parsedActiveJob}
        onClose={() => setAiDrawerOpen(false)}
        onSaveReport={handleSaveAiReport}
        onApplyProfile={handleApplyAiProfile}
      />
    </div>
  );
}
