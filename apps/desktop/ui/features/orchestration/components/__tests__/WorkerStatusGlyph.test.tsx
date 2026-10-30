import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { WorkerView } from '../../model/contracts.js';
import { WorkerStatusGlyph } from '../WorkerStatusGlyph.js';

function makeWorker(liveness: WorkerView['liveness']): WorkerView {
  return {
    id: 'worker-1',
    conversationId: 'conv-1',
    parentWorkerId: null,
    role: 'worker',
    roleName: 'Worker',
    title: 'Worker One',
    harnessId: 'curated:codex',
    liveness,
    startedAtMs: 0,
    endedAtMs: null,
    failureCode: null,
    terminalSlotId: null,
    interfaceMode: 'managed',
    headline: null,
    roleId: 'builtin_investigator',
    planner: false,
    mutationCapability: 'read_only',
    generation: 1,
    modelId: null,
    lastActivity: null,
    latestReport: null,
    lastEventAtMs: 0,
    mayHaveMutated: false,
    holdsWriteLease: false,
  };
}

describe('WorkerStatusGlyph', () => {
  it('renders green Astryx Token with Done label for ready state', () => {
    const html = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('ready') }));
    expect(html).toContain('astryx-token');
    expect(html).toContain('green');
    expect(html).toContain('Done');
  });

  it('renders blue Astryx Token with Working label for working state', () => {
    const html = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('working') }));
    expect(html).toContain('astryx-token');
    expect(html).toContain('blue');
    expect(html).toContain('Working');
  });

  it('renders waiting and stopping as distinct visible lifecycle states', () => {
    const waiting = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('waiting_for_children') }));
    const stopping = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('stopping') }));

    expect(waiting).toContain('blue');
    expect(waiting).toContain('Waiting');
    expect(stopping).toContain('yellow');
    expect(stopping).toContain('Stopping');
  });

  it('renders yellow Astryx Token with Needs you label for needs_parent state', () => {
    const html = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('needs_parent') }));
    expect(html).toContain('astryx-token');
    expect(html).toContain('yellow');
    expect(html).toContain('Needs you');
  });

  it('renders red Astryx Token with Failed label for failed state', () => {
    const html = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('failed') }));
    expect(html).toContain('astryx-token');
    expect(html).toContain('red');
    expect(html).toContain('Failed');
  });

  it('renders gray Astryx Token for queued, idle, and stopped states', () => {
    const htmlQueued = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('queued') }));
    expect(htmlQueued).toContain('gray');
    expect(htmlQueued).toContain('Queued');

    const htmlIdle = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('quiet') }));
    expect(htmlIdle).toContain('gray');
    expect(htmlIdle).toContain('Idle');

    const htmlStopped = renderToStaticMarkup(createElement(WorkerStatusGlyph, { worker: makeWorker('stopped') }));
    expect(htmlStopped).toContain('gray');
    expect(htmlStopped).toContain('Stopped');
  });
});
