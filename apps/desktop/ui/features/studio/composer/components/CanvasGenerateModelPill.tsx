import { useEffect, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ModelMakerIcon } from '../../../../components/brand/ModelMakerIcon.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { ComposerAccessoryContext } from '../../../conversations/composer/context/public.js';
import { paramsForModel } from '../model/image-settings.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import type { MediaComposerState } from '../runtime/useMediaModelChoice.js';
import { CanvasImageModelMenu } from './CanvasImageModelMenu.js';
import { CanvasMediaModelMenu } from './CanvasMediaModelMenu.js';

/** The generate model pill, offering Image models and Audio generation (Music, Voice, SFX). */
export function CanvasGenerateModelPill({
  context,
  state,
  mediaState,
}: {
  context: ComposerAccessoryContext;
  state: ImageModelState;
  mediaState?: MediaComposerState;
}): React.JSX.Element {
  const trigger = useRef<HTMLButtonElement>(null);
  const lastOpenedSeqRef = useRef(0);
  const { catalog, choice } = state;
  const model = catalog.catalog?.models.find((item) => item.ref === choice.ref) ?? null;
  const name = model?.name ?? (catalog.status === 'loading' ? 'Loading models' : 'Generate model');

  const audioTarget = mediaState?.audioTarget ?? null;
  useEffect(() => {
    if (!audioTarget || audioTarget.seq <= lastOpenedSeqRef.current) return;
    lastOpenedSeqRef.current = audioTarget.seq;
    mediaState?.enableAudioCatalogs();
    context.onOpenChange(true);
  }, [audioTarget, context, mediaState]);

  const close = (): void => {
    context.onOpenChange(false);
    trigger.current?.focus();
  };
  const { compact } = context;
  const toggleOpen = (): void => {
    const next = !context.open;
    if (next) mediaState?.enableAudioCatalogs();
    context.onOpenChange(next);
  };
  const triggerButton = (
    <button
      ref={trigger}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={context.open}
      aria-label={`Generate model: ${name}`}
      onClick={toggleOpen}
      className={
        'flex h-6 w-full min-w-0 items-center gap-1 rounded-sm px-1.5 type-caption transition-colors duration-(--duration-fast) ' +
        (context.open ? 'bg-muted text-foreground' : 'text-foreground interactive-surface')
      }
    >
      <span className="text-foreground">
        <ModelMakerIcon maker={model?.maker ?? ''} />
      </span>
      {!compact && <span className="min-w-0 truncate font-medium">{name}</span>}
      <span className="shrink-0">
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </span>
    </button>
  );
  return (
    <div className={compact ? 'relative shrink-0' : 'relative min-w-24 max-w-40 shrink'}>
      {compact ? (
        <Tooltip content={`Generate model: ${name}`} hasHoverIndication={false} isEnabled={!context.open}>
          {triggerButton}
        </Tooltip>
      ) : (
        triggerButton
      )}
      {context.open &&
        (mediaState ? (
          <CanvasMediaModelMenu
            initialTab={audioTarget ? 'audio' : undefined}
            audioTarget={audioTarget}
            onClearAudioTarget={mediaState.clearAudioTarget}
            imageState={state}
            imageChips={mediaState.imageChips}
            onChangeImageChip={mediaState.setImageChip}
            audioCatalogs={mediaState.audioCatalogs}
            selectedAudioModels={mediaState.selectedAudioModels}
            audioChips={mediaState.audioChips}
            savedAudio={mediaState.savedAudio}
            onPickAudioModel={mediaState.pickAudioModel}
            onChangeAudioChip={mediaState.setAudioChip}
            onSetAudioDefault={mediaState.setAudioDefault}
            onGenerateAudio={mediaState.generateAudio}
            onClose={close}
          />
        ) : (
          <CanvasImageModelMenu
            state={state}
            onClose={close}
            onPick={(ref) => {
              state.choose(ref);
              close();
            }}
            onSetDefault={(picked) =>
              state.persist(picked.ref, paramsForModel(state.saved.params, picked))
            }
          />
        ))}
    </div>
  );
}
