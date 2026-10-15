import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvasRunSignals } from '../agent/model/run-signals.js';
import { registerCanvasRunListeners } from '../agent/runtime/canvas-run-listeners.js';
import { arm, bus, deferred, emitStudio, listening, native } from './support/canvas-agent-native-mocks.js';

vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());

const activity = (patch: Record<string, unknown> = {}) => ({
  projectId: 'cp_1', runId: 'run-1', callId: 'c1', tool: 'canvas_read', effect: 'read', state: 'started', ...patch,
});
const generation = (patch: Record<string, unknown> = {}) => ({
  projectId: 'cp_1', runId: 'run-1', generationId: 'g1', state: 'pending', done: 0, total: 2, model: 'm', ...patch,
});
const flags = { blocked: false, settling: false, waiting: false };

beforeEach(() => arm());

describe('Canvas run listeners (new API specifications)', () => {
  it('registers both Studio listeners and drops events until a signal owner is bound', async () => {
    const onChange = vi.fn();
    const listeners = registerCanvasRunListeners({ projectId: 'cp_1', isLive: () => true, onChange });
    await listeners.ready;
    expect(listening('studio://run-activity')).toBe(1);
    expect(listening('studio://generation')).toBe(1);
    emitStudio('studio://run-activity', activity());
    expect(onChange).not.toHaveBeenCalled();
    const signals = createCanvasRunSignals('cp_1', 'run-1');
    listeners.bind(signals);
    expect(signals.snapshot(flags).phase).toBe('starting'); // the early event was NOT queued
    emitStudio('studio://run-activity', activity({ callId: 'c2' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(signals.snapshot(flags).phase).toBe('reading');
    emitStudio('studio://generation', generation());
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('refuses foreign projects, foreign runs and missing identity without notifying', async () => {
    const onChange = vi.fn();
    const listeners = registerCanvasRunListeners({ projectId: 'cp_1', isLive: () => true, onChange });
    await listeners.ready;
    listeners.bind(createCanvasRunSignals('cp_1', 'run-1'));
    emitStudio('studio://run-activity', activity({ projectId: 'cp_2' }));
    emitStudio('studio://run-activity', activity({ runId: 'run-2' }));
    emitStudio('studio://generation', generation({ runId: undefined }));
    emitStudio('studio://generation', generation({ projectId: 'cp_2' }));
    emitStudio('studio://run-activity', null);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('stops delivering when the owner loses authority and when retired', async () => {
    let live = true;
    const onChange = vi.fn();
    const listeners = registerCanvasRunListeners({ projectId: 'cp_1', isLive: () => live, onChange });
    await listeners.ready;
    listeners.bind(createCanvasRunSignals('cp_1', 'run-1'));
    live = false;
    emitStudio('studio://run-activity', activity());
    expect(onChange).not.toHaveBeenCalled();
    live = true;
    listeners.retire();
    listeners.retire();
    expect(bus.unsubscribed.sort()).toEqual(['studio://generation', 'studio://run-activity']);
    emitStudio('studio://run-activity', activity());
    expect(onChange).not.toHaveBeenCalled();
    listeners.bind(createCanvasRunSignals('cp_1', 'run-1'));
    expect(listening('studio://run-activity')).toBe(0);
  });

  it('retires the other listener and rejects when one registration fails', async () => {
    native.on.mockImplementation(async (name: string, handler: (payload: unknown) => void) => {
      if (name === 'studio://generation') throw new Error('listen failed');
      bus.entries.push({ name, handler, live: true });
      return () => { bus.unsubscribed.push(name); };
    });
    const listeners = registerCanvasRunListeners({ projectId: 'cp_1', isLive: () => true, onChange: vi.fn() });
    await expect(listeners.ready).rejects.toThrow('listen failed');
    expect(bus.unsubscribed).toEqual(['studio://run-activity']);
  });

  it('unsubscribes a registration that resolves after retirement', async () => {
    const late = deferred<() => void>();
    const stop = vi.fn();
    native.on.mockImplementation((name: string) => name === 'studio://run-activity' ? late.promise : Promise.resolve(vi.fn()));
    const listeners = registerCanvasRunListeners({ projectId: 'cp_1', isLive: () => true, onChange: vi.fn() });
    listeners.retire();
    late.resolve(stop);
    await listeners.ready.catch(() => undefined);
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
