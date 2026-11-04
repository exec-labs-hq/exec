import { useMemo } from 'react';
import { ThreadAssistantMessage, TranscriptViewport, useHarnessThreadView, useOutputCopy } from '../../conversations/transcript/public.js';
import { useRunForParent } from '../../orchestration/public.js';
import { projectPersonalContent, serializePersonalContent } from '../model/personal-projection.js';
import type { LiveTaskChatProps } from './LiveTaskChat.js';
import { PersonalWorkGroup } from './PersonalWorkGroup.js';

/** The personal surface consumes a projection, never a developer transcript renderer. */
export function PersonalTaskChat(props: LiveTaskChatProps): React.JSX.Element {
  const view = useHarnessThreadView(props);
  const content = useMemo(() => projectPersonalContent(view.items), [view.items]);
  const sources = useMemo(() => [{ body: serializePersonalContent(content), artifactId: null }], [content]);
  const clipboard = useOutputCopy(sources);
  const run = useRunForParent(props.conversationId);
  const tails = view.visibleTails.filter((tail) => !tail.reasoning);
  return (
    <TranscriptViewport
      scrollRef={view.liveTail.scrollRef} onScroll={view.liveTail.onScroll}
      scrollPaddingBottom={props.bottomInset} resumeState={props.resumeState}
      onStartNewChat={props.onStartNewChat} onCompose={props.onCompose}
      error={view.error} conversationUnavailable={view.conversationUnavailable} onRetryLoad={view.retryLoad}
      initialLoading={view.initialLoading} hasTranscriptContent={content.length > 0 || tails.length > 0}
      isWorking={view.state === 'working' || view.state === 'creating'} workingSince={view.workingSince}
      hasOlder={view.hasOlder} loadingOlder={view.loadingOlder} onLoadOlder={() => { void view.loadOlder(); }}
      pendingItemCount={view.pendingItems.length} hasLiveTailAway={!view.isAtLatest && tails.length > 0}
      onJumpToLatest={view.jumpToLatest} hasIncompleteOutput={false}
      reconnecting={view.actions.reconnecting} decisionError={view.actions.decisionError}
      transcriptContent={<>
        {content.map((message) => message.role === 'assistant'
          ? <ThreadAssistantMessage key={message.id} content={message.text} />
          : <div key={message.id} className="ml-auto max-w-full whitespace-pre-wrap break-words rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground">{message.text}</div>)}
        <PersonalWorkGroup run={run} />
        {content.length > 0 && <button type="button" aria-label="Copy conversation"
          className="self-end rounded-sm px-2 py-1 type-caption text-muted-foreground interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => { void clipboard.copy(); }}>{clipboard.state === 'copied' ? 'Copied' : 'Copy'}</button>}
        {clipboard.error && <p role="alert" className="type-caption text-destructive">{clipboard.error}</p>}
      </>}
      liveTailContent={<>{tails.map((tail) => <ThreadAssistantMessage key={tail.itemId} content={tail.text} streaming />)}</>}
    />
  );
}
