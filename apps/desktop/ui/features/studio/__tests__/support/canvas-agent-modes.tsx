import { StrictMode, useEffect, useState, act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { useCanvasAgent } from '../../agent/runtime/useCanvasAgent.js';
import { live, request, tab } from './canvas-agent-harness.js';
import { arm, native } from './canvas-agent-native-mocks.js';

export interface RetiredCall {
  handler: (payload: unknown) => void;
  gate: { promise: Promise<() => void>; resolve: (stop: () => void) => void; reject: (reason: unknown) => void } | null;
  unsubscribe: ReturnType<typeof vi.fn<() => void>>;
}
export interface RetiredControl { mode: 'reject' | 'defer' | 'ok'; calls: RetiredCall[] }

/**
 * Control only the `studio://retired` registration; every other event keeps the healthy default
 * installed by arm(). Call after arm() (use mountMode's onArmed). 'reject' fails registration,
 * 'defer' leaves each registration pending until its gate is resolved, 'ok' resolves at once.
 */
export function armRetired(mode: RetiredControl['mode']): RetiredControl {
  const control: RetiredControl = { mode, calls: [] };
  const healthy = native.on.getMockImplementation();
  native.on.mockImplementation((name: string, handler: (payload: unknown) => void) => {
    if (name !== 'studio://retired') return healthy?.(name, handler);
    const call: RetiredCall = { handler, gate: null, unsubscribe: vi.fn<() => void>() };
    control.calls.push(call);
    if (control.mode === 'reject') return Promise.reject(new Error('retired registration failed'));
    if (control.mode === 'defer') {
      let resolve!: (stop: () => void) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<() => void>((res, rej) => { resolve = res; reject = rej; });
      call.gate = { promise, resolve, reject };
      return promise;
    }
    return Promise.resolve(call.unsubscribe);
  });
  return control;
}

/** Mounts the real hook; `childStart` starts a run from a CHILD effect, which runs before the hook owner's effects. */
export async function mountMode(options: {
  strict?: boolean; childStart?: boolean; onArmed?: () => void;
}): Promise<{ admitted: boolean | null }> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  arm();
  options.onArmed?.();
  live.tabs = [tab];
  live.account = 'user-1';
  live.settle = vi.fn().mockResolvedValue(undefined);
  const outcome: { admitted: boolean | null } = { admitted: null };
  function Child(): null {
    useEffect(() => { outcome.admitted = live.agent.start(request()); }, []);
    return null;
  }
  function Harness(): React.JSX.Element | null {
    const [, setVersion] = useState(0);
    live.bump = () => setVersion((value) => value + 1);
    live.agent = useCanvasAgent({
      readTab: (id) => live.tabs.find((item) => item.id === id) ?? null,
      accountKey: () => live.account,
      settleTab: (id) => live.settle(id) as Promise<void>,
    });
    return options.childStart ? <Child /> : null;
  }
  const root = createRoot(document.createElement('div'));
  let mounted = true;
  live.unmount = async () => { if (!mounted) return; mounted = false; await act(async () => root.unmount()); };
  await act(async () => root.render(options.strict ? <StrictMode><Harness /></StrictMode> : <Harness />));
  return outcome;
}
