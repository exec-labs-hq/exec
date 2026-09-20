import { useCallback, useState } from 'react';

import { useExpandableComposer } from '../../../conversations/composer/expandable/public.js';
import { useTauriFileDrop } from '../../../conversations/composer/attachments/public.js';

import { PlanComposerInput } from './components/PlanComposerInput.js';
import { PlanComposerRecovery } from './components/PlanComposerRecovery.js';
import { PlanComposerSelectorRow } from './components/PlanComposerSelectorRow.js';
import { usePlanComposerAttachments } from './hooks/usePlanComposerAttachments.js';
import { usePlanComposerPicker } from './hooks/usePlanComposerPicker.js';
import type { ComposerMode, PlanComposerProps } from './model/contracts.js';

export type { ComposerMode, PlanComposerProps } from './model/contracts.js';

/**
 * Plan-specific presentation for the shared workspace prompt contract.
 * Comments and agent turns remain distinct durability paths, while input,
 * expansion, model selection, attachments, and controls stay consistent.
 */
export function PlanComposer({
  attachments = [],
  dragOver: externalDragOver,
  isAgentWorking,
  mode,
  onAddAttachments,
  onDragOverChange,
  onModeChange,
  onSubmit,
  onValueChange,
  recovery,
  value,
  ...props
}: PlanComposerProps): React.JSX.Element {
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
  const attachmentInput = usePlanComposerAttachments({
    expand,
    onAddAttachments,
    onValueChange,
    setDragOver,
  });
  const { picker, selectorRef, setPicker } = usePlanComposerPicker();

  useTauriFileDrop(
    attachmentInput.handleAddAttachments,
    setDragOver,
    composerRef as React.RefObject<HTMLElement | null>,
  );

  const canChangeMode = !recovery;
  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === '/') {
      event.preventDefault();
      if (canChangeMode) onModeChange(mode === 'comment' ? 'brainstorm' : 'comment');
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (props.canSubmit) onSubmit();
    }
  }, [canChangeMode, mode, onModeChange, onSubmit, props.canSubmit]);

  return (
    <div className="w-full">
      {recovery && <PlanComposerRecovery recovery={recovery} />}
      <form
        ref={composerRef}
        onSubmit={(event) => {
          event.preventDefault();
          if (props.canSubmit) onSubmit();
        }}
        onFocusCapture={expand}
        onDragOver={attachmentInput.handleDragOver}
        onDragLeave={attachmentInput.handleDragLeave}
        onDrop={attachmentInput.handleDrop}
        onBlur={onBlur}
        className={
          'relative flex w-full min-w-0 flex-col overflow-visible rounded-t-dock border border-b-0 border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl ' +
          'transition-[border-color,padding] duration-(--duration-medium) ease-emphasized focus-within:border-border-strong ' +
          (controlsExpanded ? '' : 'pb-4 ') +
          (isDragOver ? 'ring-1 ring-primary/20 border-primary ' : '')
        }
        aria-label="Plan composer"
      >
        <PlanComposerSelectorRow
          {...props}
          canChangeMode={canChangeMode}
          isAgentWorking={isAgentWorking}
          mode={mode}
          onModeChange={onModeChange}
          picker={picker}
          onPickerChange={setPicker}
          recoveryActive={!!recovery}
          selectorRef={selectorRef}
        />
        <PlanComposerInput
          {...props}
          attachments={attachments}
          controlsExpanded={controlsExpanded}
          isAgentWorking={isAgentWorking}
          isDragOver={isDragOver}
          mode={mode}
          onKeyDown={onKeyDown}
          onPaste={attachmentInput.handlePaste}
          onValueChange={attachmentInput.handleValueChange}
          recovery={recovery}
          recoveryActive={!!recovery}
          textareaRef={textareaRef}
          value={value}
        />
      </form>
    </div>
  );
}
