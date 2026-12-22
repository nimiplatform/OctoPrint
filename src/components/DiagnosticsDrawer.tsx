import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  AlertTriangle,
  FileCode2,
  Loader2,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  DIAGNOSTICS_QUICK_PROMPTS,
  DIAGNOSTICS_SAFETY_NOTICE,
  streamPrintDiagnostics,
} from '../nimi/diagnostics';
import { formatTempC } from '../octoprint/client';
import type {
  OctoPrintFileEntry,
  OctoPrintLiveSnapshot,
  OctoPrintPublicConnection,
} from '../octoprint/types';

export interface DiagnosticsDrawerProps {
  readonly open: boolean;
  readonly connection: OctoPrintPublicConnection | null;
  readonly snapshot: OctoPrintLiveSnapshot | null;
  readonly focusedFile: OctoPrintFileEntry | null;
  readonly accountResetEpoch?: number;
  readonly sessionEpochRef?: RefObject<number>;
  readonly onClearFocusedFile: () => void;
  readonly onClose: () => void;
}

export function DiagnosticsDrawer({
  open,
  connection,
  snapshot,
  focusedFile,
  accountResetEpoch = 0,
  sessionEpochRef,
  onClearFocusedFile,
  onClose,
}: DiagnosticsDrawerProps) {
  const [prompt, setPrompt] = useState('');
  const [output, setOutput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestEpochRef = useRef(0);
  const outputRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open && abortRef.current) {
      requestEpochRef.current += 1;
      abortRef.current.abort();
      abortRef.current = null;
      setStreaming(false);
    }
  }, [open]);

  useEffect(() => {
    if (accountResetEpoch > 0) {
      requestEpochRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setStreaming(false);
      setOutput('');
      setErrorMessage(null);
    }
  }, [accountResetEpoch]);

  useEffect(() => {
    return () => {
      requestEpochRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output]);

  if (!open) {
    return null;
  }

  const runDiagnostics = async (overridePrompt?: string) => {
    const textToSend = (overridePrompt ?? prompt).trim();
    if (overridePrompt !== undefined) {
      setPrompt(overridePrompt);
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const capturedSessionEpoch = sessionEpochRef?.current ?? 0;
    const capturedRequestEpoch = ++requestEpochRef.current;
    const isStale = () =>
      abortRef.current !== controller
      || requestEpochRef.current !== capturedRequestEpoch
      || (sessionEpochRef !== undefined && sessionEpochRef.current !== capturedSessionEpoch);

    setStreaming(true);
    setErrorMessage(null);
    setOutput('');

    try {
      const result = await streamPrintDiagnostics({
        prompt: textToSend,
        snapshot,
        focusedFile,
        hostOrigin: connection?.serverOrigin ?? null,
        printerLabel: connection?.label ?? null,
        signal: controller.signal,
        onDelta: (_chunk, accumulated) => {
          if (!isStale()) {
            setOutput(accumulated);
          }
        },
      });

      if (isStale()) {
        return;
      }

      if (result.status === 'connection-required') {
        // <nimi-shell> opens Nimi Center cleanly on demand; do not display a duplicate toast.
        return;
      }
      if (result.status === 'failed') {
        setErrorMessage(result.message);
      }
      if (result.text) {
        setOutput(result.text);
      }
    } catch (error) {
      if (isStale()) {
        return;
      }
      setErrorMessage(error instanceof Error ? error.message : 'Diagnostics request failed.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setStreaming(false);
      }
    }
  };

  const handleStop = () => {
    requestEpochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  };

  const nozzleActual = snapshot?.printer?.temperature?.tool0?.actual;
  const nozzleTarget = snapshot?.printer?.temperature?.tool0?.target;
  const bedActual = snapshot?.printer?.temperature?.bed?.actual;
  const bedTarget = snapshot?.printer?.temperature?.bed?.target;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Print Diagnostics Copilot"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <aside className="w-full max-w-lg h-full bg-[var(--octo-surface)] border-l border-[var(--octo-border)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--octo-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[var(--octo-primary)]/15 border border-[var(--octo-primary)]/35 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-[var(--octo-primary)]" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">Print Diagnostics Copilot</h2>
              <p className="text-[11px] text-[var(--octo-muted)]">
                Advisory troubleshooting · Shortcut <kbd className="octo-mono">Alt+P</kbd>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Print Diagnostics Copilot"
            className="octo-btn-ghost p-1.5 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Always-Visible Physical Safety Notice */}
        <div className="px-5 pt-4 shrink-0">
          <div
            role="note"
            className="rounded-lg border border-[var(--octo-amber)]/45 bg-[var(--octo-amber)]/10 px-3.5 py-2.5 text-xs flex items-start gap-2.5"
          >
            <ShieldAlert className="w-4 h-4 text-[var(--octo-amber)] shrink-0 mt-0.5" />
            <p className="leading-relaxed text-[var(--octo-text)]">
              {DIAGNOSTICS_SAFETY_NOTICE}
            </p>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Grounded Context Summary */}
          <div className="octo-subcard p-3 text-xs space-y-1.5">
            <div className="font-medium text-[var(--octo-text)]">
              Grounded Live OctoPrint Context
            </div>
            {connection && snapshot ? (
              <div className="octo-mono text-[11px] text-[var(--octo-muted)] space-y-0.5">
                <div>
                  Host: {connection.serverOrigin} ({snapshot.printer?.state?.text || snapshot.connection?.current?.state || 'Online'})
                </div>
                <div>
                  Nozzle: {formatTempC(nozzleActual)} / {formatTempC(nozzleTarget)} · Bed:{' '}
                  {formatTempC(bedActual)} / {formatTempC(bedTarget)}
                </div>
                <div>
                  Job: {snapshot.job?.job?.file?.name || 'None'} · Files: {snapshot.files.length}
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-[var(--octo-muted)]">
                Not connected to an OctoPrint host yet. Diagnostics will offer general read-only
                FDM guidance until you connect a printer.
              </div>
            )}

            {focusedFile ? (
              <div className="pt-1.5 mt-1.5 border-t border-[var(--octo-border)] flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] octo-mono truncate">
                  <FileCode2 className="w-3.5 h-3.5 text-[var(--octo-primary)] shrink-0" />
                  <span className="truncate">Focused: {focusedFile.path}</span>
                </span>
                <button
                  type="button"
                  onClick={onClearFocusedFile}
                  className="text-[11px] text-[var(--octo-muted)] hover:text-[var(--octo-text)] cursor-pointer"
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>

          {/* Starter Prompts */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--octo-muted)] uppercase tracking-wider">
              Quick Diagnostics
            </div>
            <div className="flex flex-wrap gap-1.5">
              {DIAGNOSTICS_QUICK_PROMPTS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={streaming}
                  onClick={() => void runDiagnostics(item.prompt)}
                  className="octo-btn-ghost px-2.5 py-1 rounded-md text-xs disabled:opacity-50 cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Prompt Input */}
          <div className="space-y-2">
            <label htmlFor="octo-diag-prompt" className="block text-xs font-medium">
              Describe print symptom, slicing parameters, or failure
            </label>
            <textarea
              id="octo-diag-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g., PETG corners lifting after layer 5 on textured PEI, or layer shift along Y axis…"
              className="octo-input w-full p-3 text-xs leading-relaxed resize-y"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void runDiagnostics()}
                  className="octo-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {streaming ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{streaming ? 'Analyzing…' : 'Run Advisory Analysis'}</span>
                </button>

                {streaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>Stop</span>
                  </button>
                ) : null}
              </div>

              {output && !streaming ? (
                <button
                  type="button"
                  onClick={() => {
                    setOutput('');
                    setErrorMessage(null);
                  }}
                  className="octo-btn-ghost px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              ) : null}
            </div>
          </div>

          {errorMessage ? (
            <div
              role="alert"
              className="rounded-lg border border-[var(--octo-red)]/45 bg-[var(--octo-red)]/10 px-3 py-2 text-xs flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-[var(--octo-red)] shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {/* Scrollable Output Box (strictly bounded max-height: 280px, flex-shrink: 0, overflow-y: auto) */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--octo-muted)] uppercase tracking-wider">
              Advisory Report
            </div>
            <div
              ref={outputRef}
              className="octo-subcard p-3.5 text-xs leading-relaxed whitespace-pre-wrap break-words"
              style={{
                flexShrink: 0,
                maxHeight: '280px',
                overflowY: 'auto',
              }}
            >
              {output ? (
                output
              ) : streaming ? (
                <span className="text-[var(--octo-muted)]">Streaming advisory diagnostics…</span>
              ) : (
                <span className="text-[var(--octo-muted)]">
                  Submit a symptom or choose a quick diagnostic above to analyze live telemetry from
                  your connected OctoPrint host.
                </span>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
