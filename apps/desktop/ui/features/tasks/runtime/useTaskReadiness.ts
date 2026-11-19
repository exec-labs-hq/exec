import { useRef } from 'react';
import { resumeHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import type { TaskSessionPorts, TaskSessionReady, TaskSessionTicket } from './task-session-ports.js';

/** Engine epochs fence delayed resumes, including cache writes from the shared warmup owner. */
export function useTaskReadiness(ports: TaskSessionPorts) {
  const scope = useRef({ user: ports.userId, engines: new Map<string, object>(), known: new WeakMap<TaskSessionReady, object>() });
  if (scope.current.user !== ports.userId) scope.current = { user: ports.userId, engines: new Map(), known: new WeakMap() };
  const owner = scope.current;
  return {
    capture: (id: string): (() => boolean) => {
      const engine = owner.engines.get(id);
      return () => owner.engines.get(id) === engine;
    },
    invalidate: (id: string): void => { owner.engines.set(id, {}); delete ports.harnessReadyByConversation.current[id]; },
    cached: (id: string): TaskSessionReady | undefined => {
      const ready = ports.harnessReadyByConversation.current[id];
      const engine = owner.engines.get(id);
      return ready && (!engine || owner.known.get(ready) === engine) ? ready : undefined;
    },
    resume: async (id: string, ticket: TaskSessionTicket, background: boolean): Promise<TaskSessionReady> => {
      const engine = owner.engines.get(id);
      const ready = await (engine || background ? resumeHarnessSession(id) : ports.resumeManagedConversation(id));
      ticket.assertCurrent();
      if (owner.engines.get(id) !== engine) throw new Error("This bot's agent changed while loading. Try sending again. Your draft was kept.");
      if (engine) owner.known.set(ready, engine);
      ports.harnessReadyByConversation.current[id] = ready;
      return ready;
    },
  };
}
export type TaskReadiness = ReturnType<typeof useTaskReadiness>;
