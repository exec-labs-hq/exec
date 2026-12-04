import type { OssProviderId, OssProvidersStatus } from './oss-providers.js';

/** A versioned snapshot stays authoritative over delayed or legacy responses. */
export function latestProviderStatus(
  current: OssProvidersStatus | null,
  next: OssProvidersStatus,
): OssProvidersStatus {
  if (current?.revision !== undefined && (next.revision === undefined || current.revision >= next.revision)) {
    // Within one revision the sync flag only ever goes from waiting to confirmed, so a late
    // "still waiting" snapshot must not undo a confirmation that has already been seen.
    const confirmed = current.revision === next.revision && current.dictationSyncing === true && next.dictationSyncing === false;
    return confirmed ? next : current;
  }
  return next;
}

/** The provider dictation uses: Gemini streams when it is set, otherwise OpenRouter transcribes on release. */
export function activeDictationProvider(
  status: Pick<OssProvidersStatus, 'gemini' | 'openrouter'> | null | undefined,
): OssProviderId | null {
  if (status?.gemini.configured) return 'gemini';
  return status?.openrouter.configured ? 'openrouter' : null;
}
