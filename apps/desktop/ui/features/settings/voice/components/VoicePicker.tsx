import { Icon } from '@astryxdesign/core/Icon';

import { CheckGlyph, PlayGlyph, StopGlyph, VOICE_FACES } from '../../../../components/icons/index.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { SettingsStatus } from '../../primitives/public.js';
import { DEFAULT_VOICE, voiceName, voiceTrait } from '../model/preferences.js';
import { useVoiceSample } from '../runtime/useVoiceSample.js';

interface Choice {
  /** The saved value: a voice, or null for the default, which keeps following the default. */
  value: string | null;
  /** The voice this row stands for, which also plays for its sample and picks its face. */
  voice: string;
}

/** The default first, then the other voices the app offers. */
function choicesFor(voices: readonly string[]): Choice[] {
  return [
    { value: null, voice: DEFAULT_VOICE },
    ...voices.filter((voice) => voice !== DEFAULT_VOICE).map((voice) => ({ value: voice, voice })),
  ];
}

/**
 * The voices on offer, each with a play button. Choosing a voice saves it and plays a short
 * sample, so the person hears what they picked.
 */
export function VoicePicker({ voices, value, disabled, onChange }: {
  voices: readonly string[];
  value: string | null;
  disabled: boolean;
  onChange: (voice: string | null) => void;
}): React.JSX.Element {
  const { state, play, stop } = useVoiceSample();
  return (
    <div>
      <div role="radiogroup" aria-label="Spoken voice" className="overflow-hidden rounded-sm border border-border">
        {choicesFor(voices).map((choice, index) => {
          const selected = choice.voice === (value ?? DEFAULT_VOICE);
          const active = state.voice === choice.voice;
          const playing = active && state.phase === 'playing';
          const loading = active && state.phase === 'loading';
          return (
            <div
              key={choice.value ?? 'default'}
              className={`flex items-center gap-2 px-2.5 py-1.5 ${index > 0 ? 'border-t border-border' : ''} ${selected ? 'bg-muted/60' : ''}`}
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                onClick={() => {
                  if (selected) return;
                  onChange(choice.value);
                  play(choice.voice);
                }}
                className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-muted-foreground"
              >
                <span className="shrink-0 text-muted-foreground">
                  <Icon icon={VOICE_FACES[choice.voice] ?? VOICE_FACES[DEFAULT_VOICE]!} size="sm" color="inherit" />
                </span>
                <span className="type-caption font-medium text-foreground">{voiceName(choice.voice)}</span>
                <span className="truncate type-hint normal-case tracking-normal text-muted-foreground">{voiceTrait(choice.voice)}</span>
              </button>
              {selected && <SettingsStatus label="Selected" tone="success" icon={CheckGlyph} />}
              <button
                type="button"
                disabled={disabled}
                aria-label={playing ? `Stop ${voiceName(choice.voice)} sample` : `Play ${voiceName(choice.voice)} sample`}
                onClick={() => (playing ? stop() : play(choice.voice))}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border border-border bg-card text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
              >
                {loading
                  ? <LoadingIndicator label="Loading sample" shade="inherit" visuallyHidden />
                  : <Icon icon={playing ? StopGlyph : PlayGlyph} size="xsm" color="inherit" />}
              </button>
            </div>
          );
        })}
      </div>
      {state.phase === 'failed' && (
        <p role="status" className="mt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
          Couldn't play that sample. Check your connection and try again.
        </p>
      )}
    </div>
  );
}
