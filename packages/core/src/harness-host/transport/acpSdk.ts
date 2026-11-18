/**
 * The Agent Client Protocol SDK is loaded when the first agent session opens, never at host start
 * or during inventory detection, so a host that only answers `detect()` stays small.
 */

import type * as AcpSdk from '@agentclientprotocol/sdk';

let loaded: typeof AcpSdk | undefined;
let loading: Promise<typeof AcpSdk> | undefined;

/** Idempotent. Every code path that opens an ACP connection awaits this first. */
export async function loadAcpSdk(): Promise<typeof AcpSdk> {
  if (loaded) return loaded;
  loading ??= import('@agentclientprotocol/sdk')
    .then((sdk) => {
      loaded = sdk;
      return sdk;
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

/** The loaded SDK. Throws a plain error if a session path forgot to await `loadAcpSdk()`. */
export function acpSdk(): typeof AcpSdk {
  if (!loaded) throw new Error('The Agent Client Protocol SDK is not loaded.');
  return loaded;
}
