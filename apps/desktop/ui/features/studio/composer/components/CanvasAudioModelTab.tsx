import { useId, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { TuneGlyph, XGlyph } from '../../../../components/icons/index.js';
import { openOssGeneralSettings } from '../../../../platform/oss/oss-providers.js';
import type { StudioAudioRequest } from '../../../../platform/tauri/studio/generation.js';
import type {
  AudioGenerationKind,
  StudioMediaCatalog,
  StudioMediaModel,
} from '../../../../platform/tauri/studio/media-models.js';
import type { TimelineAudioTarget } from '../model/audio-target.js';
import {
  resolveEffectiveParams,
  type ChipSetting,
  type MediaSettings,
  type PersonChipMap,
} from '../model/media-settings.js';
import { CanvasAudioPromptPanel } from './CanvasAudioPromptPanel.js';
import { CanvasAudioSettings } from './CanvasAudioSettings.js';

const AUDIO_KINDS: readonly { kind: AudioGenerationKind; label: string }[] = [
  { kind: 'music', label: 'Music' },
  { kind: 'voice', label: 'Voice' },
  { kind: 'sfx', label: 'SFX' },
];

const UNCONFIGURED_TITLES: Record<AudioGenerationKind, string> = {
  music: 'Music generation requires an OpenRouter key',
  voice: 'Voice generation requires an OpenRouter key',
  sfx: 'Sound effects require an OpenRouter key',
};

export interface CanvasAudioModelTabProps {
  audioKind: AudioGenerationKind;
  onAudioKindChange: (kind: AudioGenerationKind) => void;
  audioTarget?: TimelineAudioTarget | null | undefined;
  onClearAudioTarget?: (() => void) | undefined;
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

export function CanvasAudioModelTab(props: CanvasAudioModelTabProps): React.JSX.Element {
  const { audioKind, audioTarget } = props;
  const id = useId();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const catalog = props.audioCatalogs[audioKind] ?? null;
  const selectedRef =
    props.selectedAudioModels[audioKind] ??
    props.savedAudio[audioKind].model ??
    catalog?.defaultRef ??
    null;
  const activeModel = catalog?.models.find((m) => m.ref === selectedRef) ?? catalog?.models[0] ?? null;
  const retryCatalog = props.audioCatalogRetries?.[audioKind];
  const isUnconfigured = props.audioCatalogUnconfigured?.[audioKind] === true;
  const showSettings = settingsOpen && !!activeModel;

  const submitAudio = async (input: string): Promise<boolean> => {
    if (!activeModel) return false;
    const { params } = resolveEffectiveParams({
      model: activeModel,
      personChips: props.audioChips[audioKind],
      savedParams: props.savedAudio[audioKind].params,
      actor: 'person',
    });
    const place = audioTarget
      ? { ...(audioTarget.kind === audioKind && audioTarget.trackId ? { track: audioTarget.trackId } : {}), start: audioTarget.startFrame }
      : { start: 0 };
    const req: StudioAudioRequest =
      audioKind === 'voice'
        ? { kind: 'voice', text: input, model: activeModel.ref, params, place }
        : { kind: audioKind, prompt: input, model: activeModel.ref, params, place };
    const ok = await props.onGenerateAudio(req);
    if (ok) {
      props.onClearAudioTarget?.();
      props.onClose();
    }
    return ok;
  };

  return (
    <div>
      <div
        role="radiogroup"
        aria-label="Audio kind"
        className="mx-3 mt-3 grid grid-cols-3 gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5"
      >
        {AUDIO_KINDS.map(({ kind, label }) => (
          <label key={kind} className="min-w-0">
            <input
              type="radio"
              name={`${id}-kind`}
              value={kind}
              checked={audioKind === kind}
              onChange={() => props.onAudioKindChange(kind)}
              className="peer sr-only"
            />
            <span className="grid h-6 cursor-pointer place-items-center rounded-compact-control px-1 type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground peer-checked:border peer-checked:border-border-strong peer-checked:bg-card peer-checked:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              {label}
            </span>
          </label>
        ))}
      </div>

      {audioTarget && (
        <div
          data-testid="audio-timeline-target"
          className="mx-3 mt-2 flex h-6 items-center justify-between gap-1 type-hint normal-case tracking-normal tabular-nums text-muted-foreground"
        >
          <span className="min-w-0 truncate">
            {audioTarget.kind === audioKind && audioTarget.trackName ? audioTarget.trackName : 'Timeline'} at frame {audioTarget.startFrame}
          </span>
          {props.onClearAudioTarget && (
            <IconAction
              label="Clear timeline target"
              icon={XGlyph}
              size="compact"
              hasTooltip={false}
              onClick={props.onClearAudioTarget}
            />
          )}
        </div>
      )}

      <CanvasAudioPromptPanel
        key={audioTarget?.seq ?? 0}
        kind={audioKind}
        disabled={!activeModel}
        experimental={audioKind === 'sfx' || !!activeModel?.experimental}
        initialText={audioTarget?.kind === audioKind ? audioTarget.prompt : undefined}
        onSubmit={submitAudio}
        settingsControl={activeModel && (
          <button
            type="button"
            aria-label="Audio settings"
            aria-expanded={showSettings}
            aria-controls={`${id}-settings`}
            data-selected={showSettings || undefined}
            onClick={() => setSettingsOpen((value) => !value)}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2 type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={TuneGlyph} size="xsm" color="inherit" />
            Settings
          </button>
        )}
      />

      {!activeModel && (
        isUnconfigured ? (
          <div role="status" className="flex flex-col gap-2 border-t border-border px-3 pb-3 pt-2.5">
            <div className="space-y-0.5">
              <p className="type-caption font-medium text-foreground">
                {UNCONFIGURED_TITLES[audioKind]}
              </p>
              <p className="type-hint normal-case tracking-normal text-muted-foreground">
                Add your OpenRouter API key in General settings.
              </p>
            </div>
            <div>
              <button
                type="button"
                onClick={() => {
                  props.onClose();
                  openOssGeneralSettings();
                }}
                className="h-6 rounded-compact-control bg-primary px-2.5 type-caption font-medium text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Open Settings
              </button>
            </div>
          </div>
        ) : (
          <>
            {retryCatalog && (
              <ErrorNotice title="Couldn't load audio models" action={{ label: 'Try again', onClick: retryCatalog }} />
            )}
            <div className="flex items-center justify-between gap-2 px-3 pb-3 type-hint normal-case tracking-normal text-muted-foreground">
              {!retryCatalog && !catalog ? (
                <LoadingIndicator size="sm" label="Loading audio models…" />
              ) : (
                <span role="status">
                  {retryCatalog ? 'Audio models unavailable.' : 'No audio models available.'}
                </span>
              )}
              {retryCatalog && (
                <button
                  type="button"
                  onClick={retryCatalog}
                  className="h-6 shrink-0 rounded-compact-control px-2 type-caption font-medium text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Try again
                </button>
              )}
            </div>
          </>
        )
      )}
      <div id={`${id}-settings`} hidden={!showSettings} className="border-t border-border">
        {showSettings && catalog && (
          <CanvasAudioSettings
            key={audioKind}
            models={catalog.models}
            model={activeModel}
            chips={props.audioChips[audioKind]}
            saved={props.savedAudio[audioKind]}
            onPickModel={(ref) => props.onPickAudioModel(audioKind, ref)}
            onChangeChip={(key, value) => props.onChangeAudioChip(audioKind, key, value)}
            onSetDefault={(model) => props.onSetAudioDefault(audioKind, model)}
          />
        )}
      </div>
    </div>
  );
}
