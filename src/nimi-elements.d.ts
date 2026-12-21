import type {
  NimiModelPillIntrinsicProps,
  NimiShellIntrinsicProps,
} from '@nimiplatform/app-shell';
import type {
  OctoPrintConnectionTestResult,
  OctoPrintPublicConnection,
  OctoPrintReconnectHint,
} from './octoprint/types';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}

export interface OctoPrintNimiHostBridge {
  getConnection(): Promise<OctoPrintPublicConnection | null>;
  getReconnectHint?(): Promise<OctoPrintReconnectHint | null>;
  testConnection(input: {
    readonly serverUrl: string;
    readonly apiKey: string;
  }): Promise<OctoPrintConnectionTestResult>;
  saveConnection(input: {
    readonly serverUrl: string;
    readonly apiKey: string;
    readonly label?: string;
  }): Promise<OctoPrintPublicConnection>;
  disconnect(): Promise<{ readonly ok: true }>;
}

declare global {
  const __NIMI_APP_SHELL_BOOTSTRAP__: unknown;

  interface Window {
    readonly octoprintNimiHost?: OctoPrintNimiHostBridge;
  }
}

export {};
