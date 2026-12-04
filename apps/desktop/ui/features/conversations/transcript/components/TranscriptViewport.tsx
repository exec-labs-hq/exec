import type { JSX, MutableRefObject, ReactNode, UIEvent } from 'react';
import { Button } from '@astryxdesign/core/Button';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { PillLoaderStatus } from '../../../../components/PillLoaderStatus.js';
import { ThreadTranscriptSkeleton } from '../../../../components/skeletons/index.js';
import { ConversationWelcome } from './ConversationWelcome.js';
import { ThreadLoadingIndicator } from './ThreadLoadingIndicator.js';

interface TranscriptViewportProps {
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  readOnly?: boolean;
  scrollLabelledBy?: string;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  scrollPaddingBottom: number;
  /** Space a floating panel covers on the right. The scrollbar stays at the edge of the whole view. */
  scrollPaddingRight?: number;
  resumeState?: 'resuming' | 'failed';
  onStartNewChat?: () => void;
  onCompose?: (prompt: string) => void;
  error: string | null;
  conversationUnavailable?: boolean;
  onRetryLoad?: () => void;
  onCloseConversation?: () => void;
  initialLoading: boolean;
  hasTranscriptContent: boolean;
  emptyContent?: ReactNode;
  isWorking: boolean;
  /** Epoch ms when the running turn began, so the elapsed time survives remounts. */
  workingSince?: number | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  pendingItemCount: number;
  hasLiveTailAway?: boolean;
  onJumpToLatest: () => void;
  transcriptContent: ReactNode;
  liveTailContent: ReactNode;
  hasIncompleteOutput: boolean;
  isTurnLocalFault?: boolean;
  onRetryPersistence?: () => void;
  reconnecting: boolean;
  decisionError: string | null;
}

/** Presents the transcript viewport without owning ledger, scroll, or recovery state. */
export function TranscriptViewport({
  scrollRef,
  readOnly = false,
  scrollLabelledBy,
  onScroll,
  scrollPaddingBottom,
  scrollPaddingRight = 0,
  resumeState,
  onStartNewChat,
  onCompose,
  error,
  conversationUnavailable = false,
  onRetryLoad,
  onCloseConversation,
  initialLoading,
  hasTranscriptContent,
  emptyContent,
  isWorking,
  workingSince = null,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  pendingItemCount,
  hasLiveTailAway = false,
  onJumpToLatest,
  transcriptContent,
  liveTailContent,
  hasIncompleteOutput,
  isTurnLocalFault = false,
  onRetryPersistence,
  reconnecting: _reconnecting,
  decisionError,
}: TranscriptViewportProps): JSX.Element {
  const showWelcome = !error && !initialLoading && !hasTranscriptContent && !isWorking && emptyContent == null;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {!readOnly && <h1 className="sr-only">Coding conversation</h1>}
      <div
        ref={scrollRef}
        className={`thread-scroller min-h-0 min-w-0 flex-1 overflow-x-clip overflow-y-auto${showWelcome ? ' bg-background surface-stage' : ''}${readOnly ? ' focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring' : ''}`}
        role={readOnly ? 'region' : undefined}
        tabIndex={readOnly ? 0 : undefined}
        aria-labelledby={readOnly ? scrollLabelledBy : undefined}
        aria-label={readOnly && !scrollLabelledBy ? 'Conversation' : undefined}
        style={{ paddingBottom: scrollPaddingBottom, paddingRight: scrollPaddingRight }}
        aria-live="polite"
        onScroll={onScroll}
      >
        {!error && !initialLoading && hasTranscriptContent && (pendingItemCount > 0 || hasLiveTailAway) && (
          <div className="sticky top-2 z-10 flex h-0 items-start justify-center">
            <div className="rounded-sm bg-background shadow-floating">
              <Button label={pendingItemCount > 0 ? `Jump to latest (${pendingItemCount})` : 'Jump to latest'} size="sm" onClick={onJumpToLatest} />
            </div>
          </div>
        )}
        <div className="mx-auto flex min-h-full w-full min-w-0 max-w-[820px] flex-col px-6 pt-3">
          {resumeState === 'resuming' && (
            <span className="sr-only" role="status">Preparing this coding conversation</span>
          )}
          {error ? (
            <div className="my-auto flex flex-1 flex-col items-center justify-center gap-3 py-12">
              <ErrorNotice
                title={error}
                action={conversationUnavailable
                  ? (onCloseConversation
                    ? { label: 'Close tab', onClick: onCloseConversation }
                    : onStartNewChat
                      ? { label: 'Start new chat', onClick: onStartNewChat }
                      : undefined)
                  : onRetryLoad
                    ? { label: 'Try again', onClick: onRetryLoad }
                    : undefined}
              />
              {conversationUnavailable
                ? onCloseConversation && <Button label="Close tab" variant="secondary" size="sm" onClick={onCloseConversation} />
                : onRetryLoad && <Button label="Try again" variant="secondary" size="sm" onClick={onRetryLoad} />}
              {conversationUnavailable && !onCloseConversation && onStartNewChat
                && <Button label="Start new chat" variant="secondary" size="sm" onClick={onStartNewChat} />}
            </div>
          ) : initialLoading ? (
            <ThreadTranscriptSkeleton />
          ) : !hasTranscriptContent ? (
            isWorking ? (
              <div className="my-auto flex flex-1 items-center justify-center py-12">
                <PillLoaderStatus label="Working" />
              </div>
            ) : (
              emptyContent ?? <ConversationWelcome onCompose={onCompose} />
            )
          ) : (
            <div className="flex w-full min-w-0 flex-col gap-3 py-3">
              {hasOlder && (
                <div className="flex justify-center">
                  <Button
                    label="Load earlier activity"
                    size="sm"
                    variant="ghost"
                    isLoading={loadingOlder}
                    isDisabled={loadingOlder}
                    onClick={onLoadOlder}
                  />
                </div>
              )}
              {transcriptContent}
              {liveTailContent}
              {hasIncompleteOutput && (
                <ErrorNotice
                  title={isTurnLocalFault ? 'This turn did not finish.' : 'The latest response was not saved completely.'}
                  description="Your saved history is available. Send a new message to continue."
                  action={onRetryPersistence ? { label: isTurnLocalFault ? 'Reconnect and continue' : 'Try again', onClick: onRetryPersistence } : undefined}
                  secondaryAction={!isTurnLocalFault && onStartNewChat ? { label: 'Start new chat', onClick: onStartNewChat } : undefined}
                />
              )}
              {decisionError && <ErrorNotice title={decisionError} />}
              {isWorking && <ThreadLoadingIndicator label="Working" startedAt={workingSince} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
