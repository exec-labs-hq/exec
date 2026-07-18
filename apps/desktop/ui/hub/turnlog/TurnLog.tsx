/** Live, turn-grouped execution log driven directly by core events. */
import { useEffect, useReducer, useRef } from 'react';
import { ChatMessageList } from '@astryxdesign/core/Chat';
import type { SessionState } from '../../shared/events.js';
import { useCoreEvent } from '../../shared/react/index.js';
import { INITIAL_TURN_LOG, reduceTurnLog } from './turn-reducer.js';
import { TurnGroup } from './TurnGroup.js';

export function TurnLog({ sessionId, state }: { sessionId: string | null; state: SessionState }): React.JSX.Element {
  const [log, dispatch] = useReducer(reduceTurnLog, INITIAL_TURN_LOG);
  const scrollRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const previousState = useRef<SessionState>(state);

  useEffect(() => dispatch({ type: 'reset' }), [sessionId]);
  useEffect(() => {
    const previous = previousState.current;
    if (
      state === 'idle' ||
      state === 'error' ||
      state === 'background' ||
      (previous === 'speaking' && state === 'handsfree_locked')
    ) {
      dispatch({ type: 'complete' });
    }
    previousState.current = state;
  }, [state]);
  useCoreEvent('session:reset', () => dispatch({ type: 'reset' }));
  useCoreEvent('stt:partial', (payload) => dispatch({ type: 'stt_partial', text: payload.text }));
  useCoreEvent('stt:final', (payload) => dispatch({ type: 'stt_final', text: payload.text }));
  useCoreEvent('agent:token', (payload) => {
    if (!sessionId || payload.session_id === sessionId) dispatch({ type: 'token', text: payload.text });
  });
  useCoreEvent('agent:tool', (payload) => {
    if (!sessionId || payload.session_id === sessionId) dispatch({ type: 'tool', tool: payload });
  });
  useCoreEvent('tts:flushed', () => dispatch({ type: 'complete' }));

  useEffect(() => {
    const element = scrollRef.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [log.turns]);

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label="Execution activity"
      className="h-full overflow-y-auto pb-32"
      onScroll={() => {
        const element = scrollRef.current;
        if (element) follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
      }}
    >
      <ChatMessageList
        density="spacious"
        isStreaming={state !== 'idle' && state !== 'error' && state !== 'background'}
        emptyState={<div className="py-20 text-center text-[13px] text-muted-foreground">Speak to start. Tool calls and results will appear here.</div>}
      >
        {log.turns.map((turn, index) => (
          <TurnGroup key={turn.id} turn={turn} latest={index === log.turns.length - 1} />
        ))}
      </ChatMessageList>
    </div>
  );
}
