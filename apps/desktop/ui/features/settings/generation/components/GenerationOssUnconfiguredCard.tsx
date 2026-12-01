import type { MediaCatalogKind } from '../../../../platform/tauri/studio/media-models.js';
import {
  SettingsButton,
  SettingsGroup,
  SettingsRow,
  SettingsStatus,
} from '../../primitives/public.js';

const KIND_COPY: Readonly<Record<MediaCatalogKind, { group: string; title: string; description: string }>> = {
  image: {
    group: 'Image generation',
    title: 'OpenRouter API key required',
    description: 'Add your OpenRouter API key in General settings to browse image models and generate images.',
  },
  music: {
    group: 'Music generation',
    title: 'OpenRouter API key required',
    description: 'Add your OpenRouter API key in General settings to browse music models and generate music.',
  },
  voice: {
    group: 'Voice generation',
    title: 'OpenRouter API key required',
    description: 'Add your OpenRouter API key in General settings to browse voice models and generate spoken clips and narration. Live voice calls use your Gemini key instead.',
  },
  sfx: {
    group: 'Sound effect generation',
    title: 'OpenRouter API key required',
    description: 'Add your OpenRouter API key in General settings to browse sound effect models and generate audio effects.',
  },
  transcribe: {
    group: 'Caption generation',
    title: 'OpenRouter API key required',
    description: 'Add your OpenRouter API key in General settings to browse transcription models and generate captions.',
  },
};

export function GenerationOssUnconfiguredCard({
  kind,
  onOpenGeneral,
}: {
  kind: MediaCatalogKind;
  onOpenGeneral?: (() => void) | undefined;
}): React.JSX.Element {
  const copy = KIND_COPY[kind];
  return (
    <SettingsGroup title={copy.group} labelledBy={`generation-${kind}-oss-heading`}>
      <SettingsRow
        title={copy.title}
        description={copy.description}
        control={
          <div className="flex flex-wrap items-center gap-2">
            <SettingsStatus label="Not configured" tone="neutral" />
            {onOpenGeneral && (
              <SettingsButton
                label="Configure in General"
                variant="primary"
                onClick={onOpenGeneral}
              />
            )}
          </div>
        }
      />
    </SettingsGroup>
  );
}
