import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
} from '@nimiplatform/sdk/app';

export const SLOT_PRINT_DOCTOR = 'print_doctor';
export const PRINT_DOCTOR_MAX_TOKENS = 2048;

export { isNimiConnectionRequiredResult, NIMI_CONNECTION_REQUIRED_REASON_CODE };
export type {
  NimiRequireRuntimeBlockedResult,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeResult,
};

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions,
) => Promise<NimiRequireRuntimeResult>;

let customRequireRuntime: RequireRuntimeFn | null = null;
const activeCancelHandlers = new Set<() => void>();

export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
  customRequireRuntime = fn;
}

export async function guardNimiRuntime(
  options: NimiRequireRuntimeOptions,
): Promise<NimiRequireRuntimeResult> {
  const fn = customRequireRuntime ?? requireNimiRuntime;
  return fn(options);
}

/**
 * Guard helper for explicit cross-app integration calls: intentionally omits
 * `action` per Nimi v2 integration contract.
 */
export async function guardNimiIntegrationRuntime(options: {
  readonly feature: string;
  readonly signal?: AbortSignal;
}): Promise<NimiRequireRuntimeResult> {
  const fn = customRequireRuntime ?? requireNimiRuntime;
  return fn({
    feature: options.feature,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export function registerActiveNimiOperation(cancel: () => void): () => void {
  activeCancelHandlers.add(cancel);
  return () => {
    activeCancelHandlers.delete(cancel);
  };
}

export function abortAllActiveNimiOperations(): number {
  const handlers = [...activeCancelHandlers];
  activeCancelHandlers.clear();
  for (const cancel of handlers) {
    try {
      cancel();
    } catch {
      // Best-effort abort during disconnect or unmount
    }
  }
  return handlers.length;
}

export function getActiveNimiOperationCount(): number {
  return activeCancelHandlers.size;
}

export interface StreamPrintDoctorOptions {
  readonly feature?: string;
  readonly messages: readonly NimiLocalAppTextMessage[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
  readonly onDelta?: (chunk: string, fullText: string) => void;
  readonly requireRuntimeFn?: RequireRuntimeFn;
}

export type StreamPrintDoctorResult =
  | { readonly status: 'completed'; readonly text: string }
  | { readonly status: 'canceled'; readonly text: string }
  | { readonly status: 'connection-required' }
  | { readonly status: 'failed'; readonly message: string; readonly text: string };

/**
 * Streams an on-demand AI Print Doctor (`text.generate`) turn through Nimi Runtime
 * using the declared `print_doctor` slot with generous `maxTokens: 2048`.
 */
export async function streamPrintDoctorTurn(
  options: StreamPrintDoctorOptions,
): Promise<StreamPrintDoctorResult> {
  const requireFn = options.requireRuntimeFn ?? customRequireRuntime ?? requireNimiRuntime;
  const runtime = await requireFn({
    feature: options.feature ?? 'AI Print Doctor',
    slotId: SLOT_PRINT_DOCTOR,
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (isNimiConnectionRequiredResult(runtime) || !runtime.ok) {
    return { status: 'connection-required' };
  }

  const { scope } = runtime;
  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled', text: '' };
  }

  let fullText = '';
  let aborted = false;

  const turnInput: NimiLocalAppTextTurnInput = {
    selection: { slotId: SLOT_PRINT_DOCTOR },
    messages: options.messages,
    maxTokens: options.maxTokens ?? PRINT_DOCTOR_MAX_TOKENS,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  };

  const stream = await scope.client.ai.text.streamTurn(turnInput);

  const cancelStream = () => {
    aborted = true;
    void Promise.resolve(stream.cancel()).catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(cancelStream);
  options.signal?.addEventListener('abort', cancelStream, { once: true });
  scope.signal.addEventListener('abort', cancelStream, { once: true });

  try {
    for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
      if (aborted || options.signal?.aborted || scope.signal.aborted) {
        return { status: 'canceled', text: fullText };
      }
      if (event.type === 'delta' && event.text) {
        fullText += event.text;
        options.onDelta?.(event.text, fullText);
      } else if (event.type === 'failed') {
        const hint = event.actionHint ? ` (${event.actionHint})` : '';
        return {
          status: 'failed',
          message: `${event.reasonCode || 'AI diagnosis failed'}${hint}`,
          text: fullText,
        };
      } else if (event.type === 'completed') {
        return { status: 'completed', text: fullText };
      }
    }
    return aborted
      ? { status: 'canceled', text: fullText }
      : { status: 'completed', text: fullText };
  } catch (error) {
    if (aborted || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: fullText };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      text: fullText,
    };
  } finally {
    unregister();
    options.signal?.removeEventListener('abort', cancelStream);
    scope.signal.removeEventListener('abort', cancelStream);
  }
}

export interface PassiveLifecycleObserverOptions {
  /** Called on transient disconnect; local print jobs, spools & profiles are NEVER cleared. */
  readonly onTransientDisconnect?: () => void;
  /** Called only on explicit sign-out or revocation (`retained === false`). */
  readonly onAccountSessionCleared?: () => void;
  readonly resolveShell?: () => Promise<NimiShellElement | null>;
}

/**
 * Passively attaches lifecycle listeners to the sibling `<nimi-shell>`.
 * Never prompts on load and NEVER wipes local print jobs, filament spools,
 * or tuning profiles on `nimi:scope-change({ scope: null, retained: true })`.
 */
export function startPassiveNimiLifecycleObserver(
  options: PassiveLifecycleObserverOptions = {},
): () => void {
  let disposed = false;
  let attachedShell: NimiShellElement | null = null;

  const handleScopeChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        scope?: unknown;
        retained?: boolean;
        reason?: string;
      }>
    ).detail;
    const nextScope = detail ? (detail.scope ?? null) : (attachedShell?.scope ?? null);
    if (!nextScope) {
      abortAllActiveNimiOperations();
      if (
        detail?.retained === false &&
        (detail?.reason === 'revoked' || detail?.reason === 'signed-out')
      ) {
        options.onAccountSessionCleared?.();
      } else {
        options.onTransientDisconnect?.();
      }
    }
  };

  const handleDisconnected = (event: Event) => {
    const detail = (
      event as CustomEvent<{ manual?: boolean; retained?: boolean }>
    ).detail;
    abortAllActiveNimiOperations();
    if (detail?.retained === false && detail?.manual === true) {
      options.onAccountSessionCleared?.();
    } else {
      options.onTransientDisconnect?.();
    }
  };

  const handleRevoked = () => {
    abortAllActiveNimiOperations();
    options.onAccountSessionCleared?.();
  };

  const attach = (shell: NimiShellElement) => {
    if (disposed || attachedShell === shell) return;
    attachedShell = shell;
    shell.addEventListener('nimi:scope-change', handleScopeChange);
    shell.addEventListener('nimi:disconnected', handleDisconnected);
    shell.addEventListener('nimi:revoked', handleRevoked);
  };

  const immediate = getNimiShell();
  if (immediate) {
    attach(immediate);
  } else if (typeof document !== 'undefined') {
    const resolver =
      options.resolveShell ??
      (() => waitForNimiShell({ timeoutMs: 8000 }).catch(() => null));
    void resolver().then((shell) => {
      if (!disposed && shell) {
        attach(shell);
      }
    });
  }

  return () => {
    disposed = true;
    if (attachedShell) {
      attachedShell.removeEventListener('nimi:scope-change', handleScopeChange);
      attachedShell.removeEventListener('nimi:disconnected', handleDisconnected);
      attachedShell.removeEventListener('nimi:revoked', handleRevoked);
      attachedShell = null;
    }
  };
}
