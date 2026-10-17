import type { ClerkFapiRequest } from '../../ui/platform/tauri/auth.js';
import type { ClerkFapiState } from './clerk-fapi.js';

/** Remote authority requires possession of its credential, independent of native storage. */
export function hasClerkClientCredential(state: ClerkFapiState, request: ClerkFapiRequest): boolean {
  if (!state.clientToken) return false;
  for (const [name, value] of request.headers) {
    if (name.toLowerCase() === 'authorization') {
      const bearer = /^Bearer\s+(.+)$/i.exec(value)?.[1];
      if (bearer === state.clientToken) return true;
    }
    if (name.toLowerCase() === 'cookie') {
      for (const cookie of value.split(';')) {
        const separator = cookie.indexOf('=');
        if (cookie.slice(0, separator).trim() !== '__client') continue;
        try {
          if (decodeURIComponent(cookie.slice(separator + 1).trim()) === state.clientToken) return true;
        } catch {
          // A malformed cookie cannot authenticate the request.
        }
      }
    }
  }
  return false;
}
