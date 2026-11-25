export interface PillErrorPresentation {
  headline: string;
  detail: string;
  actionLabel: 'Permissions' | 'Try again';
  opensPermissions: boolean;
}

const DEFAULT_VOICE_ERROR = "Voice isn't available right now. You can keep using text.";
const MAX_VOICE_ERROR_CHARS = 240;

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
