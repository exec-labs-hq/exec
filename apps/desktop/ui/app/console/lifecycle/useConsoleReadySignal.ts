import { emitConsoleReady } from '../../../platform/tauri/app.js';
import { useEmitOnceAfterPaint } from '../../../components/hooks/index.js';

/** Emits the Console-ready lifecycle event once after the first paint. */
export function useConsoleReadySignal(): void {
  useEmitOnceAfterPaint(() => void emitConsoleReady());
}
