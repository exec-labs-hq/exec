import { on } from '../../../platform/tauri/events.js';
import type { EventPayloadMap } from '../../../platform/tauri/event-contract.js';

interface Options {
  projectId: string;
  clientId: string;
  isCurrent: () => boolean;
  onSync: (event: EventPayloadMap['studio://sync']) => void;
  onHistory: (event: EventPayloadMap['studio://history']) => void;
  onConflict: (event: EventPayloadMap['studio://conflict']) => void;
  onSaved: (event: EventPayloadMap['studio://saved']) => void;
  onSaveFailed: (event: EventPayloadMap['studio://save-failed']) => void;
  onProjectState: (event: EventPayloadMap['studio://project-state']) => void;
}

/** The session replaces this exact bounded listener owner before every open. Host state is NOT owned here. */
export function subscribeProjectEvents(options: Options) {
  let retired = false;
  const stops: Array<() => void> = [];
  const current = () => !retired && options.isCurrent();
  const retire = () => {
    if (retired) return;
    retired = true;
    for (const stop of stops.splice(0)) stop();
  };
  const retain = async (subscription: Promise<() => void>) => {
    const stop = await subscription;
    if (!current()) stop();
    else stops.push(stop);
  };
  const owns = (event: { projectId: string }) => current() && event.projectId === options.projectId;
  const ready = Promise.allSettled([
    retain(on('studio://sync', event => {
      if (owns(event) && event.clientId !== options.clientId) options.onSync(event);
    })),
    retain(on('studio://history', event => {
      if (owns(event) && event.clientId === options.clientId) options.onHistory(event);
    })),
    retain(on('studio://conflict', event => { if (owns(event)) options.onConflict(event); })),
    retain(on('studio://saved', event => { if (owns(event)) options.onSaved(event); })),
    retain(on('studio://save-failed', event => { if (owns(event)) options.onSaveFailed(event); })),
    retain(on('studio://project-state', event => { if (owns(event)) options.onProjectState(event); })),
  ]).then(results => {
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') { retire(); throw failed.reason; }
  });
  return { ready, retire };
}

/**
 * The session's single host-state listener for its whole live lifetime. It retires exactly its own
 * callback, including a subscription that resolves after retirement.
 */
export function subscribeHostState(options: {
  isLive: () => boolean;
  onHost: (event: EventPayloadMap['studio://host']) => void;
}) {
  let retired = false;
  let stop: (() => void) | null = null;
  const ready = on('studio://host', event => {
    if (!retired && options.isLive()) options.onHost(event);
  }).then(unsubscribe => {
    if (retired) unsubscribe();
    else stop = unsubscribe;
  });
  return {
    ready,
    retire() {
      retired = true;
      stop?.();
      stop = null;
    },
  };
}
