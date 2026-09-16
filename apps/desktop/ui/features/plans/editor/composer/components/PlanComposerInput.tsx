import type { ClipboardEventHandler, KeyboardEventHandler, RefObject } from 'react';

import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { PromptAttachmentChips } from '../../../../conversations/composer/attachments/public.js';
import { SendGlyph, StopGlyph, XGlyph } from '../../../../../components/icons/index.js';

import type { ComposerMode, PlanComposerProps } from '../model/contracts.js';
import { PLACEHOLDER } from '../model/presentation.js';

interface PlanComposerInputProps extends Pick<
  PlanComposerProps,
  | 'anchor'
  | 'attachments'
  | 'canSubmit'
  | 'isAgentWorking'
  | 'mode'
  | 'onClearAnchor'
  | 'onRemoveAttachment'
  | 'onStop'
  | 'recovery'
  | 'submitTooltip'
  | 'terminalAgent'
  | 'value'
> {
  controlsExpanded: boolean;
  isDragOver: boolean;
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
  onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
  onValueChange: (next: string) => void;
  recoveryActive: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

/** View-only anchor, attachment, prompt, and send controls for the plan composer. */
export function PlanComposerInput({
  anchor,
  attachments = [],
  canSubmit,
  controlsExpanded,
  isAgentWorking,
  isDragOver,
  mode,
  onClearAnchor,
  onKeyDown,
  onPaste,
  onRemoveAttachment,
  onStop,
  onValueChange,
  recoveryActive,
  submitTooltip,
  textareaRef,
  terminalAgent,
  value,
}: PlanComposerInputProps): React.JSX.Element {
  return (
    <>
      {anchor && (
        <div className="flex items-start gap-2 px-3 py-2">
          <span aria-hidden="true" className="mt-0.5 h-4 w-0.5 shrink-0 rounded-sm bg-border-strong" />
          <div className="min-w-0 flex-1">
            <p className="truncate type-micro text-muted-foreground">“{anchor.text}”</p>
            <p className="type-micro text-muted-foreground">
              {mode === 'comment' ? 'Commenting on' : 'Adding under'} {anchor.section || 'the plan'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Clear the selected text"
            onClick={onClearAnchor}
            className="grid h-5 w-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        </div>
      )}

      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] border border-dashed border-primary/40 bg-primary/[0.04] backdrop-blur-[1px]">
          <p className="rounded-sm border border-border bg-card px-2.5 py-1 text-[12px] font-medium text-foreground">Drop file to attach as path</p>
        </div>
      )}

      <PromptAttachmentChips
        attachments={attachments}
        onRemove={(id) => onRemoveAttachment?.(id)}
        className="px-3"
      />

      <textarea
        ref={textareaRef}
        rows={1}
        value={value}
        aria-label={mode === 'comment' ? 'Plan comment' : 'Agent prompt'}
        placeholder={mode === 'brainstorm' && terminalAgent
          ? `Message ${terminalAgent.name}`
          : PLACEHOLDER[mode]}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        className={
          'block w-full resize-none bg-transparent pt-3.5 type-prompt text-foreground outline-none ' +
          'placeholder:text-muted-foreground/70 transition-[height] duration-(--duration-medium) ease-emphasized ' +
          (controlsExpanded ? 'pl-4 pr-12' : 'px-4')
        }
      />

      <div className={'absolute bottom-3 right-4 z-10 grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' + (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
        <div className="min-h-0 overflow-hidden">
          {isAgentWorking && !recoveryActive ? (
            <Tooltip content="Stop and restore" hasHoverIndication={false}>
              <button
                type="button"
                aria-label="Stop the agent"
                onClick={onStop}
                className="flex h-8 items-center justify-center rounded-sm bg-muted px-2 type-button text-foreground transition-[opacity,transform] duration-(--duration-fast) hover:bg-accent active:scale-95"
              >
                <Icon icon={StopGlyph} size="sm" color="inherit" />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content={submitTooltip ?? 'Send'} hasHoverIndication={false}>
              <button
                type="submit"
                aria-label={mode === 'comment' ? 'Post comment' : 'Send to the agent'}
                disabled={!canSubmit}
                className="flex h-8 w-8 items-center justify-center rounded-sm bg-agent text-foreground shadow-control transition-[opacity,transform] duration-(--duration-fast) enabled:hover:brightness-110 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground"
              >
                <Icon icon={SendGlyph} size="sm" color="inherit" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
    </>
  );
}
