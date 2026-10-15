import type { JSX, MutableRefObject, ReactNode, UIEvent } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { ThreadTranscriptSkeleton } from '../../../../components/skeletons/index.js';
import { ConversationWelcome } from './ConversationWelcome.js';
import { ThreadLoadingIndicator } from './ThreadLoadingIndicator.js';

interface TranscriptViewportProps {
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  scrollPaddingBottom: number;
  resumeState?: 'resuming' | 'failed';
  onStartNewChat?: () => void;
  onCompose?: (prompt: string) => void;
  error: string | null;
  conversationUnavailable?: boolean;
  onRetryLoad?: () => void;
  onCloseConversation?: () => void;
  initialLoading: boolean;
  hasTranscriptContent: boolean;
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
  onScroll,
  scrollPaddingBottom,
  resumeState,
  onStartNewChat,
  onCompose,
  error,
  conversationUnavailable = false,
  onRetryLoad,
  onCloseConversation,
  initialLoading,
  hasTranscriptContent,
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
  reconnecting,
  decisionError,
}: TranscriptViewportProps): JSX.Element {
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <h1 className="sr-only">Coding conversation</h1>
      <div
        ref={scrollRef}
        className="thread-scroller min-h-0 min-w-0 flex-1 overflow-x-clip overflow-y-auto"
        style={{ paddingBottom: scrollPaddingBottom }}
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
          {resumeState === 'failed' && (
            <div className="my-3 flex items-center justify-between gap-3 rounded-sm border border-border bg-muted px-3 py-2">
              <p className="type-caption text-muted-foreground">This chat is still available to read. Send a message to try again.</p>
              {onStartNewChat && (
                <button
                  type="button"
                  onClick={onStartNewChat}
                  className="interactive-surface shrink-0 rounded-sm px-2 py-1 type-button text-foreground transition-colors duration-(--duration-fast) focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent"
                >
                  Start new chat
                </button>
              )}
            </div>
          )}
          {error ? (
            <div className="my-auto flex flex-1 flex-col items-center justify-center gap-3 py-12">
              <p className="text-center type-caption text-danger" role="alert">{error}</p>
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
                <LoadingIndicator label="Working" className="type-caption text-muted-foreground" />
              </div>
            ) : (
              <ConversationWelcome onCompose={onCompose} />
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
                <Banner
                  status="error"
                  container="card"
                  title={isTurnLocalFault ? 'This turn did not finish.' : 'The latest response was not saved completely.'}
                  description="Your saved history is available. Send a new message to continue."
                  endContent={(
                    <div className="flex shrink-0 items-center gap-1">
                      {isTurnLocalFault ? (
                        onRetryPersistence && (
                          <Button
                            label="Reconnect and continue"
                            isLoading={reconnecting}
                            isDisabled={reconnecting}
                            onClick={onRetryPersistence}
                            size="sm"
                          />
                        )
                      ) : (
                        <>
                          {onRetryPersistence && (
                            <Button
                              label="Try again"
                              isLoading={reconnecting}
                              isDisabled={reconnecting}
                              onClick={onRetryPersistence}
                              size="sm"
                            />
                          )}
                          {onStartNewChat && <Button label="Start new chat" onClick={onStartNewChat} size="sm" variant="ghost" />}
                        </>
                      )}
                    </div>
                  )}
                />
              )}
              {decisionError && <p className="type-caption text-danger" role="alert">{decisionError}</p>}
              {isWorking && <ThreadLoadingIndicator label="Working" startedAt={workingSince} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
