/**
 * The prompt box aimed at a Markdown document.
 *
 * It takes the same docked slot as the workspace chat composer, and looks the
 * same on purpose: from a person's point of view there is one prompt at the
 * bottom of the window, and what it does depends on where it is aimed. Aimed
 * here, it edits the named document in place.
 *
 * Which document, and whether a document at all, is the workspace's answer and
 * arrives as `destination` - the same control the chat composer shows, so the
 * one prompt box has one way to be re-aimed.
 *
 * The state machine behind it lives in `useDocumentAgent`. This component owns
 * only what has to be React: the text, the agent choice, and which of Send,
 * Stop, or a recovery offer is the one thing to click right now.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';
import { errorMessage } from '../../shared/operations.js';
import { SendGlyph, StopGlyph, UndoGlyph } from '../../shared/icons.js';
import { HarnessModelPicker, type HarnessModelPickerKind } from '../HarnessModelPicker.js';
import { PromptDestinationPicker } from '../PromptDestinationPicker.js';
import {
  showsPromptDestinationPicker,
  type PromptDestinationOptions,
  type PromptTerminalTabOption,
} from '../prompt-destination.js';
import { useHarnessSelection } from '../harness-selection.js';
import { useExpandableComposer } from '../useExpandableComposer.js';
import type { DocumentAgentPhase, DocumentAgentRecovery } from './useDocumentAgent.js';

/**
 * How long the turn has been running, as `m:ss`.
 *
 * Shown from the first second rather than after a threshold: a clock that
 * appears only once things are slow is a clock that appears only when a person
 * is already worried.
 */
