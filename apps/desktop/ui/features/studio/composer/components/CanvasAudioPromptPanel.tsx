import { useState, type ReactNode } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import type { AudioGenerationKind } from '../../../../platform/tauri/studio/media-models.js';

const PLACEHOLDERS: Record<AudioGenerationKind, string> = {
  music: 'Describe the mood, genre, or instruments…',
  voice: 'Write what the voice should say…',
  sfx: 'Describe the sound you want to hear…',
};

const PROMPT_LABELS: Record<AudioGenerationKind, string> = { music: 'Music prompt', voice: 'Voice script', sfx: 'Sound effect prompt' };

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
  experimental,
  settingsControl,
  initialText,
  onSubmit,
}: {
  kind: AudioGenerationKind;
  disabled?: boolean;
  experimental?: boolean;
  settingsControl?: ReactNode;
  /** Seeds this kind's draft once; remount to seed again. */
  initialText?: string | undefined;
  onSubmit: (textOrPrompt: string) => Promise<boolean>;
}): React.JSX.Element {
  const [drafts, setDrafts] = useState<Record<AudioGenerationKind, string>>({
    music: '',
    voice: '',
    sfx: '',
    ...(initialText ? { [kind]: initialText } : {}),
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
    <div className="space-y-2 px-3 pb-3 pt-2">
      <textarea
        rows={2}
        value={currentText}
        maxLength={maxChars}
        onChange={(ev) => {
          const val = ev.target.value;
          setDrafts((prev) => ({ ...prev, [kind]: val }));
          if (failed) setFailed(false);
        }}
        placeholder={PLACEHOLDERS[kind]}
        aria-label={PROMPT_LABELS[kind]}
        className="block min-h-14 w-full resize-y rounded-sm border border-border bg-card px-2.5 py-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/70"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {settingsControl}
          {experimental && <SemanticToken tone="warning" size="sm" label="Experimental" />}
          {kind === 'voice' && trimmed.length > 0 && (
            <span className="truncate type-hint normal-case tracking-normal tabular-nums text-muted-foreground">
              ~{estimateSpokenSeconds(trimmed)}s
            </span>
          )}
        </div>
        <button
          type="button"
          aria-label={BUTTON_LABELS[kind]}
          aria-busy={busy}
          disabled={!canSend}
          onClick={() => void submit()}
          className="relative inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-sm bg-primary px-2.5 type-button text-primary-foreground transition-colors duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:bg-muted disabled:text-muted-foreground"
        >
          <span className={busy ? 'invisible' : undefined}>{BUTTON_LABELS[kind]}</span>
          {busy && (
            <span
              aria-hidden="true"
              className="absolute size-3.5 animate-spin rounded-pill border-2 border-current border-t-transparent"
            />
          )}
        </button>
      </div>
      {failed && (
        <ErrorNotice
          title="Couldn't start audio generation"
          action={{ label: 'Try again', onClick: submit }}
          onDismiss={() => setFailed(false)}
        />
      )}
    </div>
  );
}
