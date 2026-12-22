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

export const DIAGNOSTICS_SLOT_ID = 'diagnostics';

export { isNimiConnectionRequiredResult, NIMI_CONNECTION_REQUIRED_REASON_CODE };
export type {
  NimiRequireRuntimeBlockedResult,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeResult,
};

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions,
) => Promise<NimiRequireRuntimeResult>;

const activeCancelHandlers = new Set<() => void>();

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
      // Best-effort abort during disconnect or unmount.
    }
  }
  return handlers.length;
}

export function requireDiagnosticsRuntime(
  options: {
    readonly signal?: AbortSignal;
    readonly requireRuntimeFn?: RequireRuntimeFn;
  } = {},
): Promise<NimiRequireRuntimeResult> {
  const fn = options.requireRuntimeFn ?? requireNimiRuntime;
  return fn({
    feature: 'Print Diagnostics Copilot',
    action: 'ai',
    slotId: DIAGNOSTICS_SLOT_ID,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export interface PassiveLifecycleObserverOptions {
  readonly onAbortInFlightWork?: () => void;
  /** Called on transient disconnect; saved OctoPrint connection is never cleared. */
  readonly onTransientDisconnect?: () => void;
  /** Called on explicit sign-out, revocation, or session/view switch. */
  readonly onAccountSessionCleared?: () => void;
  readonly shell?: NimiShellElement | null;
  readonly resolveShell?: () => Promise<NimiShellElement | null>;
}

/**
 * Passively attaches lifecycle listeners to the sibling `<nimi-shell>`.
 * Never opens Nimi Center on startup and never clears the machine-local
 * OctoPrint host connection on transient disconnect.
 */
export function startPassiveNimiLifecycleObserver(
  options: PassiveLifecycleObserverOptions = {},
): () => void {
  let disposed = false;
  let attachedShell: NimiShellElement | null = null;
  let lastViewKey: string | null = null;

  const handleScopeChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        scope?: { readonly viewKey?: string | null } | null;
        viewKey?: string | null;
        retained?: boolean;
        reason?: string;
      }>
    ).detail;

    const nextScope = detail?.scope ?? null;
    const nextViewKey = detail?.viewKey ?? attachedShell?.snapshot?.view?.viewKey ?? null;
    const previousViewKey = lastViewKey;

    if (!detail || nextScope === null) {
      abortAllActiveNimiOperations();
      options.onAbortInFlightWork?.();
      const viewKeyChanged =
        previousViewKey !== null && nextViewKey !== null && nextViewKey !== previousViewKey;
      if (
        viewKeyChanged
        || (detail?.retained !== true
          && (detail?.reason === 'signed-out'
            || detail?.reason === 'revoked'
            || detail?.reason === 'session-changed'))
      ) {
        lastViewKey = detail?.retained === true ? nextViewKey : null;
        options.onAccountSessionCleared?.();
      } else {
        if (detail?.retained === false) {
          lastViewKey = null;
        } else if (lastViewKey === null && nextViewKey !== null) {
          lastViewKey = nextViewKey;
        }
        options.onTransientDisconnect?.();
      }
      return;
    }

    const switchedSession =
      detail.reason === 'session-changed'
      || (previousViewKey !== null && nextViewKey !== null && nextViewKey !== previousViewKey);

    if (nextViewKey !== null) {
      lastViewKey = nextViewKey;
    }

    if (switchedSession) {
      abortAllActiveNimiOperations();
      options.onAbortInFlightWork?.();
      options.onAccountSessionCleared?.();
    }
  };

  const handleDisconnected = (event: Event) => {
    const detail = (
      event as CustomEvent<{ manual?: boolean; retained?: boolean }>
    ).detail;
    abortAllActiveNimiOperations();
    options.onAbortInFlightWork?.();
    if (detail?.retained === false && detail?.manual === true) {
      lastViewKey = null;
      options.onAccountSessionCleared?.();
    }
  };

  const handleRevoked = () => {
    lastViewKey = null;
    abortAllActiveNimiOperations();
    options.onAbortInFlightWork?.();
    options.onAccountSessionCleared?.();
  };

  const attach = (shell: NimiShellElement) => {
    if (disposed || attachedShell === shell) {
      return;
    }
    attachedShell = shell;
    shell.addEventListener('nimi:scope-change', handleScopeChange);
    shell.addEventListener('nimi:disconnected', handleDisconnected);
    shell.addEventListener('nimi:revoked', handleRevoked);
    if (shell.snapshot?.revoked) handleRevoked();
    else lastViewKey = shell.snapshot?.view?.viewKey ?? null;
  };

  const immediate = options.shell ?? getNimiShell();
  if (immediate) {
    attach(immediate);
  } else if (options.resolveShell || typeof document !== 'undefined') {
    const resolver =
      options.resolveShell
      ?? (() => waitForNimiShell({ timeoutMs: 8000 }).catch(() => null));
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
