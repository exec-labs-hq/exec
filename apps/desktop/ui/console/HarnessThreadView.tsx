import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  HarnessEventEnvelope,
  MessageCompletedEvent,
  MessageDeltaEvent,
} from '../../../../packages/core/src/harness-host/protocol.js';
import {
  getHarnessConversationSnapshot,
  onHarnessEvent,
  onHarnessResynchronise,
  respondToHarnessRequest,
  type HarnessConversationSnapshot,
  type HarnessLedgerItem,
} from '../shared/ipc.js';
import { pendingHarnessDecisions } from './harness-decisions.js';
import {
  buildHarnessTranscript,
  harnessErrorMessage,
  parseHarnessActivity,
  type HarnessTurnStatus,
} from './harness-transcript.js';
import {
  ThreadActivityTrace,
  ThreadApprovalRequest,
  ThreadAssistantMessage,
  ThreadLoadingIndicator,
  ThreadQuestionRequest,
} from './turnlog/ThreadPrimitives.js';

const TURN_OUTCOME: Partial<Record<HarnessTurnStatus, string>> = {
  completed: 'Task completed',
  interrupted: 'Task stopped',
  failed: 'Task could not finish',
  cancelled: 'Task cancelled',
};

function appendItems(current: HarnessLedgerItem[], next: HarnessLedgerItem[]): HarnessLedgerItem[] {
  if (next.length === 0) return current;
  const known = new Set(current.map((item) => item.id));
  const merged = [...current, ...next.filter((item) => !known.has(item.id))];
  return merged.sort((left, right) => left.sequence - right.sequence);
}

function lastLoadedSequence(items: HarnessLedgerItem[], fallback: number): number {
  return items.reduce((maximum, item) => Math.max(maximum, item.sequence), fallback);
}

function eventMessageDelta(event: HarnessEventEnvelope): { itemId: string; text: string } | null {
  if (event.event.kind !== 'message_delta') return null;
  const delta = event.event as MessageDeltaEvent;
  return { itemId: delta.itemId, text: delta.text };
}

interface HarnessThreadViewProps {
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
  resumeState?: 'resuming' | 'failed';
  onStartNewChat?: () => void;
  onStateChange?: (state: string) => void;
}

