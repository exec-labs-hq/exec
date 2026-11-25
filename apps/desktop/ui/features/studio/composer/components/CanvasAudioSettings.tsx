import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ModelMakerIcon } from '../../../../components/brand/ModelMakerIcon.js';
import { CheckGlyph, ChevronDownGlyph, MusicGlyph } from '../../../../components/icons/index.js';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';
import type { ChipSetting, MediaSettings, PersonChipMap } from '../model/media-settings.js';
import { CanvasGenerateOptions } from './CanvasGenerateOptions.js';

export function CanvasAudioSettings({
  models,
  model,
  chips,
  saved,
  onPickModel,
  onChangeChip,
  onSetDefault,
}: {
  models: readonly StudioMediaModel[];
  model: StudioMediaModel;
  chips: PersonChipMap;
  saved: MediaSettings;
  onPickModel: (ref: string) => void;
  onChangeChip: (key: string, value: ChipSetting) => void;
  onSetDefault: (model: StudioMediaModel) => Promise<boolean>;
}): React.JSX.Element {
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'failed'>('idle');
  const isDefault = saved.model === model.ref;

  const save = async () => {
    setSaveState('saving');
    try {
      setSaveState((await onSetDefault(model)) ? 'idle' : 'failed');
    } catch {
      setSaveState('failed');
    }
  };

  return (
    <div className="space-y-1.5 px-3 pb-3 pt-2">
      <label className="relative flex h-7 items-center gap-2 rounded-sm border border-border bg-card px-2 type-caption transition-colors duration-(--duration-fast) focus-within:border-border-strong focus-within:ring-2 focus-within:ring-ring/70">
        <span className="flex shrink-0 items-center text-foreground">
          <ModelMakerIcon maker={model.maker} fallback={MusicGlyph} />
        </span>
        <span className="shrink-0 text-muted-foreground">Model</span>
        <select
          aria-label="Model"
          value={model.ref}
          disabled={saveState === 'saving'}
          onChange={(event) => {
            setSaveState('idle');
            onPickModel(event.currentTarget.value);
          }}
          className="h-full min-w-0 flex-1 appearance-none truncate bg-transparent pr-5 text-foreground outline-none"
        >
          {models.map((entry) => (
            <option key={entry.ref} value={entry.ref}>
              {entry.name}
            </option>
          ))}
        </select>
        <span className="pointer-events-none absolute right-2 flex items-center text-muted-foreground" aria-hidden="true">
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </label>
      <CanvasGenerateOptions
        model={model}
        chips={chips}
        savedParams={saved.params}
        onChangeChip={onChangeChip}
        nativeEnums
      />
      {isDefault ? (
        <p className="flex h-7 items-center gap-1.5 px-1 type-hint normal-case tracking-normal text-muted-foreground">
          <Icon icon={CheckGlyph} size="xsm" color="inherit" />
          Default model for this video
        </p>
      ) : (
        <button
          type="button"
          aria-busy={saveState === 'saving'}
          onClick={() => void save()}
          disabled={saveState === 'saving'}
          className="h-7 rounded-sm px-2 type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        >
          {saveState === 'saving' ? 'Saving default…' : 'Use as default model'}
        </button>
      )}
      {saveState === 'failed' && (
        <ErrorNotice title="Couldn't save the default. Try again." onDismiss={() => setSaveState('idle')} />
      )}
    </div>
  );
}
