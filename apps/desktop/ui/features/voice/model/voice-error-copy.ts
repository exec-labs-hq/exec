export interface PillErrorPresentation {
  headline: string;
  detail: string;
  actionLabel?: 'Permissions' | 'Open Settings' | 'Try again';
  opensPermissions: boolean;
  opensSettings?: boolean;
  calm?: boolean;
}

const DEFAULT_VOICE_ERROR = "Voice isn't available right now. You can keep using text.";
const MAX_VOICE_ERROR_CHARS = 240;
export const DICTATION_SETTINGS_SYNCING_MESSAGE = 'Exec is updating your dictation settings. Try again in a moment.';
export const VOICE_NOT_CONFIGURED_MESSAGE = 'Voice has not been configured yet. Add your Gemini API key in Settings.';

/** The `fix_deeplink` the native side attaches when the OpenRouter key was refused. */
export const OPENROUTER_KEY_DEEPLINK = 'openrouter-key';

/** Normalizes a voice error string into bounded, control-free, plain-dash copy. */
export function sanitizeVoiceError(message: string | null | undefined, fallback = DEFAULT_VOICE_ERROR): string {
  const cleaned = (message ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2014/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '[object Object]') return fallback;
  const points = [...cleaned];
  return points.length <= MAX_VOICE_ERROR_CHARS ? cleaned : `${points.slice(0, MAX_VOICE_ERROR_CHARS - 1).join('').trimEnd()}…`;
}

/** Concise two-line pill presentation so someone looking at another app sees what broke and what to press. */
export function pillErrorSummary(message: string, errorKind?: string | null): PillErrorPresentation {
  const lower = message.toLowerCase();
  // The typed kind only. Matching free text would turn any commercial server message that happens to
  // mention a key or a configuration into a self-hosted setup prompt.
  if (errorKind === 'voice_not_configured') {
    return {
      headline: 'Voice not configured',
      detail: 'Add your Gemini key in Settings',
      actionLabel: 'Open Settings',
      opensPermissions: false,
      opensSettings: true,
      calm: true,
    };
  }
  if (errorKind === 'dictation_settings_syncing') {
    return {
      headline: 'Dictation is getting ready',
      detail: 'Try the dictation shortcut again shortly',
      opensPermissions: false,
      calm: true,
    };
  }
  if (errorKind === 'microphone_permission' || lower.includes('microphone access') || lower.includes('open permissions')) {
    return {
      headline: 'Mic access off',
      detail: 'Open Permissions to allow it',
      actionLabel: 'Permissions',
      opensPermissions: true,
    };
  }
  if (lower.includes('no internet') || lower.includes('check your network')) {
    return {
      headline: 'No internet',
      detail: 'Check network and try again',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  if (lower.includes('dropped') || lower.includes('connection was lost')) {
    return {
      headline: 'Call dropped',
      detail: 'Check network and try again',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  if (lower.includes('took too long') || lower.includes('timed out')) {
    return {
      headline: 'Timed out',
      detail: 'Check connection and try again',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  if (lower.includes('busy')) {
    return {
      headline: 'Voice is busy',
      detail: 'Try again in a moment',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  if (lower.includes('verify your session')) {
    return {
      headline: 'Session expired',
      detail: 'Try again to reconnect',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  if (lower.includes('ready yet')) {
    return {
      headline: 'Starting up',
      detail: 'Try again in a moment',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  if (lower.includes('microphone input')) {
    return {
      headline: 'Mic unavailable',
      detail: 'Check audio device and try again',
      actionLabel: 'Try again',
      opensPermissions: false,
    };
  }
  return {
    headline: 'Voice unavailable',
    detail: 'Try again or keep using text',
    actionLabel: 'Try again',
    opensPermissions: false,
  };
}

export interface ResolvedPillError {
  kind: string | null;
  message: string;
  transient: boolean;
}

/** Filters and normalizes voice errors that belong on the pill rather than a window toast. */
export function resolvePillCallError(
  error: { kind?: string; message: string; transient?: boolean } | null | undefined,
  sessionState: string,
  live: boolean,
): ResolvedPillError | null {
  if (live || !error) return null;
  if (
    error.kind === 'voice_end_failed'
    || error.kind === 'dictation_failed'
    || error.kind === 'dictation_copy_failed'
    || error.kind === 'screen_context_failed'
  ) {
    return null;
  }
  if (
    sessionState !== 'error'
    && error.kind !== 'microphone_permission'
    && error.kind !== 'voice_admission_failed'
    && error.kind !== 'voice_not_configured'
    && error.kind !== 'dictation_settings_syncing'
  ) {
    return null;
  }
  const fallback = error.kind === 'voice_not_configured' ? VOICE_NOT_CONFIGURED_MESSAGE
    : error.kind === 'dictation_settings_syncing' ? DICTATION_SETTINGS_SYNCING_MESSAGE : undefined;
  return {
    kind: error.kind ?? null,
    message: sanitizeVoiceError(error.message, fallback),
    transient: error.transient === true,
  };
}
