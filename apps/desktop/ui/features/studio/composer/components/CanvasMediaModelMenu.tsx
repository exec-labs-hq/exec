import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph } from '../../../../components/icons/index.js';
import type { StudioAudioRequest } from '../../../../platform/tauri/studio/generation.js';
import type {
  AudioGenerationKind,
  StudioMediaCatalog,
  StudioMediaModel,
} from '../../../../platform/tauri/studio/media-models.js';
import {
  resolveEffectiveParams,
  type ChipSetting,
  type MediaSettings,
  type PersonChipMap,
} from '../model/media-settings.js';
import { paramsForModel } from '../model/image-settings.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import { CanvasAudioPromptPanel } from './CanvasAudioPromptPanel.js';
import { CanvasGenerateOptions } from './CanvasGenerateOptions.js';
import { CanvasImageModelMenu } from './CanvasImageModelMenu.js';

const AUDIO_KINDS: readonly { kind: AudioGenerationKind; label: string; experimental?: boolean }[] = [
  { kind: 'music', label: 'Music' },
  { kind: 'voice', label: 'Voice' },
  { kind: 'sfx', label: 'SFX', experimental: true },
];

export interface CanvasMediaModelMenuProps {
  initialTab?: 'image' | 'audio';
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
  const [tab, setTab] = useState<'image' | 'audio'>(props.initialTab ?? 'image');
  const [audioKind, setAudioKind] = useState<AudioGenerationKind>('music');
  const [saveFailed, setSaveFailed] = useState(false);

  const catalog = props.audioCatalogs[audioKind] ?? null;
  const selectedRef =
    props.selectedAudioModels[audioKind] ??
    props.savedAudio[audioKind].model ??
    catalog?.defaultRef ??
    null;
  const activeModel = catalog?.models.find((m) => m.ref === selectedRef) ?? catalog?.models[0] ?? null;
  const isDefault =
    activeModel !== null && props.savedAudio[audioKind].model === activeModel.ref;

  const submitAudio = async (input: string): Promise<boolean> => {
    if (!activeModel) return false;
    const { params } = resolveEffectiveParams({
      model: activeModel,
      personChips: props.audioChips[audioKind],
      savedParams: props.savedAudio[audioKind].params,
      actor: 'person',
    });
    const req: StudioAudioRequest =
      audioKind === 'voice'
        ? { kind: 'voice', text: input, model: activeModel.ref, params }
        : { kind: audioKind, prompt: input, model: activeModel.ref, params };
    const ok = await props.onGenerateAudio(req);
    if (ok) props.onClose();
    return ok;
  };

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
        <div className="flex flex-col">
          <div role="tablist" aria-label="Audio kind" className="flex gap-1 border-b border-border px-2 py-1.5">
            {AUDIO_KINDS.map((item) => (
              <button
                key={item.kind}
                type="button"
                role="tab"
                aria-selected={audioKind === item.kind}
                onClick={() => setAudioKind(item.kind)}
                className={
                  'flex items-center gap-1 rounded-sm px-2 py-0.5 type-caption transition-colors duration-(--duration-fast) ' +
                  (audioKind === item.kind
                    ? 'bg-muted font-medium text-foreground'
                    : 'text-muted-foreground interactive-surface')
                }
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>

          {(audioKind === 'sfx' || activeModel?.experimental) && (
            <div className="flex items-center justify-between bg-muted/50 px-2.5 py-1 type-caption text-muted-foreground">
              <span>Experimental audio model</span>
            </div>
          )}

          <div className="max-h-40 overflow-y-auto p-1" role="listbox" aria-label={`${audioKind} models`}>
            {!catalog ? (
              <p className="px-2 py-2 type-caption text-muted-foreground">Loading audio models...</p>
            ) : catalog.models.length === 0 ? (
              <p className="px-2 py-2 type-caption text-muted-foreground">No models available</p>
            ) : (
              catalog.models.map((model) => (
                <button
                  key={model.ref}
                  type="button"
                  role="option"
                  aria-selected={activeModel?.ref === model.ref}
                  onClick={() => props.onPickAudioModel(audioKind, model.ref)}
                  className={
                    'flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left type-caption transition-colors duration-(--duration-fast) ' +
                    (activeModel?.ref === model.ref
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-foreground interactive-surface')
                  }
                >
                  <span className="truncate">{model.name}</span>
                  {model.experimental && (
                    <span className="shrink-0 rounded-sm border border-border px-1 text-muted-foreground">
                      Experimental
                    </span>
                  )}
                </button>
              ))
            )}
          </div>

          <CanvasGenerateOptions
            model={activeModel}
            chips={props.audioChips[audioKind]}
            savedParams={props.savedAudio[audioKind].params}
            onChangeChip={(key, val) => props.onChangeAudioChip(audioKind, key, val)}
          />

          <CanvasAudioPromptPanel
            kind={audioKind}
            disabled={!activeModel}
            onSubmit={submitAudio}
          />

          {activeModel && (
            <div className="border-t border-border p-1">
              <button
                type="button"
                role="checkbox"
                aria-checked={isDefault}
                disabled={isDefault}
                onClick={() =>
                  void props
                    .onSetAudioDefault(audioKind, activeModel)
                    .then((ok) => setSaveFailed(!ok))
                }
                className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface disabled:text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-sm border border-border-strong"
                >
                  {isDefault && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                </span>
                Use as default for this canvas
              </button>
              {saveFailed && (
                <p role="alert" className="px-2 pb-1 type-caption text-destructive">
                  Couldn&apos;t save the default. Try again.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