export function HarnessThreadView({
  conversationId,
  initialSnapshot,
  resumeState,
  onStartNewChat,
  onStateChange,
}: HarnessThreadViewProps): React.JSX.Element {
  const seed = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
  const [items, setItems] = useState<HarnessLedgerItem[]>(() => seed?.items ?? []);
  const [state, setState] = useState(() => seed?.binding.state ?? 'creating');
  const [error, setError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [answeredRequests, setAnsweredRequests] = useState<Set<string>>(() => new Set());
  const [streaming, setStreaming] = useState<Record<string, string>>({});
  const lastSequence = useRef(0);
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;

  useEffect(() => {
    let cancelled = false;
    const initial = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
    setItems(initial?.items ?? []);
    setState(initial?.binding.state ?? 'creating');
    onStateChangeRef.current?.(initial?.binding.state ?? 'creating');
    setError(null);
    setDecisionError(null);
    setAnsweredRequests(new Set());
    setStreaming({});
    lastSequence.current = lastLoadedSequence(initial?.items ?? [], 0);

    let refreshing = false;
    let refreshQueued = false;
    const refresh = async (): Promise<void> => {
      try {
        let hasMore = true;
        while (hasMore && !cancelled) {
          const snapshot = await getHarnessConversationSnapshot(conversationId, lastSequence.current);
          if (cancelled) return;
          setItems((current) => appendItems(current, snapshot.items));
          const nextSequence = lastLoadedSequence(snapshot.items, lastSequence.current);
          hasMore = nextSequence > lastSequence.current && nextSequence < snapshot.binding.lastSequence;
          lastSequence.current = nextSequence;
          setState(snapshot.binding.state);
          onStateChangeRef.current?.(snapshot.binding.state);
        }
      } catch {
        if (!cancelled) setError('Could not load this coding conversation. Try opening it again.');
      }
    };

    const scheduleRefresh = (): void => {
      if (refreshing) {
        refreshQueued = true;
        return;
      }
      refreshing = true;
      void refresh().finally(() => {
        refreshing = false;
        if (refreshQueued && !cancelled) {
          refreshQueued = false;
          scheduleRefresh();
        }
      });
    };

    scheduleRefresh();
    let unlisten: (() => void) | undefined;
    let unlistenResynchronise: (() => void) | undefined;
    void onHarnessEvent((event) => {
      if (event.sessionId !== conversationId) return;
      const delta = eventMessageDelta(event);
      if (delta) {
        setStreaming((current) => ({ ...current, [delta.itemId]: `${current[delta.itemId] ?? ''}${delta.text}` }));
        return;
      }
      if (event.event.kind === 'message_completed') {
        const completed = event.event as MessageCompletedEvent;
        setStreaming((current) => {
          const next = { ...current };
          delete next[completed.itemId];
          return next;
        });
      }
      scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    });
    void onHarnessResynchronise((sessionId) => {
      if (sessionId === conversationId) scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenResynchronise = stop;
    });
    return () => {
      cancelled = true;
      unlisten?.();
      unlistenResynchronise?.();
    };
  }, [conversationId, initialSnapshot]);

  const decisions = useMemo(
    () => pendingHarnessDecisions(items)
      .filter((decision) => !answeredRequests.has(decision.request.nativeRequestId)),
    [items, answeredRequests],
  );
  const decisionsByItemId = useMemo(
    () => new Map(decisions.map((decision) => [decision.itemId, decision])),
    [decisions],
  );
  const timeline = useMemo(() => buildHarnessTranscript(items), [items]);
  const isWorking = state === 'creating' || state === 'working';

  const respond = async (nativeRequestId: string, response: Record<string, unknown>): Promise<void> => {
    setDecisionError(null);
    try {
      await respondToHarnessRequest(conversationId, nativeRequestId, response);
      setAnsweredRequests((current) => new Set(current).add(nativeRequestId));
    } catch {
      setDecisionError('Could not send your response. Try again.');
    }
  };

  const renderItem = (item: HarnessLedgerItem): React.JSX.Element | null => {
    if (item.kind === 'user_message' || item.kind === 'command') {
      return (
        <div key={item.id} className="ml-auto max-w-[680px] rounded-card border border-border bg-card px-3 py-2 text-transcript text-foreground">
          {item.textContent}
        </div>
      );
    }
    if (item.kind === 'assistant_message') {
      return <ThreadAssistantMessage key={item.id} content={item.textContent ?? ''} />;
    }
    if (item.kind === 'error') {
      return (
        <p key={item.id} className="max-w-[680px] border-l-2 border-danger pl-3 type-caption text-danger" role="alert">
          {harnessErrorMessage(item)}
        </p>
      );
    }
    const activity = parseHarnessActivity(item);
    if (activity) return <ThreadActivityTrace key={item.id} entries={[activity]} />;
    const decision = decisionsByItemId.get(item.id);
    if (!decision) return null;
    return decision.kind === 'approval' ? (
      <ThreadApprovalRequest
        key={decision.itemId}
        title={decision.request.title}
        description={decision.request.summary}
        choices={decision.request.options.map((option) => ({ id: option.id, label: option.label }))}
        submitLabel="Continue"
        onSubmit={async ([choiceId]) => {
          const choice = decision.request.options.find((option) => option.id === choiceId);
          if (!choice) return;
          await respond(decision.request.nativeRequestId, { decision: choice.id, allow: choice.allows });
        }}
      />
    ) : (
      <ThreadQuestionRequest
        key={decision.itemId}
        prompt={decision.request.prompt}
        choices={decision.request.choices}
        onSubmit={(answer) => respond(decision.request.nativeRequestId, { answer })}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <h1 className="sr-only">Coding conversation</h1>
      <div className="min-h-0 flex-1 overflow-y-auto pb-6" aria-live="polite">
        {resumeState === 'resuming' && (
          <p className="py-2 type-caption text-muted-foreground" role="status">
            Reconnecting to this coding conversation.
          </p>
        )}
        {resumeState === 'failed' && (
          <div className="my-3 flex items-center justify-between gap-3 rounded-sm border border-border bg-muted px-3 py-2">
            <p className="type-caption text-muted-foreground">
              This chat is still available to read, but it could not reconnect.
            </p>
            {onStartNewChat && (
              <button
                type="button"
                onClick={onStartNewChat}
                className="shrink-0 rounded-sm px-2 py-1 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent"
              >
                Start new chat
              </button>
            )}
          </div>
        )}
        {error ? (
          <p className="py-12 text-center type-caption text-danger" role="alert">{error}</p>
        ) : timeline.length === 0 && Object.keys(streaming).length === 0 ? (
          <p className="py-20 text-center type-caption text-muted-foreground">
            {isWorking ? 'Preparing your coding conversation.' : 'Send a task to start this coding conversation.'}
          </p>
        ) : (
          <div className="flex flex-col gap-5 py-4">
            {timeline.map((entry) => {
              if (entry.kind === 'standalone') {
                return renderItem(entry.item);
              }
              const outcome = entry.status ? TURN_OUTCOME[entry.status] : undefined;
              return (
                <section key={entry.id} className="flex flex-col gap-3" aria-label="Coding task">
                  {entry.userItem && renderItem(entry.userItem)}
                  {entry.activities.length > 0 && <ThreadActivityTrace entries={entry.activities} />}
                  {entry.contentItems.map(renderItem)}
                  {outcome && (
                    <p className={`type-hint normal-case tracking-normal ${entry.status === 'completed' ? 'text-muted-foreground' : 'text-danger'}`}>
                      {outcome}
                    </p>
                  )}
                </section>
              );
            })}
            {Object.entries(streaming).map(([id, content]) => (
              <ThreadAssistantMessage key={id} content={content} streaming />
            ))}
            {decisionError && <p className="type-caption text-danger" role="alert">{decisionError}</p>}
            {isWorking && <ThreadLoadingIndicator label="Working" />}
          </div>
        )}
      </div>
    </div>
  );
}
