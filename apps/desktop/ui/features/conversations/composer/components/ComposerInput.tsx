import type { ClipboardEventHandler, KeyboardEventHandler, RefObject } from 'react';

import { Plus } from 'lucide-react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { RunGlyph, VoiceModeGlyph } from '../../../../components/icons/index.js';
import type { ComposerToolsButtonProps } from '../hooks/useComposerTools.js';

interface ComposerInputProps {
  activeConversationId: string | null;
  compact?: boolean;
  controlsExpanded: boolean;
  disabled: boolean;
  hasPrompt: boolean;
  hasTerminalDestination: boolean;
  harnessName: string | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  isStopping: boolean;
  isWorking: boolean;
  layout: 'home' | 'docked';
  voice?: { live: boolean; onToggle: () => void; labels: { talk: string; end: string } };
  onInterrupt: (conversationId: string) => Promise<void>;
  /** Present while a document request is running; it takes the place of a chat interrupt. */
  onStopDocument?: () => void;
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
  onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
  onTextChange: (text: string) => void;
  placeholder?: string;
  preparing: boolean;
  submitting: boolean;
  terminalAgentName: string | null;
  terminalDestinationTitle: string | null;
  text: string;
  /** Present where the prompt tools menu is offered. */
  tools?: ComposerToolsButtonProps;
}

const toolButton =
  'flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground outline-none ' +
  'transition-[background,color] duration-(--duration-fast) interactive-surface hover:text-foreground ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent';

/** View-only composer input and action controls; all state transitions remain in its caller. */
export function ComposerInput({
  activeConversationId,
  compact = false,
  controlsExpanded,
  disabled,
  hasPrompt,
  hasTerminalDestination,
  harnessName,
  inputRef,
  isStopping,
  isWorking,
  layout,
  onInterrupt,
  onStopDocument,
  onKeyDown,
  onPaste,
  onTextChange,
  placeholder,
  preparing,
  submitting,
  terminalAgentName,
  terminalDestinationTitle,
  text,
  tools,
  voice,
}: ComposerInputProps) {
  const crowded = Boolean(voice || isWorking);
  // Compact is only the 430px Editor chat panel: the text spans the full width and the actions sit in their own row below it.
  // Full-size layouts overlay the actions on the textarea's right edge and reserve their width.
  const actionPadding = tools ? (crowded ? 'pr-40' : 'pr-24') : (crowded ? 'pr-32' : 'pr-12');
  return (
    <>
      <textarea
        ref={inputRef}
        rows={1}
        value={text}
        onChange={(event) => onTextChange(event.target.value)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        placeholder={placeholder ?? (terminalAgentName
          ? `Message ${terminalAgentName}`
          : terminalDestinationTitle
            ? `Message ${terminalDestinationTitle}`
            : harnessName
              ? `Ask ${harnessName}, or type / for commands`
              : 'Choose an agent to start')}
        aria-label="Task for coding agent"
        className={
          'block w-full resize-none bg-transparent pt-1.5 text-foreground outline-none placeholder:text-muted-foreground transition-[height] duration-(--duration-medium) ease-emphasized ' +
          (compact ? 'type-caption px-3 ' : 'text-[14.5px] leading-6 ') +
          (compact ? '' : layout === 'home'
            ? (controlsExpanded ? `pl-0 ${actionPadding}` : 'px-0')
            : (controlsExpanded ? `pl-4 ${actionPadding}` : 'px-4'))
        }
      />
      <div data-composer-actions className={(compact ? 'relative px-2 pb-2 pt-1 ' : 'absolute bottom-3 right-4 z-10 ') + 'grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' + (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
        <div className="min-h-0 overflow-hidden">
          <div className="flex items-center gap-1">
            <div className="ml-auto flex items-center gap-1">
              {tools && (
                <Tooltip content="Add files or turn on Swarm" hasHoverIndication={false}>
                  <button
                    ref={tools.buttonRef}
                    type="button"
                    onClick={tools.onToggle}
                    aria-label="Add files or turn on Swarm"
                    aria-haspopup="menu"
                    aria-expanded={tools.open}
                    aria-controls={tools.open ? tools.panelId : undefined}
                    className={`${toolButton} h-8 w-8 justify-center`}
                  >
                    <Plus aria-hidden="true" className={'size-4 transition-transform duration-(--duration-fast) ' + (tools.open ? 'rotate-45' : '')} strokeWidth={1.75} />
                  </button>
                </Tooltip>
              )}
              {voice && (
                <Tooltip content={voice.live ? voice.labels.end : voice.labels.talk} hasHoverIndication={false}>
                  <button
                    type="button"
                    onClick={voice.onToggle}
                    aria-pressed={voice.live}
                    className={`${toolButton} h-8 w-8 justify-center ${voice.live ? 'bg-primary/15 text-primary' : ''}`}
                    aria-label={voice.live ? voice.labels.end : voice.labels.talk}
                  >
                    <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
                  </button>
                </Tooltip>
              )}
              {isWorking && (activeConversationId || onStopDocument) && !hasTerminalDestination ? (
                <button type="button" disabled={isStopping}
                  onClick={() => { if (onStopDocument) onStopDocument(); else if (activeConversationId) void onInterrupt(activeConversationId); }} className="flex h-8 items-center justify-center rounded-sm bg-muted px-2 type-button text-foreground transition-[opacity,transform] duration-(--duration-fast) interactive-surface active:scale-95 disabled:cursor-not-allowed disabled:opacity-70" aria-label={isStopping ? 'Stopping task' : 'Cancel running task'}>
                  {isStopping ? 'Stopping' : 'Cancel'}
                </button>
              ) : (
                <Tooltip content={submitting || preparing ? 'Sending task' : 'Send task'} hasHoverIndication={false}>
                  <button type="submit" disabled={disabled || !hasPrompt} className="flex h-8 w-8 items-center justify-center rounded-sm bg-agent text-foreground dark:text-primary-foreground shadow-control transition-[opacity,transform] duration-(--duration-fast) enabled:hover:brightness-110 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground" aria-label={submitting || preparing ? 'Sending task' : 'Send task'}>
                    {submitting || preparing ? (
                      <LoadingIndicator label="Sending task" visuallyHidden />
                    ) : (
                      <Icon icon={RunGlyph} size="sm" color="inherit" />
                    )}
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
