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


/** Memory and CPU of Exec and everything it started. `null` where the host cannot report it. */
export interface ProcessResources {
  rssBytes: number;
  cpuPercent: number;
  processCount: number;
  top: { name: string; rssBytes: number }[];
}

export const getProcessResources = (): Promise<ProcessResources | null> =>
  isBrowserPreview
    ? Promise.resolve({
      rssBytes: 1_240_000_000,
      cpuPercent: 6.4,
      processCount: 9,
      top: [{ name: 'Exec', rssBytes: 610_000_000 }, { name: 'codex', rssBytes: 320_000_000 }],
    })
    : invokeFinite<ProcessResources | null>('get_process_resources');

/** Whether this host can hold off idle sleep. False in the browser preview and off macOS. */
export const keepAwakeSupported = (): Promise<boolean> =>
  isBrowserPreview ? Promise.resolve(false) : invokeFinite<boolean>('keep_awake_supported').catch(() => false);

export const setKeepAwake = (active: boolean): Promise<boolean> =>
  isBrowserPreview ? Promise.resolve(false) : invokeFinite<boolean>('set_keep_awake', { active });
