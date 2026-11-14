/**
 * The realtime session configuration, fixed and versioned in one place.
 *
 * Feature: 2026-07-27-realtime-voice-host (T7, T10).
 * Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md, table 12.
 *
 * Every field here is a product decision with a rationale in the decision
 * record. Nothing that shapes the model's behaviour is set anywhere else, so a
 * change is one edit and one review, not a hunt across the codebase.
 */

/** PCM sample rate for both directions. Matches exec-audiod resampling; no transcode. */
export const REALTIME_SAMPLE_RATE = 24000;

/** Server-side noise reduction picked from the active output device. This is
 * not echo cancellation; exec-audiod AEC is still required. */
export type NoiseReduction = 'near_field' | 'far_field';

/** Pick the provider mode from the active output route. Built-in displays and
 * speakers need far-field treatment; headsets and unknown routes stay near
 * field because that is the less destructive default. */
export function noiseReductionForOutputDevice(output: string): NoiseReduction {
  return /\b(?:speaker|speakers|display|monitor|airplay)\b/i.test(output)
    ? 'far_field'
    : 'near_field';
}

/** Turn detection mode. `server_vad` is silence-based (the reference request);
 * `semantic_vad` is the behaviour we want and is measured before one is fixed. */
export type TurnDetectionMode = 'server_vad' | 'semantic_vad';

export interface RealtimeSessionOptions {
  /** Resolved model id. Sent on the connect URL. */
  model: string;
  /** Output voice. Empty leaves the provider default; the minted profile overrides it. */
  voice: string;
  /** Chosen from the active device: headsets near, speakers far. */
  noiseReduction: NoiseReduction;
  turnDetection: TurnDetectionMode;
  /** The task-input transcription prompt. */
  instructions: string;
  /**
   * BCP-47 language hint for input transcription, or `undefined` to let the
   * provider auto-detect.
   *
   * RCA 2026-07-31: with no hint, `gpt-4o-mini-transcribe` auto-detects per
   * utterance. An always-open microphone feeds it silence and room noise, and
   * auto-detect on non-speech reliably picks a wrong language -- observed as Exec
   * answering in French on an English machine. Once a language is misdetected the
   * model replies in it, because the prompt never pinned one either.
   *
   * Resolved from the OS locale rather than hard-coded, so a non-English user is
   * not forced into English. `EXEC_VOICE_LANGUAGE` overrides it, and an explicit
   * empty value restores auto-detect for deliberate code-switching.
   */
  transcriptionLanguage?: string;
}

/**
 * The language hint to send, from an explicit override or the OS locale.
 *
 * Returns `undefined` for auto-detect only when the user asked for it, because
 * auto-detect is the behaviour that produced the French bug.
 */
export function resolveTranscriptionLanguage(
  override: string | undefined = process.env.EXEC_VOICE_LANGUAGE,
  locale: string | undefined = new Intl.DateTimeFormat().resolvedOptions().locale,
): string | undefined {
  if (override !== undefined) {
    const trimmed = override.trim();
    // An explicit empty value is a deliberate request for auto-detect.
    return trimmed === '' ? undefined : trimmed;
  }
  // `en-GB` -> `en`. The transcription API wants the base language subtag.
  //
  // Validation is delegated to `Intl` rather than a regex: a hand-rolled
  // `/^[a-z]{2,3}$/` accepts the first three letters of any garbage string
  // (`not-a-locale-at-all` becomes `not`), which is how a malformed locale would
  // quietly become a wrong language hint.
  return canonicalLanguage(locale) ?? 'en';
}

function canonicalLanguage(locale: string | undefined): string | undefined {
  if (locale === undefined || locale.trim() === '') return undefined;
  try {
    const [canonical] = Intl.getCanonicalLocales(locale);
    if (canonical === undefined) return undefined;
    const base = canonical.split('-', 1)[0]?.toLowerCase();
    return base !== undefined && base !== '' ? base : undefined;
  } catch {
    // `RangeError` for a structurally invalid tag. Not a language.
    return undefined;
  }
}

/**
 * Build the `session.update` payload for the OpenAI realtime API. Kept as a
 * plain object so it is trivially assertable in tests and diffable in review.
 */
export function buildSessionUpdate(options: RealtimeSessionOptions): Record<string, unknown> {
  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      output_modalities: ['audio'],
      max_output_tokens: 'inf',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
          noise_reduction: { type: options.noiseReduction },
          turn_detection: { type: options.turnDetection },
          transcription: {
            model: 'gpt-4o-mini-transcribe',
            // Omitted entirely when auto-detect was explicitly requested, so the
            // payload stays exactly what the provider expects in both modes.
            ...(options.transcriptionLanguage ? { language: options.transcriptionLanguage } : {}),
          },
        },
        output: {
          format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
          ...(options.voice ? { voice: options.voice } : {}),
        },
      },
      // The selected Harness Host owns all coding work. Realtime receives no
      // coding tool, permission, task, or model-selection capability.
      reasoning: { effort: 'low' },
      instructions: options.instructions,
      tools: [],
      tool_choice: 'none',
    },
  };
}
