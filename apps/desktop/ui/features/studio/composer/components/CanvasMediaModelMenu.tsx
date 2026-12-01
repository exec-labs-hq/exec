import { useEffect, useState, type KeyboardEvent } from 'react';
import type { StudioAudioRequest } from '../../../../platform/tauri/studio/generation.js';
import type {
  AudioGenerationKind,
  StudioMediaCatalog,
  StudioMediaModel,
} from '../../../../platform/tauri/studio/media-models.js';
import { useFloatingPosition } from '../../../conversations/composer/components/useFloatingPosition.js';
import type { TimelineAudioTarget } from '../model/audio-target.js';
import { paramsForModel } from '../model/image-settings.js';
import type { ChipSetting, MediaSettings, PersonChipMap } from '../model/media-settings.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import { CanvasAudioModelTab } from './CanvasAudioModelTab.js';
import { CanvasGenerateOptions } from './CanvasGenerateOptions.js';
import { CanvasImageModelMenu } from './CanvasImageModelMenu.js';

export interface CanvasMediaModelMenuProps {
  audioTarget?: TimelineAudioTarget | null | undefined;
  onClearAudioTarget?: (() => void) | undefined;
  imageState: ImageModelState | null;
  imageChips?: PersonChipMap;
  onChangeImageChip?: (key: string, value: ChipSetting) => void;
  audioCatalogs: Partial<Record<AudioGenerationKind, StudioMediaCatalog | null>>;
  audioCatalogRetries?: Partial<Record<AudioGenerationKind, () => void>> | undefined;
  audioCatalogUnconfigured?: Partial<Record<AudioGenerationKind, boolean>> | undefined;
  selectedAudioModels: Record<AudioGenerationKind, string | null>;
  audioChips: Record<AudioGenerationKind, PersonChipMap>;
  savedAudio: Record<AudioGenerationKind, MediaSettings>;
  onPickAudioModel: (kind: AudioGenerationKind, ref: string) => void;
  onChangeAudioChip: (kind: AudioGenerationKind, key: string, value: ChipSetting) => void;
  onSetAudioDefault: (kind: AudioGenerationKind, model: StudioMediaModel) => Promise<boolean>;
  onGenerateAudio: (request: StudioAudioRequest) => Promise<boolean>;
  onClose: () => void;
}

/** Hosts the design image picker or the video timeline audio controls. */
export function CanvasMediaModelMenu(props: CanvasMediaModelMenuProps): React.JSX.Element {
  const { imageState, audioTarget } = props;
  const [audioKind, setAudioKind] = useState<AudioGenerationKind>(
    props.audioTarget?.kind ?? 'music',
  );
  const { floatingRef, placement, alignRight, maxHeight } = useFloatingPosition({
    preferredPlacement: 'top',
    maxAllowedHeight: 440,
    menuWidth: 320,
  });

  useEffect(() => {
    if (audioTarget) setAudioKind(audioTarget.kind);
  }, [audioTarget]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    }
  };

  const positionClass = placement === 'bottom' ? 'top-[calc(100%+6px)]' : 'bottom-[calc(100%+6px)]';
  const alignClass = alignRight ? 'right-0' : 'left-0';

  return (
    <div
      ref={floatingRef}
      role="dialog"
      tabIndex={-1}
      aria-label={imageState ? 'Generate image' : 'Generate audio'}
      onKeyDown={onKeyDown}
      style={!imageState && maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className={
        `absolute ${positionClass} ${alignClass} z-40 rounded-card border border-border-strong bg-floating-panel shadow-floating outline-none ` +
        (imageState
          ? 'flex w-80 flex-col'
          : 'quiet-scrollbar max-h-[65dvh] w-80 max-w-[calc(100vw-3rem)] overflow-y-auto')
      }
    >
      {imageState ? (
        <div className="relative">
          <CanvasImageModelMenu
            embedded
            state={imageState}
            onClose={props.onClose}
            onPick={(ref) => {
              imageState.choose(ref);
              props.onClose();
            }}
            onSetDefault={(picked) =>
              imageState.persist(
                picked.ref,
                paramsForModel(imageState.saved.params, picked),
              )
            }
          />
          {props.onChangeImageChip && (
            <div className="border-t border-border">
              <CanvasGenerateOptions
                model={
                  (imageState.catalog.catalog?.models.find(
                    (m) => m.ref === imageState.choice.ref,
                  ) as StudioMediaModel | undefined) ?? null
                }
                chips={props.imageChips ?? {}}
                savedParams={{ ...imageState.saved.params }}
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
          audioCatalogRetries={props.audioCatalogRetries}
          audioCatalogUnconfigured={props.audioCatalogUnconfigured}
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
