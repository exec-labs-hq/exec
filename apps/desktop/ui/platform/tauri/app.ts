import { emit } from '@tauri-apps/api/event';
import { EVENTS, type ServiceHealthPayload } from './event-contract.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview, mockCommand } from './runtime.js';

/** Acknowledge the first painted Console frame to the native shell. */
export const emitConsoleReady = (): Promise<void> =>
  isBrowserPreview ? mockCommand('emitConsoleReady') : emit(EVENTS.consoleReady, {});

export const getServiceHealth = (): Promise<ServiceHealthPayload[]> =>
  isBrowserPreview ? Promise.resolve([
    { service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false },
    { service: 'audio', state: 'healthy', message: 'Voice service is ready.', retryable: false },
  ]) : invokeFinite('get_service_health');

/** Relaunch the complete Exec application after exhausted internal recovery. */
export const restartExec = (): Promise<void> =>
  isBrowserPreview ? mockCommand('restart_exec') : invokeFinite('restart_exec');

/** Exit Exec through the native controlled-shutdown path. */
export const quitExec = (): Promise<void> =>
  isBrowserPreview ? mockCommand('quit_exec') : invokeFinite('quit_exec');

/** Acknowledge a cancelled Console close request. */
export const cancelConsoleClose = (): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('cancel_console_close');

/** Internal-only recovery used by capability-specific screens. */
export const restartCoreService = (): Promise<void> =>
  isBrowserPreview ? mockCommand('restart_core_service') : invokeFinite('restart_core_service');

/** Query the local host computer name (e.g. "My-Mac.local"). */
export const getLocalHostname = (): Promise<string> =>
  isBrowserPreview
    ? Promise.resolve('Abduls-MacBook-Pro.local')
    : invokeFinite<string>('get_local_hostname').catch(() => 'Abduls-MacBook-Pro.local');

