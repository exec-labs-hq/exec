/**
 * The plan-specific behavior inside the shared workspace prompt contract.
 * Comments and agent turns remain distinct durability paths, while the input,
 * expansion, coding-agent picker, model picker, and controls stay identical.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../../../shared/LoadingIndicator.js';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../packages/core/src/harness-host/protocol.js';
import {
  BrainstormModeGlyph,
  CommentModeGlyph,
  SendGlyph,
  StopGlyph,
  XGlyph,
} from '../../../shared/icons.js';
import { HarnessModelPicker, type HarnessModelPickerKind } from '../../HarnessModelPicker.js';
import { PromptAttachmentChips } from '../../PromptAttachmentChips.js';
import { useExpandableComposer } from '../../useExpandableComposer.js';
import type { BrainstormRecovery } from './usePlanBrainstorm.js';
import {
  extractPathsFromDataTransfer,
  extractPathsFromText,
  mergeAttachments,
  removeAttachment,
  useTauriFileDrop,
  type PromptAttachment,
} from '../../prompt-attachments.js';

export type ComposerMode = 'comment' | 'brainstorm';

function RecoveryBar({ recovery }: { recovery: BrainstormRecovery }): React.JSX.Element {
  return (
    <div
      role="alert"
      className="mx-auto mb-1.5 flex max-w-[680px] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-sm border border-border bg-muted/40 px-2.5 py-2"
    >
      <p className="min-w-0 flex-1 type-caption text-foreground">{recovery.message}</p>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={recovery.onRetry}
          className="rounded-sm border border-border px-2 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
        >
          {recovery.retryLabel}
        </button>
        {recovery.onKeepAgentText && (
          <button
            type="button"
            onClick={recovery.onKeepAgentText}
            className="rounded-sm px-2 py-0.5 type-micro text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          >
            Keep the agent's version
          </button>
        )}
      </div>
    </div>
  );
}

const MODES: Array<{
  mode: ComposerMode;
  label: string;
  accessibleLabel: string;
  glyph: typeof CommentModeGlyph;
}> = [
  { mode: 'comment', label: 'Comment', accessibleLabel: 'Add a comment', glyph: CommentModeGlyph },
  { mode: 'brainstorm', label: 'Plan with AI', accessibleLabel: 'Plan with AI', glyph: BrainstormModeGlyph },
];

const PLACEHOLDER: Record<ComposerMode, string> = {
  comment: 'Comment on this plan...',
  brainstorm: 'Ask an agent about this plan...',
};

export function PlanComposer({
  mode,
  onModeChange,
  value,
  onValueChange,
  anchor,
  onClearAnchor,
  agents,
  agentSelectionAvailable,
  agentSelectionPreparing,
  agentSelectionError,
  onRetryAgentSelection,
  selectedAgent,
  onAgentChange,
  models,
  modelsLoading,
  modelsLoadFailed,
  onRetryModels,
  selectedModel,
  onModelChange,
  isAgentWorking,
  recovery,
  notice,
  canSubmit,
  submitTooltip,
  onSubmit,
  onStop,
  onOpenAgentSettings,
  attachments = [],
  onAddAttachments,
  onRemoveAttachment,
  dragOver: externalDragOver,
  onDragOverChange,
}: {
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  value: string;
  onValueChange: (next: string) => void;
  anchor: { section: string; text: string } | null;
  onClearAnchor: () => void;
  agents: HarnessInventoryItem[];
  agentSelectionAvailable: boolean;
  agentSelectionPreparing: boolean;
  agentSelectionError: string | null;
  onRetryAgentSelection: () => void;
  selectedAgent: string;
  onAgentChange: (harnessId: string) => void;
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed: boolean;
  onRetryModels: () => void;
  selectedModel: string;
  onModelChange: (modelId: string) => void;
  isAgentWorking: boolean;
  recovery: BrainstormRecovery | null;
  notice: string | null;
  canSubmit: boolean;
  submitTooltip?: string;
  onSubmit: () => void;
  onStop: () => void;
  onOpenAgentSettings: () => void;
  attachments?: PromptAttachment[];
  onAddAttachments?: (paths: string[]) => void;
  onRemoveAttachment?: (id: string) => void;
  dragOver?: boolean;
  onDragOverChange?: (over: boolean) => void;
}): React.JSX.Element {
  const [picker, setPicker] = useState<HarnessModelPickerKind | null>(null);
  const selectorRef = useRef<HTMLDivElement>(null);
  const modeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const {
    composerRef,
    textareaRef,
    controlsExpanded,
    expand,
    onBlur,
  } = useExpandableComposer({ value, forceExpanded: isAgentWorking || !!recovery });

  const [internalDragOver, setInternalDragOver] = useState(false);
  const isDragOver = externalDragOver ?? internalDragOver;
  const setDragOver = onDragOverChange ?? setInternalDragOver;

  const handleAddAttachments = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    if (onAddAttachments) {
      onAddAttachments(paths);
    }
    expand();
  }, [expand, onAddAttachments]);

  useTauriFileDrop(handleAddAttachments, setDragOver, composerRef as React.RefObject<HTMLElement | null>);

  const handleDragOver = useCallback((event: React.DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  }, [setDragOver]);

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false);
  }, [setDragOver]);

  const handleDrop = useCallback((event: React.DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDragOver(false);
    const paths = extractPathsFromDataTransfer(event.dataTransfer);
    if (paths.length > 0) {
      handleAddAttachments(paths);
      return;
    }
    const plain = event.dataTransfer.getData('text/plain');
    if (plain && plain.trim() && plain.trim().includes('/') && !plain.includes('\n')) {
      const candidate = plain.trim().replace(/^['"]|['"]$/g, '');
      if (candidate.includes('/')) handleAddAttachments([candidate]);
    }
  }, [handleAddAttachments, setDragOver]);

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const plain = event.clipboardData?.getData('text/plain') ?? '';
    if (!plain) return;
    const trimmed = plain.trim();
    const looksLikeSinglePath = (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('file://'))
      && trimmed.includes('/')
      && !trimmed.includes('\n')
      && trimmed.length > 2
      && trimmed.length < 4096;
    if (!looksLikeSinglePath) return;
    const { paths } = extractPathsFromText(trimmed);
    const effective = paths.length > 0 ? paths : [trimmed.replace(/^['"]|['"]$/g, '').trim()];
    const valid = effective.filter((c) => c.includes('/'));
    if (valid.length === 0) return;
    event.preventDefault();
    handleAddAttachments(valid);
  }, [handleAddAttachments]);

  const handleValueChange = useCallback((next: string) => {
    const { paths, remaining } = extractPathsFromText(next);
    if (paths.length > 0) {
      handleAddAttachments(paths);
      onValueChange(remaining);
      return;
    }
    onValueChange(next);
  }, [handleAddAttachments, onValueChange]);

  useEffect(() => {
    if (!picker) return;
    const closeWhenOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !selectorRef.current?.contains(event.target)) setPicker(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPicker(null);
    };
    document.addEventListener('pointerdown', closeWhenOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeWhenOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [picker]);

  const canChangeMode = !recovery;
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === '/') {
      event.preventDefault();
      if (canChangeMode) onModeChange(mode === 'comment' ? 'brainstorm' : 'comment');
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSubmit) onSubmit();
    }
  };

  return (
    <div className="w-full">
      {recovery && <RecoveryBar recovery={recovery} />}
      <form
        ref={composerRef}
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) onSubmit();
        }}
        onFocusCapture={expand}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onBlur={onBlur}
        className={
          'relative flex w-full min-w-0 flex-col overflow-visible rounded-t-dock border border-b-0 border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl ' +
          'transition-[border-color,padding] duration-(--duration-medium) ease-emphasized focus-within:border-border-strong ' +
          (controlsExpanded ? '' : 'pb-4 ') +
          (isDragOver ? 'ring-1 ring-primary/20 border-primary ' : '')
        }
        aria-label="Plan composer"
      >
        <div ref={selectorRef} className="flex h-9 shrink-0 items-center gap-2 px-3">
          <div
            role="radiogroup"
            aria-label="Plan action"
            className="relative grid h-7 w-[60px] shrink-0 grid-cols-2 items-center rounded-pill border border-border bg-muted/40 p-0.5"
          >
            <span
              aria-hidden="true"
              className={
                'pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-pill transition-[transform,background-color] duration-(--duration-segment) ease-emphasized ' +
                (mode === 'brainstorm' ? 'translate-x-full' : '') + ' ' +
                // Comment is the neutral half, but the thumb sits on a card-
                // coloured composer, so a card-coloured thumb disappeared. It
                // takes the same weight as the agent tint, in neutral.
                (mode === 'brainstorm' ? 'bg-primary/15' : 'bg-accent')
              }
            />
            {MODES.map((entry, index) => (
              <Tooltip key={entry.mode} content={entry.label} hasHoverIndication={false}>
                <button
                  ref={(element) => {
                    modeRefs.current[index] = element;
                  }}
                  type="button"
                  role="radio"
                  aria-label={entry.accessibleLabel}
                  aria-checked={mode === entry.mode}
                  disabled={!canChangeMode}
                  tabIndex={mode === entry.mode ? 0 : -1}
                  onClick={() => onModeChange(entry.mode)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    event.preventDefault();
                    const step = event.key === 'ArrowLeft' ? MODES.length - 1 : 1;
                    const nextIndex = (index + step) % MODES.length;
                    onModeChange(MODES[nextIndex]!.mode);
                    modeRefs.current[nextIndex]?.focus();
                  }}
                  className={
                    'relative z-10 flex h-6 w-full items-center justify-center rounded-pill ' +
                    'transition-colors duration-(--duration-segment) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40 ' +
                    (mode === entry.mode
                      ? (mode === 'brainstorm' && entry.mode === 'brainstorm' ? 'text-agent' : 'text-foreground')
                      : 'text-muted-foreground hover:text-foreground')
                  }
                >
                  <Icon icon={entry.glyph} size="xsm" color="inherit" />
                </button>
              </Tooltip>
            ))}
          </div>

          {mode === 'brainstorm' && !isAgentWorking && agentSelectionAvailable && (
            <HarnessModelPicker
              inventory={agents}
              harnessId={selectedAgent || null}
              modelId={selectedModel || null}
              models={models}
              modelsLoading={modelsLoading}
              modelsLoadFailed={modelsLoadFailed}
              picker={picker}
              onPickerChange={setPicker}
              onHarnessChange={onAgentChange}
              onModelChange={onModelChange}
              onRetryModels={onRetryModels}
              onOpenAgentSettings={onOpenAgentSettings}
            />
          )}
          {mode === 'brainstorm' && !isAgentWorking && !agentSelectionAvailable && !agentSelectionError && (
            <LoadingIndicator
              label="Preparing plan AI"
              className="min-w-0 px-1 type-caption text-muted-foreground"
              labelClassName="truncate"
            />
          )}
          {mode === 'brainstorm' && !isAgentWorking && !agentSelectionAvailable && agentSelectionError && (
            <div className="flex min-w-0 items-center gap-1.5 px-1">
              <span role="alert" className="truncate type-caption text-muted-foreground" title={agentSelectionError}>
                {agentSelectionError}
              </span>
              <button
                type="button"
                onClick={onRetryAgentSelection}
                className="shrink-0 rounded-compact-control px-1.5 py-0.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
              >
                Try again
              </button>
            </div>
          )}
          {mode === 'brainstorm' && isAgentWorking && !recovery && (
            <LoadingIndicator
              label={`${agents.find((item) => item.harnessId === selectedAgent)?.displayName ?? 'The agent'} is thinking`}
              className="min-w-0 flex-1 px-1 type-caption text-muted-foreground"
              labelClassName="truncate"
            />
          )}
          {notice && !recovery && (
            <p className="ml-auto min-w-0 truncate pl-2 type-micro text-muted-foreground">{notice}</p>
          )}
        </div>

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
            <p className="rounded-sm bg-card px-2.5 py-1 text-[12px] font-medium text-foreground shadow-sm">Drop file to attach as path</p>
          </div>
        )}

        <PromptAttachmentChips
          attachments={attachments ?? []}
          onRemove={(id) => onRemoveAttachment?.(id)}
          className="px-3"
        />

        <textarea
          ref={textareaRef}
          rows={1}
          // No maxLength: a review comment is worth as many words as the
          // reviewer needs, and the domain imposes no length either. The one
          // remaining bound is the API's 2 MiB request ceiling, which answers
          // with its own message rather than a silently truncated field.
          value={value}
          aria-label={mode === 'comment' ? 'Plan comment' : 'Agent prompt'}
          placeholder={PLACEHOLDER[mode]}
          onChange={(event) => handleValueChange(event.currentTarget.value)}
          onPaste={handlePaste}
          onKeyDown={onKeyDown}
          className={
            'block w-full resize-none bg-transparent pt-3.5 type-prompt text-foreground outline-none ' +
            'placeholder:text-muted-foreground/70 transition-[height] duration-(--duration-medium) ease-emphasized ' +
            (controlsExpanded ? 'pl-4 pr-12' : 'px-4')
          }
        />

        <div className={'absolute bottom-3 right-4 z-10 grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' + (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
          <div className="min-h-0 overflow-hidden">
            {isAgentWorking && !recovery ? (
              <Tooltip content="Stop and restore the plan" hasHoverIndication={false}>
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
      </form>
    </div>
  );
}
