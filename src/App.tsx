import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectHostView } from './components/ConnectHostView';
import { DiagnosticsDrawer } from './components/DiagnosticsDrawer';
import { PrinterDashboard } from './components/PrinterDashboard';
import { startPassiveNimiLifecycleObserver } from './nimi/runtime';
import {
  fetchOctoPrintSnapshot,
  sendUserConfirmedJobCommand,
} from './octoprint/client';
import type {
  OctoPrintFileEntry,
  OctoPrintJobControlAction,
  OctoPrintLiveSnapshot,
  OctoPrintPublicConnection,
  OctoPrintReconnectHint,
} from './octoprint/types';

const POLL_INTERVAL_MS = 4000;

export function App() {
  const [booting, setBooting] = useState(true);
  const [connection, setConnection] = useState<OctoPrintPublicConnection | null>(null);
  const [reconnectHint, setReconnectHint] = useState<OctoPrintReconnectHint | null>(null);
  const [sessionOnlyNoticeDismissed, setSessionOnlyNoticeDismissed] = useState(false);
  const [editingHost, setEditingHost] = useState(false);
  const [accountResetEpoch, setAccountResetEpoch] = useState(0);
  const nimiSessionEpochRef = useRef(0);

  const [snapshot, setSnapshot] = useState<OctoPrintLiveSnapshot | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [jobCommandBusy, setJobCommandBusy] = useState(false);
  const [jobCommandFeedback, setJobCommandFeedback] = useState<{
    readonly kind: 'ok' | 'error';
    readonly message: string;
  } | null>(null);

  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [focusedFile, setFocusedFile] = useState<OctoPrintFileEntry | null>(null);

  const pollCounterRef = useRef(0);

  // Passive Nimi lifecycle observer — never prompts on load and never wipes host config.
  // On explicit sign-out, revocation, or view switch, clears ephemeral AI session output.
  useEffect(() => {
    return startPassiveNimiLifecycleObserver({
      onAccountSessionCleared: () => {
        nimiSessionEpochRef.current += 1;
        setAccountResetEpoch((prev) => prev + 1);
      },
    });
  }, []);

  // Global Alt+P keyboard shortcut for Print Diagnostics Copilot drawer.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setDiagnosticsOpen((prev) => !prev);
      } else if (event.key === 'Escape' && diagnosticsOpen) {
        setDiagnosticsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [diagnosticsOpen]);

  // Load saved OctoPrint connection from main-process userData/octoprint-companion/ on startup.
  useEffect(() => {
    let active = true;
    const loadSaved = async () => {
      try {
        const host = window.octoprintNimiHost;
        const [saved, hint] = await Promise.all([
          host?.getConnection() ?? Promise.resolve(null),
          host?.getReconnectHint ? host.getReconnectHint().catch(() => null) : Promise.resolve(null),
        ]);
        if (!active) return;
        if (saved) {
          setConnection(saved);
          setReconnectHint(null);
        } else if (hint) {
          setReconnectHint(hint);
        }
      } catch {
        // Stay cleanly unconfigured if host bridge is unavailable.
      } finally {
        if (active) {
          setBooting(false);
        }
      }
    };
    void loadSaved();
    return () => {
      active = false;
    };
  }, []);

  const pollHost = useCallback(
    async (
      targetConnection: OctoPrintPublicConnection,
      options: { readonly includeFiles: boolean; readonly manual?: boolean },
    ) => {
      if (options.manual) {
        setRefreshing(true);
      }
      try {
        const next = await fetchOctoPrintSnapshot(targetConnection.proxyBaseUrl, {
          includeFiles: options.includeFiles,
        });
        setSnapshot((prev) => ({
          ...next,
          files: options.includeFiles ? next.files : prev?.files ?? next.files,
          storageFreeBytes: options.includeFiles
            ? next.storageFreeBytes
            : prev?.storageFreeBytes ?? next.storageFreeBytes,
          storageTotalBytes: options.includeFiles
            ? next.storageTotalBytes
            : prev?.storageTotalBytes ?? next.storageTotalBytes,
        }));
        setFetchError(null);
      } catch (error) {
        setFetchError(
          error instanceof Error ? error.message : 'Unable to poll OctoPrint host.',
        );
      } finally {
        setLoadingSnapshot(false);
        setRefreshing(false);
      }
    },
    [],
  );

  // Live polling loop while connected and not on the setup view.
  useEffect(() => {
    if (!connection || editingHost) {
      return;
    }

    let disposed = false;
    pollCounterRef.current = 0;
    setLoadingSnapshot(true);
    setFetchError(null);

    const runInitial = async () => {
      if (!disposed) {
        await pollHost(connection, { includeFiles: true });
      }
    };
    void runInitial();

    const timer = window.setInterval(() => {
      if (disposed || document.visibilityState === 'hidden') {
        return;
      }
      pollCounterRef.current += 1;
      // Refresh files list every 5th poll (~20s) to keep LAN traffic light while telemetry updates every 4s.
      const includeFiles = pollCounterRef.current % 5 === 0;
      void pollHost(connection, { includeFiles });
    }, POLL_INTERVAL_MS);

    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [connection, editingHost, pollHost]);

  const handleJobCommand = async (action: OctoPrintJobControlAction) => {
    if (!connection) return;
    setJobCommandBusy(true);
    setJobCommandFeedback(null);
    try {
      await sendUserConfirmedJobCommand(connection.proxyBaseUrl, action);
      setJobCommandFeedback({
        kind: 'ok',
        message:
          action === 'pause'
            ? 'Pause command accepted by OctoPrint (HTTP 204).'
            : action === 'resume'
              ? 'Resume command accepted by OctoPrint (HTTP 204).'
              : 'Cancel command accepted by OctoPrint (HTTP 204).',
      });
      await pollHost(connection, { includeFiles: false, manual: true });
    } catch (error) {
      setJobCommandFeedback({
        kind: 'error',
        message:
          error instanceof Error ? error.message : `Failed to send ${action} job command.`,
      });
    } finally {
      setJobCommandBusy(false);
    }
  };

  const handleDisconnect = async () => {
    await window.octoprintNimiHost?.disconnect();
    setConnection(null);
    setReconnectHint(null);
    setSessionOnlyNoticeDismissed(false);
    setSnapshot(null);
    setFetchError(null);
    setJobCommandFeedback(null);
    setFocusedFile(null);
    setEditingHost(false);
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[var(--octo-muted)]">
        Loading OctoPrint Companion…
      </div>
    );
  }

  return (
    <>
      {!connection || editingHost ? (
        <ConnectHostView
          initialServerUrl={connection?.serverUrl ?? reconnectHint?.serverUrl ?? ''}
          initialLabel={connection?.label ?? reconnectHint?.label ?? ''}
          reconnectHint={!connection ? reconnectHint : null}
          canCancel={Boolean(connection)}
          onCancel={() => setEditingHost(false)}
          onConnected={(saved) => {
            setConnection(saved);
            setReconnectHint(null);
            setSessionOnlyNoticeDismissed(false);
            setSnapshot(null);
            setFetchError(null);
            setJobCommandFeedback(null);
            setEditingHost(false);
          }}
          onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        />
      ) : (
        <PrinterDashboard
          connection={connection}
          snapshot={snapshot}
          loading={loadingSnapshot}
          refreshing={refreshing}
          fetchError={fetchError}
          jobCommandBusy={jobCommandBusy}
          jobCommandFeedback={jobCommandFeedback}
          showSessionOnlyNotice={Boolean(connection.sessionOnly && !sessionOnlyNoticeDismissed)}
          onDismissSessionOnlyNotice={() => setSessionOnlyNoticeDismissed(true)}
          onRefresh={() => void pollHost(connection, { includeFiles: true, manual: true })}
          onJobCommand={handleJobCommand}
          onSwitchHost={() => setEditingHost(true)}
          onDisconnect={handleDisconnect}
          onOpenDiagnostics={(file) => {
            if (file !== undefined) {
              setFocusedFile(file);
            }
            setDiagnosticsOpen(true);
          }}
        />
      )}

      <DiagnosticsDrawer
        open={diagnosticsOpen}
        connection={connection}
        snapshot={snapshot}
        focusedFile={focusedFile}
        accountResetEpoch={accountResetEpoch}
        sessionEpochRef={nimiSessionEpochRef}
        onClearFocusedFile={() => setFocusedFile(null)}
        onClose={() => setDiagnosticsOpen(false)}
      />
    </>
  );
}
