import { useEffect, useState } from 'react';
import type { StudioAudioRequest } from '../../../../platform/tauri/studio/generation.js';
import type {
  AudioGenerationKind,
  StudioMediaCatalog,
  StudioMediaModel,
} from '../../../../platform/tauri/studio/media-models.js';
import type { TimelineAudioTarget } from '../model/audio-target.js';
import { paramsForModel } from '../model/image-settings.js';
import type { ChipSetting, MediaSettings, PersonChipMap } from '../model/media-settings.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import { CanvasAudioModelTab } from './CanvasAudioModelTab.js';
import { CanvasGenerateOptions } from './CanvasGenerateOptions.js';
import { CanvasImageModelMenu } from './CanvasImageModelMenu.js';

export interface CanvasMediaModelMenuProps {
  initialTab?: 'image' | 'audio' | undefined;
  audioTarget?: TimelineAudioTarget | null | undefined;
  onClearAudioTarget?: (() => void) | undefined;
  imageState: ImageModelState | null;
  imageChips?: PersonChipMap;
  onChangeImageChip?: (key: string, value: ChipSetting) => void;
  audioCatalogs: Partial<Record<AudioGenerationKind, StudioMediaCatalog | null>>;
  selectedAudioModels: Record<AudioGenerationKind, string | null>;
  audioChips: Record<AudioGenerationKind, PersonChipMap>;
  savedAudio: Record<AudioGenerationKind, MediaSettings>;
  onPickAudioModel: (kind: AudioGenerationKind, ref: string) => void;
  onChangeAudioChip: (kind: AudioGenerationKind, key: string, value: ChipSetting) => void;
  onSetAudioDefault: (kind: AudioGenerationKind, model: StudioMediaModel) => Promise<boolean>;
  onGenerateAudio: (request: StudioAudioRequest) => Promise<boolean>;
  onClose: () => void;
}

/**
 * Unified media generation menu: Image model picker + options on the Image tab,
 * and Music / Voice / experimental SFX generation on the Audio tab.
 */
export function CanvasMediaModelMenu(props: CanvasMediaModelMenuProps): React.JSX.Element {
  const [tab, setTab] = useState<'image' | 'audio'>(
    props.audioTarget ? 'audio' : (props.initialTab ?? 'image'),
  );
  const [audioKind, setAudioKind] = useState<AudioGenerationKind>(
    props.audioTarget?.kind ?? 'music',
  );

  useEffect(() => {
    if (!props.audioTarget) return;
    setTab('audio');
    setAudioKind(props.audioTarget.kind);
  }, [props.audioTarget]);

  return (
    <div
      role="dialog"
      aria-label="Generate media"
      className="absolute bottom-full left-0 z-40 mb-1.5 flex w-80 flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating"
    >
      <div role="tablist" aria-label="Media type" className="flex border-b border-border p-1">
        {(['image', 'audio'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={tab === mode}
            onClick={() => setTab(mode)}
            className={
              'flex-1 rounded-sm py-1 type-caption font-medium transition-colors duration-(--duration-fast) ' +
              (tab === mode ? 'bg-muted text-foreground' : 'text-muted-foreground interactive-surface')
            }
          >
            {mode === 'image' ? 'Image' : 'Audio'}
          </button>
        ))}
      </div>

      {tab === 'image' && props.imageState ? (
        <div className="relative">
          <CanvasImageModelMenu
            embedded
            state={props.imageState}
            onClose={props.onClose}
            onPick={(ref) => {
              props.imageState!.choose(ref);
              props.onClose();
            }}
            onSetDefault={(picked) =>
              props.imageState!.persist(
                picked.ref,
                paramsForModel(props.imageState!.saved.params, picked),
              )
            }
          />
          {props.onChangeImageChip && (
            <div className="border-t border-border">
              <CanvasGenerateOptions
                model={
                  (props.imageState.catalog.catalog?.models.find(
                    (m) => m.ref === props.imageState!.choice.ref,
                  ) as StudioMediaModel | undefined) ?? null
                }
                chips={props.imageChips ?? {}}
                savedParams={{ ...props.imageState.saved.params }}
                onChangeChip={props.onChangeImageChip}
              />
            </div>
          )}
        </div>
      ) : (
        <CanvasAudioModelTab
          audioKind={audioKind}
          onAudioKindChange={setAudioKind}
          audioTarget={props.audioTarget}
          onClearAudioTarget={props.onClearAudioTarget}
          audioCatalogs={props.audioCatalogs}
          selectedAudioModels={props.selectedAudioModels}
          audioChips={props.audioChips}
          savedAudio={props.savedAudio}
          onPickAudioModel={props.onPickAudioModel}
          onChangeAudioChip={props.onChangeAudioChip}
          onSetAudioDefault={props.onSetAudioDefault}
          onGenerateAudio={props.onGenerateAudio}
          onClose={props.onClose}
        />
      )}
    </div>
  );
}
