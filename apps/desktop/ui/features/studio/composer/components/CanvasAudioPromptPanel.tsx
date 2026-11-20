import { useState } from 'react';
import type { AudioGenerationKind } from '../../../../platform/tauri/studio/media-models.js';

const PLACEHOLDERS: Record<AudioGenerationKind, string> = {
  music: 'Describe the music (genre, BPM, instruments, mood)...',
  voice: 'Spoken script (~2.5 words per second)...',
  sfx: 'Describe the sound effect (material, action, space)...',
};

const BUTTON_LABELS: Record<AudioGenerationKind, string> = {
  music: 'Generate music',
  voice: 'Generate voice',
  sfx: 'Generate sound effect',
};

function estimateSpokenSeconds(script: string): number {
  const words = script.trim().split(/\s+/).filter(Boolean).length;
  return words === 0 ? 0 : Math.max(1, Math.round(words / 2.5));
}

export function CanvasAudioPromptPanel({
  kind,
  disabled,
  onSubmit,
}: {
  kind: AudioGenerationKind;
  disabled?: boolean;
  onSubmit: (textOrPrompt: string) => Promise<boolean>;
}): React.JSX.Element {
  const [drafts, setDrafts] = useState<Record<AudioGenerationKind, string>>({
    music: '',
    voice: '',
    sfx: '',
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const currentText = drafts[kind];
  const trimmed = currentText.trim();
  const maxChars = kind === 'voice' ? 5000 : 2000;
  const canSend = !disabled && !busy && trimmed.length > 0 && currentText.length <= maxChars;

  const submit = async () => {
    if (!canSend) return;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await onSubmit(trimmed);
      if (ok) {
        setDrafts((prev) => ({ ...prev, [kind]: '' }));
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5 border-t border-border p-2">
      <textarea
        rows={3}
        value={currentText}
        maxLength={maxChars}
        onChange={(ev) => {
          const val = ev.target.value;
          setDrafts((prev) => ({ ...prev, [kind]: val }));
          if (failed) setFailed(false);
        }}
        placeholder={PLACEHOLDERS[kind]}
        aria-label={PLACEHOLDERS[kind]}
        className="w-full resize-none rounded-sm border border-border bg-transparent p-2 type-caption text-foreground outline-none placeholder:text-muted-foreground"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate type-caption text-muted-foreground">
          {kind === 'voice' && trimmed.length > 0
            ? `~${estimateSpokenSeconds(trimmed)}s at 2.5 words/s`
            : kind === 'sfx'
              ? 'Experimental short cue'
              : 'Places audio clip on canvas'}
        </span>
        <button
          type="button"
          aria-label={BUTTON_LABELS[kind]}
          disabled={!canSend}
          onClick={() => void submit()}
          className="h-7 shrink-0 whitespace-nowrap rounded-sm bg-primary px-2.5 type-caption font-medium text-primary-foreground transition-colors duration-(--duration-fast) disabled:opacity-50"
        >
          {busy ? 'Starting...' : BUTTON_LABELS[kind]}
        </button>
      </div>
      {failed && (
        <p role="alert" className="type-caption text-destructive">
          Couldn&apos;t start audio generation. Try again.
        </p>
      )}
    </div>
  );
}
