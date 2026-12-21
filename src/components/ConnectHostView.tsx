import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  Server,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  OctoPrintConnectionTestResult,
  OctoPrintPublicConnection,
  OctoPrintReconnectHint,
} from '../octoprint/types';

export interface ConnectHostViewProps {
  readonly initialServerUrl?: string;
  readonly initialLabel?: string;
  readonly reconnectHint?: OctoPrintReconnectHint | null;
  readonly canCancel?: boolean;
  readonly onCancel?: () => void;
  readonly onConnected: (connection: OctoPrintPublicConnection) => void;
  readonly onOpenDiagnostics: () => void;
}

function formatReconnectNotice(hint: OctoPrintReconnectHint): string {
  switch (hint.reason) {
    case 'legacy-plaintext-purged':
      return 'A previously stored unencrypted OctoPrint API key was removed for security. Re-enter your API key to reconnect.';
    case 'encryption-unavailable':
      return 'Your saved API key could not be decrypted because OS credential encryption is unavailable. Re-enter your API key to connect for this session only.';
    case 'session-only-reconnect':
      return 'Your previous connection was session-only (API key was not saved to disk). Re-enter your API key to reconnect.';
  }
}

export function ConnectHostView({
  initialServerUrl = '',
  initialLabel = '',
  reconnectHint = null,
  canCancel = false,
  onCancel,
  onConnected,
  onOpenDiagnostics,
}: ConnectHostViewProps) {
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [apiKey, setApiKey] = useState('');
  const [label, setLabel] = useState(initialLabel);
  const [showApiKey, setShowApiKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<OctoPrintConnectionTestResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const hostBridge = window.octoprintNimiHost;

  const handleTestConnection = async () => {
    setErrorMessage(null);
    setTestResult(null);

    if (!hostBridge) {
      setErrorMessage(
        'Native Electron host bridge is unavailable. Launch OctoPrint Companion inside the Nimi Desktop Electron host.',
      );
      return;
    }

    if (!serverUrl.trim() || !apiKey.trim()) {
      setErrorMessage('Enter both your OctoPrint Server URL and API Key to test the connection.');
      return;
    }

    setTesting(true);
    try {
      const result = await hostBridge.testConnection({
        serverUrl: serverUrl.trim(),
        apiKey: apiKey.trim(),
      });
      setTestResult(result);
      if (!result.ok) {
        setErrorMessage(result.error || `Connection check failed (HTTP ${result.statusCode}).`);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to test OctoPrint host.');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndConnect = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    if (!hostBridge) {
      setErrorMessage(
        'Native Electron host bridge is unavailable. Launch OctoPrint Companion inside the Nimi Desktop Electron host.',
      );
      return;
    }

    const trimmedUrl = serverUrl.trim();
    const trimmedKey = apiKey.trim();
    if (!trimmedUrl || !trimmedKey) {
      setErrorMessage('Both OctoPrint Server URL and API Key are required.');
      return;
    }

    setSaving(true);
    try {
      const check = await hostBridge.testConnection({
        serverUrl: trimmedUrl,
        apiKey: trimmedKey,
      });
      setTestResult(check);
      if (!check.ok) {
        setErrorMessage(
          check.error || `OctoPrint host verification failed (HTTP ${check.statusCode}).`,
        );
        return;
      }

      const saved = await hostBridge.saveConnection({
        serverUrl: trimmedUrl,
        apiKey: trimmedKey,
        label: label.trim() || undefined,
      });
      onConnected(saved);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Failed to save OctoPrint host configuration.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-[var(--octo-border)] bg-[var(--octo-surface)] px-6 py-4">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="./icon.png"
              alt="OctoPrint"
              className="w-9 h-9 rounded-lg border border-[var(--octo-border)]"
            />
            <div>
              <h1 className="text-base font-semibold tracking-tight leading-tight">OctoPrint</h1>
              <p className="text-xs text-[var(--octo-muted)]">
                3D Printer Companion · Official REST API
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenDiagnostics}
              className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              title="Open Print Diagnostics Copilot (Alt+P)"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--octo-primary)]" />
              <span>Print Diagnostics</span>
              <kbd className="octo-mono text-[10px] opacity-70 ml-0.5">Alt+P</kbd>
            </button>
            {canCancel && onCancel ? (
              <button
                type="button"
                onClick={onCancel}
                className="octo-btn-ghost px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                Back to Printer
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-xl octo-card p-6 sm:p-8 shadow-sm">
          <div className="flex items-start gap-3 mb-6">
            <div className="w-10 h-10 rounded-xl bg-[var(--octo-surface-elevated)] border border-[var(--octo-border)] flex items-center justify-center shrink-0">
              <Server className="w-5 h-5 text-[var(--octo-primary)]" />
            </div>
            <div>
              <h2 className="text-lg font-semibold tracking-tight">
                Connect to Your OctoPrint Host
              </h2>
              <p className="text-sm text-[var(--octo-muted)] mt-1 leading-relaxed">
                Enter your LAN or HTTPS OctoPrint URL and API key to stream real nozzle/bed
                temperatures, active job progress, and G-code files. No local printer simulator is
                bundled.
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveAndConnect} className="space-y-4">
            {reconnectHint ? (
              <div
                role="status"
                className="rounded-lg border border-[var(--octo-amber)]/45 bg-[var(--octo-amber)]/10 px-3.5 py-2.5 text-xs text-[var(--octo-text)] flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-[var(--octo-amber)] shrink-0 mt-0.5" />
                <span>{formatReconnectNotice(reconnectHint)}</span>
              </div>
            ) : null}

            <div>
              <label
                htmlFor="octo-server-url"
                className="block text-xs font-medium text-[var(--octo-text)] mb-1.5"
              >
                OctoPrint Server URL
              </label>
              <div className="relative">
                <Link2 className="w-4 h-4 text-[var(--octo-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="octo-server-url"
                  type="url"
                  required
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="http://octopi.local or http://192.168.1.50:5000"
                  autoComplete="url"
                  className="octo-input w-full pl-9 pr-3 py-2 text-sm octo-mono"
                />
              </div>
              <p className="text-[11px] text-[var(--octo-muted)] mt-1">
                Supports <code className="octo-mono">http://</code> and{' '}
                <code className="octo-mono">https://</code> hosts on your network, including reverse
                proxy subpaths.
              </p>
            </div>

            <div>
              <label
                htmlFor="octo-api-key"
                className="block text-xs font-medium text-[var(--octo-text)] mb-1.5"
              >
                OctoPrint API Key (<code className="octo-mono">X-Api-Key</code>)
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-[var(--octo-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="octo-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  required
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Paste Application Key or Global API Key"
                  autoComplete="off"
                  spellCheck={false}
                  className="octo-input w-full pl-9 pr-10 py-2 text-sm octo-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((prev) => !prev)}
                  aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--octo-muted)] hover:text-[var(--octo-text)] cursor-pointer"
                >
                  {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[11px] text-[var(--octo-muted)] mt-1">
                In OctoPrint web UI, open <strong>Settings → Application Keys</strong> (or{' '}
                <strong>API</strong>) and copy a key. Encrypted with OS{' '}
                <code className="octo-mono">safeStorage</code> (or held in session-only memory if OS
                encryption is unavailable) and attached strictly by the scoped main-process proxy.
              </p>
            </div>

            <div>
              <label
                htmlFor="octo-label"
                className="block text-xs font-medium text-[var(--octo-text)] mb-1.5"
              >
                Printer Label <span className="text-[var(--octo-muted)] font-normal">(optional)</span>
              </label>
              <input
                id="octo-label"
                type="text"
                maxLength={80}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g., Workshop Prusa MK4"
                className="octo-input w-full px-3 py-2 text-sm"
              />
            </div>

            {errorMessage ? (
              <div
                role="alert"
                className="rounded-lg border border-[var(--octo-red)]/40 bg-[var(--octo-red)]/10 px-3.5 py-2.5 text-xs text-[var(--octo-text)] flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-[var(--octo-red)] shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            ) : null}

            {testResult?.ok ? (
              <div className="rounded-lg border border-[var(--octo-primary)]/40 bg-[var(--octo-primary)]/10 px-3.5 py-2.5 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--octo-primary)] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-medium">
                    Verified {testResult.version?.text || `OctoPrint ${testResult.version?.server}`}
                  </div>
                  <div className="text-[var(--octo-muted)] octo-mono text-[11px]">
                    Origin: {testResult.serverOrigin}
                    {testResult.connection
                      ? ` · Printer serial: ${testResult.connection.state}${
                          testResult.connection.port ? ` (${testResult.connection.port})` : ''
                        }`
                      : ''}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                disabled={testing || saving}
                onClick={() => void handleTestConnection()}
                className="octo-btn-ghost px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                <span>Test Connection</span>
              </button>

              <button
                type="submit"
                disabled={testing || saving}
                className="octo-btn-primary px-4 py-2 rounded-lg text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                <span>Verify &amp; Connect</span>
              </button>
            </div>
          </form>

          <div className="mt-6 pt-5 border-t border-[var(--octo-border)] flex items-start gap-2.5 text-xs text-[var(--octo-muted)]">
            <ShieldCheck className="w-4 h-4 text-[var(--octo-primary)] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong>Hardware Safety &amp; Origin Isolation:</strong> Requests are bound strictly
              to your selected OctoPrint origin. Printer motion, heating, G-code, and print-start
              endpoints are blocked; physical pause/resume/cancel commands require explicit
              confirmation, and AI Print Diagnostics is strictly read-only.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