function useElapsed(startedAt: number | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  if (startedAt === null) return null;
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function MarkdownDocumentComposer({
  threadId,
  documentTitle,
  destination,
  phase,
  activity,
  startedAt,
  busyElsewhere,
  recovery,
  notice,
  canRevert,
  onSubmit,
  onStop,
  onOpenBusyDocument,
  onRevert,
  onDismissNotice,
  onOpenAgentSettings,
  onSubmitToTerminalTab,
}: {
  /** The worktree the turn runs in. Native resolves it; this only names it. */
  threadId: string;
  documentTitle: string;
  /** Where this prompt can be sent instead. Owned by the workspace. */
  destination?: PromptDestinationOptions;
  /** This document's own turn. Null when no agent is working on it. */
  phase: DocumentAgentPhase | null;
  /** The agent's latest step, in its own words. Null until it reports one. */
  activity: string | null;
  /** When the turn began, for the elapsed clock. Null when none is running. */
  startedAt: number | null;
  /** A turn is running in another document. Only one runs at a time. */
  busyElsewhere: boolean;
  recovery: DocumentAgentRecovery | null;
  notice: string | null;
  canRevert: boolean;
  onSubmit: (input: { instruction: string; harnessId: string; modelId: string; agentLabel: string }) => void;
  onStop: () => void;
  /** Bring the document that is holding the single turn back on screen. */
  onOpenBusyDocument: () => void;
  onRevert: () => void;
  onDismissNotice: () => void;
  onOpenAgentSettings: () => void;
  onSubmitToTerminalTab?: (terminal: PromptTerminalTabOption, text: string) => Promise<void>;
}): React.JSX.Element {
  const [text, setText] = useState('');
  const [picker, setPicker] = useState<HarnessModelPickerKind | 'destination' | null>(null);
  const [terminalSending, setTerminalSending] = useState(false);
  const [terminalSendError, setTerminalSendError] = useState<string | null>(null);
  // Narrowed rather than a boolean, so the picker cannot be rendered without
  // the destinations it exists to offer.
  const pickerDestination = showsPromptDestinationPicker(destination) ? destination : null;
  const terminalDestination = pickerDestination?.terminalTabs.find(
    (terminal) => terminal.tabId === pickerDestination.selectedTerminalTabId,
  ) ?? null;
  const selection = useHarnessSelection(threadId);
  const working = phase !== null;
  const { composerRef, textareaRef, controlsExpanded, expand, onBlur } = useExpandableComposer({
    value: text,
    forceExpanded: working,
  });

  const agentLabel = selection.items.find((item) => item.harnessId === selection.harnessId)?.displayName
    ?? 'The agent';
  // Stop is offered for exactly as long as it can do something: once a turn is
  // settling or blocked, the way out is the recovery offer, not a second stop.
  const canStop = phase === 'running' && terminalDestination === null;
  const elapsed = useElapsed(phase === 'running' ? startedAt : null);
  const canSubmit = !terminalSending && text.trim().length > 0 && (terminalDestination
    ? !!onSubmitToTerminalTab
    : !working && !busyElsewhere && selection.ready);
  const showNotice = !working && !busyElsewhere && !!notice;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!canSubmit) return;
    if (terminalDestination) {
      if (!onSubmitToTerminalTab) return;
      setTerminalSending(true);
      setTerminalSendError(null);
      void onSubmitToTerminalTab(terminalDestination, text.trim())
        .then(() => setText(''))
        .catch((reason) => setTerminalSendError(errorMessage(reason, `Couldn't send that message to ${terminalDestination.agentName}.`)))
        .finally(() => setTerminalSending(false));
      return;
    }
    onSubmit({
      instruction: text.trim(),
      harnessId: selection.harnessId,
      modelId: selection.modelId,
      agentLabel,
    });
    // Cleared on submit: the turn is now the record of what was asked, and the
    // document itself is where the answer lands.
    setText('');
  };

  return (
    <div className="w-full">
      {recovery && (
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
                Keep the agent&apos;s version
              </button>
            )}
          </div>
        </div>
      )}

      {terminalSendError && (
        <p className="mx-auto mb-1.5 max-w-[680px] type-caption text-danger" role="status">
          {terminalSendError}
        </p>
      )}

      <form
        ref={composerRef}
        onSubmit={submit}
        onFocusCapture={expand}
        onBlur={onBlur}
        aria-label={`Ask an agent to edit ${documentTitle}`}
        className={
          'relative flex w-full min-w-0 flex-col overflow-visible rounded-t-dock border border-b-0 border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl ' +
          'transition-[border-color,padding] duration-(--duration-medium) ease-emphasized focus-within:border-border-strong ' +
          (controlsExpanded ? '' : 'pb-4')
        }
      >
        <div className="flex h-9 shrink-0 items-center gap-2 px-3">
          {!working ? (
            <HarnessModelPicker
              inventory={selection.items}
              inventoryLoading={selection.status === 'loading'}
              harnessId={selection.harnessId || null}
              modelId={selection.modelId || null}
              models={selection.models}
              modelsLoading={selection.modelsLoading}
              modelsLoadFailed={selection.modelsLoadFailed}
              picker={picker === 'harness' || picker === 'model' ? picker : null}
              onPickerChange={setPicker}
              onHarnessChange={selection.chooseHarness}
              onModelChange={selection.chooseModel}
              onRetryModels={selection.retryModels}
              onOpenAgentSettings={onOpenAgentSettings}
            />
          ) : recovery ? (
            /* A spinner is a claim that something is progressing. Nothing is,
               while a turn is held in recovery, and the alert above already
               says what happened and what there is to do about it. */
            <span aria-hidden="true" className="flex-1" />
          ) : (
            <>
              <LoadingIndicator
                label={`${agentLabel} is editing this document${elapsed ? ` \u00b7 ${elapsed}` : ''}`}
                className="min-w-0 shrink-0 px-1 type-caption text-muted-foreground"
                labelClassName="truncate"
              />
              {/* The agent's own words for what it is doing right now. A turn
                  can read, search, and run commands for minutes before it
                  writes, and an unchanging line is what makes working look
                  identical to hung. */}
              {activity && (
                <p
                  aria-live="polite"
                  className="min-w-0 flex-1 truncate text-right type-micro text-muted-foreground/80"
                >
                  {activity}
                </p>
              )}
            </>
          )}

          {!working && busyElsewhere && (
            <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1">
              <p className="min-w-0 truncate type-caption text-muted-foreground">
                An agent is editing another document.
              </p>
              <button
                type="button"
                onClick={onOpenBusyDocument}
                className="shrink-0 rounded-sm border border-border px-2 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
              >
                Go to it
              </button>
            </div>
          )}

          {showNotice && (
            <div className="ml-auto flex min-w-0 items-center gap-1.5 pl-2">
              <p className="min-w-0 truncate type-micro text-muted-foreground">{notice}</p>
              {canRevert && (
                <button
                  type="button"
                  onClick={onRevert}
                  className="flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                >
                  <Icon icon={UndoGlyph} size="xsm" color="inherit" />
                  Revert
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss"
                onClick={onDismissNotice}
                className="shrink-0 rounded-sm px-1.5 py-0.5 type-micro text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Where this prompt goes, in the same place the chat composer keeps
              it, so re-aiming the one prompt box never moves the control. It
              stays live during a turn: a document that is busy is exactly when
              a person needs somewhere else to type. */}
          {pickerDestination && (
            /* The notice already claims the free space when it is showing, so a
               second auto margin here would centre the pair instead of keeping
               both at the end of the row. */
            <div className={'flex min-w-0 items-center pl-2 ' + (showNotice ? '' : 'ml-auto')}>
              <PromptDestinationPicker
                options={pickerDestination}
                open={picker === 'destination'}
                onOpenChange={(open) => setPicker(open ? 'destination' : null)}
              />
            </div>
          )}
        </div>

        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          disabled={terminalSending || (!terminalDestination && (working || busyElsewhere))}
          aria-label={`Ask an agent to edit ${documentTitle}`}
          placeholder={terminalDestination
            ? `Message ${terminalDestination.title}`
            : 'Ask an agent to edit this document...'}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            submit(event);
          }}
          className={
            'block w-full resize-none bg-transparent pt-3.5 type-prompt text-foreground outline-none ' +
            'placeholder:text-muted-foreground/70 disabled:cursor-default disabled:text-muted-foreground ' +
            'transition-[height] duration-(--duration-medium) ease-emphasized ' +
            (controlsExpanded ? 'pl-4 pr-12' : 'px-4')
          }
        />

        <div
          className={
            'absolute bottom-3 right-4 z-10 grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' +
            (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')
          }
        >
          <div className="min-h-0 overflow-hidden">
            {canStop && !recovery ? (
              <Tooltip content="Stop and restore the document" hasHoverIndication={false}>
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
              // Named at the point of action: the turn is asked to edit one
              // document, but it runs with the agent's normal tool access, so
              // implying a sandbox here would be a promise nothing keeps.
              <Tooltip
                content="Send to the agent. It works in this repository and can change other files."
                hasHoverIndication={false}
              >
                <button
                  type="submit"
                  aria-label="Send to the agent"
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
