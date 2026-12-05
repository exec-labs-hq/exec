import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export interface DiagnosticsExport {
  fileName: string;
  /** A GitHub new-issue link that carries version details only. */
  issueUrl: string;
}

/** Save a redacted diagnostics zip to Downloads and get the pre-filled GitHub issue link. Console only. */
export const exportDiagnostics = (): Promise<DiagnosticsExport> =>
  isBrowserPreview
    ? Promise.reject(new Error('Diagnostics export requires Exec Console.'))
    : invokeFinite<DiagnosticsExport>('diagnostics_export');
